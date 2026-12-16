---
title: Development setup
area: architecture
status: current
updated: 2026-11-23
summary: Scripts, tests, build and environment notes for working on Damonix.
sources:
  - package.json
  - electron-builder.yml
  - scripts/
---

# Development setup

## Scripts
- `npm run dev` — Vite dev server + Electron
- `npm run build` — Vite build + electron-builder (Windows NSIS)
- `npm run preview` — build the renderer and run Electron against it
- `npm test` — `node --test test/` (Node's built-in runner)
- `node scripts/build-preload.js` — rebuild `src/main/preload.bundle.js` after any change to `preload.js` or `shared/constants.js` (the bundle is gitignored)

## Notes
- If the Electron binary download fails (e.g. 402 from GitHub), set `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` and rerun `node node_modules/electron/install.js`.
- `src/shared/constants.js` is CommonJS so the main process can `require` it; the renderer must not import it directly without a bundler-compatible wrapper.
- `electron-store` is pinned to v8 for CommonJS support.
- `backend/` is copied through `extraResources` in `electron-builder.yml` because Python and the MCP side processes cannot run from inside asar. Bundling Python itself is undecided. The filter allows `**/*.py`, `**/*.json` and `**/*.js`.
- Before publishing auto-updates, replace the `CHANGE_ME` owner/repo in the `publish` block of `electron-builder.yml`.

## Tests
One suite per module under `test/` (`<module>.test.js`). A flow doc lists the suites that cover it; when you add behaviour, add or extend the suite and mention it in the flow doc's **Tests** line.
