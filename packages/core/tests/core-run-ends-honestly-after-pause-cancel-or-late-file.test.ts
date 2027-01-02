import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpupCore } from '../src/core'
import { UploadStatus } from '../src/types/upload-status'
import type { UploadFile } from '../src/types/upload-file'

// "Every file in the run has a storage key" is what upload-all-complete
// promises, and hosts save their records from it. These runs end while a file
// is not stored, or while the person has stopped the run.

type Transfer = {
    file: UploadFile
    store: () => void
    fail: (error: Error) => void
}

/** A core whose transfers settle only when the test says so, and that ignore
 *  `signal`, like a browser SDK that cannot stop an upload. */
function makeCore() {
    const transfers: Transfer[] = []
    const core = new UpupCore({
        maxRetries: 0,
        uploadStrategy: {
            upload: file =>
                new Promise((resolve, reject) => {
                    const uploadFile = file as UploadFile
                    transfers.push({
                        file: uploadFile,
                        store: () =>
                            resolve({ key: `stored/${uploadFile.name}` }),
                        fail: reject,
                    })
                }),
        },
    })
    const allComplete = vi.fn()
    core.on('upload-all-complete', allComplete)
    const stored = vi.fn()
    core.on('upload-success', ({ file }) => stored(file.name, file.key))
    return { core, transfers, allComplete, stored }
}

const text = (name: string) => new File(['x'], name, { type: 'text/plain' })
const waitForTransfers = (transfers: Transfer[], count: number) =>
    vi.waitFor(() => expect(transfers).toHaveLength(count))
const keys = (core: UpupCore) => [...core.files.values()].map(f => f.key)

afterEach(() => {
    vi.unstubAllGlobals()
})

describe('pause while a transfer can no longer be stopped', () => {
    it('keeps the key of the file that got through and stays paused for the rest', async () => {
        const { core, transfers, allComplete, stored } = makeCore()
        await core.addFiles(['a', 'b', 'c', 'd'].map(n => text(`${n}.txt`)))
        const run = core.upload()
        await waitForTransfers(transfers, 3)

        core.pause()
        transfers.forEach(t => t.store())
        await run

        expect(core.status).toBe(UploadStatus.PAUSED)
        expect(stored).toHaveBeenCalledTimes(3)
        expect(allComplete).not.toHaveBeenCalled()

        core.resume()
        await waitForTransfers(transfers, 4)
        expect(transfers[3]?.file.name).toBe('d.txt')
        transfers[3]?.store()
        await vi.waitFor(() =>
            expect(core.status).toBe(UploadStatus.SUCCESSFUL),
        )
        expect(allComplete).toHaveBeenCalledTimes(1)
        core.destroy()
    })

    it('reports success with every key when nothing was left to stop', async () => {
        const { core, transfers, allComplete } = makeCore()
        await core.addFiles([text('a.txt')])
        const run = core.upload()
        await waitForTransfers(transfers, 1)

        core.pause()
        transfers[0]?.store()
        await run

        expect(core.status).toBe(UploadStatus.SUCCESSFUL)
        expect(keys(core)).toEqual(['stored/a.txt'])
        expect(allComplete).toHaveBeenCalledTimes(1)
        core.destroy()
    })
})

describe('pause, then every file is removed', () => {
    it('does not report an empty run as a success', async () => {
        const { core, transfers, allComplete } = makeCore()
        await core.addFiles([text('a.txt')])
        const run = core.upload()
        await waitForTransfers(transfers, 1)

        core.pause()
        core.removeAll()
        transfers[0]?.fail(new Error('aborted'))
        await run

        expect(core.status).toBe(UploadStatus.PAUSED)
        expect(allComplete).not.toHaveBeenCalled()
        core.destroy()
    })
})

describe('cancel while a transfer can no longer be stopped', () => {
    it('never reports the cancelled run as a success', async () => {
        const { core, transfers, allComplete, stored } = makeCore()
        await core.addFiles([text('a.txt')])
        const run = core.upload()
        await waitForTransfers(transfers, 1)

        core.cancel()
        transfers[0]?.store()
        await run

        expect(core.status).toBe(UploadStatus.IDLE)
        expect(stored).not.toHaveBeenCalled()
        expect(allComplete).not.toHaveBeenCalled()
        core.destroy()
    })
})

describe('pause while the presign request is under way', () => {
    it('does not start the transfer and stays paused', async () => {
        let answerPresign!: () => void
        const fetchMock = vi.fn(
            () =>
                new Promise(resolve => {
                    answerPresign = () =>
                        resolve({
                            ok: true,
                            json: async () => ({
                                key: 'k',
                                uploadUrl: 'https://storage.example/k',
                                publicUrl: '',
                                expiresIn: 60,
                            }),
                        })
                }),
        )
        vi.stubGlobal('fetch', fetchMock)
        const xhrMade = vi.fn()
        vi.stubGlobal('XMLHttpRequest', function () {
            xhrMade()
            throw new Error('no transfer may start')
        })
        const core = new UpupCore({ uploadEndpoint: '/sign', maxRetries: 0 })
        await core.addFiles([text('a.txt')])
        const run = core.upload()
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())

        core.pause()
        answerPresign()
        await run

        expect(xhrMade).not.toHaveBeenCalled()
        expect(core.status).toBe(UploadStatus.PAUSED)
        core.destroy()
    })
})

describe('a file added while the transfers are running', () => {
    it('is not reported as uploaded; the next upload() sends it and completes', async () => {
        const { core, transfers, allComplete } = makeCore()
        await core.addFiles([text('a.txt')])
        const run = core.upload()
        await waitForTransfers(transfers, 1)

        await core.addFiles([text('late.txt')])
        transfers[0]?.store()
        await run

        expect(core.status).toBe(UploadStatus.IDLE)
        expect(allComplete).not.toHaveBeenCalled()

        const second = core.upload()
        await waitForTransfers(transfers, 2)
        expect(transfers[1]?.file.name).toBe('late.txt')
        transfers[1]?.store()
        await second

        expect(keys(core)).toEqual(['stored/a.txt', 'stored/late.txt'])
        expect(allComplete).toHaveBeenCalledTimes(1)
        core.destroy()
    })
})

describe('pause during a retry', () => {
    it('ends paused, not failed, and the next retry reports the stored file', async () => {
        const { core, transfers, allComplete, stored } = makeCore()
        const failure = vi.fn()
        core.on('upload-error', failure)
        await core.addFiles([text('a.txt')])
        const run = core.upload()
        await waitForTransfers(transfers, 1)
        transfers[0]?.fail(new Error('refused'))
        await expect(run).rejects.toThrow()
        failure.mockClear()

        const retry = core.retry()
        await waitForTransfers(transfers, 2)
        core.pause()
        transfers[1]?.fail(new Error('aborted'))
        await retry

        expect(core.status).toBe(UploadStatus.PAUSED)
        expect(failure).not.toHaveBeenCalled()

        const again = core.retry()
        await waitForTransfers(transfers, 3)
        transfers[2]?.store()
        await again

        expect(stored).toHaveBeenCalledWith('a.txt', 'stored/a.txt')
        expect(core.status).toBe(UploadStatus.SUCCESSFUL)
        expect(allComplete).toHaveBeenCalledTimes(1)
        core.destroy()
    })
})
