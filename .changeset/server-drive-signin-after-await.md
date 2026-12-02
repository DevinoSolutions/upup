---
'@useupup/core': patch
'@useupup/react': patch
'@useupup/vue': patch
'@useupup/svelte': patch
'@useupup/angular': patch
'@useupup/vanilla': patch
---

Server-mode drive sign-in no longer opens its popup from a stale click. When a transfer or file list answers "sign in again" after a network wait, the drive view shows its Sign-in button instead of calling `window.open` once the click no longer counts, where browsers block the popup (React still opens it straight away while the click's activation is live). A popup that is still blocked now leaves the Sign-in button on screen with a "Popup blocked" message instead of a dead-end error.
