import { defineConfig, type Options } from 'tsup'
import { fileURLToPath } from 'node:url'

const bridge = fileURLToPath(
    new URL('./src/filerobot-bridge.tsx', import.meta.url),
)

type EsbuildPlugin = NonNullable<Options['esbuildPlugins']>[number]

// react-webcam is a UMD build that CALLS require('react'). A require() of an
// external is emitted as esbuild's __require shim, which throws in a browser ESM
// chunk. Route that one call through a tiny virtual ESM module instead: its
// import of preact/compat stays a real, external import resolved by the app.
const compatForRequire: EsbuildPlugin = {
    name: 'upup-compat-for-require',
    setup(build) {
        build.onResolve({ filter: /^react$/ }, args =>
            args.kind === 'require-call'
                ? { path: 'preact-compat', namespace: 'upup-compat' }
                : undefined,
        )
        build.onLoad({ filter: /.*/, namespace: 'upup-compat' }, () => ({
            contents: [
                "import * as compat from 'preact/compat'",
                "export * from 'preact/compat'",
                'export default compat',
            ].join('\n'),
            loader: 'js',
        }))
    },
}

export default defineConfig([
    // ── Main build: @useupup/react chrome compiled to preact/compat ────────────────
    {
        entry: ['src/index.ts'],
        format: ['esm', 'cjs'],
        dts: true,
        splitting: true,
        sourcemap: true,
        clean: false, // cleaned once up-front by scripts/clean-dist.mjs
        target: 'es2019',
        // preact, preact/compat, preact/hooks and preact/jsx-runtime must ALL stay
        // external (see `external` below, and the options.external added in
        // esbuildOptions: the react -> preact/compat alias is applied by esbuild
        // AFTER tsup's own external check, so without it esbuild inlines compat).
        // preact/compat reaches into Preact core's internals, so a copy bundled
        // from Preact 10 renders nothing, with no error, on Preact 11. With the
        // app's own Preact resolving them, one build runs on Preact 10 and 11.
        platform: 'browser',
        esbuildPlugins: [compatForRequire],
        noExternal: [
            '@useupup/react',
            'react',
            'react-dom',
            'react-filerobot-image-editor',
        ],
        external: [
            'preact',
            'preact/compat',
            'preact/hooks',
            'preact/jsx-runtime',
            '@useupup/core',
            /filerobot-island\.js$/, // leave the bridge's dynamic island import as a runtime ref (must NOT match filerobot-island-loader)
        ],
        esbuildOptions(options) {
            options.alias = {
                react: 'preact/compat',
                'react-dom': 'preact/compat',
                'react/jsx-runtime': 'preact/jsx-runtime',
                'react/jsx-dev-runtime': 'preact/jsx-runtime',
                'react-dom/client': 'preact/compat',
                'react-filerobot-image-editor': bridge, // was the no-op stub
            }
            options.external = [
                ...(options.external ?? []),
                'preact/compat',
                'preact/jsx-runtime',
            ]
        },
    },
    // ── Island build: real React, alias-free, inlined into one lazy ESM chunk ────
    {
        entry: ['src/filerobot-island.tsx'],
        format: ['esm'],
        dts: false,
        splitting: false,
        sourcemap: true,
        clean: false,
        target: 'es2019',
        platform: 'browser',
        tsconfig: 'tsconfig.island.json',
        noExternal: [
            'react',
            'react-dom',
            'react-konva',
            'konva',
            'react-filerobot-image-editor',
            'styled-components',
        ],
        external: ['preact', 'preact/compat', '@useupup/core'],
        esbuildOptions(options) {
            options.jsx = 'automatic'
            options.jsxImportSource = 'react'
        },
    },
])
