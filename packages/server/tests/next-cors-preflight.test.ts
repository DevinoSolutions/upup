import { describe, expect, it } from 'vitest'
import { createUpupNextHandler } from '../src/next'

// Next.js answers OPTIONS on its own when a route does not export it, and that
// answer has no CORS headers. The adapter therefore has to hand the preflight
// to the real handler, or a frontend on another origin can never upload.

const FRONTEND = 'https://app.example.com'

function preflight(origin: string): Request {
    return new Request('https://api.example.com/api/upup/presign', {
        method: 'OPTIONS',
        headers: {
            Origin: origin,
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'content-type',
        },
    })
}

const routes = createUpupNextHandler({
    storage: { type: 'aws', bucket: 'test-bucket', region: 'us-east-1' },
    uploadTokenSecret: 'test-secret-at-least-16-chars',
    getUserId: async () => 'user-1',
    cors: { allowedOrigins: [FRONTEND] },
})

describe('createUpupNextHandler answers the CORS preflight', () => {
    it('allows the configured frontend to send its upload request', async () => {
        const res = await routes.OPTIONS(preflight(FRONTEND))
        expect(res.status).toBe(204)
        expect(res.headers.get('Access-Control-Allow-Origin')).toBe(FRONTEND)
        expect(res.headers.get('Access-Control-Allow-Methods')).toContain(
            'POST',
        )
        expect(res.headers.get('Access-Control-Allow-Headers')).toContain(
            'Content-Type',
        )
    })

    it('gives another origin no permission', async () => {
        const res = await routes.OPTIONS(preflight('https://other.example'))
        expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull()
    })
})
