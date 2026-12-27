<p align="center">
  <a href="https://useupup.com">
    <img src="./assets/upup-banner.png" alt="upup — one file uploader with native UI for React, Vue, Svelte, Angular, Vanilla JS, and Preact" width="720" />
  </a>
</p>

<h3 align="center">One file uploader. Every framework.</h3>

<p align="center">
  A headless upload engine with native, DOM-identical UI packages for
  <b>React</b>, <b>Vue</b>, <b>Svelte</b>, <b>Angular</b>, <b>Vanilla&nbsp;JS</b>, and <b>Preact</b> —
  with optional server-mode uploads, cloud drives, camera, screen capture, and link imports.
</p>

<p align="center">
  <a href="https://github.com/DevinoSolutions/upup/actions/workflows/main.yml"><img src="https://github.com/DevinoSolutions/upup/actions/workflows/main.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT" /></a>
  <a href="https://discord.gg/ny5WUE9ayc"><img src="https://img.shields.io/discord/1299099371647930502?label=discord&logo=discord&logoColor=white&color=5865F2" alt="Discord" /></a>
</p>

<p align="center">
  <a href="https://useupup.com">Website</a> ·
  <a href="https://useupup.com/docs/getting-started">Docs</a> ·
  <a href="https://useupup.com#demo">Live Demo</a> ·
  <a href="https://discord.gg/ny5WUE9ayc">Discord</a>
</p>

---

**upup** is a free, MIT-licensed file uploader built as one headless
[`@useupup/core`](packages/core) engine with a matching native UI for every major
framework. React is the visual canon; the Vue, Svelte, Angular, Vanilla, and
Preact ports render the **same DOM** with the **same props**, verified by a
cross-framework parity harness (structure, classes, accessibility attributes,
text). Uploads go straight from the browser to any S3-compatible storage over
presigned URLs, signed either by a route you write (Client Mode) or by
[`@useupup/server`](packages/server) on your backend, with an HMAC-signed trust
model and server-side cloud-drive OAuth (Server Mode).

## Install

Pick the package for your framework — the component API and the rendered DOM contract are identical across all of them:

| Package            | Install                  | Get started                                                        |
| ------------------ | ------------------------ | ------------------------------------------------------------------ |
| `@useupup/react`   | `npm i @useupup/react`   | [React quickstart](https://useupup.com/docs/quickstarts/react)     |
| `@useupup/vue`     | `npm i @useupup/vue`     | [Vue quickstart](https://useupup.com/docs/quickstarts/vue)         |
| `@useupup/svelte`  | `npm i @useupup/svelte`  | [Svelte quickstart](https://useupup.com/docs/quickstarts/svelte)   |
| `@useupup/angular` | `npm i @useupup/angular` | [Angular quickstart](https://useupup.com/docs/quickstarts/angular) |
| `@useupup/vanilla` | `npm i @useupup/vanilla` | [Vanilla quickstart](https://useupup.com/docs/quickstarts/vanilla) |
| `@useupup/preact`  | `npm i @useupup/preact`  | [Preact quickstart](https://useupup.com/docs/quickstarts/preact)   |
| `@useupup/next`    | `npm i @useupup/next`    | Client re-export + `/server` route handlers (App & Pages routers)  |
| `@useupup/core`    | `npm i @useupup/core`    | Headless engine — state, pipeline, drive plugins, i18n, theme      |
| `@useupup/server`  | `npm i @useupup/server`  | Server Mode — S3 presign/multipart, drive OAuth, HMAC trust model  |

## Quick start (React)

```tsx
import { UpupUploader } from '@useupup/react'
import '@useupup/react/styles'

export default function Uploader() {
    return <UpupUploader provider="aws" uploadEndpoint="/api/upload-token" />
}
```

Client Mode uploads directly from the browser to your storage; your server only
issues short-lived presigned URLs at `uploadEndpoint` — a route you provide,
either a small presign handler of your own or `@useupup/server`'s
`createUpupHandler` (see [Server mode](#server-mode) below). The stylesheet is a
separate import so projects without Tailwind get the same look. Every other
framework mounts the same component with the same props — see the per-framework
quickstarts in the [install table](#install) above.

## Server mode

Let your own backend sign every upload and run cloud-drive OAuth, so storage
credentials and drive OAuth tokens never reach the browser. File bytes still go
straight from the browser to your bucket over presigned URLs; drive files stream
from your server into the bucket. `createUpupHandler` mounts on any Node or edge
framework and enforces an HMAC-signed trust model — `uploadTokenSecret` is
**required** and must be at least 16 characters:

```ts
// app/api/upup/[...route]/route.ts  (Next.js App Router)
import { createUpupHandler } from '@useupup/server'

const handler = createUpupHandler({
    storage: {
        type: 'aws',
        bucket: process.env.S3_BUCKET!,
        region: process.env.S3_REGION!,
    },
    uploadTokenSecret: process.env.UPUP_UPLOAD_TOKEN_SECRET!, // required · stable · high-entropy · >=16 chars
    // Who may upload? Your signed-in user's id, or null to refuse. getSession is your own lookup.
    getUserId: async req => (await getSession(req))?.userId ?? null,
})

export const GET = handler
export const POST = handler
```

Without `getUserId` (or `auth`) the handler refuses every upload with
`403 AUTH_REQUIRED`. To try it locally before you have sign-in, use
`allowAnonymousUploads: true` instead and remove it before you deploy.

S3 credentials resolve from the standard AWS environment
(`AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` or an IAM role), or you can pass
`accessKeyId` / `secretAccessKey` explicitly. Then point the uploader at the handler:

```tsx
<UpupUploader mode="server" serverUrl="/api/upup" provider="aws" />
```

Express, Fastify, and Hono handlers ship as subpath exports
(`@useupup/server/express`, `@useupup/server/fastify`, `@useupup/server/hono`), and
`@useupup/next` wraps both the App and Pages routers.

> **Full docs → [useupup.com/docs/getting-started](https://useupup.com/docs/getting-started)** · **Server Mode setup → [`apps/landing/content/docs/guides/server-mode-setup.mdx`](apps/landing/content/docs/guides/server-mode-setup.mdx)**

## Features

- **Headless core.** `@useupup/core` is a zero-framework-dependency engine: file state, an upload pipeline (compression, HEIC→JPEG, EXIF stripping, checksums, thumbnails, optional Web Worker offload), cloud-drive plugins, i18n, and theming. Build your own UI on it, or use a native package.
- **Native UI for six frameworks.** React, Vue, Svelte, Angular, Vanilla JS, and Preact — same DOM structure, same `upup-` classes, enforced by a cross-framework parity harness.
- **Client or Server mode.** Direct browser → storage presigned uploads in both: sign them with a route you write, or let [`@useupup/server`](packages/server) sign them with an HMAC-signed trust model (signed length, key/uploadId binding, mandatory secrets) and run cloud drives server-side.
- **S3-compatible storage.** AWS S3, Cloudflare R2, MinIO, DigitalOcean Spaces, Backblaze B2, Wasabi — any S3-compatible endpoint.
- **Cloud drives.** Import from Google Drive, OneDrive, Dropbox, and Box, in client or server mode.
- **More sources.** Drag-and-drop, file picker, camera, screen capture, audio recording, and link (URL) import.
- **Resumable uploads.** Optional for large files, in two forms: S3 multipart through `@useupup/server`, which resumes at the last completed part after a reload or crash, or tus against an external tus server, loaded on demand so it never weighs down the core bundle.
- **Image editor.** Crop, rotate, and annotate before upload (React / Preact only).
- **i18n & theming.** ICU-based localization with 9 bundled locales and RTL support, plus a slot-level theming system that targets every rendered element.
- **TypeScript-first.** Full type definitions out of the box.

## Used in production

Both apps below run the upup v3.1 engine under its previous `@upupjs/*` scope —
the same codebase, published before the rename to `@useupup/*`.

- **uNotes** — AI doc uploads for past exams → [unotes.net](https://unotes.net)
- **Shorty** — media uploads for transcripts → [aishorty.com](https://aishorty.com)

## Community

Questions, ideas, or something you built with upup? Join us on
[Discord](https://discord.gg/ny5WUE9ayc). Bugs and feature requests go to
[GitHub issues](https://github.com/DevinoSolutions/upup/issues).

## Contributing

PRs welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and our
[Code of Conduct](CODE_OF_CONDUCT.md). Found a vulnerability? See the
[Security Policy](SECURITY.md).

---

## Monorepo layout

This repo is a [pnpm workspace](https://pnpm.io/workspaces) driven by
[Turborepo](https://turbo.build/repo).

```
upup/
├── packages/core/     # @useupup/core    — headless engine (state, pipeline, drives, i18n, theme)
├── packages/react/    # @useupup/react   — canonical UI
├── packages/vue/      # @useupup/vue     — native Vue port (DOM-identical to react)
├── packages/svelte/   # @useupup/svelte  — native Svelte port
├── packages/angular/  # @useupup/angular — native Angular port
├── packages/vanilla/  # @useupup/vanilla — framework-free port
├── packages/preact/   # @useupup/preact  — preact/compat re-export of react
├── packages/next/     # @useupup/next    — client re-export + /server route handlers
├── packages/server/   # @useupup/server  — server-mode endpoints (S3 presign/multipart, drive OAuth)
├── apps/playground/   # Main dev app
├── apps/landing/      # Marketing site (useupup.com) + docs served at /docs (fumadocs; MDX in content/docs)
├── apps/e2e-test/     # Playwright: deep React suite + cross-framework parity harness
└── turbo.json         # Build pipeline
```

### Getting started (development)

```bash
git clone https://github.com/DevinoSolutions/upup.git
cd upup
nvm use                 # Node 20.20.2, pinned in .nvmrc
pnpm install
pnpm dev                # landing + docs + playground + package watchers, via Turborepo
```

| Command          | Description                         |
| ---------------- | ----------------------------------- |
| `pnpm dev`       | Run everything in watch mode        |
| `pnpm build`     | Build all packages + apps           |
| `pnpm test`      | Run every package's vitest suite    |
| `pnpm typecheck` | `tsc --noEmit` across every package |

Releases go through [changesets](https://github.com/changesets/changesets):
pushes to `master` open a release PR and publish the public packages via CI
(`.github/workflows/publish.yml`).

---

<p align="center">
  <a href="https://discord.gg/ny5WUE9ayc">💬 Discord</a> · <a href="https://github.com/DevinoSolutions/upup/issues">🐛 Issues</a> · <a href="https://useupup.com">🌐 Website</a>
</p>

<p align="center">
  <a href="LICENSE">MIT License</a> · Made with ❤️ by <a href="https://devino.ca/">Devino</a>
</p>
