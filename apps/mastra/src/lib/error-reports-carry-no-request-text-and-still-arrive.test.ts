import { createServer, request as send, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import * as Sentry from '@sentry/node'
import {
    afterAll,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi,
} from 'vitest'
import { createSentryFilter } from './report-filter.js'

/** Every value here is invented, and nothing is sent: the transport below keeps the reports in this file. */
vi.mock('./env.js', () => ({
    env: { SENTRY_DSN: 'https://mock@sentry.test.invalid/1' },
}))

const MARK = 'MOCK4f7Qz81LmXw2BvN6'
const filter = createSentryFilter()

describe('the texts of a report', () => {
    it.each([
        [
            `https://a.test/api/agents/x/stream?key=${MARK}`,
            'https://a.test/api/agents/x/stream',
        ],
        [`GET /invite/${MARK}`, 'GET /invite/[scrubbed]'],
        [`failed for Bearer ${MARK}`, 'failed for Bearer [scrubbed]'],
        [`{"apiKey":"${MARK}"}`, '{"apiKey":"[scrubbed]"}'],
    ])('%s', (before, after) => {
        expect(filter.text(before)).toBe(after)
    })

    it.each([
        'POST /api/agents/docs-agent/stream',
        './src/mastra/agents/docs-agent.ts:12:4',
        '/docs/top-10-upload-tips-for-small-teams',
        'What is this? #general',
        'error code: P2002, state: ready',
        'Unexpected token: }',
    ])('leaves %s as it is', same => {
        expect(filter.text(same)).toBe(same)
    })
})

describe('long texts', () => {
    it.each([
        'a-',
        'eyJ-',
        'a.',
        'a/',
        'eyJ.',
        'token=',
        '\\"a\\":',
        'x?/',
        '%2F',
    ])(
        'a text of 64,000 characters of %s is cleaned in a few milliseconds',
        piece => {
            const long = piece.repeat(Math.ceil(64_000 / piece.length))
            const started = performance.now()
            filter.text(long)
            filter.text(`https://a.test/${long}`)
            expect(performance.now() - started).toBeLessThan(150)
        },
    )
})

describe('a report', () => {
    it('keeps numbers under a name like token and changes nothing of the original', () => {
        const extra = { output_token: 12, url: `/x?a=${MARK}` }
        const out = filter.beforeSend({ extra })
        expect(out?.extra).toEqual({ output_token: 12, url: '/x' })
        expect(extra.url).toContain(MARK)
    })

    it('is not sent when it cannot be cleaned', () => {
        const line = vi.spyOn(console, 'error').mockImplementation(() => {})
        const broken = {
            extra: {
                get bad(): string {
                    throw new Error(MARK)
                },
            },
        }
        expect(filter.beforeSend(broken)).toBeNull()
        expect(JSON.stringify(line.mock.calls)).not.toContain(MARK)
        line.mockRestore()
    })
})

describe("the service's own Sentry setup, with a chat request", () => {
    const sent: unknown[] = []
    let server: Server

    beforeAll(async () => {
        const realInit = Sentry.init
        const { initSentry } = await import('./sentry.js')
        expect(initSentry()).toBe(true)
        // The same options once more, with a transport that sends nothing.
        const options = Sentry.getClient()?.getOptions()
        realInit({
            ...options,
            transport: () => ({
                send: envelope => {
                    sent.push(envelope)
                    return Promise.resolve({ statusCode: 200 })
                },
                flush: () => Promise.resolve(true),
            }),
        } as Parameters<typeof Sentry.init>[0])
        server = createServer((incoming, answer) => {
            let body = ''
            incoming.on('data', (chunk: Buffer) => (body += chunk.toString()))
            incoming.on('end', () => {
                Sentry.captureException(
                    new Error(`chat failed after ${body.length} characters`),
                )
                answer.end('ok')
            })
        })
        await new Promise<void>(ready => server.listen(0, ready))
    })
    beforeEach(() => {
        sent.length = 0
    })
    afterAll(async () => {
        server.close()
        await Sentry.close(1000)
    })

    it('the report arrives, without the text, the cookie, the header or the query', async () => {
        const { port } = server.address() as AddressInfo
        await new Promise<void>((done, failed) => {
            const post = send(
                {
                    port,
                    method: 'POST',
                    path: `/api/agents/docs-agent/stream?key=${MARK}`,
                    headers: {
                        'content-type': 'application/json',
                        cookie: `visitor=${MARK}`,
                        authorization: `Bearer ${MARK}`,
                        referer: `https://a.test/docs?from=${MARK}`,
                    },
                },
                answer => {
                    answer.resume()
                    answer.on('end', done)
                },
            )
            post.on('error', failed)
            post.end(JSON.stringify({ messages: [{ content: MARK }] }))
        })
        await Sentry.flush(3000)
        const all = JSON.stringify(sent)
        expect(all).toContain('chat failed after')
        expect(all).toContain('/api/agents/docs-agent/stream')
        expect(all).not.toContain(MARK)
    })
})
