---
"@useupup/core": patch
"@useupup/react": patch
"@useupup/vue": patch
"@useupup/svelte": patch
"@useupup/angular": patch
"@useupup/vanilla": patch
---

File previews hand only audio and video files to the browser's native `<object>` element. A picked file of any other type that is not an image, PDF or text file (an `.xhtml` or `.xml` file, or a type the browser does not know) now shows its file icon in the grid and its name in the preview, where it used to be opened from its `blob:` URL as a document. `@useupup/core/internal` gains `fileCanEmbedInObject(fileType)`, which decides this from the file's MIME type.
