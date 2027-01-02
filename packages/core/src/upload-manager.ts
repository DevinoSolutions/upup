import {
    UpupError,
    UpupErrorCode,
    UpupNetworkError,
    type CredentialStrategy,
    type UploadStrategy,
    type UploadFile,
    type UploadResult,
} from './contracts'

export class UpupUploadBatchError extends Error {
    readonly errors: { file: UploadFile; error: Error }[]
    constructor(message: string, errors: { file: UploadFile; error: Error }[]) {
        super(message)
        this.name = 'UpupUploadBatchError'
        this.errors = errors
    }
}

/**
 * A failure that is an answer, not weather: sending the same request again
 * gets the same result, so it is reported at once instead of after the retry
 * budget is spent.
 *
 * - Any 4xx except 408 (Request Timeout) and 429 (Too Many Requests), on any
 *   `UpupError` class. Server mode reports /presign and /multipart/init
 *   refusals as `UpupStorageError`, so checking `UpupNetworkError` alone let a
 *   403 from the server's `onBeforeUpload` hook be sent four times.
 * - `CORS_ERROR`: the bucket's CORS configuration does not change between
 *   attempts (a multipart part whose `ETag` header is not exposed).
 */
function isDefinitiveRefusal(error: unknown): boolean {
    if (!(error instanceof UpupError)) return false
    if (error.code === (UpupErrorCode.CORS_ERROR as string)) return true
    const { status } = error
    return (
        status !== undefined &&
        status >= 400 &&
        status < 500 &&
        status !== 408 &&
        status !== 429
    )
}

export interface UploadManagerOptions {
    credentials: CredentialStrategy
    uploadStrategy: UploadStrategy
    resolveUploadStrategy?: (file: UploadFile) => {
        uploadStrategy: UploadStrategy
        presign: boolean
    }
    maxConcurrentUploads: number
    maxRetries?: number
    fastAbortThreshold?: number
    isSuccessfulCall?: (response: {
        status: number
        headers: Record<string, string>
        body: unknown
    }) => boolean | Promise<boolean>
    onProgress: (fileId: string, loaded: number, total: number) => void
    onFileStart?: (file: UploadFile) => void
    onFileComplete: (file: UploadFile, result: UploadResult) => void
    onFileError?: (file: UploadFile, error: Error) => void
}

export class UploadManager {
    private abortController = new AbortController()
    private options: UploadManagerOptions

    constructor(options: UploadManagerOptions) {
        this.options = options
    }

    async uploadAll(files: UploadFile[]): Promise<UploadResult[]> {
        const { maxConcurrentUploads } = this.options
        const results: UploadResult[] = []
        const errors: { file: UploadFile; error: Error }[] = []
        const queue = [...files]
        let active = 0

        await new Promise<void>(resolve => {
            const tryNext = () => {
                if (queue.length === 0 && active === 0) {
                    resolve()
                    return
                }

                while (active < maxConcurrentUploads && queue.length > 0) {
                    const file = queue.shift()
                    if (!file) break
                    active++

                    this.uploadFile(file)
                        .then(result => {
                            results.push(result)
                            this.options.onFileComplete(file, result)
                        })
                        .catch((err: unknown) => {
                            const error =
                                err instanceof Error
                                    ? err
                                    : new Error(String(err))
                            if (this.options.onFileError) {
                                this.options.onFileError(file, error)
                            }
                            errors.push({ file, error })
                        })
                        .finally(() => {
                            active--
                            tryNext()
                        })
                }
            }

            tryNext()

            // Handle empty file list
            if (files.length === 0) {
                resolve()
            }
        })

        if (errors.length > 0) {
            throw new UpupUploadBatchError(
                `${errors.length} file upload(s) failed`,
                errors,
            )
        }

        return results
    }

    // A method (rather than inlining `this.abortController.signal.aborted`,
    // or a getter — TS's control-flow narrowing treats a no-setter accessor
    // like a readonly field) so each call is re-evaluated fresh:
    // `abortController` can be replaced concurrently by `pause()`/`abort()`
    // while an attempt is in flight, across the `await`s below.
    private checkAborted(): boolean {
        return this.abortController.signal.aborted
    }

    private async uploadFile(file: UploadFile): Promise<UploadResult> {
        const {
            credentials,
            uploadStrategy,
            maxRetries = 3,
            isSuccessfulCall,
        } = this.options
        const maxAttempts = maxRetries + 1
        let lastError: Error | null = null

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
            if (this.checkAborted()) {
                throw new UpupNetworkError('Upload aborted')
            }

            // The signal this attempt started with. `pause()` swaps in a fresh
            // controller, so the field cannot tell this attempt it was aborted.
            const attemptSignal = this.abortController.signal
            try {
                this.options.onFileStart?.(file)
                const plan = this.options.resolveUploadStrategy?.(file) ?? {
                    uploadStrategy,
                    presign: true,
                }
                const currentMetadata = file.metadata as Record<string, unknown>
                const metadata = {
                    ...currentMetadata,
                    ...(file.relativePath &&
                    currentMetadata.relativePath == null
                        ? { relativePath: file.relativePath }
                        : {}),
                }
                const fileMetadata = {
                    name: file.name,
                    size: file.size,
                    type: file.type,
                    metadata,
                }
                const presigned = plan.presign
                    ? await credentials.getPresignedUrl(fileMetadata)
                    : {
                          key: file.id,
                          uploadUrl: '',
                          expiresIn: 0,
                      }

                // The presign request (or a slow `uploadEndpointHeaders`
                // function ahead of it) can take seconds. A pause or cancel
                // that lands during that wait aborted the signal, but nothing
                // was listening yet: without this check the transfer started
                // anyway, after the user had stopped it.
                if (attemptSignal.aborted || this.checkAborted()) {
                    throw new UpupNetworkError('Upload aborted')
                }

                const result = await plan.uploadStrategy.upload(
                    file,
                    presigned,
                    {
                        onProgress: (loaded, total) => {
                            this.options.onProgress(file.id, loaded, total)
                        },
                        signal: attemptSignal,
                    },
                )

                if (isSuccessfulCall) {
                    // Build a synthetic response from the UploadResult
                    const syntheticResponse = {
                        status: 200,
                        headers: {} as Record<string, string>,
                        body: result as unknown,
                    }
                    const ok = await isSuccessfulCall(syntheticResponse)
                    if (!ok) {
                        throw new UpupNetworkError(
                            'isSuccessfulCall returned false',
                            0,
                        )
                    }
                }

                return result
            } catch (err) {
                // Don't retry on abort
                if (attemptSignal.aborted || this.checkAborted()) {
                    throw err
                }

                // Don't retry a refusal (4xx other than 408/429, bucket CORS)
                if (isDefinitiveRefusal(err)) {
                    throw err
                }
                // isSuccessfulCall failure — don't retry by default
                if (err instanceof UpupNetworkError && err.status === 0) {
                    throw err
                }

                lastError = err instanceof Error ? err : new Error(String(err))

                if (attempt < maxAttempts - 1) {
                    // Exponential backoff: 100ms, 200ms, 400ms, ...
                    await new Promise(r =>
                        setTimeout(r, 100 * Math.pow(2, attempt)),
                    )
                }
            }
        }

        const finalError =
            lastError ?? new UpupNetworkError('Upload failed after retries')
        throw finalError
    }

    abort(): void {
        this.abortController.abort()
    }

    pause(): void {
        this.abortController.abort()
        this.abortController = new AbortController()
    }
}
