---
agent: coding
date: 2026-11-29
task: Fix automatic context compression and usage reporting for Codex
flow: context
result: done
review: n/a
---

# Codex automatic context compression

The normal agent launch path omitted the built-in compression threshold. New and resumed CLI turns now receive the same resolved threshold. The latest rollout request supplies the context size, and a compaction record triggers a notice in the active chat. Matching cumulative counters supply the usage increment for resumed turns.

## Verification

Codex CLI 0.172.0 ran three agent turns against a local model-service simulator. After recreating the manager session and resuming the same thread, the CLI compressed once. The measured context moved from 121,001 to 6,401 tokens. The second turn reported 12,400 input tokens, including the summary request, and the third reported 6,700. The full Node test suite and production renderer build passed.

[Context management](../../logic/flows/context/compress-context.md)
