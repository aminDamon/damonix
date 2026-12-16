---
title: Compress context
area: flow
status: current
updated: 2026-12-06
summary: Manual handoff summaries, automatic thresholds and Codex thread compaction.
sources:
  - src/main/agent-manager.js
  - src/main/orchestrator.js
  - src/main/providers/codex-context.js
  - src/main/providers/codex-runtime.js
---

# Compress context
Sidebar button (shrink icon, next to the clear button) → IPC `agent:compressContext` (`IPC.COMPRESS_CONTEXT`, `window.damon.compressContext(sessionId)`) → `AgentManager.compressContext` (`agent-manager.js`). Allowed while tasks run.
- **How:** per agent of the default slot, a step in that agent's message chain asks the agent to write a structured handoff summary (Goal / State / Decisions / Files / Open issues, no tools), then its process is killed and replaced lazily: the summary is stored in `slot.seeds[agent]` and prepended once to the first message of the fresh process (`seedBlock`).
- **Safety:** because it is a chain step, it runs strictly after the in-flight turn and before messages queued later (never mid-turn, writers finish their edit first). If the summary fails, times out, or is under 200 chars, the old process and context stay untouched. Agents with under ~4k tokens of conversation (`_droppableTokens`) are skipped. Extra slots (parallel tasks) are not touched. `clearContext` also drops seeds. Not counted as a pass; no user confirmation.
- **Cost:** one summary turn per agent (reads the cache once) plus a cold start (MCP wait, new cache write) on the next message; worthwhile for large contexts only. Result per agent: `{ agent, status: compressed|skipped|failed, before, after }` (token estimates, chars/4); the UI shows the total before → after.

## Automatic compression

The default threshold is 75,000 tokens for coding, testing and security, and 120,000 for other agents. In order of precedence, `DAMON_AUTO_COMPRESS_TOKENS_<AGENT>`, `DAMON_AUTO_COMPRESS_TOKENS` and `settings.autoCompressTokens` override the default. Positive overrides have a minimum of 20,000.

Codex receives the threshold as `model_auto_compact_token_limit` on both new and resumed turns. Its CLI compacts history within the same thread. A setting of zero leaves compaction timing to the CLI configuration. After a turn, Damonix reads the latest request size and model window from the local rollout. A recorded compaction produces a notice in the active chat. When the CLI reports thread-lifetime usage on resume, matching rollout counters let Damonix charge the turn's increment.

Other runtimes use `_maybeAutoCompress` to queue a handoff summary for the default slot after a successful, unguarded turn. A setting of zero disables this automatic handoff. After a successful handoff or failed summary, the context must grow by another 20,000 tokens before the next attempt.

Regression coverage lives in `test/agent-manager.test.js` and `test/provider-runtime.test.js`.

## New-task compression

When a new prompt first routes to `coding`, the orchestrator calls `maybeResetForNewTask(sessionId, 'coding', taskId)`. If the agent's context is over 40,000 tokens (`NEW_TASK_COMPRESS_TOKENS`), the context left by earlier tasks is summarized before the new task's message. Otherwise every call of the new task would re-read it. This is the same chain step as the manual button, so the new message is queued behind it. A failed summary keeps the old process. It never kills the process without a summary.

It is skipped when:
- `coding` was already routed in this prompt. A fix after review needs the task's own context.
- The default slot belongs to another running task. Extra slots start empty.
- A turn or a summary for the agent is already queued.
- Automatic compression is off (threshold 0).
- Less than 20,000 tokens are conversation (`_droppableTokens`: real growth since the process's first API call, at least chars/4). A summary plus a cold start would cost more than it saves.
- A summary failed recently. It is retried after another 20,000 tokens of growth.

Tests are in `test/agent-resume.test.js`.

## Measuring

- The chat's context meter (`getContextEstimate`) uses the real context size from the API (`ctxTokens`). It falls back to chars/4 only before the first reply.
- The `before` figure of a compression, and the check that skips small agents, use `_droppableTokens`, which counts tool output. `after` is the summary size. Both are conversation tokens: the fixed system prompt and tools are left out of both.
- A process started with `--resume` is already primed, so the agent prompt is not prepended to its first message again.

## Restart safety and the project note

- **Summary survives a restart.** Compression forgets the old resume id. The summary is therefore also saved in the resume-id store as `<agent>::seed` (`persistSeed`). After a restart, `_deliver` loads it before spawning, and the new process starts from it. It is removed once the new conversation has an id (`seedSaved`: Claude init, or a successful Codex turn) and by `_forgetResume` (reset, disable, clear, mode switch).
- **Project context note once per process.** The orchestrator passes the project note (Founder company block, cabinet/rules index, power note) as `sendToAgent(..., opts.note)` when `manager.deliversContextNote` is set. `_withNote` sends it:
  - whole to a process that has not seen it (new, compressed or resumed);
  - as `unchanged` when nothing changed;
  - otherwise as only the changed lines, grouped under their section (`noteDelta`).

  The whole note is sent again every 8 updates (`NOTE_FULL_EVERY`), and when a delta is not under half the size of the whole note. Before this, the ~20k-char Founder block was prepended to every prompt (+~12k tokens of aminDamon context per prompt).

---

**Related:** [sessions](../../architecture/sessions.md)
