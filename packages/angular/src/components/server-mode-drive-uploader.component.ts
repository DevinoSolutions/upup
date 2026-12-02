import {
    Component,
    ElementRef,
    Input,
    inject,
    OnInit,
    OnDestroy,
    Type,
    ViewChild,
} from '@angular/core'
import { NgComponentOutlet } from '@angular/common'
import { errorCodeToMessageKey, type DriveBrowserError } from '@useupup/core'
import { cn } from '@useupup/core/internal'
import { UpupStore } from '../upup-store.service'
import { SourceViewHeaderExtraService } from '../context/source-view-header-extra.service'
import {
    ServerModeDriveService,
    type ServerModeProvider,
    type ServerDriveFile,
    PROVIDER_LABEL,
} from '../services/server-mode-drive.service'
import { DriveAuthFallbackComponent } from './shared/drive-auth-fallback.component'
import { SourceViewContainerComponent } from './source-view-container.component'

/**
 * Angular port of ServerModeDriveUploader.svelte.
 *
 * Routes between two views based on server list state:
 *   - 'reauth': renders DriveAuthFallback (sign-in prompt; testid upup-server-drive-browser absent)
 *   - all other states: renders the server drive browser (data-testid="upup-server-drive-browser")
 *
 * Testid `upup-server-drive-browser` MUST be preserved byte-for-byte (live-verification + guards).
 * Double-brace {{provider}} is resolved by DriveAuthFallbackComponent via core's formatUiMessage.
 *
 * Regression guards (from vanilla's server-drive.test.ts, ported to Angular):
 *   1. 401 → state.status === 'reauth' → auth fallback rendered, browser testid absent
 *   2. ngOnDestroy calls destroy() → abort controller aborted
 *   3. ngOnDestroy calls destroy() → window 'message' listener removed
 */
@Component({
    selector: 'upup-server-mode-drive-uploader',
    standalone: true,
    providers: [ServerModeDriveService],
    imports: [
        DriveAuthFallbackComponent,
        SourceViewContainerComponent,
        NgComponentOutlet,
    ],
    template: `
        @if (svc.listState().status === 'reauth') {
            <upup-drive-auth-fallback
                [providerName]="providerLabel"
                [onRetry]="startAuth"
                [error]="authFallbackError"
                [slotName]="slotName"
            />
        } @else {
            <upup-source-view-container
                [isLoading]="isLoading"
                [slotName]="slotName"
            >
                @if (isLoading) {
                    <ng-container [ngComponentOutlet]="loader" />
                } @else {
                    @if (headerExtra?.host()) {
                        <div #extra style="display: contents">
                            <button
                                type="button"
                                [class]="logoutClass"
                                (click)="onLogout()"
                            >
                                {{ store.translations().logOut }}
                            </button>
                            <span
                                aria-hidden="true"
                                [class]="separatorClass"
                            ></span>
                        </div>
                    }
                    <div
                        data-testid="upup-server-drive-browser"
                        class="upup-grid upup-h-full upup-w-full upup-grid-rows-[auto,1fr,auto] upup-overflow-auto"
                    >
                        <!-- Header: provider label + search -->
                        <div
                            [class]="headerClass"
                            data-upup-slot="drive-browser-header"
                        >
                            <span class="upup-text-sm upup-font-medium">{{
                                providerLabel
                            }}</span>
                            <input
                                type="search"
                                name="upup-drive-search"
                                aria-label="Search"
                                [value]="svc.search()"
                                (input)="onSearchInput($event)"
                                (keydown.enter)="onSearchEnter($event)"
                                placeholder="Search&hellip;"
                                [class]="searchInputClass"
                            />
                        </div>

                        <!-- Body: file list -->
                        <div class="upup-overflow-auto upup-p-2">
                            @if (shownError) {
                                <p
                                    data-testid="upup-drive-error"
                                    data-upup-slot="drive-error"
                                    role="alert"
                                    [class]="errorClass"
                                >
                                    {{ errorMessage }}
                                </p>
                            }
                            @for (file of displayFiles; track file.id) {
                                <button
                                    type="button"
                                    data-upup-slot="drive-browser-item"
                                    [attr.data-selected]="
                                        svc.selected().has(file.id)
                                    "
                                    [class]="fileItemClass(file)"
                                    (click)="onFileClick(file)"
                                >
                                    <span
                                        class="upup-flex upup-h-[30px] upup-w-[30px] upup-flex-none upup-items-center upup-justify-center upup-rounded-[8px] upup-bg-white/[0.05]"
                                        aria-hidden="true"
                                    >
                                        @if (file.isFolder) {
                                            <svg
                                                viewBox="0 0 24 24"
                                                width="17"
                                                height="17"
                                                fill="none"
                                                stroke="#38bdf8"
                                                stroke-width="1.7"
                                                stroke-linecap="round"
                                                stroke-linejoin="round"
                                            >
                                                <path
                                                    d="M3 7a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"
                                                />
                                            </svg>
                                        } @else {
                                            <svg
                                                viewBox="0 0 24 24"
                                                width="17"
                                                height="17"
                                                fill="none"
                                                [attr.stroke]="fileIconStroke"
                                                stroke-width="1.6"
                                                stroke-linecap="round"
                                                stroke-linejoin="round"
                                            >
                                                <path
                                                    d="M6 3h8l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"
                                                />
                                                <path d="M14 3v4h4" />
                                            </svg>
                                        }
                                    </span>
                                    <span class="upup-flex-1 upup-truncate">{{
                                        file.name
                                    }}</span>
                                    @if (file.size != null && !file.isFolder) {
                                        <span
                                            class="upup-text-xs upup-opacity-60"
                                            >{{ formatBytes(file.size!) }}</span
                                        >
                                    }
                                </button>
                            }
                        </div>

                        <!-- Footer: cancel + add files -->
                        <div [class]="footerClass">
                            <button
                                type="button"
                                class="upup-text-sm upup-opacity-70 hover:upup-opacity-100"
                                (click)="onCancel()"
                            >
                                Cancel
                            </button>
                            <button
                                type="button"
                                [disabled]="
                                    svc.selected().size === 0 ||
                                    svc.isTransferring()
                                "
                                class="upup-fx-press upup-rounded-lg upup-bg-[#0ea5e9] upup-px-3 upup-py-1.5 upup-text-sm upup-font-medium upup-text-white hover:upup-bg-[#0284c7] disabled:upup-opacity-50"
                                (click)="handleTransfer()"
                            >
                                {{ addFilesLabel }}
                            </button>
                        </div>
                    </div>
                }
            </upup-source-view-container>
        }
    `,
})
export class ServerModeDriveUploaderComponent implements OnInit, OnDestroy {
    readonly store = inject(UpupStore)
    readonly svc = inject(ServerModeDriveService)
    // Optional: absent in isolated tests, in which case the Log out control
    // simply doesn't portal (same fallback as DriveBrowserHeader).
    readonly headerExtra = inject(SourceViewHeaderExtraService, {
        optional: true,
    })

    /** Log out + hairline wrapper, relocated into the SourceView header row
     *  (the same appendChild portal DriveBrowserHeader uses). */
    private movedNode: HTMLElement | null = null

    @ViewChild('extra')
    set extra(ref: ElementRef<HTMLElement> | undefined) {
        const node = ref?.nativeElement ?? null
        const host = this.headerExtra?.host() ?? null
        if (node && host) {
            host.appendChild(node)
            this.movedNode = node
        }
    }

    @Input({ required: true }) provider!: ServerModeProvider
    @Input() onBack: () => void = () => {}
    /** data-upup-slot forwarded to SourceViewContainer and DriveAuthFallback. */
    @Input() slotName: string = ''

    ngOnInit(): void {
        this.svc.init(this.provider)
        if (!this.slotName) {
            this.slotName = `drive-browser-${this.provider}`
        }
    }

    ngOnDestroy(): void {
        this.movedNode?.remove()
        this.movedNode = null
        this.svc.destroy()
    }

    onLogout(): void {
        void this.svc.signOut().then(ok => {
            if (ok) this.store.setActiveSource(undefined)
        })
    }

    get logoutClass(): string {
        const dark = this.store.isDark()
        const slotClasses = this.store.slotOverrides()
        return cn(
            'upup-hover:upup-underline upup-text-xs upup-font-medium upup-text-[#0284c7]',
            dark ? 'upup-text-[#38bdf8] dark:upup-text-[#38bdf8]' : '',
            slotClasses.driveLogoutButton,
        )
    }

    get separatorClass(): string {
        const dark = this.store.isDark()
        return cn(
            'upup-h-4 upup-w-px',
            dark ? 'upup-bg-white/15' : 'upup-bg-black/15',
        )
    }

    // ── Bound handlers ────────────────────────────────────────────

    readonly startAuth = (): void => {
        this.svc.startAuth()
    }

    /** A blocked sign-in popup leaves the person on the reauth view with the reason. */
    readonly authFallbackError = (): DriveBrowserError | undefined =>
        this.svc.authError() === 'popup-blocked'
            ? { message: 'Popup blocked', messageKey: 'popupBlocked' }
            : undefined

    // ── Computed getters ──────────────────────────────────────────

    get providerLabel(): string {
        return PROVIDER_LABEL[this.provider]
    }

    get isLoading(): boolean {
        const s = this.svc.listState().status
        return s === 'loading' || s === 'idle'
    }

    get loader(): Type<unknown> {
        return this.store.uiProps.icons.LoaderIcon as Type<unknown>
    }

    get displayFiles(): ServerDriveFile[] {
        const s = this.svc.listState()
        return s.status === 'ready' ? s.files : []
    }

    get shownError(): { message: string; code?: string | undefined } | null {
        const s = this.svc.listState()
        return s.status === 'error' ? s : this.svc.transferError()
    }

    get errorMessage(): string {
        const s = this.shownError
        if (!s) return ''
        return s.code
            ? this.store.translator(`errors.${errorCodeToMessageKey(s.code)}`, {
                  code: s.code,
                  message: s.message,
              })
            : s.message
    }

    get addFilesLabel(): string {
        if (this.svc.isTransferring()) return 'Uploading…'
        const n = this.svc.selected().size
        return `Add files${n ? ` (${n})` : ''}`
    }

    /** Non-folder file-icon stroke; folder uses a static sky stroke. */
    get fileIconStroke(): string {
        return this.store.isDark() ? '#94a3b8' : '#64748b'
    }

    // ── Class builders ────────────────────────────────────────────

    get headerClass(): string {
        const dark = this.store.isDark()
        return cn(
            'upup-flex upup-items-center upup-gap-2 upup-border-b upup-px-3 upup-py-2.5',
            dark
                ? 'upup-border-white/[0.06] upup-text-[#e2e8f0]'
                : 'upup-border-black/[0.06] upup-text-gray-800',
        )
    }

    get footerClass(): string {
        const dark = this.store.isDark()
        return cn(
            'upup-flex upup-items-center upup-justify-between upup-gap-2 upup-border-t upup-p-3',
            dark ? 'upup-border-white/[0.06]' : 'upup-border-black/[0.06]',
        )
    }

    get searchInputClass(): string {
        const dark = this.store.isDark()
        return cn(
            'upup-ml-auto upup-rounded upup-border upup-px-2 upup-py-1 upup-text-xs',
            dark
                ? 'upup-border-gray-700 upup-bg-gray-800 upup-text-gray-100'
                : 'upup-border-gray-300 upup-bg-white',
        )
    }

    get errorClass(): string {
        const dark = this.store.isDark()
        return cn(
            'upup-p-4 upup-text-sm',
            dark ? 'upup-text-red-400' : 'upup-text-red-600',
        )
    }

    fileItemClass(file: ServerDriveFile): string {
        const dark = this.store.isDark()
        const isSelected = this.svc.selected().has(file.id)
        return cn(
            'upup-fx-hover-lift upup-mb-1.5 upup-flex upup-w-full upup-items-center upup-gap-3 upup-rounded-[11px] upup-px-3 upup-py-2.5 upup-text-left upup-text-sm upup-ring-1',
            isSelected
                ? 'upup-bg-[#0ea5e9]/10 upup-ring-[#38bdf8]/35'
                : dark
                  ? 'upup-bg-white/[0.04] upup-text-[#e2e8f0] upup-ring-white/[0.06] hover:upup-bg-white/[0.07]'
                  : 'upup-bg-black/[0.03] upup-text-gray-800 upup-ring-black/[0.06] hover:upup-bg-black/[0.05]',
        )
    }

    // ── Event handlers ────────────────────────────────────────────

    onFileClick(file: ServerDriveFile): void {
        if (file.isFolder) {
            this.svc.setFolderId(file.id)
            void this.svc.list({ folderId: file.id })
        } else {
            this.svc.toggleSelected(file.id)
        }
    }

    onSearchInput(ev: Event): void {
        this.svc.setSearch((ev.target as HTMLInputElement).value)
    }

    onSearchEnter(ev: Event): void {
        void this.svc.list({ search: (ev.target as HTMLInputElement).value })
    }

    onCancel(): void {
        this.svc.transferError.set(null)
        this.onBack()
    }

    handleTransfer(): void {
        void this.svc.transfer().then(ok => {
            if (ok) this.onBack()
            this.svc.finishTransfers() // report the finished selection once, after onBack (as the other frameworks)
        })
    }

    // ── Helpers ───────────────────────────────────────────────────

    formatBytes(bytes: number): string {
        if (bytes < 1024) return `${bytes} B`
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
        if (bytes < 1024 * 1024 * 1024)
            return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
        return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`
    }
}
