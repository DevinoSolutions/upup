---
'@useupup/core': patch
---

An upload run reports success only when every file is stored. Until now two cases ended as "done" with a file missing: a pause or cancel that a transfer did not react to, and a file added while the others were uploading. A paused run with files left to send stays paused, a cancelled one goes back to idle, and a late file waits for the next upload.

A pause during a retry no longer shows as a failure, and the retry after it reports its files again.

`retry()` and `resume()` now end like `upload()` when a custom upload returns no `key`: the file counts as uploaded and `upload-all-complete` fires.
