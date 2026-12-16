---
title: Blog project format
area: flow
status: current
updated: 2026-11-23
summary: Per-project blog JSON format edited from the blog desk.
sources:
  - src/main/blog-config.js
  - src/renderer/components/BlogFormatModal.jsx
---

# Blog project format
Per-project blog JSON format, edited from the blog desk.
- **Storage:** `settings.blogFormatByProject`, keyed by `projectKey(projectPath)`. Helpers: `validateBlogFormat`, `getFormat`, `withFormat`. `MAX_FORMAT_CHARS` = 8000.
- **IPC:** `blog:getFormat` / `blog:setFormat` (constants in `src/shared/constants.js`), exposed as `window.damon.blog.getFormat` / `setFormat` through `src/main/preload.js`. The handlers accept only registered project folders. `runPrompt` receives a `blogFormat: {get, set}` option.
- **Orchestrator:** `withBlogFormat` (`src/main/orchestrator.js`) attaches the saved format to the blog's messages. `handleBlogFormat` parses `BLOG_FORMAT:` lines from the reply, validates and saves them, and adds a note to the reply.
- **UI:** the `json` right-click item opens `src/renderer/components/BlogFormatModal.jsx` (Save / Remove / Close). It appears only on the blog desk, in `CompanyFloor.jsx` (3D) and `CompanyFloor2D.jsx` (2D) through the `onAgentJson` prop. `App.jsx` holds the `blogFormatOpen` state.
- **Tests:** `test/blog-config.test.js`, plus the blog prompt cases in `test/prompts.test.js`.

---

**Related:** [agent-format](agent-format.md)
