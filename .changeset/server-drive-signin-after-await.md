---
'@useupup/core': patch
'@useupup/react': patch
'@useupup/vue': patch
'@useupup/svelte': patch
'@useupup/angular': patch
'@useupup/vanilla': patch
---

Server-mode drive sign-in no longer opens its popup after a network wait. When a transfer or file list answers "sign in again", the drive view now shows its Sign-in button instead of calling `window.open` from a stale click, where browsers block the popup. A popup that is still blocked now leaves the Sign-in button on screen with a "Popup blocked" message instead of a dead-end error.
