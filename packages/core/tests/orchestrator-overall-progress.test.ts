import { describe, expect, it, vi } from 'vitest'
import { UpupCore } from '../src/core'
import { UploaderOrchestrator } from '../src/orchestrator/uploader-orchestrator'
import type { UploadFile } from '../src/types/upload-file'

// The bar in the footer of every framework shows `totalProgress`.

type Transfer = {
    progress: (loaded: number) => void
    store: () => void
    fail: () => void
}

function makeUploader() {
    const transfers = new Map<string, Transfer>()
    const core = new UpupCore({
        maxRetries: 0,
        uploadStrategy: {
            upload: (file, _credentials, { onProgress }) =>
                new Promise((resolve, reject) => {
                    const { name, size } = file as UploadFile
                    transfers.set(name, {
                        progress: loaded => {
                            onProgress(loaded, size)
                        },
                        store: () => {
                            resolve({ key: `stored/${name}` })
                        },
                        fail: () => {
                            reject(new Error('refused'))
                        },
                    })
                }),
        },
    })
    const orchestrator = new UploaderOrchestrator(core, {})
    orchestrator.init()
    const idOf = (name: string) =>
        [...core.files.values()].find(f => f.name === name)?.id ?? ''
    return { core, transfers, orchestrator, idOf }
}

const file = (name: string, size: number) =>
    new File(['x'.repeat(size)], name, { type: 'text/plain' })

describe('overall progress', () => {
    it('follows the bytes, and reaches 100 only when every file is stored', async () => {
        const { core, transfers, orchestrator } = makeUploader()
        const shown = () => orchestrator.getSnapshot().totalProgress
        await core.addFiles([file('small', 100), file('large', 300)])
        expect(shown()).toBe(0)

        const run = core.upload()
        await vi.waitFor(() => expect(transfers.size).toBe(2))
        transfers.get('large')?.progress(150)
        expect(shown()).toBe(37)
        transfers.get('small')?.progress(100)
        transfers.get('large')?.progress(300)
        expect(shown()).toBe(99)

        transfers.get('small')?.store()
        transfers.get('large')?.store()
        await run
        expect(shown()).toBe(100)

        orchestrator.handleCancel()
        expect(shown()).toBe(0)
        orchestrator.destroy()
        core.destroy()
    })

    it('does not count files that were removed', async () => {
        const { core, transfers, orchestrator, idOf } = makeUploader()
        await core.addFiles([file('a', 100), file('b', 100)])
        void core.upload()
        await vi.waitFor(() => expect(transfers.size).toBe(2))
        transfers.get('a')?.progress(80)
        transfers.get('b')?.progress(50)

        core.removeFile(idOf('a'))

        const { totalProgress, uploadedBytes, totalBytes } =
            orchestrator.getSnapshot()
        expect({ totalProgress, uploadedBytes, totalBytes }).toEqual({
            totalProgress: 50,
            uploadedBytes: 50,
            totalBytes: 100,
        })
        orchestrator.destroy()
        core.destroy()
    })

    it('takes the bytes of a refused file back, so Retry starts from an honest number', async () => {
        const { core, transfers, orchestrator } = makeUploader()
        await core.addFiles([file('good', 100), file('refused', 100)])
        const run = core.upload().catch(() => undefined)
        await vi.waitFor(() => expect(transfers.size).toBe(2))
        transfers.get('refused')?.progress(100)
        transfers.get('good')?.store()
        transfers.get('refused')?.fail()
        await run

        expect(orchestrator.getSnapshot()).toMatchObject({
            totalProgress: 50,
            uploadedBytes: 100,
        })
        orchestrator.destroy()
        core.destroy()
    })
})
