# Documentation standards

Short rules so every doc looks the same and stays findable. They follow common best practice: *docs as code* (versioned with the source, reviewed in the same PR), the four Diátaxis kinds (reference, explanation, how-to, tutorial) kept apart, ADRs for decisions, and a single owner per fact.

## 1. One topic, one file, one place
- A file answers one question. If a section outgrows ~300 lines, split it.
- A fact lives in exactly **one** doc; every other doc links to it instead of copying it.
- Place a doc by *what it describes*, not by when it was written:

| It describes… | Goes in |
|---------------|---------|
| System-wide design (processes, orchestration, sessions, providers, auth, MCP) | `logic/architecture/` |
| A user-facing flow or subsystem (files, cabinet, testing, blog, git, goal, context, ops) | `logic/flows/<flow>/` |
| An external service or side process | `logic/integrations/` |
| The standalone `server/` | `logic/server/` |
| Product/narrative text for people, not developers | `logic/product/` |
| Open gaps, TODOs | `logic/status/` |
| *Why* a design was chosen | `decisions/` |
| *What an agent did* in one run | `agent-reports/<agent>/` |

## 2. File names
- `kebab-case.md`, English, ASCII only. Persian documents get the suffix `-fa` (`overview-fa.md`); the language of the body can be Persian, the file name stays ASCII.
- Reports: `YYYY-MM-DD-<short-slug>.md` (add `-2`, `-3` for a second report on the same day with the same slug).
- ADRs: `NNNN-<slug>.md`, four digits, never renumbered.

## 3. Front matter (logic docs)
Every file in `logic/` starts with:

```yaml
---
title: Human readable title
area: architecture | flow | integration | server | product | status
status: current | draft | deprecated
updated: YYYY-MM-DD        # last time someone verified the doc against the code
summary: One sentence, used by indexes and by agents that grep before reading.
sources:                   # code the doc describes: the reader can verify against these
  - src/main/example.js
---
```

- `status: draft` = not fully verified; `deprecated` = kept for history, link to the replacement at the top.
- `updated` changes whenever the content is touched, even for a one-line fix. It is a promise: *"checked against the code on this date"*.
- `sources` is what the `docs` agent greps to find which doc a changed file belongs to. Keep it accurate: when a flow gains a file, add it.

## 4. Writing style
- Start with what and why in two or three sentences, then details. Put the rule before the exception.
- Prefer short bullets with **bold lead-ins** for facts (limits, defaults, IPC names), tables for comparisons, and code blocks for shapes.
- Always name the real thing: file path, function, IPC channel, setting key, env var, test file. Never "somewhere in main".
- End a flow doc with the **Tests** it is covered by and a **Known limitations** list; never hide a gap.
- Link with relative paths. Link to code as `src/main/file.js` (no line numbers in docs; they rot).
- English for technical docs. Persian is allowed for product/narrative docs in `logic/product/`; keep technical names in English so they match the code.

## 5. Agent reports (`agent-reports/`)
- One report per agent run that **changed files**, written by `docs` from the agent's `CHANGES:` list. Read-only runs (analysis, review) get a report only if they produced findings worth keeping, and then use the same template.
- Reports are **append-only history**. Never rewrite one to match later reality; write a new report or an ADR.
- Keep each report under ~60 lines. Link to logic docs instead of repeating them.
- Template: [`agent-reports/TEMPLATE.md`](agent-reports/TEMPLATE.md). Every report adds one row to [`agent-reports/INDEX.md`](agent-reports/INDEX.md).

## 6. ADRs (`decisions/`)
- Use [`decisions/TEMPLATE.md`](decisions/TEMPLATE.md). Status: `proposed` → `accepted` → `superseded by NNNN` | `deprecated`.
- An accepted ADR is immutable except for its status line. To change a decision, write a new ADR that supersedes it.
- Write an ADR when: the choice is hard to reverse, affects several modules, or someone will later ask "why didn't we just…?".

## 7. Lifecycle and ownership
| Event | Doc action | Who |
|-------|-----------|-----|
| Agent changed code | update the matching flow doc + 1 report + 1 CHANGELOG entry | `docs` (auto-doc hand-off) |
| New flow/feature | create `logic/flows/<flow>/<topic>.md` + link it in `logic/README.md` | `docs` |
| Design decision | new ADR | `docs` (draft from `flow`/`coding` notes) |
| Gap found / closed | edit `logic/status/known-gaps.md` and the flow doc | `docs` |
| Trivial change (`TRIVIAL: yes`) | nothing | — |
| Doc proven wrong | fix it, set `updated`, note it in a report | `docs` |

Docs are reviewed like code. A stale doc is a bug: if you notice one, fix it in the same change.

## 8. Checklist before finishing a doc edit
- [ ] Front matter present, `updated` set, `sources` accurate.
- [ ] Claims verified against the code (or `status: draft`).
- [ ] No duplicated facts; links point to the owner doc.
- [ ] Tests and known limitations listed (flow docs).
- [ ] New file linked from `logic/README.md`.
- [ ] Report written and `INDEX.md` updated; CHANGELOG entry added.
