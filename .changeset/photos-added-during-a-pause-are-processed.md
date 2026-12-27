---
'@useupup/core': patch
---

Files added while an upload is paused now go through the processing steps before they are sent. Until now Resume sent them as they were: with `stripExifData` a photo kept its location, and `imageCompression`, `heicConversion`, `thumbnailGenerator` and `checksumVerification` were skipped too. The same holds for Retry after a step failed, and for a file added or replaced while others are being processed. A file that was already processed is not processed a second time, unless a processing option changes. A file that is removed while it is being processed no longer comes back.
