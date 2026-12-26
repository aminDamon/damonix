<div align="center">

<img src="docs/assets/logo.png" alt="Damonix logo" width="120" />

# Damonix

### A team of AI agents for your codebase, running on your own Claude Code or Codex account

Pick a project folder, give one prompt. An orchestrator routes the work to specialists for planning, coding, review, docs, testing, security and more, and every hand-off stays visible.

[![Download for Windows](https://img.shields.io/badge/Download-Windows%20x64-f59e0b?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/aminDamon/damonix/releases/latest)
[![Website](https://img.shields.io/badge/Website-damonix-111111?style=for-the-badge&logo=vercel&logoColor=white)](https://damonix-site-beta.vercel.app/)

[![Latest release](https://img.shields.io/github/v/release/aminDamon/damonix?style=flat-square&color=f59e0b)](https://github.com/aminDamon/damonix/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)](LICENSE)
![Platform](https://img.shields.io/badge/platform-Windows-0078D6?style=flat-square&logo=windows)
![Electron](https://img.shields.io/badge/Electron-41-47848F?style=flat-square&logo=electron&logoColor=white)
![React](https://img.shields.io/badge/React-UI-61DAFB?style=flat-square&logo=react&logoColor=black)
![Tests](https://img.shields.io/badge/tests-915%20passing-22c55e?style=flat-square)

**Free · Open source · No sign-up · No Damonix server**

[Download](#-download) · [Features](#-features) · [How it works](#-how-it-works) · [Quick start](#-quick-start) · [Build from source](#-build-from-source) · [فارسی](#-فارسی)

<br />

<img src="docs/assets/screenshot.png" alt="Damonix: chat on the left, the agent team on the studio floor on the right" width="920" />

</div>

---

## ⬇️ Download

| Platform | File | |
|---|---|---|
| Windows 10/11 (x64) | `Damonix-Setup-1.0.0.exe` | **[Download from Releases →](https://github.com/aminDamon/damonix/releases/latest)** |

**Or install from PowerShell** (downloads the latest installer and starts it):

```powershell
$a = (irm https://api.github.com/repos/aminDamon/damonix/releases/latest).assets | ? name -like '*.exe'
iwr $a.browser_download_url -OutFile "$env:TEMP\$($a.name)"; & "$env:TEMP\$($a.name)"
```

> [!NOTE]
> The installer is not code-signed yet, so Windows SmartScreen may show a warning on first launch. Click **More info → Run anyway**. You can build the exact same installer from this source yourself (see [Build from source](#-build-from-source)).

**You need one of these installed and signed in:**
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (`claude` CLI), using your own Claude subscription or API key, **or**
- [Codex CLI](https://github.com/openai/codex) (`codex`), using your own OpenAI account.

Damonix has no account, login or subscription of its own. It runs the CLI you already use, on your machine.

---

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### 🧠 An orchestrated team
`aminDamon`, the orchestrator, reads your project and routes each prompt to the right specialist: **flow** (planning), **coding**, **reviewer**, **docs**, **testing**, **security**, **analyze**, **seo**, **marketing**, **blog**, **video**, **github** and more.

</td>
<td width="50%" valign="top">

### 🔁 Loop control you can trust
Hand-offs are counted per task. The second pass asks for your confirmation and there is a hard stop after that, so nothing runs away with your tokens.

</td>
</tr>
<tr>
<td valign="top">

### ✅ Mandatory code review
After every non-trivial change, a separate read-only **reviewer** checks the diff from a fresh context and returns `APPROVE` or `CHANGES_REQUESTED`.

</td>
<td valign="top">

### 📚 Self-documenting
The **docs** agent updates living docs, writes per-run reports and keeps the CHANGELOG, so the project's knowledge grows with the code.

</td>
</tr>
<tr>
<td valign="top">

### 🏢 Team · Founder · Autopilot
- **Team:** the built-in specialists.
- **Founder:** the orchestrator hires, coaches and manages its own employees.
- **Autopilot:** give it a mission, a token budget and a deadline, and it plans and paces the work.

</td>
<td valign="top">

### 💬 Many chats, real budgets
- Several independent chats per project, up to two tasks in parallel per chat.
- A live context meter, manual and automatic context compression, and per-agent model and effort choice.

</td>
</tr>
<tr>
<td valign="top">

### 🗂️ Cabinet, rules and schedules
Checklists, notes and articles that you approve before agents change them. Add project and global rules, plus scheduled tasks (once, daily, weekly, monthly or interval).

</td>
<td valign="top">

### 🛡️ Guarded filesystem
- Every path from the UI is checked against the project root, following symlinks.
- Secrets (`.env`, keys, `.ssh` and similar) are denied.
- Writes are atomic, and deletes go to the trash.

</td>
</tr>
</table>

Also included: 2D and 3D "studio floor" views, skill and MCP installs with your approval, Claude in Chrome / Figma on demand, Gmail and Umami integrations for marketing, and a Remotion-based video kit.

---

## ⚙️ How it works

```mermaid
flowchart LR
    U([You]) -->|prompt| O[aminDamon<br/>orchestrator]
    O -->|route| F[flow · plan]
    O -->|route| C[coding]
    C -->|CHANGES:| R[reviewer]
    R -->|APPROVE / CHANGES_REQUESTED| O
    C -->|CHANGES:| D[docs]
    O -->|route| X[testing · security · analyze · seo · marketing · …]
    O -->|answer| U

    subgraph Your machine
      O
      F
      C
      R
      D
      X
    end
```

- Each agent is a **persistent Claude Code / Codex CLI process** that speaks newline-delimited JSON (`stream-json`) over stdin/stdout.
- Agents never talk to each other directly. Every hand-off goes through the orchestrator, so passes are counted and gated.
- Everything runs locally. The only network traffic is between your CLI and your model provider.

Deep dive: [`docs/logic/README.md`](docs/logic/README.md) (architecture, flows, decisions).

---

## 🚀 Quick start

1. Install [Claude Code](https://docs.anthropic.com/en/docs/claude-code) or [Codex CLI](https://github.com/openai/codex) and sign in once in a terminal.
2. Install Damonix from [Releases](https://github.com/aminDamon/damonix/releases/latest) and open it.
3. Click **+**, pick a project folder, and type a task. For example: *"Add input validation to the signup form and write tests."*
4. Watch the hand-offs on the floor, approve the extra passes it asks for, and read the review.

> [!TIP]
> Use **Power → Low** for cheap, fast work and **High** for deep reviews. Pick a model and effort per agent under **Model per agent**.

---

## 🛠️ Build from source

**Requirements:** Windows, Node.js 20+, npm, Git.

```bash
git clone https://github.com/aminDamon/damonix.git
cd damonix
npm install

npm run dev          # Vite dev server + Electron, with hot reload
npm test             # node --test test/  (server tests also need: cd server && npm install)
npm run build:free   # builds the Windows installer into dist/win/<version>/
```

> [!NOTE]
> If the Electron download fails, either set `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`, or package with the copy already in `node_modules`:
> `npx electron-builder --win --publish never -c.electronDist=node_modules/electron/dist`

### Project layout

```text
src/main/       Electron main process: IPC, agent manager, orchestrator, fs-guard, providers
src/renderer/   React + Vite + Tailwind UI
src/shared/     Constants shared by main and renderer (agents, loop limits, IPC channels)
backend/        Side processes: scraper (Python), email MCP server, video kit (Remotion)
server/         Optional self-hostable server for shared projects (unused by the free build)
test/           node:test suites
docs/           Living docs, per-agent reports and ADRs
```

### About this build

This public build is **free and offline-first**. Login, registration, project sharing, the license and credit system, and auto-update are switched off. The code is commented out behind `[FREE-BUILD]` markers rather than deleted. See [ADR 0009](docs/decisions/0009-free-offline-build.md) for the reasons and for how to turn each part back on with your own server.

---

## 🤝 Contributing

Issues and pull requests are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first. To report a vulnerability, follow [SECURITY.md](SECURITY.md).

## 📄 License

[MIT](LICENSE) © aminDamon

---

## 🇮🇷 فارسی

**Damonix** یک اپ دسکتاپ رایگان و متن‌باز است که یک تیم از ایجنت‌های هوش مصنوعی را روی پروژه‌ی شما به کار می‌گیرد. این ایجنت‌ها برنامه‌ریزی، کدنویسی، ریویو، مستندسازی، تست، امنیت و کارهای دیگر را انجام می‌دهند.

- **بدون ثبت‌نام، بدون ورود، بدون اشتراک.** برنامه به هیچ سرور Damonix وصل نمی‌شود.
- با حساب **Claude Code** یا **Codex** خودتان کار می‌کند.
- **دانلود:** فایل نصب ویندوز را از [صفحه‌ی Releases](https://github.com/aminDamon/damonix/releases/latest) بگیرید.
- **وبسایت:** [damonix-site-beta.vercel.app](https://damonix-site-beta.vercel.app/)

**مراحل نصب و استفاده:**
1. Claude Code یا Codex CLI را نصب کنید و یک بار در ترمینال وارد حسابتان شوید.
2. Damonix را نصب کنید. اگر SmartScreen هشدار داد، روی «More info» و بعد «Run anyway» بزنید.
3. با دکمه‌ی **+** پوشه‌ی پروژه را انتخاب کنید و کارتان را بنویسید.

<div align="center">
<br />
<sub>Built with Electron, React, Tailwind and Framer Motion · If Damonix helps you, a ⭐ helps others find it.</sub>
</div>
