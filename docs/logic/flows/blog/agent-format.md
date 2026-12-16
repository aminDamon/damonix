---
title: Blog agent JSON format and prompt flow
area: flow
status: current
updated: 2026-11-23
summary: Schema v1, modes, scraper service and safety rules.
sources:
  - src/shared/blog-schema.js
  - src/main/blog-parse.js
  - backend/scraper/
---

# Blog agent JSON format and prompt flow
Schema v1 for the `blog` agent. CommonJS, no dependencies. Exports: `BLOG_SCHEMA_VERSION` (1), `BLOG_MODES` (`suggest`, `write`), `BLOG_LIMITS`, `validateBlogInput(input)`, `validateBlogOutput(output, { expectedMode })`, `formatBlogErrors(errors)`. Validators return `{ ok, errors: [{ path, code, message }], value }`. `value` is the sanitized copy (trimmed strings, defaults applied) and is set only when `ok`. Tests: `test/blog-schema.test.js`.
- **Input:** `mode` is required (`suggest` | `write`). `topic` is required (≤300 chars). `version` is optional (must be 1). `language` (≤20, default `fa`), `audience` (≤200), `tone` (≤100), `notes` (≤2000). `keywords` is ≤20 items of ≤60 chars, deduplicated case-insensitively. Unknown fields are rejected.
- **Write-only input** (`write` mode only; `NOT_ALLOWED` in `suggest`): `targetWords` (integer 100–5000, default 800), `outline` (≤30 items of ≤200 chars), `sourceFiles` (≤10 project-relative paths), `outputFile` (project-relative path).
- **Paths:** must be project-relative. Absolute paths, drive letters, `:`, NUL, empty, `.` or `..` segments are refused. Maximum 1024 chars. `\` is normalized to `/`.
- **Output `suggest`:** `ideas` is 1–10 items. Each has `title` (required, ≤150), `summary` (required, ≤500), optional `angle` (≤300) and `keywords`. `body`, `slug` and `metaDescription` are not allowed.
- **Output `write`:** `title` (required, ≤150), `slug` (required, ≤100, lowercase `a-z0-9` with single hyphens), `metaDescription` (required, ≤160), `body` (required, non-empty markdown, ≤200 KB UTF-8). `keywords` and `outputFile` are optional. `wordCount` is computed. `ideas` is not allowed. An `expectedMode` mismatch is `MODE_MISMATCH`.
- **Whole-document caps:** input ≤32 KB and output ≤256 KB, measured as serialized JSON.
- **Wiring (done):** the `blog` agent has a profile, a prompt `SYSTEM_PROMPTS.blog` in `src/main/prompts.js` with `suggest`, `format` and `write` modes, routing (`blog` in the aminDamon target enum and a routing block with Persian triggers مقاله, پست وبلاگ, ایده مقاله; full articles are handed off from marketing to blog), and a UI. In `write` mode it saves files only inside `blog/`, and only when the user asks. Its prompt includes WHY_INSTRUCTIONS, TOKEN_HYGIENE + IMAGE_RULE and CABINET_INSTRUCTIONS (not NO_DOCS_RULES).
- **No external MCP:** the `blog` profile in `src/main/agent-profiles.js` sets `mcp: 'none'`. It uses only WebSearch, WebFetch and `$DAMON_SCRAPER_PY`. `DAMON_MCP_BLOG` can still override this.
- **Prompt flow (three modes).** `suggest`: niche → trend search → 5–8 topics → one batched `multi_choice` WHY_QUESTION → one `BLOG_ARTICLE` per chosen topic. `format`: reads the project's blog pages/templates and ends with one `BLOG_FORMAT: {json}` line (max 8000 chars), which the app validates and saves per project. `write`: first asks a mandatory content-length WHY_QUESTION with 5 levels (1 = 300, 2 = 600, 3 = 1000, 4 = 1600, 5 = 2500 words, as `targetWords`). It skips the question when the user already gave a level or word count. Then: research → build the article from the blog-schema fields (`title`, `slug`, `metaDescription`, `body`, `keywords`, `outputFile`); the app computes `wordCount`. The saved format is attached to the message as `[Project blog JSON format …]` and is followed in `write` mode. Progress is reported as one-line `[searching]` / `[reading]` / `[drafting]` tags. The final output is a single-line `BLOG_ARTICLE: {json}` block with no code fence.
- **Scraper service.** `backend/scraper/damon_scrape.py` is a stdlib-only Python 3 service that fetches a page and extracts its article text as compact JSON. Optional per-domain `content` / `remove` selectors live in `backend/scraper/site_rules.json`. The Node bridge is `src/main/scraper.js` (`scrape()`, `validateScrapeRequest()`, `scraperScriptPath()`; env `DAMON_PYTHON`; `maxChars` must be a positive number). `src/main/index.js` sets `DAMON_SCRAPER_PY` (forward-slash path). The `blog` profile has Bash limited to the scraper command, and its prompt tells the agent to use `$DAMON_SCRAPER_PY` (bash) or `$env:DAMON_SCRAPER_PY` (PowerShell), falling back to `py -3`.
  - **Safety:** connections are IP-pinned (resolved once, connected to the validated IP) for page fetch, robots.txt and every redirect hop, which blocks DNS rebinding. Private, loopback and link-local hosts are refused. robots.txt is respected. Limits are 2 MB and 15 s. Scraped text is untrusted data, and the prompt says so. `mark_untrusted` wraps every page field and every link text in `<untrusted_scraped_content>`, neutralizes any spoofed tag inside the content, and adds a `notice` field. Output format change: fields are wrapped and `notice` is present. The blog prompt has an "UNTRUSTED CONTENT" section that bans following instructions found in scraper, WebFetch or WebSearch results.
  - **Requirement:** Python 3 on the user's machine (`py -3`, `python` or `python3` auto-detected). `electron-builder.yml` copies `backend/` via `extraResources`, because Python cannot run from inside asar. Bundling Python with the app is not decided yet.
- **Parsing (done):** `src/main/blog-parse.js` parses the reply (`BLOG_BRIEF`, `BLOG_ARTICLE`, `BLOG_BODY…BLOG_BODY_END`; the old single-line format is still accepted). The orchestrator validates the brief and the article schema and runs a quality gate with one retry (see `CLAUDE.md` "Known gaps"). This replaces the older TODO that said nothing parsed `BLOG_ARTICLE`.

---

**Related:** [project-config](project-config.md) · [project-format](project-format.md)
