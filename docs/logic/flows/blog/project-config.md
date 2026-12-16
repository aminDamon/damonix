---
title: Blog project config
area: flow
status: current
updated: 2026-11-23
summary: Per-project on/off switch for the blog agent.
sources:
  - src/main/blog-config.js
---

# Blog project config
Per-project on/off switch for the `blog` agent.
- **Storage:** `settings.blogByProject`, keyed by `projectKey(projectPath)`. Helpers: `validateBlogConfig`, `getConfig`, `isBlogEnabled`.
- **Gate:** `disabledAgents()` in `src/main/index.js` keeps `blog` disabled unless the project's config has `enabled: true`. Projects that existed before this change default to disabled.
- **IPC:** `blog:getConfig` / `blog:setConfig` (constants in `src/shared/constants.js`), exposed as `window.damon.blog.*` through `src/main/preload.js`.
- **UI:** `src/renderer/components/BlogConfigPanel.jsx`, rendered by `SettingsPanel.jsx` (new `projectPath` prop); `App.jsx` passes the project path.
- **Routing gate:** while `blog` is disabled, `aminDamon` (`src/main/prompts.js`) does not route to `blog` or `marketing` for articles and replies with the `{"enabled": true}` activation JSON. `orchestrator.js` adds a context note when `blog` is in `disabledAgents`, which blocks the `marketing` hand-off too. The rule is tested by `blog routing` in `test/prompts.test.js`.
- **Tests:** `test/blog-config.test.js`, plus the `blog routing` cases in `test/prompts.test.js` and the per-project gate cases in `test/orchestrator.test.js` (the activation-JSON note is present and blocks routing when `blog` is disabled, and absent when enabled).

---

**Related:** [agent-format](agent-format.md)
