import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpupCore } from '../src/core'
import * as buildAutoPipelineModule from '../src/pipeline/build-auto-pipeline'
import {
    reviveCrashRecoverySnapshot,
    serializeCrashRecovery,
} from '../src/crash-recovery-serializer'
import type { PipelineStep } from '../src/contracts'
import { UploadStatus } from '../src/types/upload-status'
import type { UploadFile } from '../src/types/upload-file'

// With `stripExifData` the processing step is what takes the location out of a
// photo. No run may send a file that has not been through it.

type Transfer = { name: string; processed: number; store: () => void }

/** A core with one step that counts its passes over each file, and transfers
 *  that end only when the test says so. */
function makeCore() {
    const transfers: Transfer[] = []
    const failOnce = new Set<string>()
    let beforeStepEnds: () => Promise<void> | void = () => undefined
    const step: PipelineStep = {
        name: 'count',
        process: async file => {
            if (failOnce.delete(file.name)) throw new Error('step failed')
            await beforeStepEnds()
            const { processedSize = 0 } = file.metadata
            file.metadata = {
                ...file.metadata,
                processedSize: processedSize + 1,
            }
            return file
        },
    }
    const core = new UpupCore({
        maxRetries: 0,
        pipeline: [step],
        uploadStrategy: {
            upload: (file, _credentials, { signal }) =>
                new Promise((resolve, reject) => {
                    const { name, metadata } = file as UploadFile
                    signal.addEventListener('abort', () =>
                        reject(new Error('aborted')),
                    )
                    transfers.push({
                        name,
                        processed: metadata.processedSize ?? 0,
                        store: () => resolve({ key: `stored/${name}` }),
                    })
                }),
        },
    })
    return {
        core,
        transfers,
        failOnce,
        duringStep: (action: () => Promise<void> | void) => {
            beforeStepEnds = action
        },
        sent: () => transfers.map(t => `${t.name}:${t.processed}`),
    }
}

const photo = (name: string) => new File(['x'], name, { type: 'image/jpeg' })
const waitForTransfers = (transfers: Transfer[], count: number) =>
    vi.waitFor(() => expect(transfers).toHaveLength(count))

afterEach(() => {
    vi.restoreAllMocks()
})

describe('every file is processed exactly once before it is sent', () => {
    it('a photo added while the upload is paused', async () => {
        const { core, transfers, sent } = makeCore()
        await core.addFiles([photo('a.jpg')])
        const run = core.upload()
        await waitForTransfers(transfers, 1)
        core.pause()
        await run

        await core.addFiles([photo('b.jpg')])
        core.resume()
        await waitForTransfers(transfers, 3)

        expect(sent()).toEqual(['a.jpg:1', 'a.jpg:1', 'b.jpg:1'])
        transfers.slice(1).forEach(t => t.store())
        await vi.waitFor(() =>
            expect(core.status).toBe(UploadStatus.SUCCESSFUL),
        )
        core.destroy()
    })

    it('a file whose step failed, when the person presses Retry', async () => {
        const { core, transfers, failOnce, sent } = makeCore()
        await core.addFiles([photo('a.jpg')])
        failOnce.add('a.jpg')
        await expect(core.upload()).rejects.toThrow('step failed')

        const run = core.retry()
        await waitForTransfers(transfers, 1)
        transfers[0]?.store()
        await run

        expect(sent()).toEqual(['a.jpg:1'])
        expect(core.status).toBe(UploadStatus.SUCCESSFUL)
        core.destroy()
    })

    it('a photo added while the others are being processed', async () => {
        const { core, transfers, duringStep, sent } = makeCore()
        await core.addFiles([photo('a.jpg')])
        duringStep(async () => {
            duringStep(() => undefined)
            await core.addFiles([photo('b.jpg')])
        })
        const run = core.upload()
        await waitForTransfers(transfers, 2)
        transfers.forEach(t => t.store())
        await run

        expect(sent()).toEqual(['a.jpg:1', 'b.jpg:1'])
        core.destroy()
    })

    it('a file that is replaced after it was processed', async () => {
        const { core, transfers, sent } = makeCore()
        await core.addFiles([photo('a.jpg')])
        const run = core.upload()
        await waitForTransfers(transfers, 1)
        core.pause()
        await run

        const [id = ''] = core.files.keys()
        core.replaceFile(id, photo('edited.jpg'))
        core.resume()
        await waitForTransfers(transfers, 2)

        expect(sent()).toEqual(['a.jpg:1', 'edited.jpg:1'])
        core.destroy()
    })
})

describe('changes while files are being processed', () => {
    it('a removed file does not come back', async () => {
        const { core, transfers, duringStep, sent } = makeCore()
        await core.addFiles([photo('a.jpg'), photo('b.jpg')])
        duringStep(() => {
            duringStep(() => undefined)
            const [first = ''] = core.files.keys()
            core.removeFile(first)
        })
        const run = core.upload()
        await waitForTransfers(transfers, 1)
        transfers[0]?.store()
        await run

        expect(sent()).toEqual(['b.jpg:1'])
        expect(core.files.size).toBe(1)
        core.destroy()
    })

    it('a pause during the processing of a resumed run holds the upload', async () => {
        const { core, transfers, duringStep, sent } = makeCore()
        await core.addFiles([photo('a.jpg')])
        const run = core.upload()
        await waitForTransfers(transfers, 1)
        core.pause()
        await run

        await core.addFiles([photo('b.jpg')])
        duringStep(() => {
            duringStep(() => undefined)
            core.pause()
        })
        core.resume()
        expect(core.status).toBe(UploadStatus.PROCESSING)
        await vi.waitFor(() => expect(core.status).toBe(UploadStatus.PAUSED))
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(transfers).toHaveLength(1)

        core.resume()
        await waitForTransfers(transfers, 3)
        expect(sent()).toEqual(['a.jpg:1', 'a.jpg:1', 'b.jpg:1'])
        core.destroy()
    })
})

describe('files restored from a snapshot', () => {
    it('are processed only if they had not been before', async () => {
        const first = makeCore()
        await first.core.addFiles([photo('a.jpg')])
        const run = first.core.upload()
        await waitForTransfers(first.transfers, 1)
        first.core.pause()
        await run
        await first.core.addFiles([photo('b.jpg')])

        const second = makeCore()
        const stored = serializeCrashRecovery(
            first.core.files,
            first.core.status,
        )
        const revived = reviveCrashRecoverySnapshot(stored)
        if (!revived) throw new Error('nothing revived')
        second.core.restore(revived)
        second.core.resume()
        await waitForTransfers(second.transfers, 2)

        expect(second.sent()).toEqual(['a.jpg:1', 'b.jpg:1'])
        first.core.destroy()
        second.core.destroy()
    })

    it('are processed when their step had failed before the reload', async () => {
        const first = makeCore()
        await first.core.addFiles([photo('a.jpg')])
        first.failOnce.add('a.jpg')
        await expect(first.core.upload()).rejects.toThrow('step failed')

        const second = makeCore()
        second.core.restore(first.core.getSnapshot())
        void second.core.retry()
        await waitForTransfers(second.transfers, 1)

        expect(second.sent()).toEqual(['a.jpg:1'])
        first.core.destroy()
        second.core.destroy()
    })
})

describe('steps written by the app', () => {
    it('may return a bare File: it stays the same entry of the list', async () => {
        const sent: string[] = []
        const core = new UpupCore({
            maxRetries: 0,
            pipeline: [
                {
                    name: 'rename',
                    process: file =>
                        Promise.resolve(
                            new File([file], 'renamed.jpg', {
                                type: file.type,
                            }) as UploadFile,
                        ),
                },
            ],
            uploadStrategy: {
                upload: file => {
                    sent.push((file as UploadFile).name)
                    return Promise.resolve({ key: 'stored' })
                },
            },
        })
        await core.addFiles([photo('a.jpg')])
        const [id] = core.files.keys()
        await core.upload()

        expect(sent).toEqual(['renamed.jpg'])
        expect([...core.files.keys()]).toEqual([id])
        core.destroy()
    })
})

describe('the same File object', () => {
    it('added twice becomes two entries, each processed once', async () => {
        const { core, transfers, sent } = makeCore()
        const file = photo('a.jpg')
        await core.addFiles([file])
        await core.addFiles([file])
        const run = core.upload()
        await waitForTransfers(transfers, 2)
        transfers.forEach(t => t.store())
        await run

        expect(sent()).toEqual(['a.jpg:1', 'a.jpg:1'])
        expect(core.status).toBe(UploadStatus.SUCCESSFUL)
        core.destroy()
    })

    it('copied into a new File with other content is processed again', async () => {
        const first = makeCore()
        await first.core.addFiles([photo('a.jpg')])
        const run = first.core.upload()
        await waitForTransfers(first.transfers, 1)
        first.core.pause()
        await run
        const [listed] = first.core.files.values()

        const second = makeCore()
        const edited = Object.assign(photo('edited.jpg'), listed)
        await second.core.addFiles([edited])
        void second.core.upload()
        await waitForTransfers(second.transfers, 1)

        // The copied metadata already counts the first pass.
        expect(second.transfers[0]?.processed).toBe(2)
        first.core.destroy()
        second.core.destroy()
    })
})

describe('options passed again on every render', () => {
    it('cannot take the custom pipeline of the core away', async () => {
        const { core, transfers, sent } = makeCore()
        await core.addFiles([photo('a.jpg')])
        core.updateOptions({ pipeline: undefined } as Parameters<
            typeof core.updateOptions
        >[0])
        void core.upload()
        await waitForTransfers(transfers, 1)

        expect(sent()).toEqual(['a.jpg:1'])
        core.destroy()
    })

    it('do not process a file a second time', async () => {
        const process = vi.fn((file: UploadFile) => Promise.resolve(file))
        vi.spyOn(
            buildAutoPipelineModule,
            'buildAutoPipeline',
        ).mockResolvedValue([{ name: 'compress', process }])
        const options = () => ({
            maxRetries: 0,
            imageCompression: { quality: 0.7 },
            uploadStrategy: {
                upload: () => Promise.reject(new Error('refused')),
            },
        })
        const core = new UpupCore(options())
        await core.addFiles([photo('a.jpg')])
        await expect(core.upload()).rejects.toThrow()

        core.updateOptions(options())
        await expect(core.retry()).rejects.toThrow()
        expect(process).toHaveBeenCalledTimes(1)

        core.updateOptions({ imageCompression: { quality: 0.5 } })
        await expect(core.retry()).rejects.toThrow()
        expect(process).toHaveBeenCalledTimes(2)
        core.destroy()
    })
})
