---
'@useupup/next': patch
'@useupup/server': patch
---

The README examples for the server handler now set `getUserId`. Copied as they were, they started cleanly and then refused every upload with `403 AUTH_REQUIRED`.
