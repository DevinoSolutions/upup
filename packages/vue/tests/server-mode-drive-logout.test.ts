import { describe, it, expect, vi, afterEach } from 'vitest'
import { createApp, ref, type App } from 'vue'

// Log out (T-6093): clicking the control portalled into the SourceView header
// row POSTs /files/:provider/logout, returns to the source selector, and never
// opens the OAuth popup. Context hooks are mocked; the controller is real.
const ctx = vi.hoisted(() => ({
    setActiveSource: undefined as unknown as ReturnType<typeof vi.fn>,
    headerHost: undefined as unknown as HTMLElement,
    core: undefined as unknown as import('@useupup/core').UpupCore,
}))

vi.mock('../src/context/uploader-context', async () => {
    const { ref: r } = await import('vue')
    return {
        useUploaderRuntime: () => ({
            serverUrl: 'http://localhost:9999',
            core: ctx.core,
        }),
        useUploaderOptions: () => ({
            icons: { LoaderIcon: { render: () => null } },
        }),
        useUploaderTheme: () => ({
            isDark: r(false),
            slotOverrides: r({}),
        }),
        useUploaderI18n: () => ({
            translator: undefined,
            translations: {
                logOut: 'Log out',
                authenticatePrompt: 'Sign in to {{provider}}',
                signInWith: 'Sign in with {{provider}}',
                driveLoadError: "Couldn't load files: {{message}}",
                popupBlocked: 'Popup blocked',
            },
        }),
        useUploaderSource: () => ({
            setActiveSource: ctx.setActiveSource,
        }),
    }
})

vi.mock('../src/context/source-view-header-extra', () => ({
    useSourceViewHeaderExtra: () => ref(ctx.headerHost),
}))

import { UpupCore } from '@useupup/core'
import ServerModeDriveUploader from '../src/components/ServerModeDriveUploader.vue'

const jsonRes = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })

let app: App | undefined
afterEach(() => {
    app?.unmount()
    app = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('ServerModeDriveUploader (vue) - Log out', () => {
    it('POSTs /files/:provider/logout, returns to the selector and never opens the OAuth popup', async () => {
        const calls: Array<{ url: string; method: string }> = []
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init?: { method?: string }) => {
                calls.push({ url, method: init?.method ?? 'GET' })
                if (url.endsWith('/logout')) return jsonRes(200, { ok: true })
                return jsonRes(200, {
                    files: [{ id: '1', name: 'a.txt', isFolder: false }],
                })
            }),
        )
        const open = vi.spyOn(window, 'open').mockReturnValue(null)
        ctx.setActiveSource = vi.fn()
        ctx.headerHost = document.createElement('span')
        document.body.appendChild(ctx.headerHost)
        const root = document.createElement('div')
        document.body.appendChild(root)

        app = createApp(ServerModeDriveUploader, { provider: 'google-drive' })
        app.mount(root)

        await vi.waitFor(() => {
            expect(
                root.querySelector('[data-testid="upup-server-drive-browser"]'),
            ).not.toBeNull()
            expect(ctx.headerHost.querySelector('button')).not.toBeNull()
        })
        const logout = ctx.headerHost.querySelector('button')!
        expect(logout.textContent?.trim()).toBe('Log out')
        logout.click()

        await vi.waitFor(() => {
            expect(ctx.setActiveSource).toHaveBeenCalledWith(undefined)
        })
        expect(
            calls.filter(
                c =>
                    c.method === 'POST' &&
                    c.url === 'http://localhost:9999/files/google-drive/logout',
            ),
        ).toHaveLength(1)
        expect(open).not.toHaveBeenCalled()
    })

    it('a failed transfer stays in the view: error shown, list kept, no onBack', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string) => {
                if (url.endsWith('/transfer'))
                    return jsonRes(500, { error: 'boom' })
                return jsonRes(200, {
                    files: [{ id: '1', name: 'a.txt', isFolder: false }],
                })
            }),
        )
        ctx.setActiveSource = vi.fn()
        ctx.headerHost = document.createElement('span')
        const root = document.createElement('div')
        document.body.appendChild(root)
        const onBack = vi.fn()

        app = createApp(ServerModeDriveUploader, {
            provider: 'google-drive',
            onBack,
        })
        app.mount(root)

        await vi.waitFor(() => {
            expect(
                root.querySelector('[data-upup-slot="drive-browser-item"]'),
            ).not.toBeNull()
        })
        root.querySelector<HTMLButtonElement>(
            '[data-upup-slot="drive-browser-item"]',
        )!.click()
        await vi.waitFor(() => {
            const add = Array.from(root.querySelectorAll('button')).find(b =>
                b.textContent?.includes('Add files'),
            )
            expect(add?.disabled).toBe(false)
        })
        Array.from(root.querySelectorAll('button'))
            .find(b => b.textContent?.includes('Add files'))!
            .click()

        await vi.waitFor(() => {
            const error = root.querySelector('[data-testid="upup-drive-error"]')
            expect(error?.getAttribute('role')).toBe('alert')
            expect(error?.textContent).toContain('boom')
        })
        expect(
            root.querySelector('[data-upup-slot="drive-browser-item"]'),
        ).not.toBeNull()
        expect(onBack).not.toHaveBeenCalled()
    })

    it('reports a 2-file selection ONCE with both files (upload-all-complete)', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init?: { body?: string }) => {
                if (url.endsWith('/transfer')) {
                    const { fileId, fileName } = JSON.parse(init!.body!) as {
                        fileId: string
                        fileName: string
                    }
                    return jsonRes(200, {
                        key: `uploads/${fileId}`,
                        name: fileName,
                        size: 3,
                        type: 'text/plain',
                    })
                }
                return jsonRes(200, {
                    files: ['a.txt', 'b.txt'].map((name, i) => ({
                        id: `f${i + 1}`,
                        name,
                        isFolder: false,
                        size: 3,
                        mimeType: 'text/plain',
                    })),
                })
            }),
        )
        ctx.setActiveSource = vi.fn()
        ctx.headerHost = document.createElement('span')
        ctx.core = new UpupCore({})
        const done = vi.fn()
        ctx.core.on('upload-all-complete', done)
        const onBack = vi.fn()
        const root = document.createElement('div')
        document.body.appendChild(root)
        app = createApp(ServerModeDriveUploader, {
            provider: 'google-drive',
            onBack,
        })
        app.mount(root)

        await vi.waitFor(() => {
            expect(
                root.querySelectorAll('[data-upup-slot="drive-browser-item"]'),
            ).toHaveLength(2)
        })
        for (const item of Array.from(
            root.querySelectorAll<HTMLButtonElement>(
                '[data-upup-slot="drive-browser-item"]',
            ),
        ))
            item.click()
        await vi.waitFor(() => {
            const add = Array.from(root.querySelectorAll('button')).find(b =>
                b.textContent?.includes('Add files'),
            )
            expect(add?.disabled).toBe(false)
        })
        Array.from(root.querySelectorAll('button'))
            .find(b => b.textContent?.includes('Add files'))!
            .click()

        await vi.waitFor(() => {
            expect(onBack).toHaveBeenCalledTimes(1)
        })
        expect(done).toHaveBeenCalledTimes(1)
        expect(
            (done.mock.calls[0]![0] as Array<{ key: string }>)
                .map(f => f.key)
                .sort(),
        ).toEqual(['uploads/f1', 'uploads/f2'])
    })

    it('a transfer 401 {reauth:true} shows Sign-in without calling window.open after the await', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string) => {
                if (url.endsWith('/transfer'))
                    return jsonRes(401, { reauth: true })
                return jsonRes(200, {
                    files: [{ id: '1', name: 'a.txt', isFolder: false }],
                })
            }),
        )
        const open = vi.spyOn(window, 'open').mockReturnValue(null)
        ctx.setActiveSource = vi.fn()
        ctx.headerHost = document.createElement('span')
        const root = document.createElement('div')
        document.body.appendChild(root)

        app = createApp(ServerModeDriveUploader, { provider: 'google-drive' })
        app.mount(root)

        await vi.waitFor(() => {
            expect(
                root.querySelector('[data-upup-slot="drive-browser-item"]'),
            ).not.toBeNull()
        })
        root.querySelector<HTMLButtonElement>(
            '[data-upup-slot="drive-browser-item"]',
        )!.click()
        await vi.waitFor(() => {
            const add = Array.from(root.querySelectorAll('button')).find(b =>
                b.textContent?.includes('Add files'),
            )
            expect(add?.disabled).toBe(false)
        })
        Array.from(root.querySelectorAll('button'))
            .find(b => b.textContent?.includes('Add files'))!
            .click()

        const signIn = await vi.waitFor(() => {
            const btn = Array.from(root.querySelectorAll('button')).find(b =>
                b.textContent?.includes('Sign in with Google Drive'),
            )
            expect(btn).toBeDefined()
            return btn!
        })
        // The transfer POST was a network wait: no popup may start from it.
        expect(open).not.toHaveBeenCalled()

        // The click is the only thing that opens it; a blocked popup keeps the
        // button and says why instead of dead-ending on an error view.
        signIn.click()
        expect(open).toHaveBeenCalledTimes(1)
        await vi.waitFor(() => {
            expect(
                root.querySelector('[data-testid="upup-drive-error"]')
                    ?.textContent,
            ).toContain('Popup blocked')
        })
        expect(
            Array.from(root.querySelectorAll('button')).some(b =>
                b.textContent?.includes('Sign in with Google Drive'),
            ),
        ).toBe(true)
    })
})
