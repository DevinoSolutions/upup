---
'@useupup/next': patch
'@useupup/server': patch
---

`createUpupNextHandler` also returns `OPTIONS`, so the `cors` option works in the Next.js App Router. Export it from your route: `export const { GET, POST, PUT, DELETE, OPTIONS } = createUpupNextHandler(...)`. Without it Next.js answers the browser's preflight without CORS headers and a frontend on another origin cannot upload.

A `getUserId` that returns `undefined` or an empty string gets the same answer as `null`: 401. If your site lets guests upload this way on purpose, return a guest id of your own or set `allowAnonymousUploads: true` without `getUserId`.
