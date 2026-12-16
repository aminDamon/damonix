---
agent: coding
date: 2026-11-24
task: Pin chats in the sidebar and auto-name new chats from aminDamon's final decision
flow: architecture
result: done
review: n/a
---

# Session pin and auto-title

## Summary
Chats can now be pinned (pinned chats sort first within their project). A chat that has no user-given name gets a short title (max 6 words) from an optional `chat_title` field in aminDamon's final decision, at no extra LLM call. Manual rename locks the title against auto-titling.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `src/shared/constants.js` | Adds `SESSION_PIN` (`sessions:pin`) and `SESSION_UPDATED` (`sessions:updated`) | IPC names for pin and title push |
| `src/main/preload.js` | Exposes `pinSession` and `onSessionUpdated` | Renderer access to the new channels |
| `src/main/chats.js` | Adds and exports `limitWords(t, 6)` and `needsAutoTitle(session)` | Title cap and the "needs a name" check |
| `src/main/orchestrator.js` | `runPrompt` also returns `chatTitle` from the optional `chat_title` of the final decision | Carries the title out of the run |
| `src/main/index.js` | contextNote asks for `chat_title` only when needed; saves the title and sends `SESSION_UPDATED`; rename sets `titleLocked: true`; new `SESSION_PIN` handler | Auto-title flow and pin persistence |
| `src/renderer/App.jsx` | `pinChat`, subscription to `onSessionUpdated`, local `titleLocked` on rename, `onPin` to sidebar, browser stubs | Wiring |
| `src/renderer/components/SessionSidebar.jsx` | Pin/unpin button, pin indicator, pinned-first ordering in `groupByProject` | UI |
| `test/chats.test.js` | Tests for `limitWords` and `needsAutoTitle` | Coverage of the pure helpers |

## Behaviour / API impact
- **IPC:** `sessions:pin(id, pinned)` returns `{ok, pinned}`. `sessions:updated` (main to renderer) carries `{sessionId, patch}`.
- **Session fields (new, optional):** `pinned`, `titleLocked`, `autoTitled`. Older sessions without them behave as before; no migration.
- **Cost:** one extra JSON field in the final decision; no separate call.

## Verification
- `test/chats.test.js`: new cases added. Not run by the docs agent.
- Manual UI check (pin, auto-title, rename lock): not run.

## Follow-ups and risks
- Auto-title depends on aminDamon including `chat_title`; if it omits it, the chat keeps its default name.
- Browser stubs in `App.jsx` do not persist pins.

## Docs updated
- Logic doc: [`logic/architecture/sessions.md`](../../logic/architecture/sessions.md)
- ADR (if any): none
- CHANGELOG: yes
