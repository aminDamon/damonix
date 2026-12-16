---
title: Umami Analytics connection (seo, marketing)
area: integration
status: current
updated: 2026-11-23
summary: Connect flow, damon_umami MCP server, campaign report and DNS-rebinding protection.
sources:
  - src/main/umami-connect.js
  - backend/umami/
---

# Umami Analytics connection (seo, marketing)
- **Connect:** right-click the `seo` desk (2D or 3D) and choose `Analytics`, or open it from the Settings panel's "Umami Analytics" row (both open `UmamiConnectModal.jsx`). The user supplies their own Umami instance URL, an API token (Umami: Settings → API Keys → Add API Key — never a username/password) and a website id. `src/main/umami-connect.js` validates the token with `GET /api/me` before saving; the token is encrypted with Electron `safeStorage`, never stored or logged in plain text. IPC: `umami:status`, `umami:connect`, `umami:disconnect`.
- **MCP server:** `backend/umami/damon-umami-mcp.js` is a stdio MCP server named `damon_umami`. It exposes `umami_stats`, `umami_pageviews`, `umami_top_pages`, `umami_referrers` and `umami_events`, each taking `startAt`/`endAt` ISO date strings. It reads `DAMON_UMAMI_URL`, `DAMON_UMAMI_TOKEN` and `DAMON_UMAMI_WEBSITE_ID` from its own process env and returns a clear `NOT_CONNECTED` error (never crashes) when they are missing. `agent-manager.js` passes its config (`umamiConfig`) to the CLI with `--mcp-config`; `index.js`'s `manager.umamiMcpFile` writes the config file to `%TEMP%` and returns `null` (no file, server skipped) when Umami is not connected, so the agent still works, just without analytics tools.
- **Agent profiles:** `seo` and `marketing` both set `umamiMcp: true` (`src/main/agent-profiles.js`); `manager.agentEnv` injects the token/URL/website id only into those two agents' process env. The `UMAMI_INSTRUCTIONS` prompt block (`src/main/prompts.js`) is appended to both: call `umami_stats` first for an overview, always state the date range used, and if the tools are unavailable, note that analytics are not connected and continue instead of stopping. For `seo` it adds a rule to correlate traffic with technical findings (e.g. prioritize fixes on high-traffic slow pages); for `marketing` it points at `umami_referrers`/`umami_events` for campaign analysis.
- **Campaign report:** the `umami_campaign_report` tool (`backend/umami/damon-umami-mcp.js`, logic in `backend/umami/campaign-report.js`, no network code there) returns a campaign report as JSON or markdown; the MCP `tools/list` no longer exposes the internal `handler`. Campaign briefs use schema v1 in `src/shared/campaign-brief.js`; `orchestrator.js` injects them into blog/video agents once per agent. Conversion rate = conversion events ÷ visits, because Umami counts events, not unique visitors. Marketing reports are written to `marketing/reports/`; `marketing/competitors.json` is the only file marketing may update in place. Tests: `test/campaign-report.test.js`.
- **DNS rebinding protection:** since the Umami URL is user-supplied (often self-hosted), both the MCP server and `umami-connect.js` resolve the host once and pin every request to that validated IP (same approach as `damon_scrape.py`'s pinned connections), rejecting private/loopback/link-local addresses unless `DAMON_UMAMI_ALLOW_PRIVATE=1` (tests/dev only).
- **Build:** bundled the same way as the email MCP server, via `electron-builder.yml`'s `**/*.js` filter on `extraResources`.
- **No new routing target:** Umami is a background data source for `seo`/`marketing`, not something `aminDamon` routes to directly.
- **Tests:** `test/umami-connect.test.js` (connect success/failure, disconnect, status shape, `agentEnv`, DNS-rebinding rejection, bad-input validation), plus `umamiMcp`/config-injection cases in `test/agent-profiles.test.js`.

---

**Related:** [gmail](gmail.md)
