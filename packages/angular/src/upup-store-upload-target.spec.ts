/**
 * `uploadStrategy` and `uploadEndpointHeaders` are component props on every
 * port: a config set on the store must reach the engine. Plain-class store
 * tests need no TestBed.
 */
import { describe, it, expect, afterEach, vi } from 'vitest'
import { UpupStore } from './upup-store.service'

afterEach(() => {
    vi.unstubAllGlobals()
})

const makeFile = (name: string) => new File(['x'], name, { type: 'text/plain' })

describe('UpupStore upload target config', () => {
    it('uploads a picked file with the uploadStrategy the app passed in', async () => {
        const upload = vi.fn(async () => ({ key: 'uploads/mine.txt' }))
        const s = new UpupStore()
        s.setConfig({ uploadStrategy: { upload } })
        s.init()

        await s.handleSetSelectedFiles([makeFile('mine.txt')])
        await s.startUpload()

        expect(upload).toHaveBeenCalledTimes(1)
        const sentFile = (upload.mock.calls[0] as unknown[])[0] as File
        expect(sentFile.name).toBe('mine.txt')
        s.destroy()
    })

    it('sends the uploadEndpointHeaders with the presign request, read fresh from the function', async () => {
        const fetchMock = vi.fn(async () => new Response('{}', { status: 403 }))
        vi.stubGlobal('fetch', fetchMock)
        const headers = vi.fn(async () => ({ Authorization: 'Bearer t1' }))
        const s = new UpupStore()
        s.setConfig({
            uploadEndpoint: '/api/presign',
            uploadEndpointHeaders: headers,
            maxRetries: 0,
        })
        s.init()

        await s.handleSetSelectedFiles([makeFile('mine.txt')])
        await s.startUpload().catch(() => undefined)

        expect(fetchMock).toHaveBeenCalledTimes(1)
        const init = (
            fetchMock.mock.calls[0] as unknown as [
                string,
                { headers: Record<string, string> },
            ]
        )[1]
        expect(init.headers).toMatchObject({ Authorization: 'Bearer t1' })
        expect(headers).toHaveBeenCalledTimes(1)
        s.destroy()
    })
})
