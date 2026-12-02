/**
 * server-mode-drive.spec.ts — T14 server-mode drive regression guard suite
 *
 * Mirrors vanilla's server-drive.test.ts three guards through the Angular
 * public surface (ServerModeDriveService + ServerModeDriveUploaderComponent).
 *
 * Guard 1 — 401 → sign-in fallback:
 *   A 401 from the list endpoint puts the service into 'reauth' state, the
 *   component renders the DriveAuthFallback text (resolved {{provider}} →
 *   "Sign in with Google Drive"), and the browser testid is absent.
 *
 * Guard 2 — destroy aborts in-flight list:
 *   A hanging fetch captures the AbortSignal; destroy() must set signal.aborted.
 *
 * Guard 3 — destroy removes window 'message' listener:
 *   startAuth() arms a window 'message' listener; destroy() must call
 *   window.removeEventListener with 'message'. The internal handler reference
 *   (_authListener/_abort) are owned by the core controller and no longer
 *   exposed here; we verify the net effect through the public surface and spies.
 *
 * Strategy:
 *   - Services constructed via TestBed with a minimal UpupStore mock.
 *   - fetch is stubbed via vi.stubGlobal (same as vanilla).
 *   - No real network/OAuth fires; all state driven through public API.
 *   - Double-brace {{provider}} translations are injected into the store mock
 *     exactly as vanilla does: { authenticatePrompt: '...{{provider}}', signInWith: 'Sign in with {{provider}}' }
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { TestBed } from '@angular/core/testing'
import { signal } from '@angular/core'
import { UpupStore } from '../upup-store.service'
import { ServerModeDriveService } from './server-mode-drive.service'
import { ServerModeDriveUploaderComponent } from '../components/server-mode-drive-uploader.component'
import { EmptyIconComponent } from '../components/icons/empty-icon.component'
import { SourceViewHeaderExtraService } from '../context/source-view-header-extra.service'
import { UpupCore } from '@useupup/core'

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Minimal UpupStore mock. Double-brace translations so formatUiMessage resolves
 * {{provider}} exactly as vanilla's makeCtx does.
 *
 * Icons must be decorated @Component classes (not plain `class {}`) because
 * the loading branch renders icons.LoaderIcon via NgComponentOutlet —
 * EmptyIconComponent is the canonical no-op stub used throughout the package.
 */
function makeStoreMock() {
    return {
        serverUrl: 'http://localhost:53060',
        isDark: signal(false),
        slotOverrides: signal({
            driveHeader: '',
            driveSearchContainer: '',
            driveSearchInput: '',
            driveBody: '',
            driveFooter: '',
            driveAddFilesButton: '',
            driveCancelFilesButton: '',
            driveItemContainer: '',
            sourceView: '',
            driveLoading: '',
        }),
        translations: signal({
            authenticatePrompt: 'Sign in to {{provider}}',
            signInWith: 'Sign in with {{provider}}',
            driveLoadError: "Couldn't load files: {{message}}",
            popupBlocked: 'Popup blocked',
            logOut: 'Log out',
        }),
        uiProps: {
            icons: {
                LoaderIcon: EmptyIconComponent,
                ContainerAddMoreIcon: EmptyIconComponent,
                FileDeleteIcon: EmptyIconComponent,
                CameraCaptureIcon: EmptyIconComponent,
                CameraRotateIcon: EmptyIconComponent,
                CameraDeleteIcon: EmptyIconComponent,
            },
            allowedFileTypes: '*',
        },
        handleSetSelectedFiles: vi.fn().mockResolvedValue(undefined),
        setActiveSource: vi.fn(),
    } as unknown as UpupStore
}

/** Await until `pred()` holds, draining real timer hops (bounded ~2 s).
 *  Replaces the fixed-tick flush(): counting microtask hops broke every time
 *  the service's async chain gained a hop (already re-bumped 2→3 at P4/C8),
 *  and undici's json()/stream scheduling differs across platforms — the
 *  3-tick version passed on Windows and failed on Linux CI runners. On
 *  timeout the caller's assertion still runs and reports the real state. */
const waitFor = async (pred: () => boolean): Promise<void> => {
    const deadline = Date.now() + 2000
    while (!pred() && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 0))
    }
}

// ── Guard 1: 401 → sign-in fallback ──────────────────────────────────────────

describe('ServerModeDriveService — guard 1: 401 → reauth state', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        TestBed.resetTestingModule()
    })

    it('routes a 401 from list to reauth state (not loading/ready)', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(
                async () =>
                    new Response(
                        JSON.stringify({
                            reauth: true,
                            provider: 'google-drive',
                        }),
                        {
                            status: 401,
                            headers: { 'Content-Type': 'application/json' },
                        },
                    ),
            ),
        )

        TestBed.configureTestingModule({
            providers: [
                { provide: UpupStore, useValue: makeStoreMock() },
                ServerModeDriveService,
            ],
        })
        const svc = TestBed.inject(ServerModeDriveService)
        svc.init('google-drive')
        await waitFor(() => svc.listState().status !== 'loading')

        expect(svc.listState().status).toBe('reauth')
    })
})

describe('ServerModeDriveUploaderComponent — guard 1: 401 → auth fallback rendered, no browser testid', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        TestBed.resetTestingModule()
    })

    it('renders "Sign in with Google Drive" and NOT upup-server-drive-browser after 401', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(
                async () =>
                    new Response(
                        JSON.stringify({
                            reauth: true,
                            provider: 'google-drive',
                        }),
                        {
                            status: 401,
                            headers: { 'Content-Type': 'application/json' },
                        },
                    ),
            ),
        )

        const store = makeStoreMock()
        await TestBed.configureTestingModule({
            imports: [ServerModeDriveUploaderComponent],
            providers: [{ provide: UpupStore, useValue: store }],
        }).compileComponents()

        const fixture = TestBed.createComponent(
            ServerModeDriveUploaderComponent,
        )
        fixture.componentInstance.provider = 'google-drive'
        fixture.componentInstance.onBack = () => {}
        fixture.detectChanges()

        // Wait for the 401 round-trip to settle, then re-render
        const svc = fixture.debugElement.injector.get(ServerModeDriveService)
        await waitFor(() => svc.listState().status !== 'loading')
        fixture.detectChanges()

        const text = fixture.nativeElement.textContent as string
        // {{provider}} must resolve to "Google Drive" — double-brace, not single-brace
        expect(text).toContain('Sign in with Google Drive')
        expect(text).not.toContain('{{provider}}')

        // The browser testid must be absent when in reauth state
        expect(
            fixture.nativeElement.querySelector(
                '[data-testid="upup-server-drive-browser"]',
            ),
        ).toBeNull()
    })
})

// ── Guard 2: destroy aborts in-flight list ────────────────────────────────────

describe('ServerModeDriveService — guard 2: destroy aborts in-flight list request', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        TestBed.resetTestingModule()
    })

    it('destroy() sets signal.aborted on the captured AbortSignal', async () => {
        let captured: AbortSignal | undefined
        vi.stubGlobal(
            'fetch',
            vi.fn((_url: string, init: RequestInit) => {
                captured = init.signal as AbortSignal
                return new Promise<Response>(() => {
                    /* never resolves — simulates hanging request */
                })
            }),
        )

        TestBed.configureTestingModule({
            providers: [
                { provide: UpupStore, useValue: makeStoreMock() },
                ServerModeDriveService,
            ],
        })
        const svc = TestBed.inject(ServerModeDriveService)
        svc.init('google-drive')

        // Let the fetch call fire (init is async)
        await waitFor(() => captured !== undefined)

        expect(captured).toBeTruthy()
        expect(captured!.aborted).toBe(false)

        svc.destroy()

        expect(captured!.aborted).toBe(true)
    })
})

// ── Guard 3: destroy removes window 'message' listener ────────────────────────
//
// NOTE: The internal _authListener and _abort getters were removed from the
// service — the abort/listener guards are now owned and tested by the core
// controller (server-mode-drive-controller.test.ts). We test the net effect
// here: that destroy() causes window.removeEventListener to be called with the
// 'message' event type, which confirms the listener is torn down.

describe('ServerModeDriveService — guard 3: destroy removes window message listener (leak-fix)', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        TestBed.resetTestingModule()
    })

    it('destroy() calls window.removeEventListener("message", ...) after startAuth', async () => {
        // Stub fetch to return 401 so state transitions to 'reauth'
        vi.stubGlobal(
            'fetch',
            vi.fn(
                async () =>
                    new Response(
                        JSON.stringify({
                            reauth: true,
                            provider: 'google-drive',
                        }),
                        {
                            status: 401,
                            headers: { 'Content-Type': 'application/json' },
                        },
                    ),
            ),
        )
        // Stub window.open so startAuth doesn't actually open a browser window
        vi.spyOn(window, 'open').mockReturnValue({ closed: false } as Window)

        const addSpy = vi.spyOn(window, 'addEventListener')
        const removeSpy = vi.spyOn(window, 'removeEventListener')

        TestBed.configureTestingModule({
            providers: [
                { provide: UpupStore, useValue: makeStoreMock() },
                ServerModeDriveService,
            ],
        })
        const svc = TestBed.inject(ServerModeDriveService)
        svc.init('google-drive')
        await waitFor(() => svc.listState().status !== 'loading')

        // Must be in 'reauth' state before startAuth makes sense
        expect(svc.listState().status).toBe('reauth')

        // startAuth() opens the popup and arms the window 'message' listener
        svc.startAuth()

        // Confirm that a 'message' listener was registered
        const msgAddCall = addSpy.mock.calls.find(
            ([type]) => type === 'message',
        )
        expect(msgAddCall).toBeTruthy()
        const handler = msgAddCall![1] as EventListenerOrEventListenerObject

        // destroy() must remove the message listener
        svc.destroy()

        expect(removeSpy).toHaveBeenCalledWith('message', handler)
    })
})

// ── Parity guard: startAuth de-dups the re-auth message listener ──────────────
//
// NOTE: We verify the de-dup behavior through spies rather than via the removed
// _authListener getter. The core controller owns this logic and tests it directly
// in server-mode-drive-controller.test.ts. Here we confirm the Angular service
// delegates correctly: a second startAuth() removes the prior listener before
// arming a new one, observable via the window spy call sequence.

describe('ServerModeDriveService — startAuth() de-dups the re-auth message listener (vanilla parity)', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        TestBed.resetTestingModule()
    })

    it('removes the prior message listener before arming a new one on a second startAuth()', async () => {
        // 401 so state → 'reauth'; window.open mocked so no real popup opens
        vi.stubGlobal(
            'fetch',
            vi.fn(
                async () =>
                    new Response(
                        JSON.stringify({
                            reauth: true,
                            provider: 'google-drive',
                        }),
                        {
                            status: 401,
                            headers: { 'Content-Type': 'application/json' },
                        },
                    ),
            ),
        )
        vi.spyOn(window, 'open').mockReturnValue({ closed: false } as Window)

        const addSpy = vi.spyOn(window, 'addEventListener')
        const removeSpy = vi.spyOn(window, 'removeEventListener')

        TestBed.configureTestingModule({
            providers: [
                { provide: UpupStore, useValue: makeStoreMock() },
                ServerModeDriveService,
            ],
        })
        const svc = TestBed.inject(ServerModeDriveService)
        svc.init('google-drive')
        await waitFor(() => svc.listState().status !== 'loading')
        expect(svc.listState().status).toBe('reauth')

        // First startAuth() arms listener #1
        svc.startAuth()
        const firstMsgAdd = addSpy.mock.calls.find(
            ([type]) => type === 'message',
        )
        expect(firstMsgAdd).toBeTruthy()
        const firstHandler =
            firstMsgAdd![1] as EventListenerOrEventListenerObject

        // Clear the removeEventListener spy history so we can prove the de-dup on call #2
        removeSpy.mockClear()

        // Second startAuth() (e.g. a double-click before the popup closes) must FIRST
        // remove the prior listener, THEN arm a new one — matches vanilla's ordering.
        svc.startAuth()

        // The first handler must have been removed before the second listener was added
        expect(removeSpy).toHaveBeenCalledWith('message', firstHandler)

        // A second 'message' addEventListener call must have been made
        const messageAddCalls = addSpy.mock.calls.filter(
            ([type]) => type === 'message',
        )
        expect(messageAddCalls.length).toBe(2)
        const secondHandler =
            messageAddCalls[1]![1] as EventListenerOrEventListenerObject
        expect(secondHandler).not.toBe(firstHandler)
    })
})

// ── Log out (T-6093) ──────────────────────────────────────────────────────────

describe('ServerModeDriveUploaderComponent — Log out', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        TestBed.resetTestingModule()
    })

    it('POSTs /files/:provider/logout, returns to the selector and never opens the OAuth popup', async () => {
        const calls: Array<{ url: string; method: string }> = []
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init?: { method?: string }) => {
                calls.push({ url, method: init?.method ?? 'GET' })
                const json = (status: number, body: unknown) =>
                    new Response(JSON.stringify(body), {
                        status,
                        headers: { 'Content-Type': 'application/json' },
                    })
                if (url.endsWith('/logout')) return json(200, { ok: true })
                return json(200, {
                    files: [{ id: '1', name: 'a.txt', isFolder: false }],
                })
            }),
        )
        const open = vi.spyOn(window, 'open').mockReturnValue(null)
        const headerHost = document.createElement('span')
        document.body.appendChild(headerHost)
        const store = makeStoreMock()

        await TestBed.configureTestingModule({
            imports: [ServerModeDriveUploaderComponent],
            providers: [
                { provide: UpupStore, useValue: store },
                {
                    provide: SourceViewHeaderExtraService,
                    useValue: { host: signal(headerHost) },
                },
            ],
        }).compileComponents()

        const fixture = TestBed.createComponent(
            ServerModeDriveUploaderComponent,
        )
        fixture.componentInstance.provider = 'google-drive'
        fixture.componentInstance.onBack = () => {}
        fixture.detectChanges()
        const svc = fixture.debugElement.injector.get(ServerModeDriveService)
        await waitFor(() => svc.listState().status === 'ready')
        fixture.detectChanges()

        const logout = headerHost.querySelector('button')
        expect(logout?.textContent?.trim()).toBe('Log out')
        logout!.click()
        await waitFor(() => calls.some(c => c.url.endsWith('/logout')))
        await waitFor(
            () =>
                (store.setActiveSource as ReturnType<typeof vi.fn>).mock.calls
                    .length > 0,
        )

        expect(
            calls.filter(
                c =>
                    c.method === 'POST' &&
                    c.url ===
                        'http://localhost:53060/files/google-drive/logout',
            ),
        ).toHaveLength(1)
        expect(store.setActiveSource).toHaveBeenCalledWith(undefined)
        expect(open).not.toHaveBeenCalled()
        headerHost.remove()
    })

    it('a failed transfer stays in the view: error shown, list kept, no onBack', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string) => {
                const json = (status: number, body: unknown) =>
                    new Response(JSON.stringify(body), {
                        status,
                        headers: { 'Content-Type': 'application/json' },
                    })
                if (url.endsWith('/transfer'))
                    return json(500, { error: 'boom' })
                return json(200, {
                    files: [{ id: '1', name: 'a.txt', isFolder: false }],
                })
            }),
        )
        const onBack = vi.fn()

        await TestBed.configureTestingModule({
            imports: [ServerModeDriveUploaderComponent],
            providers: [{ provide: UpupStore, useValue: makeStoreMock() }],
        }).compileComponents()

        const fixture = TestBed.createComponent(
            ServerModeDriveUploaderComponent,
        )
        fixture.componentInstance.provider = 'google-drive'
        fixture.componentInstance.onBack = onBack
        fixture.detectChanges()
        const svc = fixture.debugElement.injector.get(ServerModeDriveService)
        await waitFor(() => svc.listState().status === 'ready')
        fixture.detectChanges()

        const el = fixture.nativeElement as HTMLElement
        el.querySelector<HTMLButtonElement>(
            '[data-upup-slot="drive-browser-item"]',
        )!.click()
        fixture.detectChanges()
        ;[...el.querySelectorAll('button')]
            .find(b => b.textContent?.includes('Add files'))!
            .click()
        await waitFor(() => svc.transferError() !== null)
        fixture.detectChanges()

        const error = el.querySelector('[data-testid="upup-drive-error"]')
        expect(error?.getAttribute('role')).toBe('alert')
        expect(error?.textContent).toContain('boom')
        expect(
            el.querySelector('[data-upup-slot="drive-browser-item"]'),
        ).not.toBeNull()
        expect(onBack).not.toHaveBeenCalled()
    })

    it('reports a 2-file selection ONCE with both files (upload-all-complete)', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init?: { body?: string }) => {
                const json = (status: number, body: unknown) =>
                    new Response(JSON.stringify(body), {
                        status,
                        headers: { 'Content-Type': 'application/json' },
                    })
                if (url.endsWith('/transfer')) {
                    const { fileId, fileName } = JSON.parse(init!.body!) as {
                        fileId: string
                        fileName: string
                    }
                    return json(200, {
                        key: `uploads/${fileId}`,
                        name: fileName,
                        size: 3,
                        type: 'text/plain',
                    })
                }
                return json(200, {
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
        const core = new UpupCore({})
        const done = vi.fn()
        core.on('upload-all-complete', done)
        const store = Object.assign(makeStoreMock(), { core })

        TestBed.configureTestingModule({
            providers: [
                { provide: UpupStore, useValue: store },
                ServerModeDriveService,
            ],
        })
        const svc = TestBed.inject(ServerModeDriveService)
        svc.init('google-drive')
        await waitFor(() => svc.listState().status === 'ready')
        svc.toggleSelected('f1')
        svc.toggleSelected('f2')

        expect(await svc.transfer()).toBe(true)
        svc.finishTransfers()

        expect(done).toHaveBeenCalledTimes(1)
        expect(
            (done.mock.calls[0]![0] as Array<{ key: string }>)
                .map(f => f.key)
                .sort(),
        ).toEqual(['uploads/f1', 'uploads/f2'])
    })

    it('reports the batch AFTER onBack, in the same order as the other frameworks', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string, init?: { body?: string }) => {
                const json = (status: number, body: unknown) =>
                    new Response(JSON.stringify(body), {
                        status,
                        headers: { 'Content-Type': 'application/json' },
                    })
                if (url.endsWith('/transfer')) {
                    const { fileId, fileName } = JSON.parse(init!.body!) as {
                        fileId: string
                        fileName: string
                    }
                    return json(200, {
                        key: `uploads/${fileId}`,
                        name: fileName,
                        size: 3,
                        type: 'text/plain',
                    })
                }
                return json(200, {
                    files: [{ id: 'f1', name: 'a.txt', isFolder: false }],
                })
            }),
        )
        const core = new UpupCore({})
        const order: string[] = []
        core.on('upload-all-complete', () => order.push('complete'))

        await TestBed.configureTestingModule({
            imports: [ServerModeDriveUploaderComponent],
            providers: [
                {
                    provide: UpupStore,
                    useValue: Object.assign(makeStoreMock(), { core }),
                },
            ],
        }).compileComponents()
        const fixture = TestBed.createComponent(
            ServerModeDriveUploaderComponent,
        )
        fixture.componentInstance.provider = 'google-drive'
        fixture.componentInstance.onBack = () => order.push('back')
        fixture.detectChanges()
        const svc = fixture.debugElement.injector.get(ServerModeDriveService)
        await waitFor(() => svc.listState().status === 'ready')
        svc.toggleSelected('f1')

        fixture.componentInstance.handleTransfer()
        await waitFor(() => order.length >= 2)

        expect(order).toEqual(['back', 'complete'])
    })
})

describe('ServerModeDriveUploaderComponent: transfer 401 {reauth:true} never opens a popup after the await', () => {
    afterEach(() => {
        vi.restoreAllMocks()
        vi.unstubAllGlobals()
        TestBed.resetTestingModule()
    })

    it('shows Sign-in without calling window.open; its click opens once and a blocked popup keeps the button', async () => {
        vi.stubGlobal(
            'fetch',
            vi.fn(async (url: string) =>
                url.endsWith('/transfer')
                    ? new Response(JSON.stringify({ reauth: true }), {
                          status: 401,
                          headers: { 'Content-Type': 'application/json' },
                      })
                    : new Response(
                          JSON.stringify({
                              files: [
                                  { id: '1', name: 'a.txt', isFolder: false },
                              ],
                          }),
                          {
                              status: 200,
                              headers: { 'Content-Type': 'application/json' },
                          },
                      ),
            ),
        )
        const open = vi.spyOn(window, 'open').mockReturnValue(null)

        await TestBed.configureTestingModule({
            imports: [ServerModeDriveUploaderComponent],
            providers: [{ provide: UpupStore, useValue: makeStoreMock() }],
        }).compileComponents()
        const fixture = TestBed.createComponent(
            ServerModeDriveUploaderComponent,
        )
        fixture.componentInstance.provider = 'google-drive'
        fixture.componentInstance.onBack = () => {}
        fixture.detectChanges()
        const svc = fixture.debugElement.injector.get(ServerModeDriveService)
        await waitFor(() => svc.listState().status === 'ready')
        fixture.detectChanges()

        const el = fixture.nativeElement as HTMLElement
        const buttons = () => [...el.querySelectorAll('button')]
        buttons()
            .find(
                b => b.getAttribute('data-upup-slot') === 'drive-browser-item',
            )!
            .click()
        fixture.detectChanges()
        buttons()
            .find(b => b.textContent?.includes('Add files'))!
            .click()
        await waitFor(() => svc.listState().status === 'reauth')
        fixture.detectChanges()

        const signIn = buttons().find(b =>
            b.textContent?.includes('Sign in with Google Drive'),
        )
        expect(signIn).toBeDefined()
        // The transfer POST was a network wait: no popup may start from it.
        expect(open).not.toHaveBeenCalled()

        signIn!.click()
        expect(open).toHaveBeenCalledTimes(1)
        fixture.detectChanges()
        expect(
            el.querySelector('[data-testid="upup-drive-error"]')?.textContent,
        ).toContain('Popup blocked')
        expect(
            buttons().some(b =>
                b.textContent?.includes('Sign in with Google Drive'),
            ),
        ).toBe(true)
    })
})
