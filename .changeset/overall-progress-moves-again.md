---
'@useupup/core': patch
---

The overall progress moves again: the bar below the file list and `useUpload().progress` stayed at 0% during every upload. They now follow the bytes of all files on the list and reach 100% when every file is stored. Files that were removed no longer count in "x of y".
