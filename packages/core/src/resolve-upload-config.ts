import { UpupConfigError } from './errors'
import type { CoreOptions } from './core'
import type { UploadManagerOptions } from './upload-manager'
import { TokenEndpointCredentials } from './strategies/token-endpoint'
import { ServerCredentials } from './strategies/server-credentials'
import { DirectUpload } from './strategies/direct-upload'
import { MultipartUpload } from './strategies/multipart-upload'
import { TusUpload } from './strategies/tus-upload'

export type ResolvedUploadConfig = Pick<
    UploadManagerOptions,
    | 'credentials'
    | 'uploadStrategy'
    | 'resolveUploadStrategy'
    | 'maxConcurrentUploads'
    | 'maxRetries'
    | 'fastAbortThreshold'
    | 'isSuccessfulCall'
>

/**
 * Pure selection of credentials + upload strategy from options. No state, no
 * side effects beyond constructing strategy instances. The state-touching
 * UploadManager callbacks are supplied separately by UpupCore.
 */
export function resolveUploadConfig(
    options: CoreOptions,
): ResolvedUploadConfig {
    const tusOptions =
        options.resumable?.protocol === 'tus' ? options.resumable : null
    const customStrategy = options.uploadStrategy ?? null
    const configuredTargetCount = [
        options.uploadEndpoint,
        options.serverUrl,
        tusOptions?.endpoint,
        customStrategy,
    ].filter(Boolean).length

    // A custom strategy owns the whole transfer, a multipart resumable config
    // would never run.
    if (
        configuredTargetCount > 1 ||
        (customStrategy && options.resumable?.protocol === 'multipart')
    ) {
        throw new UpupConfigError(
            'Configure exactly one upload target: uploadEndpoint, serverUrl, uploadStrategy, or resumable.protocol="tus" with endpoint.',
            'AMBIGUOUS_UPLOAD_TARGET',
        )
    }

    const credentials = options.serverUrl
        ? new ServerCredentials({
              serverUrl: options.serverUrl,
          })
        : options.uploadEndpoint
          ? new TokenEndpointCredentials({
                url: options.uploadEndpoint,
                ...(options.uploadEndpointHeaders !== undefined
                    ? { headers: options.uploadEndpointHeaders }
                    : {}),
            })
          : {
                getPresignedUrl: () => {
                    throw new UpupConfigError(
                        customStrategy
                            ? 'Custom upload strategies do not use presigned upload URLs.'
                            : 'Tus uploads do not use presigned upload URLs.',
                    )
                },
            }
    const directUpload = new DirectUpload()
    const tusUpload = tusOptions ? new TusUpload(tusOptions) : null
    const multipartUpload =
        options.resumable?.protocol === 'multipart'
            ? new MultipartUpload({
                  credentials,
                  chunkSizeBytes: options.resumable.chunkSizeBytes,
                  // Cross-reload resume is ON by default: an interrupted
                  // multipart upload keeps its server-side parts so the next
                  // attempt continues instead of restarting. Integrators who
                  // want the old auto-abort behavior set persist: false (and
                  // should set an S3 AbortIncompleteMultipartUpload lifecycle
                  // rule either way).
                  persist: options.resumable.persist ?? true,
                  sessionScope: options.serverUrl,
                  retryDelays: options.resumable.retryDelays,
                  partTimeoutMs: options.resumable.partTimeoutMs,
                  maxConcurrentParts: options.resumable.maxConcurrentParts,
              })
            : null
    const multipartThreshold =
        options.resumable?.protocol === 'multipart'
            ? (options.resumable.thresholdBytes ?? 5 * 1024 * 1024)
            : Number.POSITIVE_INFINITY

    return {
        credentials,
        uploadStrategy: directUpload,
        resolveUploadStrategy: file => {
            if (customStrategy) {
                return { uploadStrategy: customStrategy, presign: false }
            }
            if (tusUpload) {
                return { uploadStrategy: tusUpload, presign: false }
            }
            if (multipartUpload && file.size >= multipartThreshold) {
                return { uploadStrategy: multipartUpload, presign: false }
            }
            return { uploadStrategy: directUpload, presign: true }
        },
        maxConcurrentUploads: options.maxConcurrentUploads ?? 3,
        ...(options.maxRetries !== undefined
            ? { maxRetries: options.maxRetries }
            : {}),
        ...(options.fastAbortThreshold !== undefined
            ? { fastAbortThreshold: options.fastAbortThreshold }
            : {}),
        ...(options.isSuccessfulCall !== undefined
            ? { isSuccessfulCall: options.isSuccessfulCall }
            : {}),
    }
}
