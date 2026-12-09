---
'@useupup/preact': patch
---

The Preact uploader now renders on Preact 11, and `npm i @useupup/preact` installs on it without `--legacy-peer-deps`. The build had bundled its own copy of `preact/compat` taken from Preact 10, which renders nothing (and logs nothing) on Preact 11. `preact`, `preact/compat`, `preact/hooks` and `preact/jsx-runtime` now stay external, so the app's own Preact is used. The peer range is `^10.13.0 || ^11.0.0`, tested on 10.13.0, 10.29.8, 11.0.0 and 11.3.0. The `react` / `react-dom` → `preact/compat` aliases are no longer needed for this package.
