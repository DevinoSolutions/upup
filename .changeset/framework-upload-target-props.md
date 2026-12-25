---
'@useupup/core': minor
'@useupup/react': minor
'@useupup/vue': minor
'@useupup/svelte': minor
'@useupup/angular': minor
'@useupup/vanilla': minor
---

feat: `uploadStrategy` and `uploadEndpointHeaders` are now props of the framework components (React, Vue, Svelte, Angular, Vanilla, Preact, Next). They were headless-only, so the components dropped them: an app using a component could not upload with its own code (Supabase, Firebase, Appwrite) or send a token to `uploadEndpoint`.
