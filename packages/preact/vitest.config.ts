import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const __dirname = fileURLToPath(new URL('.', import.meta.url))
// Point @useupup/react to our PREACT-compiled dist (already has react→preact/compat applied by tsup)
const preactDist = resolve(__dirname, 'dist/index.js')

// Preact 11, installed beside the Preact 10 devDependency as `preact-11`
// (npm alias). The "preact-11" project below re-points every `preact` specifier
// at it, so the SAME built dist is exercised against both majors.
const preact11 = resolve(__dirname, 'node_modules/preact-11')
const preact11Alias = [
    { find: /^preact$/, replacement: resolve(preact11, 'dist/preact.mjs') },
    {
        find: /^preact\/compat$/,
        replacement: resolve(preact11, 'compat/dist/compat.mjs'),
    },
    {
        find: /^preact\/hooks$/,
        replacement: resolve(preact11, 'hooks/dist/hooks.mjs'),
    },
    {
        find: /^preact\/jsx-(dev-)?runtime$/,
        replacement: resolve(preact11, 'jsx-runtime/dist/jsxRuntime.mjs'),
    },
    {
        find: /^preact\/test-utils$/,
        replacement: resolve(preact11, 'test-utils/dist/testUtils.mjs'),
    },
]

// NOTE: run tests via `pnpm test` (triggers pretest→tsup), not bare `vitest` —
// the suite resolves @useupup/react to the COMPILED dist, which pretest rebuilds.
// The dist-exists guard lives in vitest.global-setup.ts (run time), NOT here:
// config-eval-time throws break tools that parse this config without a dist
// (knip on a cold clone — the CI knip gate).

export default defineConfig({
    resolve: {
        // Force all preact copies to resolve from one package root
        dedupe: ['preact'],
        alias: [
            // Map @useupup/react to OUR preact-compiled dist instead of react source
            { find: '@useupup/react', replacement: preactDist },
            // Render bridge (authored against the react API) under preact/compat in tests,
            // matching the tsup main-build alias. Does not affect the parity test, which
            // imports the library's pure-data constants subpath (a different specifier).
            { find: /^react$/, replacement: 'preact/compat' },
            { find: /^react-dom$/, replacement: 'preact/compat' },
            { find: /^react\/jsx-runtime$/, replacement: 'preact/jsx-runtime' },
            {
                find: /^react\/jsx-dev-runtime$/,
                replacement: 'preact/jsx-runtime',
            },
            { find: /^react-dom\/client$/, replacement: 'preact/compat' },
        ],
    },
    test: {
        environment: 'jsdom',
        globals: true,
        globalSetup: './vitest.global-setup.ts',
        projects: [
            {
                extends: true,
                test: {
                    name: 'preact-10',
                    include: ['src/**/*.spec.{ts,tsx}'],
                },
            },
            {
                extends: true,
                resolve: { alias: preact11Alias },
                test: {
                    name: 'preact-11',
                    // The render-level specs; the SSR spec needs
                    // preact-render-to-string >= 6.8.2 to read Preact 11 vnodes.
                    include: ['src/__tests__/render.spec.tsx'],
                    // Inline so its `preact` imports go through the alias above.
                    server: { deps: { inline: [/@testing-library\/preact/] } },
                },
            },
        ],
        coverage: {
            provider: 'v8',
            reporter: ['text', 'json-summary', 'html'],
            reportsDirectory: '../../coverage/preact',
            // measured 2026-07-04: statements 19.33% branches 11.36% functions 23.14% lines 19.81%
            thresholds: {
                statements: 16,
                branches: 8,
                functions: 20,
                lines: 16,
            },
        },
    },
})
