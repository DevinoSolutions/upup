import { onMount, onDestroy } from 'svelte'
import { derived } from 'svelte/store'
import { FileSource, type UploadFile, type UiTranslations } from '@useupup/core'
import {
    normalizeUploaderOptions,
    createUploaderController,
    type UploaderControllerOptions,
    type CloudProvider,
    type UploaderCallbacks,
} from '@useupup/core/internal'
import type { Component } from 'svelte'
import type { UploaderProps } from '../shared/types'
import type { IUploaderContext } from './uploader-context'
import { useUpupUpload } from '../use-upup-upload'
import { useSSEProcessing } from '../composables/useSSEProcessing'
import { toReadable } from '../lib/to-readable'
import EmptyIcon from '../components/EmptyIcon.svelte'
import TrashIcon from '../components/TrashIcon.svelte'
import DefaultAddMoreIcon from '../components/DefaultAddMoreIcon.svelte'

const EMPTY_STYLE: Record<string, string> = {}

/** Read-only drive provider → flattened i18n label key (the human provider name
 *  for the drop-rejection toast). Typed `Record<CloudProvider, keyof
 *  UiTranslations>` so the compiler enforces exhaustiveness against the same
 *  drive-source union core's DragDropController gates on. */
const DRIVE_SOURCE_LABEL_KEY: Record<CloudProvider, keyof UiTranslations> = {
    googleDrive: 'googleDrive',
    oneDrive: 'oneDrive',
    dropbox: 'dropbox',
    box: 'box',
}

/** The built context plus the hook the component calls from an effect to keep
 *  the controller's callbacks in step with the current props. */
export type UploaderContextHandle = IUploaderContext & {
    syncCallbacks: () => void
}

export function createUploaderContext(
    props: UploaderProps,
): UploaderContextHandle {
    // ── Destructure props with defaults ──────────────────────────
    const {
        allowedFileTypes: acceptProp = '*',
        mini = false,
        animations = true,
        isProcessing = false,
        allowPreview = true,
        folderUpload,
        showBranding = true,
        quietCompletion = false,
        disableDragDrop = false,
        className,
        style,
        maxFileSize: maxFileSizeProp,
        maxFiles,
        imageCompression = false,
        thumbnailGenerator = false,
        checksumVerification = false,
        webWorker,
        heicConversion = false,
        stripExifData = false,
        contentDeduplication = false,
        crashRecovery = false,
        // No destructure default: `undefined` must reach core so its default-on
        // network awareness applies; only an explicit `false` opts out.
        networkAware,
        sources,
        icons = {},
        i18n,
        enablePaste = false,
        autoUpload = false,
        maxConcurrentUploads,
        imageEditor: imageEditorProp,
        provider,
        mode: modeProp,
        uploadEndpoint,
        uploadEndpointHeaders,
        uploadStrategy,
        serverUrl,
        cloudDrives,
        metadata,
        cors,
        maxRetries,
        resumable,
        processingEndpoint,
        processingTimeout,
    } = props

    // Host callbacks are read from `props` when they fire, never copied at
    // setup: the destructure above would freeze the first value, so a handler
    // that arrives or changes after mount would never be heard.
    function onError(message: string) {
        props.onError?.(message)
    }

    function onWarn(message: string) {
        props.onWarn?.(message)
    }

    const noop = () => {}
    const currentCallbacks = (): UploaderCallbacks => ({
        onError,
        onWarn,
        onUploadStart: props.onUploadStart ?? noop,
        onFileUploadStart: props.onFileUploadStart ?? noop,
        onFileUploadProgress: props.onFileUploadProgress ?? noop,
        onFilesUploadProgress: props.onFilesUploadProgress ?? noop,
        onFileUploadComplete: props.onFileUploadComplete ?? noop,
        onFilesUploadComplete: props.onFilesUploadComplete ?? noop,
        onUploadComplete: props.onUploadComplete ?? noop,
        onFilesSelected: props.onFilesSelected ?? noop,
        onDoneClicked: props.onDoneClicked ?? noop,
        onPrepareFiles: props.onPrepareFiles,
        onFileRemoved: props.onFileRemoved,
        onStatusChange: props.onStatusChange,
        onFileTypeMismatch: props.onFileTypeMismatch ?? noop,
        onRestrictionFailed: props.onRestrictionFailed,
        autoUpload: props.autoUpload,
    })

    // ── Build factory-compatible options object ──────────────────
    // UploaderProps.allowedFileTypes is string | string[] | undefined;
    // UploaderControllerOptions.allowedFileTypes is string | undefined.
    // normalizeUploaderOptions handles both via join cast.
    const factoryOptions: UploaderControllerOptions = {
        provider,
        mode: modeProp,
        sources: sources,
        uploadEndpoint,
        uploadEndpointHeaders,
        uploadStrategy,
        serverUrl,
        maxFiles,
        theme: props.theme,
        folderUpload,
        cors,
        cloudDrives,
        imageCompression,
        thumbnailGenerator,
        checksumVerification,
        webWorker,
        heicConversion,
        stripExifData,
        contentDeduplication,
        autoUpload,
        maxConcurrentUploads,
        crashRecovery,
        networkAware,
        allowedFileTypes:
            typeof acceptProp === 'string' ? acceptProp : acceptProp.join(','),
        mini,
        animations,
        isProcessing,
        allowPreview,
        showBranding,
        quietCompletion,
        disableDragDrop,
        className,
        maxFileSize: maxFileSizeProp,
        minFileSize: props.minFileSize,
        maxTotalFileSize: props.maxTotalFileSize,
        imageEditor: imageEditorProp,
        metadata,
        maxRetries,
        resumable,
        i18n,
        // Core keeps this for good, so hand it a stable wrapper that asks the
        // current prop each time. No handler set answers undefined, which core
        // treats as "keep the file", the same as having no hook at all.
        onBeforeFileAdded: file => props.onBeforeFileAdded?.(file),
    }

    // ── Normalize options (pure) ─────────────────────────────────
    const normalized = normalizeUploaderOptions(factoryOptions)
    const { resolved } = normalized

    // ── Core (via useUpupUpload; owns core lifecycle) ────────────
    const upload = useUpupUpload(normalized.coreOptions)

    // ── SSE processing ──────────────────────────────────────────
    const { connectSSE } = useSSEProcessing({
        processingEndpoint,
        // Read when a stream opens and again when its message lands, so a
        // handler that arrives or changes after mount is the one that hears it.
        get onFileProcessed() {
            return props.onFileProcessed
        },
        onError: err => {
            onError(err.message)
        },
        processingTimeout,
    })

    // ── Uploader controller (created once, owns orchestrator/theme/plugins/commands) ──
    const controller = createUploaderController(
        { core: upload.core, options: factoryOptions, normalized },
        {
            connectSSE: file => {
                connectSSE(file)
            },
        },
    )
    controller.updateCallbacks(currentCallbacks())
    // Run from a component effect (which tracks the props read here) so the
    // controller's callback refs follow later prop changes.
    const syncCallbacks = () => {
        controller.updateCallbacks(currentCallbacks())
    }

    // ── Subscribe to orchestrator state (toReadable handles sub/unsub) ──
    const orchState = toReadable(controller.orchestrator)

    // ── Subscribe to theme state (toReadable handles sub/unsub) ──
    const themeState = toReadable(controller.theme)

    // ── Subscribe to the transient-UI store (deferred removal / overlay / toast) ─
    const transientState = toReadable(controller.transientUi)

    // ── Subscribe to the motion gate (data-motion resolution) ────
    const motionState = toReadable(controller.motionGate)

    // Drop-rejection: core's DragDropController fires onReadonlyDropRejected with
    // the drive FileSource; resolve its human provider label, then raise the
    // toast (core store owns the 3s auto-clear).
    function flagDriveDropRejected(source: FileSource) {
        const key: keyof UiTranslations | undefined =
            DRIVE_SOURCE_LABEL_KEY[source as unknown as CloudProvider]
        const label = key ? resolved.translations[key] : source
        controller.transientUi.flagDropRejected(label)
    }

    // ── Lifecycle via factory (idempotent init/destroy) ──────────
    // controller.init() owns: orchestrator.init, theme.init, plugin registration,
    //   status-change dedup, crash recovery.
    // controller.destroy() owns: orchestrator.destroy, theme.destroy, plugin cleanup.
    // core lifecycle remains owned by useUpupUpload's onDestroy.
    onMount(() => {
        controller.init()
    })
    onDestroy(() => {
        controller.destroy()
    })

    // ── Input ref: delegate to factory (Svelte bind:this registration) ──────
    // UpupUploader.svelte: $effect(() => ctx.registerFileInput(inputEl))
    // must keep these field names; bodies delegate to controller.*.
    const registerFileInput = (el: HTMLInputElement | null) => {
        controller.registerFileInput(el)
    }
    const getFileInput = (): HTMLInputElement | null =>
        controller.getFileInput()
    const openFilePicker = () => {
        controller.openFilePicker()
    }

    // ── Icons resolution (framework-specific) ───────────────────
    const resolvedIcons = {
        ContainerAddMoreIcon:
            icons.ContainerAddMoreIcon ?? (DefaultAddMoreIcon as Component),
        FileDeleteIcon: icons.FileDeleteIcon ?? (TrashIcon as Component),
        CameraCaptureIcon: icons.CameraCaptureIcon ?? (EmptyIcon as Component),
        CameraRotateIcon: icons.CameraRotateIcon ?? (EmptyIcon as Component),
        CameraDeleteIcon: icons.CameraDeleteIcon ?? (EmptyIcon as Component),
        LoaderIcon: icons.LoaderIcon ?? (EmptyIcon as Component),
    }

    const resolvedStyle = style ?? EMPTY_STYLE

    // ── Assemble IUploaderContext ────────────────────────────────────
    return {
        syncCallbacks,
        core: upload.core,
        orchestrator: controller.orchestrator,
        mode: resolved.mode,
        serverUrl: resolved.serverUrl,
        registerFileInput,
        getFileInput,
        openFilePicker,
        // Reactive so consumers (SourceView/UploaderPanel/FileList) re-render when the
        // active source changes.
        activeSource: derived(orchState, $s => $s.activeSource),
        setActiveSource: (source: FileSource | undefined) => {
            controller.commands.setActiveSource(source)
        },
        isAddingMore: derived(orchState, $s => $s.isAddingMore),
        setIsAddingMore: (v: boolean) => {
            controller.commands.setIsAddingMore(v)
        },
        viewMode: derived(orchState, $s => $s.viewMode),
        setViewMode: (m: 'grid' | 'list') => {
            controller.commands.setViewMode(m)
        },
        isOnline: derived(orchState, $s => $s.isOnline),
        motionMode: motionState,
        sourceOverlayOpen: derived(transientState, $s => $s.sourceOverlayOpen),
        sourceOverlayClosing: derived(
            transientState,
            $s => $s.sourceOverlayClosing,
        ),
        openSourceOverlay: () => {
            controller.transientUi.openSourceOverlay()
        },
        closeSourceOverlay: () => {
            controller.transientUi.closeSourceOverlay()
        },
        dropRejected: derived(transientState, $s => $s.dropRejected),
        flagDriveDropRejected,
        translations: resolved.translations,
        translator: resolved.translator,
        lang: resolved.lang,
        dir: resolved.dir,
        theme: {
            // All theme fields stay reactive (mirroring React): ThemeStore
            // recomputes tokens/resolved/slotOverrides/slots at init() and on OS
            // dark/light change, so `themeMode:'system'` resolves live instead of
            // freezing the construction-time (light) values.
            themeMode: derived(themeState, $s => $s.themeMode),
            isDark: derived(themeState, $s => $s.isDark),
            tokens: derived(themeState, $s => $s.tokens),
            resolved: derived(themeState, $s => $s.resolved),
            slotOverrides: derived(themeState, $s => $s.slotOverrides),
            slots: derived(themeState, $s => $s.slots),
        },
        setThemeConfig: config => {
            controller.theme.setThemeConfig(config)
        },
        files: derived(orchState, $s => $s.files),
        leavingFileIds: derived(transientState, $s => $s.leavingFileIds),
        // ContextFiles.setFiles is fire-and-forget (`=> void`); route the async
        // command's rejection to onError rather than floating the promise.
        setFiles: (newFiles: File[]) => {
            controller.commands
                .handleSetSelectedFiles(newFiles)
                .catch((error: unknown) => {
                    onError(
                        error instanceof Error ? error.message : String(error),
                    )
                })
        },
        uploadFiles: (newFiles: File[] | UploadFile[]) =>
            controller.commands.uploadFiles(newFiles),
        resetState: () => {
            controller.commands.resetState()
        },
        replaceFiles: (newFiles: File[] | UploadFile[]) => {
            controller.commands.replaceFiles(newFiles)
        },
        handleDone: () => {
            controller.commands.handleDone()
        },
        handleCancel: () => {
            controller.commands.handleCancel()
        },
        handlePause: () => {
            controller.commands.handlePause()
        },
        handleResume: () => {
            controller.commands.handleResume()
        },
        handleFileRemove: (fileId: string) => {
            controller.commands.handleFileRemove(fileId)
        },
        editingFile: derived(orchState, $s => $s.editingFile),
        openImageEditor: (file: UploadFile) => {
            controller.commands.openImageEditor(file)
        },
        closeImageEditor: () => {
            controller.commands.closeImageEditor()
        },
        saveImageEdit: (editedImageData: string, mimeType?: string) => {
            controller.commands.saveImageEdit(editedImageData, mimeType)
        },
        replaceFile: (fileId: string, newFile: UploadFile) => {
            controller.commands.replaceFile(fileId, newFile)
        },
        cloudDrives: resolved.cloudDrives,
        upload: {
            totalProgress: derived(orchState, $s => $s.totalProgress),
            filesProgressMap: derived(orchState, $s => $s.filesProgressMap),
            startUpload: () => controller.commands.startUpload(),
            retryUpload: (fileId?: string) =>
                controller.commands.retryUpload(fileId),
            uploadStatus: derived(orchState, $s => $s.uploadStatus),
            uploadError: derived(orchState, $s => $s.uploadError),
            uploadErrorCode: derived(orchState, $s => $s.uploadErrorCode),
            uploadSpeed: derived(orchState, $s => $s.uploadSpeed),
            uploadEta: derived(orchState, $s => $s.uploadEta),
            uploadedBytes: derived(orchState, $s => $s.uploadedBytes),
            totalBytes: derived(orchState, $s => $s.totalBytes),
        },
        props: {
            mini,
            maxRetries,
            resumable,
            onError,
            onIntegrationClick: (sourceId: string) => {
                props.onIntegrationClick?.(sourceId)
            },
            onFileClick: (file: UploadFile) => {
                props.onFileClick?.(file)
            },
            onFilesDragOver: (files: File[]) => {
                props.onFilesDragOver?.(files)
            },
            onFilesDragLeave: (files: File[]) => {
                props.onFilesDragLeave?.(files)
            },
            onFilesDrop: (files: File[]) => {
                props.onFilesDrop?.(files)
            },
            onWarn,
            enablePaste,
            sources: resolved.sources,
            allowedFileTypes: resolved.allowedFileTypes,
            maxFileSize: resolved.maxFileSize,
            limit: resolved.limit,
            isProcessing,
            allowPreview,
            folderUploadAllowDrop: resolved.folderUploadAllowDrop,
            folderPickerButtonVisible: resolved.folderPickerButtonVisible,
            showBranding,
            quietCompletion,
            disableDragDrop,
            className: className ?? '',
            style: resolvedStyle,
            multiple: resolved.multiple,
            icons: resolvedIcons,
            imageEditor: resolved.imageEditor,
        },
    }
}
