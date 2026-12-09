// @vitest-environment node
/**
 * bundle-externals.spec.ts — the built dist must leave Preact to the app.
 *
 * preact/compat reaches into Preact core's internals. A copy of it bundled into
 * the dist (3.4.2 shipped one taken from Preact 10) renders NOTHING, and throws
 * nothing, on Preact 11. So every `preact*` import in the dist has to stay a
 * bare specifier that the consuming app resolves against its own Preact.
 *
 * Reads the compiled dist, like the rest of this suite (`pnpm test` rebuilds it).
 */

import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

const dist = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../dist')

// filerobot-island is the real-React island, which legitimately carries React.
const bundled = readdirSync(dist)
    .filter(f => /\.c?js$/.test(f) && !f.startsWith('filerobot-island'))
    .map(f => ({ file: f, code: readFileSync(resolve(dist, f), 'utf8') }))

describe('@useupup/preact dist keeps Preact external', () => {
    test('no chunk carries a bundled copy of preact/compat', () => {
        // Symbol.for('react.forward_ref') is defined by compat's own forwardRef
        // and by nothing else that ships in this package.
        const withCompat = bundled
            .filter(({ code }) => code.includes('react.forward_ref'))
            .map(({ file }) => file)
        expect(withCompat).toEqual([])
    })

    test('the ESM entry imports preact/compat and preact/jsx-runtime as externals', () => {
        const entry = readFileSync(resolve(dist, 'index.js'), 'utf8')
        expect(entry).toMatch(/from\s+["']preact\/compat["']/)
        expect(entry).toMatch(/from\s+["']preact\/jsx-runtime["']/)
    })

    test('the CJS entry requires preact/compat as an external', () => {
        const entry = readFileSync(resolve(dist, 'index.cjs'), 'utf8')
        expect(entry).toMatch(/require\(["']preact\/compat["']\)/)
    })

    test('no ESM chunk uses the esbuild __require shim on a preact module', () => {
        // react-webcam (camera chunk) is UMD and calls require('react'); an
        // external behind __require throws "Dynamic require ... is not supported"
        // in a browser. The tsup config bridges that call through an ES import.
        const shimmed = bundled
            .filter(
                ({ file, code }) =>
                    file.endsWith('.js') && /__require\(["']preact/.test(code),
            )
            .map(({ file }) => file)
        expect(shimmed).toEqual([])
    })
})
