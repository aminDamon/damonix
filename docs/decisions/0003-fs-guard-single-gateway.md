# 0003. `fs-guard` is the single gateway from renderer paths to disk

- **Status:** accepted
- **Date:** 2026-11-23 (recorded from the existing design)
- **Area:** flow/filesystem

## Context
The renderer supplies project paths. Traversal, symlinks, Windows alternate data streams and reserved device names, and secret files (`.env`, keys) are all attack paths.

## Decision
All renderer-supplied project paths are resolved by `src/main/fs-guard.js`: registered root via `realpath`, deny-list on every segment (before and after realpath), traversal/ADS/device-name rejection, size caps, no silent overwrite, atomic writes, deletes to the OS trash. No other code maps a renderer path to disk.

## Alternatives considered
- **Per-handler checks** - drift and gaps are inevitable.
- **Trust the renderer** - unacceptable with agent-influenced content.

## Consequences
- Good: one audited choke point with its own tests.
- Cost/risk: every new file feature must be added to `fs-guard` rather than done ad hoc.

## References
[fs-guard](../logic/flows/filesystem/fs-guard.md).
