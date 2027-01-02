import {
    UpupConfigError,
    UpupError,
    UpupErrorCode,
    type UpupValidationError,
} from './errors'
import { createTranslator } from './i18n/create-translator'
import { enUS } from './i18n/locales/en-US'
import { resolveLocaleBundle } from './i18n/resolve-locale'
import type { PipelineContext } from './contracts-pipeline'
import type { UploadFile } from './types/upload-file'
import { UploadStatus } from './types/upload-status'
import { EventEmitter } from './events'
import type { CoreEvents } from './types/core-events'
import { PluginManager, type UpupPlugin, type ExtensionMethods } from './plugin'
import { FileManager, type TransferredFileInfo } from './file-manager'
import { validateFileRestrictions } from './validate-file-restrictions'
import { PipelineEngine } from './pipeline/engine'
import { buildAutoPipeline } from './pipeline/build-auto-pipeline'
import { UploadManager } from './upload-manager'
import { resolveUploadConfig } from './resolve-upload-config'
import { abortPersistedMultipartSessions } from './strategies/multipart-upload'
import { isUploadActive } from './utils/status-helpers'
import { CrashRecoveryManager, IndexedDBStorage } from './crash-recovery'
import {
    CrashRecoveryWriteQueue,
    warnCrashRecoveryFailure,
} from './core-crash-recovery-queue'
import {
    isStaleMultipartRestore,
    normalizeRestoredFiles,
    restoredProgressPayloads,
} from './core-restore'
import {
    serializeCrashRecovery,
    reviveCrashRecoverySnapshot,
} from './crash-recovery-serializer'

import type {
    CoreOptions,
    ValidationResult,
    UploadOptions,
} from './options/types'
export type {
    GoogleDriveConfig,
    OneDriveConfig,
    DropboxConfig,
    BoxConfig,
    CloudDrivesConfig,
    UpupCorsConfig,
    CrashRecoveryOptions,
    CoreOptions,
    ValidationResult,
    UploadOptions,
} from './options/types'

/** Per-call observers for `UpupCore.addFiles` and `UpupCore.setFiles`. */
export interface AddFilesHooks {
    /** Called once for each refused file, in the order they were found. A
     *  throw never rejects the add (files may already be committed) and never
     *  starves the remaining refusals: it is reported through `reportError`
     *  (reaching `window.onerror` / error reporters) in a browser or worker
     *  scope, else `console.error`, in every environment. */
    onRefused?: ((error: UpupValidationError) => void) | undefined
}

/** `reportError` exists in browsers and workers, where it reaches
 *  `window.onerror` / error reporters. Deno and Bun also expose it but may
 *  treat the resulting unhandled error event as fatal, so it is only trusted
 *  in a browser or worker scope. */
function canReportError(): boolean {
    const scope = globalThis as {
        window?: unknown
        WorkerGlobalScope?: unknown
        reportError?: unknown
    }
    return (
        typeof scope.reportError === 'function' &&
        (typeof scope.window !== 'undefined' ||
            typeof scope.WorkerGlobalScope !== 'undefined')
    )
}

/** A throwing host hook must not fail the add that already succeeded, but its
 *  bug must not vanish in production either. In a browser or worker scope it
 *  goes through `reportError` (no unwinding of the add); elsewhere (Node, SSR,
 *  Deno, Bun), or if `reportError` itself throws, it falls back to
 *  `console.error` — never an uncaught rethrow, which would be an
 *  uncaughtException there. Neither path may throw out of this function. */
function surfaceRefusalHookFailure(err: unknown): void {
    if (canReportError()) {
        try {
            globalThis.reportError(err)
            return
        } catch {
            // upup-catch: reportError is the reporter of last resort; fall
            // through to console.error so the add and the remaining refusals
            // are never affected.
        }
    }
    console.error('[upup] a refusal hook threw', err)
}

/** The options that shape the auto-pipeline. */
const PIPELINE_FLAGS = [
    'heicConversion',
    'stripExifData',
    'imageCompression',
    'thumbnailGenerator',
    'checksumVerification',
] as const

export class UpupCore {
    private emitter = new EventEmitter<CoreEvents>()
    private pluginManager = new PluginManager()
    private fileManager: FileManager
    private pipelineEngine: PipelineEngine | null = null
    /** Files whose content changed while the pipeline worked on them. */
    private replacedMeanwhile = new Set<string>()
    /** `options.pipeline` as it was at construction: a later one has no effect. */
    private customPipeline: CoreOptions['pipeline']
    private uploadManager: UploadManager | null = null
    private _status: UploadStatus = UploadStatus.IDLE
    private _error: Error | null = null
    private crashRecovery: CrashRecoveryManager | null = null
    // Only set when WE created the IndexedDBStorage (not user-supplied
    // storage, whose lifecycle belongs to the caller) so destroy() can
    // release its cached IndexedDB connection.
    private crashRecoveryStorage: IndexedDBStorage | null = null
    private crashRecoveryUnsubscribe: (() => void) | null = null
    private crashRecoveryWrites = new CrashRecoveryWriteQueue()
    private fileOverrides = new Map<string, Partial<UploadOptions>>()
    private pauseRequested = false
    private cancelRequested = false
    private destroyed = false
    /** True only while the CURRENT pause was made by the offline handler —
     *  the one case `online` may resume. A pause the user chose stays theirs. */
    private offlinePausedRun = false
    private detachNetworkListeners: (() => void) | null = null
    private activeRun: Promise<UploadFile[]> | null = null
    private workerProvider:
        import('./worker/create-worker-provider').WorkerProvider | null = null
    options: CoreOptions

    constructor(options: CoreOptions) {
        this.options = { ...options }

        this.fileManager = new FileManager(this.fileManagerOptions())

        this.customPipeline = options.pipeline
        if (options.pipeline) {
            this.pipelineEngine = new PipelineEngine(options.pipeline)
        }
        // Auto-pipeline from boolean options is built lazily in upload() via buildAutoPipeline()

        if (options.plugins) {
            for (const plugin of options.plugins) {
                this.use(plugin)
            }
        }

        this.configureCrashRecovery(options.crashRecovery)
        this.installNetworkAwareness()
    }

    /** Connectivity reactions (`networkAware`, default on): `offline` pauses
     *  an active run — with `persist` on, that keeps the multipart session
     *  alive instead of burning whole-run retries against a dead network —
     *  and `online` resumes it, but ONLY when this handler made the pause.
     *  SSR/node-safe: without a window this installs nothing. */
    private installNetworkAwareness(): void {
        if (this.options.networkAware === false) return
        if (
            typeof window === 'undefined' ||
            typeof window.addEventListener !== 'function'
        ) {
            return
        }
        const onOffline = () => {
            if (this.destroyed || !isUploadActive(this._status)) return
            this.pause()
            this.offlinePausedRun = true
        }
        const onOnline = () => {
            if (!this.offlinePausedRun) return
            // Deferred a tick (F-148 pattern): the offline pause aborts the
            // active run, which settles on a microtask — a synchronous resume
            // would hit the activeRun re-entrancy guard, no-op, and leave the
            // upload stuck PAUSED. The flag doubles as the cancellation token:
            // a user pause() (or a fresh offline pause re-marking) in the gap
            // clears/re-owns it before the timer fires.
            setTimeout(() => {
                if (!this.offlinePausedRun || this.destroyed) return
                // navigator.onLine is typed boolean but absent in some
                // runtimes — only an explicit false means "still offline".
                const onLine =
                    typeof navigator === 'undefined'
                        ? undefined
                        : (navigator as { onLine?: boolean }).onLine
                if (onLine === false) {
                    return // went offline again before the timer fired
                }
                // The interrupted run can still wait for its presign answer,
                // which no abort reaches. resume() would do nothing now, so
                // try again when that run has ended.
                if (this.activeRun) {
                    void this.activeRun.catch(() => undefined).finally(onOnline)
                    return
                }
                this.offlinePausedRun = false
                if (this._status !== UploadStatus.PAUSED) return
                this.resume()
            }, 0)
        }
        window.addEventListener('offline', onOffline)
        window.addEventListener('online', onOnline)
        this.detachNetworkListeners = () => {
            window.removeEventListener('offline', onOffline)
            window.removeEventListener('online', onOnline)
        }
    }

    /** The one projection of CoreOptions the FileManager consumes — construction
     *  and updateOptions() must stay in lockstep, so both call this. */
    private fileManagerOptions(): import('./file-manager').FileManagerOptions {
        return {
            allowedFileTypes: this.options.allowedFileTypes,
            limit: this.options.limit,
            maxFileSize: this.options.maxFileSize,
            minFileSize: this.options.minFileSize,
            maxTotalFileSize: this.options.maxTotalFileSize,
            contentDeduplication: this.options.contentDeduplication,
            onBeforeFileAdded: this.options.onBeforeFileAdded,
        }
    }

    get files(): ReadonlyMap<string, UploadFile> {
        return this.fileManager.getFiles()
    }

    get status(): UploadStatus {
        return this._status
    }

    get error(): Error | null {
        return this._error
    }

    get progress(): {
        totalFiles: number
        completedFiles: number
        percentage: number
    } {
        const files = [...this.files.values()]
        const total = files.length
        const completed = files.filter(f => f.key != null).length
        return {
            totalFiles: total,
            completedFiles: completed,
            percentage: total > 0 ? Math.round((completed / total) * 100) : 0,
        }
    }

    private warnCrashRecoveryFailure(op: 'save' | 'clear') {
        return warnCrashRecoveryFailure(op)
    }

    private configureCrashRecovery(
        crashRecovery: CoreOptions['crashRecovery'],
    ): void {
        if (!crashRecovery || this.crashRecovery) return

        const crashOptions =
            typeof crashRecovery === 'object' ? crashRecovery : {}
        let storage = crashOptions.storage
        if (!storage) {
            this.crashRecoveryStorage = new IndexedDBStorage()
            storage = this.crashRecoveryStorage
        }
        this.crashRecovery = new CrashRecoveryManager(storage)
        this.crashRecoveryUnsubscribe = this.on('state-change', () => {
            if (this.destroyed || this.files.size === 0) return
            this.queueCrashRecoverySync()
        })
    }

    /** Queue a snapshot write that reads files/status at WRITE time, not at
     *  event time — so the write that runs last always reflects the state that
     *  came last, and a completion observed while a save is queued turns that
     *  queued write into the clear instead of racing it. */
    private queueCrashRecoverySync(): void {
        this.crashRecoveryWrites.queueSync(async () => {
            const manager = this.crashRecovery
            if (!manager || this.destroyed || this.files.size === 0) return
            if (this._status === UploadStatus.SUCCESSFUL) {
                await manager
                    .clear()
                    .catch(this.warnCrashRecoveryFailure('clear'))
                return
            }
            await manager
                .save(serializeCrashRecovery(this.files, this._status))
                .catch(this.warnCrashRecoveryFailure('save'))
        })
    }

    /** Queue an unconditional clear behind any in-flight snapshot write. The
     *  default manager is captured at call time so a clear requested before
     *  disable/destroy still applies after the field is nulled. */
    private queueCrashRecoveryClear(
        manager: CrashRecoveryManager | null = this.crashRecovery,
    ): Promise<void> {
        if (!manager) return Promise.resolve()
        return this.enqueueCrashRecoveryOp(() => manager.clear())
    }

    private enqueueCrashRecoveryOp(op: () => Promise<void>): Promise<void> {
        return this.crashRecoveryWrites.enqueue(op)
    }

    private disableCrashRecovery(): void {
        const manager = this.crashRecovery
        this.crashRecoveryUnsubscribe?.()
        this.crashRecoveryUnsubscribe = null
        this.crashRecovery = null
        this.queueCrashRecoveryClear(manager).catch(
            this.warnCrashRecoveryFailure('clear'),
        )
    }

    use(plugin: UpupPlugin): this {
        this.pluginManager.register(plugin)
        // init(emitter) is the one plugin lifecycle hook (F-607). Drive plugins
        // (Google Drive, Dropbox, OneDrive, Box) emit their events through this
        // emitter, so wiring core's bus here is what makes events like
        // 'google-drive:files-loaded' reach core.on() subscribers. Cast: core's bus
        // is EventEmitter<CoreEvents>; the plugin contract accepts the untyped bus.
        plugin.init?.(this.emitter as unknown as EventEmitter)
        this.emitter.emit('plugin-registered', { name: plugin.name })
        return this
    }

    registerExtension(name: string, methods: ExtensionMethods): void {
        this.pluginManager.registerExtension(name, methods)
    }

    getPlugin(name: string): UpupPlugin | undefined {
        return this.pluginManager.getPlugin(name)
    }

    getExtension(name: string): ExtensionMethods | undefined {
        return this.pluginManager.getExtension(name)
    }

    get ext(): Record<string, ExtensionMethods> {
        return this.pluginManager.getExtensions()
    }

    // Check a transferred file's restrictions; a violation is emitted and returned.
    checkTransferredFile(
        info: Parameters<FileManager['checkCompleted']>[0],
    ): UpupValidationError | null {
        const error = this.fileManager.checkCompleted(info)
        if (!error) return null
        if (error.code === (UpupErrorCode.DUPLICATE as string))
            this.emitter.emit('file-rejected', { count: 1 })
        else this.emitter.emit('restriction-failed', { error })
        return error
    }

    /** Public by design: register an already-stored file (drive transfer) as a completed row. */
    addTransferredFile(info: TransferredFileInfo): UploadFile | undefined {
        if (this.destroyed)
            throw new UpupError(
                'UpupCore: addTransferredFile() after destroy()',
                UpupErrorCode.BAD_REQUEST,
            )
        if (this.checkTransferredFile(info)) return undefined
        const file = this.fileManager.addCompleted(info)
        this.emitter.emit('files-added', [file])
        this.emitter.emit('upload-success', {
            file,
            result: {
                key: info.key,
                ...(info.url !== undefined ? { downloadUrl: info.url } : {}),
            },
        })
        const allComplete = [...this.files.values()].every(f => f.key != null)
        if (allComplete) {
            this._status = UploadStatus.SUCCESSFUL
            this._error = null
        }
        this.emitter.emit('state-change', {
            files: this.files,
            ...(allComplete && { status: this._status }),
        })
        return file
    }

    /**
     * Add files to the selection. Every file is judged on its own: the
     * acceptable ones join, and each refused one is reported through its own
     * `restriction-failed` event (an `UpupValidationError` carrying the file
     * and the reason). A batch with at least one acceptable file resolves; a
     * batch where EVERY file was refused rejects with the first refusal, after
     * its event, so a direct `await core.addFiles(...)` caller can narrow on it.
     * `hooks.onRefused` sees the same refusals scoped to THIS call.
     */
    async addFiles(
        files: File[],
        overrides?: Partial<UploadOptions>,
        hooks?: AddFilesHooks,
    ): Promise<void> {
        if (this.destroyed)
            throw new UpupError(
                'UpupCore: addFiles() after destroy()',
                UpupErrorCode.BAD_REQUEST,
            )
        const { accepted: added, refused } =
            await this.fileManager.admitFiles(files)
        if (added.length > 0) {
            if (overrides) {
                for (const file of added) {
                    this.fileOverrides.set(file.id, overrides)
                }
            }
            this.emitter.emit('files-added', added)
            // Continue-after-upload (F-810): once a run reached a terminal
            // status, adding fresh still-pending files must return the run
            // to IDLE so the upload CTA reappears. The already-completed
            // files keep their SUCCESSFUL status/key — the next upload()
            // only re-sends the pending ones (see runUpload).
            const wasTerminal =
                this._status === UploadStatus.SUCCESSFUL ||
                this._status === UploadStatus.FAILED
            if (wasTerminal && added.some(f => f.key == null)) {
                this._status = UploadStatus.IDLE
                this._error = null
                this.emitter.emit('state-change', {
                    files: this.files,
                    status: this._status,
                })
            } else {
                this.emitter.emit('state-change', { files: this.files })
            }
        }
        this.reportRefusals(refused, hooks)
        // Silently dropped (onBeforeFileAdded -> false, content duplicate):
        // not refusals, so they keep the aggregate count only.
        const droppedCount = files.length - added.length - refused.length
        if (droppedCount > 0) {
            this.emitter.emit('file-rejected', { count: droppedCount })
        }
        const [first] = refused
        if (first && added.length === 0) throw first
    }

    /** One `restriction-failed` per refused file — refusals only, never an
     *  ordinary error — plus the caller's per-call hook. */
    private reportRefusals(
        refused: UpupValidationError[],
        hooks?: AddFilesHooks,
    ): void {
        for (const error of refused) {
            this.emitter.emit('restriction-failed', { error })
            try {
                hooks?.onRefused?.(error)
            } catch (hookError) {
                // upup-catch: the hook is host code and runs AFTER the accepted
                // files were committed — a throw must neither reject the add
                // nor starve the remaining refusals of their report.
                surfaceRefusalHookFailure(hookError)
            }
        }
    }

    /**
     * Discard the persisted multipart sessions of files the user just threw
     * away (cancel / removeFile / removeAll), aborting them server-side on the
     * way out. With `resumable.persist` on, a failed or cancelled upload
     * deliberately keeps its server-side parts alive for a later resume — so
     * an explicit discard is the ONE place that has to say "no, really, drop
     * it", or the user pays storage for parts nothing will ever finish.
     *
     * Fire-and-forget and fully swallowed: cancelling must never throw or wait.
     */
    private discardPersistedMultipartSessions(files: UploadFile[]): void {
        const resumable = this.options.resumable
        if (resumable?.protocol !== 'multipart') return
        if (resumable.persist === false) return
        const pending = files.filter(file => file.key == null)
        if (pending.length === 0) return
        try {
            const { credentials } = resolveUploadConfig(this.options)
            abortPersistedMultipartSessions(pending, credentials)
        } catch {
            // upup-catch: session cleanup is advisory — a misconfigured upload
            // target must not turn cancel/remove into a throwing call.
        }
    }

    /** The snapshot write paths skip an empty file set (nothing to save), so
     *  a path that EMPTIES the set must clear the snapshot itself — otherwise
     *  the discarded files come back on the next reload. removeAll() clears
     *  unconditionally; per-file removal and setFiles([]) land here. */
    private clearCrashRecoveryIfEmpty(): void {
        if (this.files.size > 0) return
        const manager = this.crashRecovery
        if (!manager) return
        // Re-check when the clear RUNS, not just when it is queued: later state
        // changes coalesce into a snapshot sync queued ahead of this clear, so
        // files added in between must not be wiped by a stale "empty" decision.
        this.enqueueCrashRecoveryOp(async () => {
            if (this.files.size > 0) return
            await manager.clear()
        }).catch(this.warnCrashRecoveryFailure('clear'))
    }

    removeFile(id: string): void {
        const file = this.fileManager.removeFile(id)
        if (file) {
            this.discardPersistedMultipartSessions([file])
            this.fileOverrides.delete(id)
            this.clearCrashRecoveryIfEmpty()
            this.emitter.emit('file-removed', file)
            this.emitter.emit('state-change', { files: this.files })
        }
    }

    removeAll(): void {
        this.discardPersistedMultipartSessions([...this.files.values()])
        this.fileManager.removeAll()
        this.fileOverrides.clear()
        this.queueCrashRecoveryClear().catch(
            this.warnCrashRecoveryFailure('clear'),
        )
        this.emitter.emit('state-change', { files: this.files })
        this.emitter.emit('files-cleared', {})
    }

    /**
     * Replace the selection. Refusals are judged and reported exactly like
     * `addFiles` (including `hooks.onRefused`); when EVERY file is refused the
     * current selection is kept and the first refusal rejects.
     */
    async setFiles(files: File[], hooks?: AddFilesHooks): Promise<void> {
        if (this.destroyed)
            throw new UpupError(
                'UpupCore: setFiles() after destroy()',
                UpupErrorCode.BAD_REQUEST,
            )
        const { accepted, refused } = await this.fileManager.admitFileSet(files)
        this.reportRefusals(refused, hooks)
        const [first] = refused
        if (first && accepted.length === 0) throw first
        this.clearCrashRecoveryIfEmpty()
        this.emitter.emit('state-change', { files: this.files })
        this.emitter.emit('files-set', { count: this.files.size })
    }

    /** Update options after construction (e.g. when React props change). */
    updateOptions(partial: Partial<CoreOptions>): void {
        const hadCrashRecovery = this.crashRecovery != null
        // Compare values, not presence: framework packages pass the whole
        // options object on every re-render, so a flag being present in the
        // partial says nothing about whether it changed.
        const pipelineFlagChanged = PIPELINE_FLAGS.some(
            k => k in partial && partial[k] !== this.options[k],
        )
        Object.assign(this.options, partial)

        this.fileManager.updateOptions(this.fileManagerOptions())

        // Invalidate the cached auto-pipeline when a flag that shapes it changes, so the next
        // upload() rebuilds from the new flags — unless an explicit pipeline was supplied
        // (that is construction-only). (F-151)
        if (pipelineFlagChanged && !this.customPipeline) {
            this.pipelineEngine = null
        }

        if ('crashRecovery' in partial) {
            if (partial.crashRecovery) {
                this.configureCrashRecovery(partial.crashRecovery)
            } else if (hadCrashRecovery) {
                this.disableCrashRecovery()
            }
        }

        this.emitter.emit('options-updated', { partial })
    }

    reorderFiles(fileIds: string[]): void {
        this.fileManager.reorderFiles(fileIds)
        this.emitter.emit('state-change', { files: this.files })
        this.emitter.emit('files-reordered', { fileIds })
    }

    private async maybeCreateWorkerProvider(
        stepCount: number,
    ): Promise<
        import('./worker/create-worker-provider').WorkerProvider | null
    > {
        const { isWorkerEligible } = await import('./worker/eligibility')
        if (
            !isWorkerEligible(
                this.options,
                typeof Worker !== 'undefined',
                stepCount,
            )
        )
            return null
        try {
            const [{ createWorkerProvider }, { BrowserRuntime }] =
                await Promise.all([
                    import('./worker/create-worker-provider'),
                    import('./runtime/browser'),
                ])
            return createWorkerProvider(
                BrowserRuntime,
                this.options.workerTimeoutMs !== undefined
                    ? { timeoutMs: this.options.workerTimeoutMs }
                    : {},
            )
        } catch (err) {
            // upup-catch: worker offload is optional — any failure to spin up the
            // worker falls back to the main-thread pipeline, so this is degradation,
            // not an upload error. Surface dev-only for diagnostics.
            if (
                typeof process !== 'undefined' &&
                process.env.NODE_ENV !== 'production'
            ) {
                console.warn(
                    '[upup] worker offload unavailable, falling back to main thread',
                    err,
                )
            }
            return null
        }
    }

    private hasUploadTarget(): boolean {
        return Boolean(
            this.options.uploadEndpoint ||
            this.options.serverUrl ||
            this.options.uploadStrategy ||
            this.options.resumable?.protocol === 'tus',
        )
    }

    private createUploadManager(): UploadManager {
        const config = resolveUploadConfig(this.options)
        return new UploadManager({
            ...config,
            onFileStart: file => {
                const uploading = this.fileManager.updateFile(file.id, {
                    status: UploadStatus.UPLOADING,
                })
                if (!uploading) return
                this.emitter.emit('file-upload-start', { file: uploading })
                this.emitter.emit('state-change', { files: this.files })
            },
            onProgress: (fileId, loaded, total) => {
                this.emitter.emit('upload-progress', { fileId, loaded, total })
                this.emitter.emit('state-change', { progress: this.progress })
            },
            onFileComplete: (file, result) => {
                // A pause is no reason to ignore the result: a transfer that
                // could not be stopped any more (a custom strategy that does
                // not watch `signal`) has stored the file. Without its key the
                // file would be sent a second time on resume.
                if (this.cancelRequested || this.destroyed) return
                const updated = this.fileManager.updateFile(file.id, {
                    key: result.key,
                    status: UploadStatus.SUCCESSFUL,
                })
                if (!updated) return
                this.emitter.emit('upload-success', { file: updated, result })
                this.emitter.emit('state-change', { files: this.files })
            },
            onFileError: (file, error) => {
                if (
                    this.pauseRequested ||
                    this.cancelRequested ||
                    this.destroyed
                )
                    return
                const failed = this.fileManager.updateFile(file.id, {
                    status: UploadStatus.FAILED,
                })
                if (!failed) return
                this.emitter.emit('upload-error', { file: failed, error })
                this.emitter.emit('state-change', { files: this.files })
            },
        })
    }

    private markFilesReady(files: UploadFile[]): UploadFile[] {
        return files
            .map(file => {
                const overrides = this.fileOverrides.get(file.id)
                return this.fileManager.updateFile(file.id, {
                    status: UploadStatus.READY,
                    metadata: {
                        ...file.metadata,
                        ...this.options.metadata,
                        ...overrides?.metadata,
                    },
                })
            })
            .filter((file): file is UploadFile => file !== undefined)
    }

    private updatePendingFileStatuses(status: UploadStatus): void {
        for (const file of [...this.files.values()]) {
            if (
                file.key == null &&
                (file.status === UploadStatus.READY ||
                    file.status === UploadStatus.UPLOADING ||
                    file.status === UploadStatus.PROCESSING ||
                    file.status === UploadStatus.PAUSED)
            ) {
                this.fileManager.updateFile(file.id, { status })
            }
        }
    }

    private markUnsuccessfulFilesFailed(): void {
        for (const file of [...this.files.values()]) {
            if (file.key == null && file.status !== UploadStatus.SUCCESSFUL) {
                this.fileManager.updateFile(file.id, {
                    status: UploadStatus.FAILED,
                })
            }
        }
    }

    private async uploadFiles(files: UploadFile[]): Promise<UploadFile[]> {
        const targetFiles = this.markFilesReady(files)
        this.emitter.emit('state-change', { files: this.files })

        if (!this.hasUploadTarget()) {
            throw new UpupConfigError(
                'No upload target configured. Use selected files directly for local-only flows, or configure uploadEndpoint, serverUrl, uploadStrategy, or an external Tus endpoint before calling upload().',
            )
        }

        this.uploadManager = this.createUploadManager()
        await this.uploadManager.uploadAll(targetFiles)
        this.uploadManager = null
        return [...this.files.values()]
    }

    validateFiles(files: File[]): Promise<ValidationResult[]> {
        return Promise.resolve(
            files.map(file => {
                const errors = validateFileRestrictions(file, this.options)
                return { file, valid: errors.length === 0, errors }
            }),
        )
    }

    async upload(): Promise<UploadFile[]> {
        if (this.destroyed)
            throw new UpupError(
                'UpupCore: upload() after destroy()',
                UpupErrorCode.BAD_REQUEST,
            )
        if (this.activeRun) return this.activeRun
        this.activeRun = this.runUpload()
        try {
            return await this.activeRun
        } finally {
            this.activeRun = null
        }
    }

    private resetRunFlags(): void {
        this.pauseRequested = false
        this.cancelRequested = false
    }

    /** Names the steps a file has to go through; empty when there are none. A
     *  file with the same name in `processedWith` has been through them. */
    private pipelineName(): string {
        const { customPipeline } = this
        if (customPipeline)
            return `custom:${customPipeline.map(s => s.name).join()}`
        const flags = PIPELINE_FLAGS.map(flag => this.options[flag] || false)
        return flags.some(Boolean) ? JSON.stringify(flags) : ''
    }

    private unprocessed(
        files: UploadFile[],
        name = this.pipelineName(),
    ): UploadFile[] {
        if (name === '') return []
        return files.filter(
            file => file.key == null && file.processedWith !== name,
        )
    }

    private pendingFiles(): UploadFile[] {
        return [...this.files.values()].filter(file => file.key == null)
    }

    /** Run the pipeline over every file that still needs uploading and has not
     *  been through it, or only over `fileId`. */
    private async processFiles(fileId?: string): Promise<void> {
        // Build auto-pipeline lazily from boolean options if no explicit pipeline.
        // updateOptions() can change a flag during any await below. This run then
        // keeps the engine it started with, and the name of that engine's steps:
        // the files are done again with the new ones (see mustProcess).
        const name = this.pipelineName()
        let engine = this.pipelineEngine
        if (!engine) {
            const autoSteps = await buildAutoPipeline({ ...this.options })
            if (name === '' && autoSteps.length === 0) return
            engine = new PipelineEngine(autoSteps)
            if (name === this.pipelineName()) this.pipelineEngine = engine
        }

        const translator = createTranslator({
            bundle: resolveLocaleBundle(this.options.locale) ?? enUS,
            fallback: enUS,
        })
        const provider = await this.maybeCreateWorkerProvider(engine.stepCount)
        this.workerProvider = provider
        try {
            const context: PipelineContext = {
                files: this.files,
                options: this.options as Record<string, unknown>,
                emit: (event, data) => {
                    this.emitter.emit(event, data)
                },
                t: (key: string, vars?: Record<string, unknown>) =>
                    translator(key as Parameters<typeof translator>[0], vars),
                worker: provider
                    ? {
                          execute: <T>(task: {
                              type: string
                              data: ArrayBuffer
                              params?: Record<string, unknown>
                          }) => provider.execute<T>(task),
                      }
                    : undefined,
            }
            const pending = this.unprocessed(this.pendingFiles(), name).filter(
                file => fileId === undefined || file.id === fileId,
            )
            await this.processBatch(engine, name, pending, context)
        } finally {
            provider?.terminate()
            this.workerProvider = null
        }
    }

    private async processBatch(
        engine: PipelineEngine,
        name: string,
        files: UploadFile[],
        context: PipelineContext,
    ): Promise<void> {
        this.replacedMeanwhile.clear()
        const processed = await engine.processAll(files, context)
        processed.forEach((result, index) => {
            const source = files[index]
            // Removed or replaced in the meantime: the old result must not come
            // back.
            if (
                !source ||
                !this.files.has(source.id) ||
                this.replacedMeanwhile.has(source.id)
            )
                return
            // A custom step may return a bare File, or one with its own id. It
            // stays the same entry of the list.
            if (result.id !== source.id) {
                const { id, relativePath } = source
                const own = Object.assign({ relativePath }, source, result)
                Object.assign(result, own, { id })
            }
            result.processedWith = name
            this.fileManager.applyProcessed([result])
        })
    }

    /** Whether a file that is about to be sent has not been through the steps.
     *  Asked again after every pass, because one can be added or replaced while
     *  the others are processed, and with no await between the last answer and
     *  the start of the transfers. */
    private mustProcess(fileId?: string): boolean {
        return (
            !this.runWasInterrupted() &&
            this.unprocessed(this.pendingFiles()).some(
                file => fileId === undefined || file.id === fileId,
            )
        )
    }

    /** Send files in a resumed or retried run. Files that never went through the
     *  pipeline go through it first: added while the upload was paused, or left
     *  over when a step failed. */
    private processThenUpload(
        files: UploadFile[],
        fileId?: string,
    ): Promise<UploadFile[]> {
        return this.unprocessed(files).length === 0
            ? this.uploadFiles(files)
            : this.processAndUpload(files, fileId)
    }

    private async processAndUpload(
        files: UploadFile[],
        fileId?: string,
    ): Promise<UploadFile[]> {
        this._status = UploadStatus.PROCESSING
        this.emitter.emit('state-change', { status: this._status })
        while (this.mustProcess(fileId)) await this.processFiles(fileId)
        if (this.runWasInterrupted()) return [...this.files.values()]
        this._status = UploadStatus.UPLOADING
        this.emitter.emit('state-change', { status: this._status })
        // Files that were added in the meantime go along, as in upload().
        const targets = new Set(files.map(file => file.id))
        return this.uploadFiles(
            [...this.files.values()].filter(
                file =>
                    targets.has(file.id) ||
                    (fileId === undefined && file.key == null),
            ),
        )
    }

    private async runUpload(): Promise<UploadFile[]> {
        this.resetRunFlags()
        this._status = UploadStatus.PROCESSING
        this.emitter.emit('upload-start', {})
        this.emitter.emit('state-change', { status: this._status })

        try {
            do await this.processFiles()
            while (this.mustProcess())

            // A pause or cancel can land DURING the PROCESSING phase — the
            // offline handler firing, or the user acting, before uploadManager
            // exists to abort. There is no transfer to stop yet, so it only
            // records intent (pauseRequested / cancelRequested); without this
            // guard runUpload marches straight on and starts the transfer
            // anyway — over the very network the offline pause meant to avoid,
            // burning the retry budget and stranding the run in a state
            // online/resume can no longer recognize as PAUSED. Honor the
            // requested pause/cancel here, before any transfer begins; the
            // existing resume()/online path continues the held run later.
            if (this.destroyed || this.cancelRequested) {
                this._status = UploadStatus.IDLE
                this._error = null
                this.emitter.emit('state-change', { status: this._status })
                return [...this.files.values()]
            }
            if (this.pauseRequested) {
                this._status = UploadStatus.PAUSED
                this.emitter.emit('state-change', { status: this._status })
                return [...this.files.values()]
            }

            this._status = UploadStatus.UPLOADING
            this.emitter.emit('state-change', { status: this._status })

            // Only upload the still-pending files (those without a `key`). An
            // already-successful file keeps its key and is left untouched, so a
            // second upload() after "add more" sends only the new files (F-810).
            await this.uploadFiles(
                [...this.files.values()].filter(f => f.key == null),
            )

            this.settleRun()
            return [...this.files.values()]
        } catch (error) {
            const err =
                error instanceof Error ? error : new Error(String(error))
            this.uploadManager = null
            if (this.runWasInterrupted()) {
                this.settleRun()
                return [...this.files.values()]
            }
            this.terminalRunFailure(err)
            throw err
        }
    }

    /** Whether the person (or the offline handler) stopped the current run. */
    private runWasInterrupted(): boolean {
        return this.pauseRequested || this.cancelRequested || this.destroyed
    }

    /**
     * The single ending of a run that did not fail, shared by all three run
     * flavors (runUpload / runRetry / resume). Only a run whose files are all
     * stored may report success. A run can also get here with files left over:
     * cancelled or paused while a transfer was no longer stoppable, or with a
     * file that was added after the transfers had started.
     */
    private settleRun(): void {
        const files = [...this.files.values()]
        const cancelled = this.cancelRequested || this.destroyed
        // An emptied list is no success when the person paused and then removed
        // every file.
        const allStored =
            (files.length > 0 || !this.pauseRequested) &&
            files.every(
                file =>
                    file.key != null || file.status === UploadStatus.SUCCESSFUL,
            )
        this._error = null
        if (cancelled) {
            // cancel() and destroy() have set the status already. A snapshot can
            // have been restored since then; its status stays.
            if (isUploadActive(this._status)) this._status = UploadStatus.IDLE
        } else if (allStored) {
            this._status = UploadStatus.SUCCESSFUL
            // Consumers learn that a run is over, and read the keys, from this
            // event.
            this.emitter.emit('upload-all-complete', files)
            this.queueCrashRecoveryClear().catch(
                this.warnCrashRecoveryFailure('clear'),
            )
        } else {
            this._status = this.pauseRequested
                ? UploadStatus.PAUSED
                : UploadStatus.IDLE
        }
        this.emitter.emit('state-change', { status: this._status })
    }

    /**
     * The single terminal-failure path shared by all three run flavors
     * (runUpload / runRetry / resume). They previously diverged (F-729): only
     * runUpload marked leftover files FAILED, and resume never invoked
     * options.onError — a retry/resume failure looked different to consumers
     * than the identical first-run failure for no reason.
     */
    private terminalRunFailure(err: Error): void {
        this.uploadManager = null
        this._status = UploadStatus.FAILED
        this._error = err
        this.markUnsuccessfulFilesFailed()
        this.options.onError?.(err)
        this.emitter.emit('upload-error', { error: err })
        this.emitter.emit('state-change', {
            status: this._status,
            error: err,
            files: this.files,
        })
    }

    replaceFile(id: string, file: File | UploadFile): void {
        const next = this.fileManager.replaceFile(id, file)
        // New content, for example from the image editor, is not processed yet.
        delete next.processedWith
        this.replacedMeanwhile.add(id)
        this.emitter.emit('file-replaced', { file: next })
        this.emitter.emit('state-change', { files: this.files })
    }

    /**
     * Pause in-flight uploads by aborting the current abort controller.
     * Note: This cancels active HTTP requests. Resume will re-upload
     * files that were in progress — true pause/resume of partial uploads
     * requires multipart upload support.
     */
    pause(): void {
        // Any pause supersedes an offline-initiated one: the offline handler
        // re-marks its own pauses right after this call, so a surviving flag
        // here would let `online` overrule a pause the user chose.
        this.offlinePausedRun = false
        // Mark the pause request unconditionally, not only when a transfer is
        // in flight. A pause during the PROCESSING phase has no uploadManager
        // to abort yet, but the intent is identical and runUpload's guard reads
        // this flag to hold the run before it ever starts the transfer. A
        // request set while no run is active is harmless: resetRunFlags clears
        // it at the head of the next run and resume() clears it too.
        this.pauseRequested = true
        if (this.uploadManager) {
            this.uploadManager.abort()
            this.uploadManager = null
        }
        this.updatePendingFileStatuses(UploadStatus.PAUSED)
        this._status = UploadStatus.PAUSED
        this.emitter.emit('upload-pause', {})
        this.emitter.emit('state-change', { status: this._status })
    }

    /**
     * Resume uploads after a pause. Re-uploads files that did not
     * complete successfully (those without a `key` set).
     */
    resume(): void {
        if (this.destroyed)
            throw new UpupError(
                'UpupCore: resume() after destroy()',
                UpupErrorCode.BAD_REQUEST,
            )
        if (this.activeRun) return
        this.resetRunFlags()
        this.offlinePausedRun = false
        this._status = UploadStatus.UPLOADING
        this.emitter.emit('upload-resume', {})
        this.emitter.emit('state-change', { status: this._status })

        const incomplete = [...this.files.values()].filter(f => f.key == null)
        if (incomplete.length > 0 && this.hasUploadTarget()) {
            const run = this.processThenUpload(incomplete)
            this.activeRun = run
            run.then(() => {
                this.settleRun()
            })
                .catch((err: unknown) => {
                    if (this.runWasInterrupted()) {
                        this.settleRun()
                        return
                    }
                    this.terminalRunFailure(
                        err instanceof Error ? err : new Error(String(err)),
                    )
                })
                .finally(() => {
                    this.activeRun = null
                })
            return
        }

        // An empty incomplete list means every present file is already keyed —
        // reachable when an autoResume (or a manual Resume) fires against a
        // crash snapshot saved in the window after the last file's key landed
        // but before runUpload set SUCCESSFUL. No run starts and no .finally
        // runs, so without this the status is stranded at UPLOADING forever — a
        // permanent spinner. Settle to the terminal status the finished run
        // would have reached. Scoped to `incomplete.length === 0`: a non-empty
        // list with no upload target is a different case that keeps its
        // just-set status, and an empty core has nothing to settle.
        if (incomplete.length === 0 && this.files.size > 0) this.settleRun()
    }

    cancel(): void {
        // An explicit cancel ends the run for good — it can never be the pause
        // `online` is allowed to auto-resume. Every other lifecycle method that
        // leaves the offline-pause state (pause/resume/the online timer) clears
        // this flag; cancel must too, or a cancel taken while offline leaves the
        // flag set and a later online resurrects the upload the user killed.
        this.offlinePausedRun = false
        this.cancelRequested = true
        if (this.uploadManager) {
            this.uploadManager.abort()
            this.uploadManager = null
        }
        this.discardPersistedMultipartSessions([...this.files.values()])
        this.updatePendingFileStatuses(UploadStatus.IDLE)
        this._status = UploadStatus.IDLE
        this._error = null
        this.emitter.emit('upload-cancel', {})
        this.emitter.emit('state-change', { status: this._status })
    }

    async retry(fileId?: string): Promise<UploadFile[]> {
        if (this.destroyed)
            throw new UpupError(
                'UpupCore: retry() after destroy()',
                UpupErrorCode.BAD_REQUEST,
            )
        if (this.activeRun) return this.activeRun
        this.activeRun = this.runRetry(fileId)
        try {
            return await this.activeRun
        } finally {
            this.activeRun = null
        }
    }

    private async runRetry(fileId?: string): Promise<UploadFile[]> {
        this.emitter.emit('retry', { fileId })

        const target = fileId ? this.files.get(fileId) : undefined
        const files = fileId
            ? target
                ? [target]
                : []
            : [...this.files.values()].filter(
                  file =>
                      file.key == null || file.status === UploadStatus.FAILED,
              )

        if (files.length === 0) {
            return [...this.files.values()]
        }

        // A pause or cancel of the run before this one is over. Left set, it
        // would hide what happens to this run's files.
        this.resetRunFlags()
        this._status = UploadStatus.UPLOADING
        this._error = null
        this.emitter.emit('upload-start', { retry: true, fileId })
        this.emitter.emit('state-change', { status: this._status })

        try {
            const uploaded = await this.processThenUpload(files, fileId)
            this.settleRun()
            return uploaded
        } catch (error) {
            const err =
                error instanceof Error ? error : new Error(String(error))
            if (this.runWasInterrupted()) {
                this.uploadManager = null
                this.settleRun()
                return [...this.files.values()]
            }
            this.terminalRunFailure(err)
            throw err
        }
    }

    /**
     * Bare event names are the typed CoreEvents catalog and nothing else —
     * the untyped string overload is gone (F-723), so an unknown bare event is
     * now a compile error at the emit/subscribe site. Namespaced drive-plugin
     * events ('<provider>:<event>', e.g. 'google-drive:files-loaded') are
     * dynamic by design — plugins emit them through core's bus (see use()) —
     * and keep a template-literal passthrough.
     */
    on<K extends keyof CoreEvents>(
        event: K,
        handler: (payload: CoreEvents[K]) => void,
    ): () => void
    on(
        event: `${string}:${string}`,
        handler: (payload: unknown) => void,
    ): () => void
    on(event: string, handler: (payload: unknown) => void): () => void {
        return this.emitter.on(event, handler)
    }

    off<K extends keyof CoreEvents>(
        event: K,
        handler: (payload: CoreEvents[K]) => void,
    ): void
    off(event: `${string}:${string}`, handler: (payload: unknown) => void): void
    off(event: string, handler: (payload: unknown) => void): void {
        this.emitter.off(event, handler)
    }

    emit<K extends keyof CoreEvents>(event: K, payload: CoreEvents[K]): void
    emit(event: `${string}:${string}`, data?: unknown): void
    emit(event: string, data?: unknown): void {
        this.emitter.emit(event, data)
    }

    getSnapshot(): { files: [string, UploadFile][]; status: UploadStatus } {
        return {
            files: [...this.files.entries()],
            status: this._status,
        }
    }

    restore(snapshot: {
        files: [string, UploadFile][]
        status: UploadStatus
    }): void {
        for (const [id] of snapshot.files) this.replacedMeanwhile.add(id)
        this.fileManager.restore(snapshot.files)
        this._status = snapshot.status
        this.emitter.emit('state-change', {
            files: this.files,
            status: this._status,
        })
        this.emitter.emit('snapshot-restored', {
            count: snapshot.files.length,
            status: snapshot.status,
        })
    }

    async restoreFromCrashRecovery(): Promise<boolean> {
        if (!this.crashRecovery) return false
        const snapshot = await this.crashRecovery.restore()
        const restored = reviveCrashRecoverySnapshot(snapshot)
        if (restored && restored.files.length > 0) {
            const liveFiles = restored.files.filter(
                ([, file]) => !this.isStaleMultipartRestore(file),
            )
            if (liveFiles.length === 0) {
                this.queueCrashRecoveryClear().catch(
                    this.warnCrashRecoveryFailure('clear'),
                )
                return false
            }
            const normalized = normalizeRestoredFiles(
                liveFiles,
                restored.status,
            )
            this.restore(normalized)
            this.seedRestoredProgress(normalized.files)
            this.emitter.emit('crash-recovery-restored', {})
            this.maybeScheduleAutoResume(normalized.status)
            return true
        }
        return false
    }

    /** `resumable.autoResume` continues a crash-restored upload without the
     *  explicit Resume click. Off by default on purpose: closing a tab is an
     *  ambiguous signal — as often "cancel" as "oops" — so silently resuming
     *  a transfer the user may have meant to kill is an integrator's call,
     *  never the library's. Deferred a tick so the host finishes mounting
     *  (the same guard autoUpload's timer carries, F-148), and re-checked at
     *  fire time: the user may have discarded the restore in between. */
    private maybeScheduleAutoResume(restoredStatus: UploadStatus): void {
        const resumable = this.options.resumable
        if (resumable?.protocol !== 'multipart' || !resumable.autoResume) {
            return
        }
        if (restoredStatus !== UploadStatus.PAUSED) return
        setTimeout(() => {
            if (this.destroyed) return
            if (this._status !== UploadStatus.PAUSED) return
            this.resume()
        }, 0)
    }

    private isStaleMultipartRestore(file: UploadFile): boolean {
        return isStaleMultipartRestore(file, this.options.resumable)
    }

    private seedRestoredProgress(restored: [string, UploadFile][]): void {
        for (const payload of restoredProgressPayloads(
            restored,
            this.options.serverUrl,
        )) {
            this.emitter.emit('upload-progress', payload)
        }
    }

    async clearCrashRecovery(): Promise<void> {
        await this.queueCrashRecoveryClear()
    }

    destroy(): void {
        this.destroyed = true
        this.detachNetworkListeners?.()
        this.detachNetworkListeners = null
        this.uploadManager?.abort()
        this.uploadManager = null
        this.workerProvider?.terminate()
        this.workerProvider = null
        this.emitter.emit('destroyed', {})
        this.crashRecoveryUnsubscribe?.()
        this.crashRecoveryUnsubscribe = null
        // Release the manager refs (F-148). Do NOT clear crash-recovery storage — a normal
        // unmount must leave a recoverable snapshot behind. fileManager is deliberately kept
        // (not nulled) so the files/progress getters keep working post-destroy.
        // Closing the cached IndexedDB connection only releases the handle
        // (pending transactions drain first); the snapshot data stays put.
        this.crashRecoveryStorage?.close()
        this.crashRecoveryStorage = null
        this.crashRecovery = null
        this.pipelineEngine = null
        this.fileOverrides.clear()
        this.emitter.removeAllListeners()
        this.pluginManager.destroy()
        this.fileManager.removeAll()
        this._status = UploadStatus.IDLE
        this._error = null
    }
}
