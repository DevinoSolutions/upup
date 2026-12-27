import { afterEach, describe, expect, it, vi } from 'vitest'
import { UpupCore } from '../src/core'
import { UpupStorageError } from '../src/errors'
import { UploaderOrchestrator } from '../src/orchestrator/uploader-orchestrator'
import { describeUploadFailure } from '../src/orchestrator/upload-failure-reason'
import type { UploadFile } from '../src/types/upload-file'
import { UpupUploadBatchError } from '../src/upload-manager'

// The failed footer of every framework renders uploadError and uploadErrorCode.
// A person who reads "1 file upload(s) failed" can do nothing with it; the
// server already said why.

const realFile = (name: string): File =>
    new File([new Uint8Array(4)], name, { type: 'text/plain' })

const response = (status: number, statusText: string, body: string) => ({
    ok: false,
    status,
    statusText,
    text: async () => body,
})

async function failedRun(
    answers: Record<string, ReturnType<typeof response>>,
): Promise<{ message: string; code: string | undefined }> {
    vi.stubGlobal(
        'fetch',
        vi.fn(async (_url: string, init: { body: string }) => {
            const { name } = JSON.parse(init.body) as { name: string }
            return answers[name]
        }),
    )
    const core = new UpupCore({ serverUrl: '/api/upup', maxRetries: 0 })
    const orchestrator = new UploaderOrchestrator(core, {})
    orchestrator.init()
    await core.addFiles(Object.keys(answers).map(realFile))
    await expect(core.upload()).rejects.toThrow('file upload(s) failed')
    const { uploadError, uploadErrorCode } = orchestrator.getSnapshot()
    orchestrator.destroy()
    core.destroy()
    return { message: uploadError, code: uploadErrorCode }
}

afterEach(() => {
    vi.unstubAllGlobals()
})

describe('the failed uploader shows why the upload failed', () => {
    const unauthorized = response(
        403,
        'Forbidden',
        JSON.stringify({
            error: 'Uploads need an auth hook',
            code: 'AUTH_REQUIRED',
        }),
    )

    it('one refused file shows the text and the code the server sent', async () => {
        expect(await failedRun({ 'a.txt': unauthorized })).toEqual({
            message: 'Uploads need an auth hook',
            code: 'AUTH_REQUIRED',
        })
    })

    it('several files refused for one reason show that reason once', async () => {
        expect(
            await failedRun({ 'a.txt': unauthorized, 'b.txt': unauthorized }),
        ).toEqual({
            message: 'Uploads need an auth hook',
            code: 'AUTH_REQUIRED',
        })
    })

    it('different reasons are all named after the count, without one misleading code', async () => {
        const { message, code } = await failedRun({
            'a.txt': unauthorized,
            'b.txt': response(
                413,
                'Payload Too Large',
                JSON.stringify({ error: 'File too large', code: 'TOO_LARGE' }),
            ),
        })
        expect(message).toContain('2 file upload(s) failed: ')
        expect(message).toContain('Uploads need an auth hook')
        expect(message).toContain('File too large')
        expect(code).toBeUndefined()
    })

    it('an HTML error page never reaches the person', async () => {
        const { message } = await failedRun({
            'a.txt': response(
                404,
                'Not Found',
                '<!DOCTYPE html><html><body>This page could not be found.</body></html>',
            ),
        })
        expect(message).toBe('Upload server answered 404 Not Found')
    })
})

describe('describeUploadFailure', () => {
    const reasonFor = (error: Error, fileCount: number) =>
        describeUploadFailure(error, fileCount).message

    const batch = (...messages: string[]) =>
        new UpupUploadBatchError(
            `${messages.length} file upload(s) failed`,
            messages.map(message => ({
                file: {} as UploadFile,
                error: new UpupStorageError(message, 'server', 'upload'),
            })),
        )

    it('names at most three different reasons', () => {
        expect(reasonFor(batch('a', 'b', 'c', 'd'), 4)).toBe(
            '4 file upload(s) failed: a; b; c; ...',
        )
    })

    it('falls back to the count when no file carries a message', () => {
        expect(reasonFor(batch('', ''), 2)).toBe('2 file upload(s) failed')
    })

    it('keeps the count when other files of the run arrived', () => {
        expect(reasonFor(batch('File too large'), 3)).toBe(
            '1 file upload(s) failed: File too large',
        )
    })

    it('shows no code when the server sent none', () => {
        expect(describeUploadFailure(batch('File too large'), 1)).toEqual({
            message: 'File too large',
            code: undefined,
        })
    })

    it('cuts the request details that tus-js-client appends', () => {
        const tusMessage =
            'tus: unexpected response while creating upload, originated from request (method: POST, url: https://tus.example/files/1, response code: 502, response text: <html></html>, request id: n/a)'
        expect(reasonFor(batch(tusMessage), 1)).toBe(
            'tus: unexpected response while creating upload',
        )
    })

    it('shortens a very long reason', () => {
        expect(reasonFor(batch('x'.repeat(5000)), 1)).toBe(
            `${'x'.repeat(200)}...`,
        )
    })

    it('leaves an error that is not a batch as it is', () => {
        expect(describeUploadFailure(new Error('No upload target'), 1)).toEqual(
            {
                message: 'No upload target',
                code: undefined,
            },
        )
    })
})
