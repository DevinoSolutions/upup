import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OAUTH_REDIRECT_PATHS } from '@/lib/analytics/landing-routes'

// next/script renders nothing on the server for lazyOnload scripts, so stand in
// a component that shows which scripts the layout asked for.
vi.mock('next/script', () => ({
    default: ({ src, children }: { src?: string; children?: string }) =>
        createElement('i', { 'data-src': src }, children),
}))

const route = vi.hoisted(() => ({ pathname: '/' }))
vi.mock('next/navigation', () => ({ usePathname: () => route.pathname }))

async function markup(pathname: string, id?: string) {
    route.pathname = pathname
    vi.resetModules()
    vi.stubEnv('NEXT_PUBLIC_GOOGLE_ANALYTICS_ID', id)
    const { Providers } = await import('@/components/providers')
    return renderToStaticMarkup(createElement(Providers, null, 'page'))
}

afterEach(() => {
    vi.unstubAllEnvs()
})

describe('Google Analytics tag', () => {
    it.each(['/', '/react/', '/docs/', '/support/'])(
        'loads with the configured id on %s',
        async pathname => {
            const html = await markup(pathname, 'G-TEST123')
            expect(html).toContain('gtag/js?id=G-TEST123')
            expect(html).toContain('G-TEST123&#x27;);')
        },
    )

    it('does not load without an id', async () => {
        expect(await markup('/')).toBe('page')
    })

    // These URLs carry the drive provider's one-time code, and gtag.js reports
    // the full page URL.
    it.each(OAUTH_REDIRECT_PATHS.flatMap(path => [path, `${path}/`]))(
        'never loads on the drive sign-in page %s',
        async pathname => {
            expect(await markup(pathname, 'G-TEST123')).toBe('page')
        },
    )
})
