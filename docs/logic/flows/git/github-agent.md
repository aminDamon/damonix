---
title: GitHub agent
area: flow
status: current
updated: 2026-11-23
summary: Git and gh specialist: routing, safety rules, setup handling.
sources:
  - src/main/prompts.js
  - src/main/agent-profiles.js
---

# GitHub agent
Git and GitHub specialist. Prompt in `src/main/prompts.js` (`github` entry); profile in `src/main/agent-profiles.js` (`claude-sonnet-5`, tools `Bash` + `Edit`, no MCP, no Chrome).
- **Routing (aminDamon):** any git/GitHub request goes to `github`, never to `coding`. Covers commit, push, pull, fetch, merge, rebase, merge conflicts, branches, tags, stash, `.gitignore`, history cleanup, pull requests, issues and releases (English and Persian keywords). It does only the requested step: "write the commit message" produces a message only; "commit" stages and commits; "push" pushes; "check conflicts" reports.
- **Writer:** `github` is listed in `WRITER_AGENTS` (`src/main/orchestrator.js`), so its path locks follow the per-task rules above. It may edit files only to resolve merge conflicts.
- **Safety rules (strict):** it never runs force-push (`--force`, `--force-with-lease`), `git reset --hard`, `git clean -fd`, `git checkout -- .`, branch or tag deletion, history rewrites of pushed commits, or `--no-verify`, unless the user explicitly asked for that exact action in the task. If one is needed it explains why and asks via `WHY_QUESTION`. It also does not change global git config, skip hooks or signing, push to `main`/`master` when a PR was requested, or commit secrets (`.env`, keys, tokens, credentials; it warns and suggests `.gitignore`).
- **Missing setup:** if the folder is not a repository, has no remote, or `gh` authentication fails, it reports what is needed (`git init`, `git remote add origin <url>`, `gh auth login`) instead of guessing.
- **Appearance:** GitHub-logo avatar and desk (`AgentAvatar.jsx`, `AgentDesk.jsx`); desk position in `src/renderer/lib/agents.js`; color and order in `src/shared/constants.js` (`AGENTS`, `TARGET_AGENTS`, `AGENT_COLORS`) and in the `TeamControls.jsx` / `SettingsPanel.jsx` lists.
- **Tests:** `test/prompts.test.js` covers the `github` prompt, routing and the NO_DOCS / auto-doc exceptions.

---

**Related:** [agents](../../architecture/agents.md)
