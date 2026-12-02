import { UpupNetworkError } from '../errors'
import { FileSource } from '../types/file-source'
import { fileSizeInBytes } from '../validate-file-restrictions'
import type { UpupCore } from '../core'
import type { ObservableController } from './types'

export type ServerModeProvider =
    'google-drive' | 'one-drive' | 'dropbox' | 'box'

export interface ServerDriveFile {
    id: string
    name: string
    size?: number
    mimeType?: string
    thumbnailUrl?: string
    isFolder: boolean
    modifiedAt?: string
}

export type ServerDriveListState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'ready'; files: ServerDriveFile[] }
    | { status: 'reauth' }
    | { status: 'error'; message: string; code?: string }

export type ServerDriveTransferResult =
    | { status: 'ok'; result: unknown }
    | { status: 'reauth' }
    | { status: 'error'; message: string; code?: string }

export interface ServerDriveSnapshot {
    state: ServerDriveListState
    /**
     * Why the last sign-in attempt left the person on the `reauth` view: the
     * browser refused the OAuth popup. The views show it next to the Sign-in
     * button (a retry from a click can still open it). Cleared when the next
     * attempt opens its popup, or when the next list starts.
     */
    authError?: 'popup-blocked' | undefined
    folderId: string | undefined
    search: string
}

export interface ServerModeDriveDeps {
    provider: ServerModeProvider
    /** Getter so the controller never reads a runtime global at construction. */
    serverUrl: () => string | undefined
    /** Owning core; a successful transfer registers the stored file on it. */
    core?:
        | (() =>
              | Pick<
                    UpupCore,
                    | 'addTransferredFile'
                    | 'checkTransferredFile'
                    | 'options'
                    | 'emit'
                    | 'files'
                >
              | null
              | undefined)
        | undefined
}

// The `{error}` of a JSON error body, else the raw text, else the status.
function errorText(text: string, status: number): string {
    try {
        const body = JSON.parse(text) as { error?: unknown } | null
        if (typeof body?.error === 'string') return body.error
    } catch {
        // upup-catch: a non-JSON body is shown as-is.
    }
    return text || `${status}`
}

const PROVIDER_SOURCE: Record<ServerModeProvider, FileSource> = {
    'google-drive': FileSource.GOOGLE_DRIVE,
    'one-drive': FileSource.ONE_DRIVE,
    dropbox: FileSource.DROPBOX,
    box: FileSource.BOX,
}

export class ServerModeDriveController implements ObservableController<ServerDriveSnapshot> {
    private snapshot: ServerDriveSnapshot = {
        state: { status: 'idle' },
        folderId: undefined,
        search: '',
    }
    private listeners = new Set<() => void>()
    private abort: AbortController | null = null
    private authListener: ((ev: MessageEvent) => void) | null = null

    constructor(private deps: ServerModeDriveDeps) {
        this.list = this.list.bind(this)
        this.refresh = this.refresh.bind(this)
        this.transfer = this.transfer.bind(this)
        this.startAuth = this.startAuth.bind(this)
        this.signOut = this.signOut.bind(this)
    }

    subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
    }

    getSnapshot = (): ServerDriveSnapshot => this.snapshot

    private setState(p: Partial<ServerDriveSnapshot>): void {
        this.snapshot = { ...this.snapshot, ...p }
        this.listeners.forEach(fn => {
            fn()
        })
    }

    /** Initial list. Call on mount. */
    init(): void {
        void this.list()
    }

    async list(opts?: { folderId?: string; search?: string }): Promise<void> {
        const serverUrl = this.deps.serverUrl()
        if (!serverUrl) {
            this.setState({
                state: {
                    status: 'error',
                    message: 'Server Mode requires `serverUrl` prop',
                },
            })
            return
        }
        this.abort?.abort()
        const ac = new AbortController()
        this.abort = ac
        this.setState({ state: { status: 'loading' }, authError: undefined })

        const params = new URLSearchParams()
        const nextFolder = opts?.folderId ?? this.snapshot.folderId
        const nextSearch = opts?.search ?? this.snapshot.search
        if (nextFolder) params.set('folderId', nextFolder)
        if (nextSearch) params.set('search', nextSearch)

        try {
            const res = await fetch(
                `${serverUrl}/files/${this.deps.provider}${params.toString() ? `?${params}` : ''}`,
                { credentials: 'include', signal: ac.signal },
            )
            if (res.status === 401) {
                // Drive-token 401 (server's tokenStore has no/expired provider token)
                // means "reconnect Drive"; an app-level 401 (e.g. config.auth denied
                // the request) is a DIFFERENT failure and must not show the reconnect
                // prompt (F-427). The server signals the former with {reauth:true}
                // on that exact response; anything else on a 401 is app-auth.
                const body = (await res
                    .clone()
                    .json()
                    .catch(() => ({}))) as { reauth?: boolean; error?: string }
                if (body.reauth) {
                    this.setState({ state: { status: 'reauth' } })
                } else {
                    this.setState({
                        state: {
                            status: 'error',
                            message: body.error ?? 'Unauthorized',
                            code: 'UNAUTHENTICATED',
                        },
                    })
                }
                return
            }
            if (!res.ok) {
                const text = await res.text().catch(() => '')
                throw new UpupNetworkError(text || `${res.status}`, res.status)
            }
            const data = (await res.json()) as { files: ServerDriveFile[] }
            this.setState({ state: { status: 'ready', files: data.files } })
        } catch (err) {
            // upup-catch: a failed drive list is surfaced to the user via the
            // 'error' list state (message rendered in the drive browser), not
            // swallowed; AbortError is the expected outcome of a superseded list.
            if ((err as Error).name === 'AbortError') return
            this.setState({
                state: { status: 'error', message: (err as Error).message },
            })
        } finally {
            if (this.abort === ac) this.abort = null
        }
    }

    refresh(opts?: { folderId?: string; search?: string }): Promise<void> {
        return this.list(opts)
    }

    async transfer(file: ServerDriveFile): Promise<ServerDriveTransferResult> {
        const serverUrl = this.deps.serverUrl()
        if (!serverUrl)
            return {
                status: 'error',
                message: 'Server Mode requires `serverUrl` prop',
            }
        // Restrictions are checked BEFORE the round-trip so a rejected file is
        // never stored. No `code`: the views would show a generic message.
        const violation = this.deps.core?.()?.checkTransferredFile({
            name: file.name,
            size: file.size,
            type: file.mimeType,
            driveId: this.driveId(file),
        })
        if (violation) return { status: 'error', message: violation.message }
        try {
            const res = await fetch(
                `${serverUrl}/files/${this.deps.provider}/transfer`,
                {
                    method: 'POST',
                    credentials: 'include',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        fileId: file.id,
                        fileName: file.name,
                        size: file.size,
                        mimeType: file.mimeType,
                        // Lets the server refuse before storing (T-7058).
                        restrictions: this.restrictions(),
                    }),
                },
            )
            if (res.status === 401) {
                // Same reauth-vs-app-auth distinction as list() above (F-427): only
                // a body-flagged {reauth:true} means "reconnect Drive".
                const body = (await res
                    .clone()
                    .json()
                    .catch(() => ({}))) as { reauth?: boolean; error?: string }
                if (body.reauth) return { status: 'reauth' }
                return {
                    status: 'error',
                    message: body.error ?? 'Unauthorized',
                    code: 'UNAUTHENTICATED',
                }
            }
            if (!res.ok) {
                const text = await res.text().catch(() => '')
                return {
                    status: 'error',
                    message: errorText(text, res.status),
                }
            }
            const result: unknown = await res.json()
            try {
                // Stored, but the real size/type may break a restriction.
                const rejected = this.registerTransferred(file, result)
                if (rejected) return { status: 'error', message: rejected }
            } catch (err) {
                // upup-catch: stored, but core can't take the row (destroyed
                // mid-transfer): still ok, reported not swallowed.
                console.warn(
                    'upup: transferred file stored but not registered on core',
                    err,
                )
            }
            return { status: 'ok', result }
        } catch (err) {
            // upup-catch: transfer failures are returned to the caller as a typed
            // { status: 'error' } result (surfaced in the UI), not swallowed.
            return { status: 'error', message: (err as Error).message }
        }
    }

    // The uploader's own limits, sent so the server can refuse before storing.
    private restrictions() {
        const o = this.deps.core?.()?.options
        return o?.maxFileSize || o?.allowedFileTypes
            ? {
                  maxFileSize: o.maxFileSize && fileSizeInBytes(o.maxFileSize),
                  accept: o.allowedFileTypes,
              }
            : undefined
    }

    // Files registered since the last finishTransfers().
    private transferred = 0

    // End of a selection: report the completed set ONCE, like a normal run
    // (upload-all-complete with every file), not once per transferred file.
    finishTransfers(): void {
        const core = this.deps.core?.()
        if (!core || !this.transferred) return
        this.transferred = 0
        const all = [...core.files.values()]
        if (all.length && all.every(f => f.key != null))
            core.emit('upload-all-complete', all)
    }

    private driveId(file: ServerDriveFile): string {
        return `${this.deps.provider}:${file.id}`
    }

    // Register the stored file on core; returns the restriction message if refused.
    private registerTransferred(
        file: ServerDriveFile,
        result: unknown,
    ): string | null {
        const core = this.deps.core?.()
        const r = result as
            | {
                  key?: string
                  name?: string
                  size?: number
                  type?: string
                  url?: string
              }
            | null
            | undefined
        if (!core || !r || typeof r.key !== 'string') return null
        const info = {
            name: r.name ?? file.name,
            size: r.size ?? file.size ?? 0,
            type: r.type ?? file.mimeType ?? '',
            key: r.key,
            url: r.url,
            source: PROVIDER_SOURCE[this.deps.provider],
            driveId: this.driveId(file),
        }
        const violation = core.checkTransferredFile(info)
        if (violation) return violation.message
        if (core.addTransferredFile(info)) this.transferred++
        return null
    }

    // Drop THIS user's server-held tokens. True on success, snapshot untouched:
    // the caller leaves the view (not `requestReauth()`, whose React view
    // auto-opens the OAuth popup while the click's activation is still live).
    // Failure shows the error view and resolves false.
    async signOut(): Promise<boolean> {
        const serverUrl = this.deps.serverUrl()
        if (!serverUrl) return false
        try {
            const res = await fetch(
                `${serverUrl}/files/${this.deps.provider}/logout`,
                { method: 'POST', credentials: 'include' },
            )
            // 401: no session to drop - already logged out.
            if (res.ok || res.status === 401) return true
            const text = await res.text().catch(() => '')
            this.setError(errorText(text, res.status))
        } catch (err) {
            // upup-catch: a failed disconnect is surfaced via the 'error' list
            // state (rendered in the drive browser), not swallowed.
            this.setError((err as Error).message)
        }
        return false
    }

    startAuth(): void {
        const serverUrl = this.deps.serverUrl()
        if (!serverUrl) return
        if (this.authListener) {
            window.removeEventListener('message', this.authListener)
            this.authListener = null
        }
        const popup = window.open(
            `${serverUrl}/auth/${this.deps.provider}`,
            'upup-oauth',
            'width=600,height=700',
        )
        if (!popup) {
            // Not a dead end: the reauth view keeps its Sign-in button, whose
            // click can open the popup, and shows why this attempt did not.
            this.setState({
                state: { status: 'reauth' },
                authError: 'popup-blocked',
            })
            return
        }
        if (this.snapshot.authError) this.setState({ authError: undefined })
        const onMessage = (ev: MessageEvent) => {
            const data = ev.data as
                { type?: string; provider?: string } | undefined
            if (
                data?.type === 'upup:oauth-success' &&
                data.provider === this.deps.provider
            ) {
                window.removeEventListener('message', onMessage)
                if (this.authListener === onMessage) this.authListener = null
                void this.list()
            }
        }
        this.authListener = onMessage
        window.addEventListener('message', onMessage)
    }

    setFolderId(id: string | undefined): void {
        this.setState({ folderId: id })
    }
    setSearch(s: string): void {
        this.setState({ search: s })
    }

    /**
     * Force the reauth view (used by batch consumers on a transfer 401). Never
     * opens the OAuth popup: a transfer 401 arrives after a network wait, when
     * the click's user activation may be gone, so the view's Sign-in button
     * (a click) is what calls `startAuth()`.
     */
    requestReauth(): void {
        this.setState({ state: { status: 'reauth' }, authError: undefined })
    }
    /** Force the error view (used by batch consumers on a transfer failure). */
    setError(message: string): void {
        this.setState({ state: { status: 'error', message } })
    }

    destroy(): void {
        this.abort?.abort()
        this.abort = null
        if (this.authListener) {
            window.removeEventListener('message', this.authListener)
            this.authListener = null
        }
        this.listeners.clear()
    }
}
