import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { agentContextBlock } from '@/lib/agent-setup/config'
import { buildAgentSetupPrompt } from '@/lib/agent-setup/prompt'

// @useupup/server refuses /presign and /multipart/init with 403 AUTH_REQUIRED
// unless `auth`, `getUserId` or `allowAnonymousUploads` is configured. A
// published handler example without one of them starts cleanly and then refuses
// every upload, so whoever copies it fails on the first file.

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const DOCS_DIR = join(REPO_ROOT, 'apps/landing/content/docs')
const PACKAGES_DIR = join(REPO_ROOT, 'packages')

const HANDLER_CALL =
    /\b(?:createUpup\w+|defineUpupConfig)\(|\bUpupServerConfig\b/
const UPLOAD_ACCESS_OPTION =
    /(?:^|[{,])\s*(?:auth|getUserId|allowAnonymousUploads)\s*[:,}]/m

function mdxFiles(dir: string): string[] {
    return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) return mdxFiles(path)
        return entry.name.endsWith('.mdx') ? [path] : []
    })
}

function publishedReadmes(): string[] {
    return [
        join(REPO_ROOT, 'README.md'),
        ...readdirSync(PACKAGES_DIR).map(name =>
            join(PACKAGES_DIR, name, 'README.md'),
        ),
    ].filter(path => existsSync(path))
}

/** A comment that names an option does not switch it on. */
const withoutComments = (code: string): string =>
    code.replace(/(^|\s)\/\/.*$/gm, '$1')

/**
 * Fenced examples that show a complete handler: the call or its typed config,
 * the storage option and the secret. Fragments that illustrate one option write `storage,`
 * or a comment instead, and nobody can run those as they stand.
 */
function handlerExamples(markdown: string): string[] {
    return [...markdown.matchAll(/^[ \t]*```[^\n]*\n([\s\S]*?)^[ \t]*```/gm)]
        .map(match => withoutComments(match[1] ?? ''))
        .filter(
            code =>
                HANDLER_CALL.test(code) &&
                /\bstorage\s*:/.test(code) &&
                /uploadTokenSecret/.test(code),
        )
}

const examples = [...mdxFiles(DOCS_DIR), ...publishedReadmes()].flatMap(path =>
    handlerExamples(readFileSync(path, 'utf8').replace(/\r\n/g, '\n')).map(
        (code, index) => ({
            name: `${relative(REPO_ROOT, path).split(sep).join('/')} #${index + 1}`,
            code,
        }),
    ),
)

describe('published server handler examples', () => {
    it('finds the examples in the quickstarts and the READMEs', () => {
        const names = examples.map(example => example.name).join('\n')
        expect(names).toContain('quickstarts/react.mdx')
        expect(names).toContain('quickstarts/next.mdx')
        expect(names).toContain('packages/next/README.md')
        expect(names).toContain('packages/server/README.md')
    })

    it('say who may upload, so a copied handler does not refuse every file', () => {
        const refusingEveryUpload = examples
            .filter(example => !UPLOAD_ACCESS_OPTION.test(example.code))
            .map(example => example.name)
        expect(refusingEveryUpload).toEqual([])
    })

    it('are matched by the instructions that coding agents receive', () => {
        const handlerLine = agentContextBlock()
            .split('\n')
            .find(line => line.includes('createUpupHandler('))
        expect(handlerLine).toMatch(UPLOAD_ACCESS_OPTION)
        expect(buildAgentSetupPrompt()).toContain('403 AUTH_REQUIRED')
    })
})
