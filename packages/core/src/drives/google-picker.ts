import { UpupAuthError } from '../errors'
import { loadScriptOnce } from '../utils/load-script'
import type { DriveFile } from './types'

/**
 * Google's own file window (the Picker API), for the picked-files-only mode.
 *
 * Under the `drive.file` scope an app may read the files a person picks in THIS
 * window and nothing else, so `files.list` has nothing to show: the window is
 * what grants access, not a nicer view of our own list. `setAppId` is what ties
 * the grant to the app; without it the download answers 404.
 */
export interface GooglePickerRequest {
    token: string
    apiKey: string
    appId: string
    /** Also offer the shared drives the person belongs to (#391). */
    sharedDrives: boolean
    multiple: boolean
}

interface PickerDocument {
    id: string
    name?: string
    mimeType?: string
    sizeBytes?: number | string
}
interface PickerResponse {
    action: string
    docs?: PickerDocument[]
}
interface PickerView {
    setIncludeFolders(on: boolean): PickerView
    setSelectFolderEnabled(on: boolean): PickerView
    setEnableDrives(on: boolean): PickerView
}
interface PickerBuilder {
    addView(view: PickerView): PickerBuilder
    enableFeature(feature: string): PickerBuilder
    setOAuthToken(token: string): PickerBuilder
    setDeveloperKey(key: string): PickerBuilder
    setAppId(id: string): PickerBuilder
    setOrigin(origin: string): PickerBuilder
    setCallback(callback: (response: PickerResponse) => void): PickerBuilder
    build(): { setVisible(on: boolean): void; dispose?: () => void }
}
interface PickerNamespace {
    PickerBuilder: new () => PickerBuilder
    DocsView: new (viewId?: string) => PickerView
    ViewId: { DOCS: string }
    Feature: { MULTISELECT_ENABLED: string; SUPPORT_DRIVES: string }
    Action: { PICKED: string; CANCEL: string; ERROR?: string }
}
interface GapiWindow {
    gapi?: {
        load(
            name: string,
            options: { callback: () => void; onerror: () => void },
        ): void
    }
    google?: { picker?: PickerNamespace }
}

const GAPI_SCRIPT_SRC = 'https://apis.google.com/js/api.js'

const PROVIDER = 'Google Drive'
const LOAD_FAILED = 'Google’s file window failed to load'

export async function loadGooglePicker(): Promise<void> {
    await loadScriptOnce(GAPI_SCRIPT_SRC)
    const { gapi, google } = window as unknown as GapiWindow
    if (google?.picker) return
    if (!gapi) throw new UpupAuthError(LOAD_FAILED, PROVIDER)
    await new Promise<void>((resolve, reject) => {
        gapi.load('picker', {
            callback: resolve,
            onerror: () => {
                reject(new UpupAuthError(LOAD_FAILED, PROVIDER))
            },
        })
    })
}

const toDriveFile = (doc: PickerDocument): DriveFile => ({
    id: doc.id,
    name: doc.name || doc.id,
    path: '',
    size: Number(doc.sizeBytes) || 0,
    mimeType: doc.mimeType ?? '',
    isFolder: false,
})

/** The files the person picked; an empty list when they closed the window. */
export function pickGoogleFiles(
    request: GooglePickerRequest,
): Promise<DriveFile[]> {
    return new Promise((resolve, reject) => {
        const picker = (window as unknown as GapiWindow).google?.picker
        if (!picker) {
            reject(new UpupAuthError(LOAD_FAILED, PROVIDER))
            return
        }
        const view = () =>
            new picker.DocsView(picker.ViewId.DOCS)
                .setIncludeFolders(true)
                .setSelectFolderEnabled(false)
        let builder = new picker.PickerBuilder()
            .addView(view())
            .setOAuthToken(request.token)
            .setDeveloperKey(request.apiKey)
            .setAppId(request.appId)
            .setOrigin(window.location.origin)
        if (request.sharedDrives) {
            builder = builder
                .addView(view().setEnableDrives(true))
                .enableFeature(picker.Feature.SUPPORT_DRIVES)
        }
        if (request.multiple) {
            builder = builder.enableFeature(picker.Feature.MULTISELECT_ENABLED)
        }
        const built = builder
            .setCallback(response => {
                // The window also reports that it has loaded; only these three end it.
                const { PICKED, CANCEL, ERROR } = picker.Action
                if (response.action === PICKED) {
                    resolve((response.docs ?? []).map(toDriveFile))
                } else if (response.action === CANCEL) {
                    resolve([])
                } else if (ERROR && response.action === ERROR) {
                    reject(
                        new UpupAuthError(
                            'Google’s file window reported an error',
                            PROVIDER,
                        ),
                    )
                } else {
                    return
                }
                built.dispose?.()
            })
            .build()
        built.setVisible(true)
    })
}
