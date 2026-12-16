# Damonix documentation

This folder has **two parts**, each with a different job and a different writer rhythm:

| Folder | What it holds | Changes when |
|--------|---------------|--------------|
| [`logic/`](logic/README.md) | The **living knowledge base**: how the system works, grouped by flow (architecture, flows, integrations, decisions, product, server, status). One topic per file. | The behaviour or design of the system changes. The doc is edited in place, so it always describes *now*. |
| [`agent-reports/`](agent-reports/README.md) | The **work log**: one short report per agent run that changed something, grouped per agent. Append-only history of *what happened and why*. | An agent finishes a task that changed files. A report is never edited afterwards (except to fix a typo or add a link). |
| [`decisions/`](decisions/README.md) | **ADRs**: why we chose X over Y. Immutable once accepted; superseded by a newer ADR. | A significant design decision is made. |

Mental model: `logic/` answers *"how does it work?"*, `decisions/` answers *"why is it like this?"*, `agent-reports/` answers *"who changed what, and when?"*. The root [`CHANGELOG.md`](../CHANGELOG.md) is the release-facing summary.

## Where do I look?

- New to the project → [`logic/architecture/overview.md`](logic/architecture/overview.md), then [`agents.md`](logic/architecture/agents.md) and [`orchestration.md`](logic/architecture/orchestration.md).
- Touching a feature → the matching folder under [`logic/flows/`](logic/flows/) (filesystem, cabinet, testing, blog, git, goal, context, ops).
- External service or MCP server → [`logic/integrations/`](logic/integrations/).
- The shared server (`server/`) → [`logic/server/server.md`](logic/server/server.md).
- Persian narrative / product docs → [`logic/product/`](logic/product/).
- What is still missing → [`logic/status/known-gaps.md`](logic/status/known-gaps.md).
- What did agent X do last week → [`agent-reports/INDEX.md`](agent-reports/INDEX.md).

## How documentation is written here

1. Only the **`docs` agent** writes documentation (`NO_DOCS_RULES` in `src/main/prompts.js`). Other agents end their reply with a `CHANGES:` list.
2. After a change, `docs` does three things, in this order, each with **one edit per file**:
   1. updates the one **logic doc** that describes the changed flow (and its `updated:` date),
   2. writes one **agent report** per agent that contributed (`agent-reports/<agent>/…`) and adds a line to `INDEX.md`,
   3. adds one concise entry to `CHANGELOG.md`.
3. A significant decision also gets an ADR in `decisions/`.

The full rules (naming, front matter, status values, templates) are in [`STANDARDS.md`](STANDARDS.md).

## Layout

```
docs/
├── README.md                this file
├── STANDARDS.md             conventions: naming, front matter, templates, lifecycle
├── logic/                   living knowledge base (see logic/README.md for the full map)
│   ├── architecture/        system-wide design: overview, agents, orchestration, sessions, providers…
│   ├── flows/               one folder per user-facing flow: filesystem, cabinet, testing, blog, git, goal, context, ops
│   ├── integrations/        external services and side processes: Gmail, Umami, shared-server storage
│   ├── server/              the standalone shared server
│   ├── product/             Persian product and narrative docs
│   └── status/              known gaps and open work
├── decisions/               ADRs (0001-…)
└── agent-reports/           per-agent work log (+ INDEX.md, TEMPLATE.md)
```
