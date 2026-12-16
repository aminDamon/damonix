# Architecture Decision Records

Short records of *why* a design was chosen. Rules: [`../STANDARDS.md`](../STANDARDS.md) §6. Template: [`TEMPLATE.md`](TEMPLATE.md). An accepted ADR is immutable except for its status line; to change a decision, write a new ADR that supersedes it.

| # | Decision | Status |
|---|----------|--------|
| [0001](0001-one-process-per-agent.md) | One persistent CLI process per agent | accepted |
| [0002](0002-only-docs-agent-writes-docs.md) | Only the `docs` agent writes documentation | accepted |
| [0003](0003-fs-guard-single-gateway.md) | `fs-guard` is the single gateway from renderer paths to disk | accepted |
| [0004](0004-scripted-tests-no-ai-at-runtime.md) | Scripted browser tests: generate with AI once, run with no AI | accepted |
| [0005](0005-mandatory-independent-review.md) | Mandatory independent review of `coding` changes | accepted |
| [0006](0006-structured-docs-and-agent-reports.md) | Structured docs: `logic/` + `agent-reports/` + ADRs | accepted |
| [0007](0007-keep-legacy-app-identifiers.md) | Keep the legacy `appId` and userData folder as legacy identifiers | accepted |
| [0008](0008-remotion-license-gate-before-publish.md) | Require a confirmed Remotion plan before publishing a release | accepted |
| [0009](0009-free-offline-build.md) | Ship a free, offline build with no accounts, sharing, license or auto-update | accepted |
