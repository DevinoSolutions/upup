# @useupup/next

Next.js integration for the [upup](https://github.com/DevinoSolutions/upup) uploader. One install gives you the client UI and the server handlers, split across two entry points so the AWS SDK never reaches your client bundle.

## Install

```sh
npm i @useupup/next
```

## Client (App Router or Pages Router)

```tsx
import { UpupUploader } from '@useupup/next'
import '@useupup/next/styles'

export default function Page() {
    return <UpupUploader mode="server" serverUrl="/api/upup" />
}
```

`@useupup/next` re-exports the full `@useupup/react` client, so client mode
(`<UpupUploader provider="aws" uploadEndpoint="/api/upload-token" />`, no
`@useupup/server`) works too.

## Server — App Router (`app/api/upup/[...path]/route.ts`)

```ts
import { createUpupNextHandler, defineUpupConfig } from '@useupup/next/server'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export const { GET, POST, PUT, DELETE, OPTIONS } = createUpupNextHandler(
    defineUpupConfig({
        storage: {
            type: 'aws',
            bucket: process.env.S3_BUCKET!,
            region: process.env.S3_REGION! /* creds... */,
        },
        // REQUIRED — HMAC-signs upload tokens. Must be ≥16 chars and identical
        // on every instance; the handler THROWS at construction time without it.
        uploadTokenSecret: process.env.UPUP_UPLOAD_TOKEN_SECRET!,
        // Who may upload? Your signed-in user's id, or null to refuse.
        // Without getUserId (or auth) every upload gets 403 AUTH_REQUIRED.
        // Local try-out without sign-in: allowAnonymousUploads: true
        // getSession stands for your own session lookup.
        getUserId: async req => (await getSession(req))?.userId ?? null,
    }),
)
```

## Server — Pages Router (`pages/api/upup/[...path].ts`)

```ts
import { createUpupPagesHandler, defineUpupConfig } from '@useupup/next/server'

export const config = { api: { bodyParser: false } } // REQUIRED — we read the raw body

export default createUpupPagesHandler(
    defineUpupConfig({
        storage: {
            type: 'aws',
            bucket: process.env.S3_BUCKET!,
            region: process.env.S3_REGION!,
        },
        // REQUIRED (≥16 chars) — the handler throws at construction without it.
        uploadTokenSecret: process.env.UPUP_UPLOAD_TOKEN_SECRET!,
        // Who may upload? Your signed-in user's id, or null to refuse.
        // Without getUserId (or auth) every upload gets 403 AUTH_REQUIRED.
        // Local try-out without sign-in: allowAnonymousUploads: true
        // getSession stands for your own session lookup.
        // req is a web Request here, not NextApiRequest.
        getUserId: async req => (await getSession(req))?.userId ?? null,
    }),
)
```

## Deploying to serverless (Vercel / Lambda / Netlify)

- **Persist OAuth state + tokens.** The default `InMemoryTokenStore` keeps OAuth
  `state` and drive tokens in a process-local `Map`. On serverless the redirect and
  callback can hit different instances, so login fails with `400 "Invalid or expired
state"`. Implement the `TokenStore { get, set, delete }` interface against Redis /
  Upstash / KV and pass it as `config.tokenStore`.
- **Function timeout.** Server-mode drive→S3 transfer streams _through_ the function.
  Set `maxDuration` (App Router segment config) and raise it toward your platform max
  for large files. (Direct local uploads bypass the function via presigned PUT.)
- **Memory.** Server-mode drive→S3 transfers stream in fixed 5 MiB chunks (files
  ≤ 5 MiB upload as a single PUT), so the per-transfer memory envelope is one chunk
  regardless of file size — even 128–256 MB functions are fine. This bound is not
  configurable by design.
- **Proxy/CDN origin.** Behind a proxy, pass `createUpupNextHandler(config, { baseUrl })`
  (or `{ trustProxy: true }` to read `x-forwarded-*`) so the OAuth callback URL is
  correct. No-op on Vercel App Router (`req.url` is already public).
- **OAuth redirect URIs.** Register your deployed callback URL
  (`https://<your-domain>/api/upup/auth/<provider>/cb`) in each drive provider's OAuth
  app (Google / Dropbox / OneDrive / Box). It must match the origin that
  `baseUrl`/`trustProxy` resolves to, or login fails with `redirect_uri_mismatch`.
- **Bundling.** Add `serverExternalPackages: ['@aws-sdk/client-s3', '@aws-sdk/s3-request-presigner']`
  to `next.config`.

## Self-hosted (`next start` / Docker)

- The in-memory store works for a single instance but breaks across replicas/restarts
  — use a shared `TokenStore` when scaling horizontally.
- No function timeout, so large transfers are fine; memory stays bounded at ~5 MiB
  per concurrent transfer.

## S3 bucket CORS

Presigned uploads go browser→S3 directly, so the bucket's CORS policy must allow your
site origin for `PUT` (and `GET` for previews). This is bucket configuration, not
`@useupup/next` code.

## Links

- [Next.js quickstart](https://useupup.com/docs/quickstarts/next)
- [Documentation](https://useupup.com/docs/)
- [Source & monorepo](https://github.com/DevinoSolutions/upup)

## License

MIT
