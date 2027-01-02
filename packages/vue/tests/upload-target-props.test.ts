import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import UpupUploader from '../src/upup-uploader.vue'

beforeAll(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
    }))
    vi.stubGlobal(
        'ResizeObserver',
        class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    )
})

afterEach(() => {
    vi.unstubAllGlobals()
})

const makeFile = (name: string) => new File(['x'], name, { type: 'text/plain' })

async function pick(wrapper: VueWrapper, files: File[]) {
    const input = wrapper.find('[data-testid="upup-file-input"]')
    Object.defineProperty(input.element, 'files', {
        value: files,
        configurable: true,
    })
    await input.trigger('change')
    await flushPromises()
}

describe('upload target props reach the engine through <UpupUploader>', () => {
    it('uploads a picked file with the uploadStrategy the app passed in', async () => {
        const upload = vi.fn(async () => ({ key: 'uploads/mine.txt' }))
        const wrapper = mount(UpupUploader, {
            props: { uploadStrategy: { upload }, autoUpload: true },
        })

        await pick(wrapper, [makeFile('mine.txt')])

        await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(1))
        const sentFile = (upload.mock.calls[0] as unknown[])[0] as File
        expect(sentFile.name).toBe('mine.txt')
        wrapper.unmount()
    })

    it('sends the uploadEndpointHeaders with the presign request, read fresh from the function', async () => {
        const fetchMock = vi.fn(async () => new Response('{}', { status: 403 }))
        vi.stubGlobal('fetch', fetchMock)
        const headers = vi.fn(async () => ({ Authorization: 'Bearer t1' }))
        const wrapper = mount(UpupUploader, {
            props: {
                uploadEndpoint: '/api/presign',
                uploadEndpointHeaders: headers,
                autoUpload: true,
                maxRetries: 0,
            },
        })

        await pick(wrapper, [makeFile('mine.txt')])

        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
        const init = (
            fetchMock.mock.calls[0] as unknown as [
                string,
                { headers: Record<string, string> },
            ]
        )[1]
        expect(init.headers).toMatchObject({ Authorization: 'Bearer t1' })
        expect(headers).toHaveBeenCalledTimes(1)
        wrapper.unmount()
    })
})
