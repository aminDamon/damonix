# 0004. Scripted browser tests: generate with AI once, run with no AI

- **Status:** accepted
- **Date:** 2026-11-23 (recorded from the existing design)
- **Area:** flow/testing

## Context
An earlier design let the model drive a live browser to judge each scenario. It cost a browser-driving turn per run and could take different paths, and give different verdicts, on different runs.

## Decision
The `testing` agent explores the page with Playwright MCP **once** and writes a standalone `@playwright/test` script into the project. The app runs it with `npx playwright test` (no model, no agent) and the script's own assertions decide the tick.

## Alternatives considered
- **Live AI-driven runs** - expensive and non-reproducible (removed).

## Consequences
- Good: zero tokens per run, reviewable and versionable scripts, repeatable verdicts.
- Cost/risk: scripts can go stale when the page changes; the first run downloads Playwright and Chromium.

## References
[scripted-tests](../logic/flows/testing/scripted-tests.md).
