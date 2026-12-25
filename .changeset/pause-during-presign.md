---
'@useupup/core': patch
---

fix: pausing or cancelling while the presign request (or a slow `uploadEndpointHeaders` function) is still running no longer starts the upload once it answers
