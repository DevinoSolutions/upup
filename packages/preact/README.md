# @useupup/preact

Preact file uploader with cloud-drive sources (Google Drive, OneDrive, Dropbox,
Box), resumable uploads, theming, and ICU i18n. It is a **`preact/compat`
re-export of [`@useupup/react`](https://www.npmjs.com/package/@useupup/react)** — the
same UI and API, resolved against Preact.

Requires Preact 10.13+ or Preact 11 (`preact` is a peer dependency; the image
editor has additional optional peers — see below). It uses whichever Preact your
app installs, so one release covers both.

## Install

```sh
npm i @useupup/preact
```

## Usage (Client Mode)

Client Mode uploads directly from the browser to your storage; your server only
issues short-lived upload credentials at `uploadEndpoint`.

```tsx
import { UpupUploader } from '@useupup/preact'
import '@useupup/preact/styles'

export function App() {
    return (
        <UpupUploader
            provider="aws"
            uploadEndpoint="/api/upload-token"
            onFileUploadComplete={(file, key) =>
                console.log('Uploaded', file.name, 'to', key)
            }
        />
    )
}
```

`uploadEndpoint` is your own route returning a presigned upload URL — see the
quickstart for a ready-made handler.

The package imports `preact/compat` directly, so your bundler does not need the
`react` / `react-dom` → `preact/compat` aliases for it.

## Server Mode

For credential isolation and server-proxied cloud drives, add
[`@useupup/server`](https://www.npmjs.com/package/@useupup/server) and point the
uploader at it — server mode works identically through the `preact/compat`
re-export:

```tsx
<UpupUploader mode="server" serverUrl="/api/upup" provider="aws" />
```

## Image editor

The optional image editor runs as an **isolated real-React island**: it lazily
loads actual `react` / `react-dom` on demand to render Filerobot, so React never
enters your main Preact bundle. If you enable the editor, install its peers
(`react`, `react-dom`, `react-filerobot-image-editor`, and the `konva` /
`react-konva` / `styled-components` dependencies it needs — see this package's
`peerDependencies`).

## Also exported

Because it re-exports `@useupup/react`, the public surface matches `@useupup/react`
exactly (`UpupUploader`, `UpupThemeProvider`, the brand icons, and the `use*`
hooks).

## Links

- [Preact quickstart](https://useupup.com/docs/quickstarts/preact)
- [Documentation](https://useupup.com/docs/)
- [Source & monorepo](https://github.com/DevinoSolutions/upup)

## License

MIT
