import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import React from 'react'
import { UpupUploader } from '../src'

afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
})

const makeFile = (name: string) => new File(['x'], name, { type: 'text/plain' })

function pick(container: HTMLElement, files: File[]) {
    const input = container.querySelector(
        '[data-testid="upup-file-input"]',
    ) as HTMLInputElement
    fireEvent.change(input, { target: { files } })
}

describe('upload target props reach the engine through <UpupUploader>', () => {
    it('uploads a picked file with the uploadStrategy the app passed in', async () => {
        const upload = vi.fn(async () => ({ key: 'uploads/mine.txt' }))
        const { container } = render(
            <UpupUploader uploadStrategy={{ upload }} autoUpload />,
        )

        pick(container, [makeFile('mine.txt')])

        await waitFor(() => expect(upload).toHaveBeenCalledTimes(1))
        const sentFile = (upload.mock.calls[0] as unknown[])[0] as File
        expect(sentFile.name).toBe('mine.txt')
    })

    it('sends the uploadEndpointHeaders with the presign request, read fresh from the function', async () => {
        const fetchMock = vi.fn(async () => new Response('{}', { status: 403 }))
        vi.stubGlobal('fetch', fetchMock)
        const headers = vi.fn(async () => ({ Authorization: 'Bearer t1' }))
        const { container } = render(
            <UpupUploader
                uploadEndpoint="/api/presign"
                uploadEndpointHeaders={headers}
                autoUpload
                maxRetries={0}
            />,
        )

        pick(container, [makeFile('mine.txt')])

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
        const init = (
            fetchMock.mock.calls[0] as unknown as [
                string,
                { headers: Record<string, string> },
            ]
        )[1]
        expect(init.headers).toMatchObject({ Authorization: 'Bearer t1' })
        expect(headers).toHaveBeenCalledTimes(1)
    })
})
