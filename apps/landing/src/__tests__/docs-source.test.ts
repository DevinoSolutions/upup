import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { source } from '@/lib/docs/source'

const CONTENT_DIR = fileURLToPath(
    new URL('../../content/docs', import.meta.url),
)

function mdxFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) return mdxFiles(full)
        return entry.name.endsWith('.mdx') ? [full] : []
    })
}

describe('docs source', () => {
    it('loads pages from content/docs', () => {
        const pages = source.getPages()
        // Exact count of .mdx files under content/docs — a page added or
        // dropped without updating this pin is a real inventory change.
        // 15 (batch A) + 16 (batch B) + 4 (comparisons) + 1 (migration) = 36,
        // + 9 (2026-08 coverage sprint: events, error-codes, server-http,
        // file-processing, sources, reliability, auth-recipes, accessibility,
        // plugins) = 45, + 19 (2026-08 SEO split: 7 guides/storage +
        // 4 guides/auth + 4 guides/server-adapters + 3 guides/processing +
        // writing-plugins) = 64, + 1 (2026-09 FAQ) = 65, + 4 (2026-09
        // comparisons hub + React/Vue/Angular roundups) = 69, + 3 (2026-09
        // folder hubs: guides/, guides/storage/, quickstarts/) = 72, + 1
        // (2026-09 S3 presigned-URL React tutorial) = 73, + 1
        // (2026-10 vanilla JS roundup) = 74, + 2 (2026-10 UploadThing pricing +
        // PrimeVue/PrimeReact alternatives) = 76, + 2 (2026-10 JS image upload
        // roundup + DevExtreme FileUploader) = 78, + 3 (2026-10 Svelte roundup, upup
        // vs ng2-file-upload, upup vs Better Upload) = 81, + 1 (2026-12 limits
        // guide) = 82.
        expect(pages.length).toBe(82)
        const indexPage = source.getPage([]) // index.mdx
        expect(indexPage).toBeDefined()
        expect(indexPage?.data.body).toBeDefined()
    })

    it('every page has title frontmatter', () => {
        for (const page of source.getPages()) {
            expect(page.data.title, `${page.path} missing title`).toBeTruthy()
        }
    })

    it('every internal /docs link in the corpus resolves to a real page', () => {
        // Only some section folders have a hub (index) page — guides/,
        // guides/storage/, quickstarts/ and comparisons/ do; api-reference/,
        // guides/auth/ and the rest do NOT, and a link to a hub-less section
        // URL 404s in production (next/link prefetch surfaces it as a console
        // error on every page that renders the link). This walked twice
        // before this pin existed.
        const validUrls = new Set(
            source
                .getPages()
                .map(page => page.url.replace(/\/$/, ''))
                .concat(['/docs/llms.txt', '/docs/llms-full.txt']),
        )
        const broken: string[] = []
        for (const file of mdxFiles(CONTENT_DIR)) {
            const raw = readFileSync(file, 'utf8')
            for (const match of raw.matchAll(/\]\((\/docs\/[^)#\s]*)/g)) {
                const target = match[1].replace(/\/$/, '')
                if (!validUrls.has(target)) {
                    broken.push(`${file} -> ${match[1]}`)
                }
            }
        }
        expect(broken).toEqual([])
    })
})
