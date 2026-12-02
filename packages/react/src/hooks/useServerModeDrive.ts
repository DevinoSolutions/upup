import { useEffect, useRef, useSyncExternalStore } from 'react'
import { ServerModeDriveController } from '@useupup/core/internal'
import type {
    ServerDriveSnapshot,
    ServerDriveTransferResult,
} from '@useupup/core/internal'
import type { ServerModeProvider, ServerDriveFile } from '@useupup/core'
import { useUploaderRuntime } from '../context/UploaderContext'

// Re-export so existing consumers that imported these from this module keep working.
export type { ServerModeProvider, ServerDriveFile }

export function useServerModeDrive(provider: ServerModeProvider): {
    state: ServerDriveSnapshot['state']
    authError: ServerDriveSnapshot['authError']
    folderId: ServerDriveSnapshot['folderId']
    setFolderId: (id: string | undefined) => void
    search: ServerDriveSnapshot['search']
    setSearch: (s: string) => void
    refresh: (opts?: { folderId?: string; search?: string }) => Promise<void>
    transfer: (file: ServerDriveFile) => Promise<ServerDriveTransferResult>
    startAuth: () => void
    requestReauth: () => void
    signOut: () => Promise<boolean>
    finishTransfers: () => void
} {
    const { serverUrl, core } = useUploaderRuntime()
    const latest = useRef({ serverUrl, core })
    latest.current = { serverUrl, core }

    const controllerRef = useRef<ServerModeDriveController | undefined>(
        undefined,
    )
    if (!controllerRef.current) {
        controllerRef.current = new ServerModeDriveController({
            provider,
            serverUrl: () => latest.current.serverUrl,
            core: () => latest.current.core,
        })
    }
    const controller = controllerRef.current

    const snap = useSyncExternalStore(
        controller.subscribe,
        controller.getSnapshot,
    )

    useEffect(() => {
        controller.init()
        return () => {
            controller.destroy()
        }
    }, [controller])

    return {
        state: snap.state,
        authError: snap.authError,
        folderId: snap.folderId,
        setFolderId: (id: string | undefined) => {
            controller.setFolderId(id)
            void controller.refresh()
        },
        search: snap.search,
        setSearch: (s: string) => {
            controller.setSearch(s)
            void controller.refresh()
        },
        refresh: (opts?: { folderId?: string; search?: string }) =>
            controller.refresh(opts),
        transfer: (file: ServerDriveFile) => controller.transfer(file),
        startAuth: () => {
            controller.startAuth()
        },
        requestReauth: () => {
            controller.requestReauth()
        },
        signOut: () => controller.signOut(),
        finishTransfers: () => {
            controller.finishTransfers()
        },
    }
}
