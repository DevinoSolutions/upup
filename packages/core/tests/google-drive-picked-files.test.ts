import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GOOGLE_DRIVE_DESCRIPTOR, UpupCore, type DriveFile } from '../src'
import { DriveBrowserController } from '../src/internal'

type TokenCallback = (r: {
    access_token: string
    expires_in: number
    error?: string
}) => void
type PickerCallback = (r: { action: string; docs?: object[] }) => void

/** MOCKED: Google's two scripts. What runs is the controller and the picker module. */
const google = {
    scope: '',
    consents: 0,
    windows: 0,
    settings: {} as Record<string, unknown>,
    features: [] as string[],
    consent: (() => {}) as TokenCallback,
    answer: (() => {}) as PickerCallback,
}

class View {
    setIncludeFolders() {
        return this
    }
    setSelectFolderEnabled() {
        return this
    }
    setEnableDrives() {
        return this
    }
}
class Builder {
    addView() {
        return this
    }
    enableFeature(f: string) {
        google.features.push(f)
        return this
    }
    setOAuthToken(v: string) {
        google.settings.token = v
        return this
    }
    setDeveloperKey(v: string) {
        google.settings.key = v
        return this
    }
    setAppId(v: string) {
        google.settings.appId = v
        return this
    }
    setOrigin() {
        return this
    }
    setCallback(cb: PickerCallback) {
        google.answer = cb
        return this
    }
    build() {
        return {
            setVisible: () => {
                google.windows++
            },
        }
    }
}

class DrivePluginStub {
    name = GOOGLE_DRIVE_DESCRIPTOR.pluginId
    id = GOOGLE_DRIVE_DESCRIPTOR.pluginId
    token: string | null = null
    listed = 0
    failDownload = false
    config: Record<string, unknown> = {
        clientId: 'c',
        apiKey: 'k',
        appId: '123',
        pickedFilesOnly: true,
    }
    init() {}
    destroy() {}
    restoreSession = () => this.token !== null
    isAuthenticated = () => this.token !== null
    getAccessToken = () => this.token
    getUserInfo = async () => ({ name: 'Test User' })
    getConfig = () => this.config
    async loadFiles() {
        this.listed++
        return {}
    }
    async authenticate(token: string) {
        this.token = token
    }
    async downloadFiles(files: DriveFile[]) {
        if (this.failDownload) throw new Error('download failed')
        return files.map(f => new File(['x'], f.name, { type: f.mimeType }))
    }
    signOut() {
        this.token = null
    }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))

async function open(plugin = new DrivePluginStub(), limit?: number) {
    const core = new UpupCore(limit === undefined ? {} : { limit })
    core.use(plugin)
    const onFilesSelected = vi.fn()
    const onClose = vi.fn()
    const controller = new DriveBrowserController(
        core,
        GOOGLE_DRIVE_DESCRIPTOR,
        { onFilesSelected, onClose },
    )
    controller.init()
    await settle()
    return { plugin, controller, onFilesSelected, onClose }
}

describe('Google Drive, picked files only', () => {
    beforeEach(() => {
        Object.assign(google, {
            scope: '',
            consents: 0,
            windows: 0,
            settings: {},
            features: [],
        })
        const gapi = {
            load: (_: string, o: { callback: () => void }) => {
                o.callback()
            },
        }
        const googleApis = {
            accounts: {
                oauth2: {
                    initTokenClient: (c: {
                        scope: string
                        callback: TokenCallback
                    }) => {
                        google.scope = c.scope
                        google.consent = c.callback
                        return {
                            requestAccessToken: () => {
                                google.consents++
                            },
                        }
                    },
                },
            },
            picker: {
                PickerBuilder: Builder,
                DocsView: View,
                ViewId: { DOCS: 'all' },
                Feature: {
                    MULTISELECT_ENABLED: 'many',
                    SUPPORT_DRIVES: 'drives',
                },
                Action: { PICKED: 'picked', CANCEL: 'cancel', ERROR: 'error' },
            },
        }
        // The suite runs in plain node: just the parts of a page the loaders touch.
        vi.stubGlobal('google', googleApis)
        vi.stubGlobal('window', {
            gapi,
            google: googleApis,
            location: { origin: 'https://app.example' },
        })
        vi.stubGlobal('document', {
            createElement: () => ({ remove: () => {} }),
            querySelector: () => null,
            getElementById: () => null,
            head: {
                appendChild: (node: { onload?: () => void }) => {
                    setTimeout(() => node.onload?.(), 0)
                    return node
                },
            },
        })
    })
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
    })

    const consent = async () => {
        google.consent({ access_token: 'tok', expires_in: 3600 })
        await settle()
    }

    it('asks for the picked files and never for the whole Drive', async () => {
        await open()
        expect(google.scope).toContain('/auth/drive.file')
        expect(google.scope).not.toContain('drive.readonly')
    })

    it('without the setting everything stays: the wide scope, our own list, no window', async () => {
        const plugin = new DrivePluginStub()
        plugin.config = { clientId: 'c', apiKey: 'k', appId: '123' }
        await open(plugin)
        expect(google.scope).toContain('drive.readonly')
        await consent()
        expect(plugin.listed).toBe(1)
        expect(google.windows).toBe(0)
    })

    it('opens the window after consent, tied to the project, and hands over what was picked', async () => {
        const { controller, plugin, onFilesSelected, onClose } = await open()
        controller.retryAuth()
        expect(google.consents).toBe(1)
        await consent()
        expect(google.windows).toBe(1)
        expect(google.settings).toEqual({
            token: 'tok',
            key: 'k',
            appId: '123',
        })
        // Until something is picked the view keeps its prompt instead of an empty list.
        expect(controller.getSnapshot().token).toBeUndefined()

        google.answer({ action: 'loaded' })
        google.answer({
            action: 'picked',
            docs: [{ id: 'f1', name: 'a.mp4', mimeType: 'video/mp4' }],
        })
        await settle()
        const files = onFilesSelected.mock.calls[0]?.[0] as File[]
        expect(files.map(f => [f.name, f.type])).toEqual([
            ['a.mp4', 'video/mp4'],
        ])
        expect(onClose).toHaveBeenCalledTimes(1)
        expect(plugin.listed).toBe(0)
        expect(controller.getSnapshot().showLoader).toBe(false)
    })

    it('closing the window hands over nothing and goes back', async () => {
        const { onFilesSelected, onClose } = await open()
        await consent()
        google.answer({ action: 'cancel' })
        await settle()
        expect(onFilesSelected).not.toHaveBeenCalled()
        expect(onClose).toHaveBeenCalledTimes(1)
    })

    it('a second file needs no second consent while the sign-in is valid', async () => {
        const first = await open()
        first.controller.retryAuth()
        await consent()
        google.answer({ action: 'cancel' })
        await settle()
        const second = await open(first.plugin)
        second.controller.retryAuth()
        await settle()
        expect([google.consents, google.windows]).toEqual([1, 2])
    })

    it('a tab still signed in under the wide scope is asked once, then picks as usual', async () => {
        const plugin = new DrivePluginStub()
        plugin.token = 'from-the-wide-scope'
        const { controller, onFilesSelected } = await open(plugin)
        controller.retryAuth()
        await settle()
        expect([google.consents, google.windows]).toEqual([1, 0])
        await consent()
        expect(google.settings.token).toBe('tok')
        google.answer({ action: 'picked', docs: [{ id: 'f1', name: 'a.mp4' }] })
        await settle()
        expect(onFilesSelected).toHaveBeenCalledTimes(1)
    })

    it('a download that fails brings the prompt back with the reason', async () => {
        const plugin = new DrivePluginStub()
        plugin.failDownload = true
        const { controller, onClose } = await open(plugin)
        await consent()
        google.answer({ action: 'picked', docs: [{ id: 'f1', name: 'a' }] })
        await settle()
        expect(controller.getSnapshot()).toMatchObject({
            token: undefined,
            showLoader: false,
            error: { message: 'download failed' },
        })
        expect(onClose).not.toHaveBeenCalled()
        // The next press asks Google again instead of repeating on the same token.
        controller.retryAuth()
        expect(google.consents).toBe(1)
    })

    it('offers several files only where several are allowed, and shared drives only when asked', async () => {
        await open(new DrivePluginStub(), 1)
        await consent()
        expect(google.features).toEqual([])
        const plugin = new DrivePluginStub()
        plugin.config.sharedDrives = true
        await open(plugin, 5)
        await consent()
        expect(google.features).toEqual(['drives', 'many'])
    })
})
