import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/svelte'

// Log out (T-6093): clicking the control portalled into the SourceView header
// row POSTs /files/:provider/logout, returns to the source selector, and never
// opens the OAuth popup. Context hooks are mocked; the controller is real.
const ctx = vi.hoisted(() => ({
    setActiveSource: undefined as unknown as ReturnType<typeof vi.fn>,
    headerHost: undefined as unknown as HTMLElement,
    core: undefined as unknown as import('@useupup/core').UpupCore,
}))

vi.mock('../src/context/uploader-context', async () => {
    const { writable } = await import('svelte/store')
    return {
        useUploaderRuntime: () => ({
            serverUrl: 'http://localhost:9999',
            core: ctx.core,
        }),
        useUploaderOptions: () => ({
            icons: { LoaderIcon: () => null },
        }),
        useUploaderTheme: () => ({
            isDark: writable(false),
            slotOverrides: writable({}),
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

vi.mock('../src/context/source-view-header-extra', async () => {
    const actual = await vi.importActual<
        typeof import('../src/context/source-view-header-extra')
    >('../src/context/source-view-header-extra')
    const { writable } = await import('svelte/store')
    return {
        ...actual,
        useSourceViewHeaderExtra: () => writable(ctx.headerHost),
    }
})

import { UpupCore } from '@useupup/core'
import ServerModeDriveUploader from '../src/components/ServerModeDriveUploader.svelte'

const jsonRes = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
    })

afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
})

describe('ServerModeDriveUploader (svelte) - Log out', () => {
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

        const { container } = render(ServerModeDriveUploader, {
            provider: 'google-drive',
        })

        await vi.waitFor(() => {
            expect(
                container.querySelector(
                    '[data-testid="upup-server-drive-browser"]',
                ),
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
        const onBack = vi.fn()

        const { container } = render(ServerModeDriveUploader, {
            provider: 'google-drive',
            onBack,
        })

        await vi.waitFor(() => {
            expect(
                container.querySelector(
                    '[data-upup-slot="drive-browser-item"]',
                ),
            ).not.toBeNull()
        })
        container
            .querySelector<HTMLButtonElement>(
                '[data-upup-slot="drive-browser-item"]',
            )!
            .click()
        await vi.waitFor(() => {
            const add = Array.from(container.querySelectorAll('button')).find(
                b => b.textContent?.includes('Add files'),
            )
            expect(add?.disabled).toBe(false)
        })
        Array.from(container.querySelectorAll('button'))
            .find(b => b.textContent?.includes('Add files'))!
            .click()

        await vi.waitFor(() => {
            const error = container.querySelector(
                '[data-testid="upup-drive-error"]',
            )
            expect(error?.getAttribute('role')).toBe('alert')
            expect(error?.textContent).toContain('boom')
        })
        expect(
            container.querySelector('[data-upup-slot="drive-browser-item"]'),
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
        const { container } = render(ServerModeDriveUploader, {
            provider: 'google-drive',
            onBack,
        })

        await vi.waitFor(() => {
            expect(
                container.querySelectorAll(
                    '[data-upup-slot="drive-browser-item"]',
                ),
            ).toHaveLength(2)
        })
        for (const item of Array.from(
            container.querySelectorAll<HTMLButtonElement>(
                '[data-upup-slot="drive-browser-item"]',
            ),
        ))
            item.click()
        await vi.waitFor(() => {
            const add = Array.from(container.querySelectorAll('button')).find(
                b => b.textContent?.includes('Add files'),
            )
            expect(add?.disabled).toBe(false)
        })
        Array.from(container.querySelectorAll('button'))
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

        const { container } = render(ServerModeDriveUploader, {
            provider: 'google-drive',
        })

        await vi.waitFor(() => {
            expect(
                container.querySelector(
                    '[data-upup-slot="drive-browser-item"]',
                ),
            ).not.toBeNull()
        })
        container
            .querySelector<HTMLButtonElement>(
                '[data-upup-slot="drive-browser-item"]',
            )!
            .click()
        await vi.waitFor(() => {
            const add = Array.from(container.querySelectorAll('button')).find(
                b => b.textContent?.includes('Add files'),
            )
            expect(add?.disabled).toBe(false)
        })
        Array.from(container.querySelectorAll('button'))
            .find(b => b.textContent?.includes('Add files'))!
            .click()

        const signIn = await vi.waitFor(() => {
            const btn = Array.from(container.querySelectorAll('button')).find(
                b => b.textContent?.includes('Sign in with Google Drive'),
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
                container.querySelector('[data-testid="upup-drive-error"]')
                    ?.textContent,
            ).toContain('Popup blocked')
        })
        expect(
            Array.from(container.querySelectorAll('button')).some(b =>
                b.textContent?.includes('Sign in with Google Drive'),
            ),
        ).toBe(true)
    })
})
