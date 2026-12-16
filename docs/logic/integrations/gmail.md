---
title: Gmail email connection (marketing)
area: integration
status: current
updated: 2026-11-23
summary: OAuth bridge, damon_email MCP server and approval flow.
sources:
  - src/main/email-connect.js
  - backend/email/damon-email-mcp.js
---

# Gmail email connection (marketing)
- **Connect:** right-click the marketing desk (2D or 3D) and choose `Email`, which opens `EmailConnectModal.jsx`. It connects Gmail with Google OAuth (PKCE) through a local HTTP bridge in `src/main/email-connect.js`. No password is stored; tokens are encrypted with Electron `safeStorage`. IPC: `email:status`, `email:connect`, `email:disconnect`, `email:setRead`.
- **MCP server:** `backend/email/damon-email-mcp.js` is a stdio MCP server named `damon_email`. It exposes `email_status`, `email_list`, `email_read`, `email_draft` and `email_send`. `agent-manager.js` passes its config (`emailConfig`) to the CLI with `--mcp-config`, and `index.js` writes the config file to `%TEMP%`. Only the `marketing` profile sets `emailMcp: true`.
- **Approval:** `email_draft` and `email_send` each open an approval dialog before anything is created or sent.
- **No Bash:** `marketing` has no `Bash` tool. The prompt's EMAIL section uses the MCP tools, not curl.
- **Build:** `electron-builder.yml` `extraResources` copies `backend/` (as it does for `backend/scraper`) because the server runs as a separate process outside asar. The filter includes `**/*.js` (added alongside `**/*.py` and `**/*.json` for the Umami MCP server below), so `damon-email-mcp.js` is bundled.

---

**Related:** [umami](umami.md)
