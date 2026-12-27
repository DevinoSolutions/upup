---
'@useupup/core': patch
'@useupup/react': patch
'@useupup/vue': patch
'@useupup/svelte': patch
'@useupup/angular': patch
'@useupup/vanilla': patch
'@useupup/preact': patch
'@useupup/next': patch
---

The uploader now shows why an upload failed. Until now every failure ended as "1 file upload(s) failed" on screen and the reason your server or storage gave reached only `onError`. If several files fail for different reasons, the message names up to three of them.

An HTML error page (a wrong `serverUrl`, a proxy's 502) is no longer used as the message in server mode or for uploads to storage. The HTTP status is shown instead.
