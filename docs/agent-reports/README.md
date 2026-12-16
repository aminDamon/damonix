# Agent reports

A short, append-only record of what each agent changed and why, written after the agent's run by the `docs` agent (the only documentation writer, see [ADR 0002](../decisions/0002-only-docs-agent-writes-docs.md)).

Where `logic/` says how the system works **now**, a report says **what happened in one run**. Reports are never rewritten to match later reality.

## Layout
```
agent-reports/
├── README.md        this file
├── TEMPLATE.md      copy this for every report
├── INDEX.md         one line per report, newest first
└── <agent>/         one folder per agent: aminDamon, coding, flow, docs, reviewer, testing, security,
    │                analyze, idea, seo, marketing, blog, github, video, asking
    └── YYYY-MM-DD-<slug>.md
```
Create the agent folder on its first report.

## When is a report written?
- An agent run **changed files** (it ended with a `CHANGES:` list) and was not trivial (`TRIVIAL: yes` skips docs and reports).
- A read-only run (analyze, security, reviewer, flow) produced findings or a plan worth keeping.
- `github` runs do not create reports (commits and pushes are already in git history).

## Who writes it, and how
The `auto_doc` hand-off gives `docs` the `CHANGES:` sections of every agent that worked on the task. `docs` writes **one report per contributing agent**, then adds one row per report to [`INDEX.md`](INDEX.md). It also updates the logic doc of the flow and adds one CHANGELOG entry (see [STANDARDS](../STANDARDS.md) §7). One edit per file.

## Rules
- Use [`TEMPLATE.md`](TEMPLATE.md). Under about 60 lines.
- Facts from `CHANGES:` and from reading the touched files; do not invent. Unknown fields: write `unknown`.
- Link to the logic doc and ADR instead of repeating them.
- Never put secrets, tokens or personal data in a report.
