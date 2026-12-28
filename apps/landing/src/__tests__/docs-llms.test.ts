import { describe, expect, it } from 'vitest'
import { buildLlmsIndex, buildLlmsFull } from '@/lib/docs/llms'

describe('llms corpus', () => {
    it('index lists every page with absolute /docs URL', () => {
        const text = buildLlmsIndex()
        expect(text).toContain('# upup')
        expect(text).toContain('https://useupup.com/docs/getting-started/')
        expect(text).not.toContain('/documentation/')
    })

    it('full corpus contains page bodies from all sections', () => {
        const full = buildLlmsFull()
        expect(full).toContain('@useupup/react')
        expect(full).toContain('createUpupHandler')
        // Sanity floor, not exact — catches an empty/truncated corpus.
        expect(full.length).toBeGreaterThan(20_000)
    })

    it('index lists 82 pages and full contains all 82 page bodies', () => {
        // Pinned to the docs page inventory (same count as docs-source.test.ts) —
        // bump deliberately when pages are added/removed. 36 + 9 (2026-08
        // coverage sprint) + 19 (2026-08 SEO split: 7 storage + 4 auth +
        // 4 server-adapters + 3 processing + writing-plugins) = 64, + 1
        // (2026-09 FAQ) = 65, + 4 (2026-09 comparisons hub + React/Vue/Angular
        // roundups) = 69, + 3 (2026-09 folder hubs: guides/, guides/storage/,
        // quickstarts/) = 72, + 1 (2026-09 S3 presigned-URL React tutorial)
        // = 73, + 1 (2026-10 vanilla JS roundup) = 74, + 2 (2026-10 UploadThing
        // pricing + PrimeVue/PrimeReact alternatives) = 76, + 2 (2026-10 JS image
        // upload roundup + DevExtreme FileUploader) = 78, + 3 (2026-10 Svelte roundup,
        // upup vs ng2-file-upload, upup vs Better Upload) = 81, + 1 (2026-12 limits
        // guide) = 82. The "## Start here"
        // links above the page list are plain
        // lines, not `- [` bullets, so they do not count here.
        const index = buildLlmsIndex()
        const linkCount = (index.match(/^- \[/gm) ?? []).length
        expect(linkCount).toBe(82)

        const full = buildLlmsFull()
        const pageCount = (full.match(/\n---\n/g)?.length ?? 0) + 1
        expect(pageCount).toBe(82)
    })
})
