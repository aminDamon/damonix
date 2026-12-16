# Contributing to Damonix

Thanks for helping. These rules keep the codebase consistent.

## Setup
```bash
git clone https://github.com/aminDamon/damonix.git
cd damonix
npm install
npm run dev
```

## Before you open a pull request
- Run `npm test`. All suites must pass. For the server tests, run `npm install` inside `server/` first.
- Keep changes focused, one topic per pull request, and add or update tests next to the code you change.
- Read [`CLAUDE.md`](CLAUDE.md) and [`docs/STANDARDS.md`](docs/STANDARDS.md). They describe the agent architecture, the loop limits and the documentation rules.
- Every renderer-supplied path must go through `src/main/fs-guard.js`. Never weaken its checks.
- Code switched off for the free build is marked `[FREE-BUILD]`. Don't remove those blocks. See [ADR 0009](docs/decisions/0009-free-offline-build.md).

## Commit messages
Use [Conventional Commits](https://www.conventionalcommits.org/): `feat: …`, `fix: …`, `docs: …`, `test: …`, `chore: …`.

## Reporting bugs
Open an issue with the bug template. Include your Windows version, the provider (Claude Code or Codex) and its version, and the steps to reproduce.
