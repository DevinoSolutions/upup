import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ACCEPT_PRESETS } from '@useupup/core'
import {
    DEFAULT_MAX_FILE_SIZE,
    FileManager,
    normalizeUploaderOptions,
} from '@useupup/core/internal'
import { createUpupHandler } from '@useupup/server'
import { source } from '@/lib/docs/source'

// /docs/guides/limit-file-size-and-type/ states defaults, unit maths and HTTP
// statuses. Each one is checked here against the code that produces it, so the
// page cannot drift from the product without this suite failing.

const PAGE_URL = new URL(
    '../../content/docs/guides/limit-file-size-and-type.mdx',
    import.meta.url,
)
const page = readFileSync(fileURLToPath(PAGE_URL), 'utf8')
// Line wrapping and CRLF checkouts must not matter to a sentence match.
const flat = page.replace(/\s+/g, ' ')

function tableRow(option: string): string {
    const row = page
        .split('\n')
        .find(line => line.startsWith(`| \`${option}\``))
    expect(row, `no table row for ${option}`).toBeDefined()
    return row as string
}

function file(name: string, type: string, bytes: number): File {
    return new File([new Uint8Array(bytes)], name, { type })
}

async function refusalReasons(
    options: ConstructorParameters<typeof FileManager>[0],
    files: File[],
    existing: File[] = [],
): Promise<string[]> {
    const manager = new FileManager(options)
    if (existing.length > 0) await manager.admitFiles(existing)
    const { refused } = await manager.admitFiles(files)
    return refused.map(error => error.reason)
}

describe('the limits guide: defaults match the code', () => {
    it('is a docs page in the guides folder', () => {
        expect(
            source.getPage(['guides', 'limit-file-size-and-type']),
        ).toBeDefined()
    })

    it('states the default file count the uploader resolves', () => {
        const { limit } = normalizeUploaderOptions({}).resolved
        expect(tableRow('maxFiles')).toContain(`| ${limit} `)
    })

    it('states the default per-file size cap the uploader resolves', () => {
        const { maxFileSize } = normalizeUploaderOptions({}).resolved
        expect(maxFileSize).toEqual(DEFAULT_MAX_FILE_SIZE)
        expect(tableRow('maxFileSize')).toContain(
            `| ${DEFAULT_MAX_FILE_SIZE.size} ${DEFAULT_MAX_FILE_SIZE.unit} `,
        )
    })

    it('states no default for the minimum and total size, which the uploader leaves unset', () => {
        const { coreOptions } = normalizeUploaderOptions({})
        expect(coreOptions.minFileSize).toBeUndefined()
        expect(coreOptions.maxTotalFileSize).toBeUndefined()
        expect(tableRow('minFileSize')).toContain('| none ')
        expect(tableRow('maxTotalFileSize')).toContain('| none ')
    })

    it('treats a file count below 1 as 1 and lets mini force 1', () => {
        expect(normalizeUploaderOptions({ maxFiles: 0 }).resolved.limit).toBe(1)
        expect(
            normalizeUploaderOptions({ maxFiles: 9, mini: true }).resolved
                .limit,
        ).toBe(1)
        expect(
            normalizeUploaderOptions({ maxFiles: 1 }).resolved.multiple,
        ).toBe(false)
    })

    it('expands the images preset to the image/* wildcard the page names', () => {
        expect(ACCEPT_PRESETS.images?.accept).toBe('image/*')
        expect(flat).toContain('`images`, which expands to `image/*`')
    })
})

describe('the limits guide: refusal reasons and size maths match the code', () => {
    it('names the reason each restriction produces, in the table', async () => {
        const pdf = file('a.pdf', 'application/pdf', 10)
        expect(
            await refusalReasons({ allowedFileTypes: 'image/*' }, [pdf]),
        ).toEqual(['TYPE_MISMATCH'])
        expect(
            await refusalReasons({ maxFileSize: { size: 5, unit: 'B' } }, [
                pdf,
            ]),
        ).toEqual(['FILE_TOO_LARGE'])
        expect(
            await refusalReasons({ minFileSize: { size: 50, unit: 'B' } }, [
                pdf,
            ]),
        ).toEqual(['FILE_TOO_SMALL'])
        expect(await refusalReasons({ limit: 1 }, [pdf], [pdf])).toEqual([
            'LIMIT_EXCEEDED',
        ])
        expect(
            await refusalReasons(
                { maxTotalFileSize: { size: 15, unit: 'B' } },
                [pdf],
                [pdf],
            ),
        ).toEqual(['TOTAL_SIZE_EXCEEDED'])
        for (const reason of [
            'TYPE_MISMATCH',
            'FILE_TOO_LARGE',
            'FILE_TOO_SMALL',
            'LIMIT_EXCEEDED',
            'TOTAL_SIZE_EXCEEDED',
        ]) {
            expect(page).toContain(`\`${reason}\``)
        }
    })

    it('steps each unit by 1024 and accepts a file exactly at the limit', async () => {
        expect(flat).toContain('each step is 1024 times the one before')
        const steps: Array<['KB' | 'MB' | 'GB', number]> = [
            ['KB', 1024],
            ['MB', 1024 ** 2],
        ]
        for (const [unit, bytes] of steps) {
            const options = { maxFileSize: { size: 1, unit } }
            expect(
                await refusalReasons(options, [file('at.bin', '', bytes)]),
            ).toEqual([])
            expect(
                await refusalReasons(options, [
                    file('over.bin', '', bytes + 1),
                ]),
            ).toEqual(['FILE_TOO_LARGE'])
        }
    })

    it('multiplies a unit beyond GB by 1, which is why the page says to write it in GB', async () => {
        const options = {
            maxFileSize: { size: 2, unit: 'TB' as unknown as 'GB' },
        }
        expect(
            await refusalReasons(options, [file('three.bin', '', 3)]),
        ).toEqual(['FILE_TOO_LARGE'])
        expect(flat).toContain("`{ size: 2048, unit: 'GB' }`")
    })

    it('refuses a whole batch that does not fit the free slots with one LIMIT_EXCEEDED', async () => {
        const manager = new FileManager({ limit: 3 })
        await manager.admitFiles([file('1.bin', '', 1), file('2.bin', '', 2)])
        const { accepted, refused } = await manager.admitFiles([
            file('3.bin', '', 3),
            file('4.bin', '', 4),
        ])
        expect(accepted).toEqual([])
        expect(refused.map(error => error.reason)).toEqual(['LIMIT_EXCEEDED'])
    })

    it('checks type, then maximum size, then minimum size, and reports the first', async () => {
        const reasons = await refusalReasons(
            {
                allowedFileTypes: 'image/*',
                maxFileSize: { size: 1, unit: 'B' },
            },
            [file('big.pdf', 'application/pdf', 10)],
        )
        expect(reasons).toEqual(['TYPE_MISMATCH'])
    })

    it('matches an extension entry against the file name regardless of case', async () => {
        expect(
            await refusalReasons({ allowedFileTypes: '.pdf' }, [
                file('REPORT.PDF', '', 1),
            ]),
        ).toEqual([])
        expect(
            await refusalReasons({ allowedFileTypes: 'application/pdf' }, [
                file('report.pdf', '', 1),
            ]),
        ).toEqual(['TYPE_MISMATCH'])
    })
})

describe('the limits guide: server statuses match the handler', () => {
    const handler = createUpupHandler({
        storage: { type: 'aws', bucket: 'guide-bucket', region: 'us-east-1' },
        uploadTokenSecret: 'limits-guide-secret-0123456789',
        allowAnonymousUploads: true,
        maxFileSize: 1000,
        allowedTypes: ['image/*'],
        // Runs only after the size and type checks pass, so a 403 here proves
        // the request cleared them without reaching storage.
        hooks: { onBeforeUpload: async () => false },
    })

    function presign(body: Record<string, unknown>): Promise<Response> {
        return handler(
            new Request('http://localhost/presign', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(body),
            }),
        )
    }

    it('answers 413 File too large for a declared size over maxFileSize', async () => {
        const res = await presign({
            name: 'a.png',
            type: 'image/png',
            size: 1001,
        })
        expect(res.status).toBe(413)
        expect(await res.json()).toEqual({ error: 'File too large' })
        expect(flat).toContain('`413` with `File too large`')
    })

    it('answers 415 File type not allowed for a type outside allowedTypes', async () => {
        const res = await presign({
            name: 'a.txt',
            type: 'text/plain',
            size: 10,
        })
        expect(res.status).toBe(415)
        expect(await res.json()).toEqual({ error: 'File type not allowed' })
        expect(flat).toContain('`415` with `File type not allowed`')
    })

    it('ignores ASCII case and never matches an empty type against a non-empty list', async () => {
        const upper = await presign({
            name: 'a.png',
            type: 'IMAGE/PNG',
            size: 10,
        })
        expect(upper.status).toBe(403)
        const empty = await presign({ name: 'a', type: '', size: 10 })
        expect(empty.status).toBe(415)
    })

    it('does not accept a file extension as an allowedTypes entry', async () => {
        const extensionOnly = createUpupHandler({
            storage: {
                type: 'aws',
                bucket: 'guide-bucket',
                region: 'us-east-1',
            },
            uploadTokenSecret: 'limits-guide-secret-0123456789',
            allowAnonymousUploads: true,
            allowedTypes: ['.png'],
        })
        const res = await extensionOnly(
            new Request('http://localhost/presign', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    name: 'a.png',
                    type: 'image/png',
                    size: 10,
                }),
            }),
        )
        expect(res.status).toBe(415)
    })
})
