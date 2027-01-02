import { afterEach, describe, it, expect, vi } from 'vitest'
import { UpupCore } from '../src/core'
import { UploadStatus } from '@useupup/core'

function makeUploadXhr() {
    const listeners: Record<string, Array<() => void>> = {}
    return {
        status: 200,
        statusText: 'OK',
        open: vi.fn(),
        setRequestHeader: vi.fn(),
        // The transfer finishes as soon as it starts, so a transfer that
        // should not have started shows up as a send() call, not a hang.
        send: vi.fn(() =>
            queueMicrotask(() => listeners.load?.forEach(cb => cb())),
        ),
        abort: vi.fn(() => listeners.abort?.forEach(cb => cb())),
        upload: { addEventListener: vi.fn() },
        addEventListener: vi.fn((event: string, cb: () => void) => {
            listeners[event] = listeners[event] ?? []
            listeners[event].push(cb)
        }),
    }
}

const presignResponse = () =>
    new Response(
        JSON.stringify({
            key: 'uploads/hello.txt',
            uploadUrl: 'https://storage.example/hello.txt',
            publicUrl: 'https://cdn.example/hello.txt',
            expiresIn: 3600,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
    )

// A presign request (or a slow `uploadEndpointHeaders` function that runs
// before it) can take seconds. Pausing or cancelling during that wait must
// not let the transfer start once the wait ends.
describe('UpupCore pause and cancel while the presign request is running', () => {
    afterEach(() => {
        vi.unstubAllGlobals()
    })

    function setup(opts: { slowHeaders?: boolean } = {}) {
        let releaseSlow!: () => void
        const slow = new Promise<void>(r => {
            releaseSlow = r
        })
        let slowCalls = 0
        const fetchMock = vi.fn(async () => {
            if (!opts.slowHeaders && slowCalls++ === 0) await slow
            return presignResponse()
        })
        vi.stubGlobal('fetch', fetchMock)
        const xhr = makeUploadXhr()
        vi.stubGlobal('XMLHttpRequest', function () {
            return xhr
        })
        const headersFn = vi.fn(async () => {
            if (opts.slowHeaders && slowCalls++ === 0) await slow
            return { Authorization: 'Bearer t' }
        })
        const core = new UpupCore({
            uploadEndpoint: '/api/presign',
            uploadEndpointHeaders: headersFn,
            maxRetries: 0,
        })
        return { core, xhr, fetchMock, headersFn, releaseSlow }
    }

    const file = () => new File(['hello'], 'hello.txt', { type: 'text/plain' })

    it.each([
        ['presign request', false],
        ['header function', true],
    ])(
        'pause() during a slow %s does not start the upload, and resume() then does',
        async (_name, slowHeaders) => {
            const { core, xhr, fetchMock, headersFn, releaseSlow } = setup({
                slowHeaders,
            })
            await core.addFiles([file()])

            const run = core.upload()
            await vi.waitFor(() =>
                expect(slowHeaders ? headersFn : fetchMock).toHaveBeenCalled(),
            )
            core.pause()
            releaseSlow()
            await run

            expect(xhr.send).not.toHaveBeenCalled()
            expect(core.status).toBe(UploadStatus.PAUSED)

            core.resume()
            await vi.waitFor(() => expect(xhr.send).toHaveBeenCalledTimes(1))
            await vi.waitFor(() =>
                expect(core.status).toBe(UploadStatus.SUCCESSFUL),
            )
            core.destroy()
        },
    )

    it('cancel() during a slow presign does not start the upload', async () => {
        const { core, xhr, fetchMock, releaseSlow } = setup()
        await core.addFiles([file()])

        const run = core.upload()
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
        core.cancel()
        releaseSlow()
        await run

        expect(xhr.send).not.toHaveBeenCalled()
        expect(core.status).toBe(UploadStatus.IDLE)
        core.destroy()
    })

    it('uploads normally when nothing is paused during the presign', async () => {
        const { core, xhr, fetchMock, releaseSlow } = setup()
        await core.addFiles([file()])

        const run = core.upload()
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
        releaseSlow()
        await vi.waitFor(() => expect(xhr.send).toHaveBeenCalledTimes(1))
        await run

        expect(core.status).toBe(UploadStatus.SUCCESSFUL)
        core.destroy()
    })
})
