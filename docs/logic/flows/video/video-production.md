---
title: Video production (video agent and Remotion kit)
area: flow
status: draft
updated: 2026-11-28
summary: The video agent picks a render engine (invideo, Remotion, then FFmpeg), asks before installing anything, and shares one pinned Remotion kit under marketing/videos/_kit/. A pinned starter project lives in backend/video-kit/, with a quality check script (check:quality). Stock search, ElevenLabs transcription and local Whisper captions run through the damon_media MCP server.
sources:
  - src/main/prompts.js
  - src/main/agent-profiles.js
  - src/main/agent-manager.js
  - src/main/orchestrator.js
  - src/main/video-quality-gate.js
  - src/main/media-tools.js
  - src/main/media-service.js
  - src/main/providers/claude-runtime.js
  - src/main/agent-catalog.js
  - src/main/agent-skills.js
  - src/main/skill-proposals.js
  - scripts/build-skill-manifest.js
  - src/renderer/components/MediaKeysCard.jsx
  - backend/stock/damon-media-mcp.js
  - backend/skills/remotion-motion-library/SKILL.md
  - backend/skills/caption-styling/SKILL.md
  - test/prompts.test.js
  - test/video-quality.test.js
  - test/video-spike-fallback.test.js
  - test/video-kit-chrome.test.js
  - test/agent-profiles.test.js
  - test/media-service.test.js
  - test/video-kit-captions.test.js
  - backend/video-kit/**
  - backend/video-kit/scripts/**
  - electron-builder.yml
  - .gitignore
  - marketing/videos/damonix-promo/src/**
  - marketing/videos/damonix-promo/music.filter
  - marketing/videos/real-component-spike/src/**
  - marketing/videos/real-component-spike/remotion.config.ts
  - marketing/videos/real-component-spike/fallback-criteria.js
  - marketing/videos/real-component-spike/scripts/build-video-css.js
  - marketing/videos/real-component-spike/scripts/check-tailwind-canary.js
  - marketing/videos/real-component-spike/scripts/visual-lib.js
  - marketing/videos/real-component-spike/scripts/compare-reference.js
---

# Video production (video agent and Remotion kit)

## Creative video: model, creative freedom and Creative Director (2026-11-28)

- **Model:** the `video` profile runs `claude-opus-5-5` at effort `high` (`src/main/agent-profiles.js`). aminDamon's router rule (MODEL AND EFFORT, VIDEO) asks for Opus 5.5/high by default and `claude-fable-5-2`/high for campaigns, teasers and complex scripts. `AUTO_PICK.claude.floor.video` (`src/shared/constants.js`) makes `applyPick` (`src/main/orchestrator.js`) ignore any cheaper pick for video, with or without `"heavy": true`. Only the user's `requested_model` bypasses the floor. With a user-curated enabled-model list, only enabled floor models are honored. The effort pick is not floored.
- **Creative Director (PART G0):** runs before the storyboard. It proposes 2-3 different concepts and picks one, writes a 2-second hook, sets mood, palette, typography and rhythm with the music, builds a hook -> problem -> solution/wow -> CTA arc, and says why each scene is engaging. It forbids cliches (logo centred with a fade, plain text over a gradient). For videos over about 30 s or campaigns, it asks the user to pick the concept with a `WHY_QUESTION` choice.
- **Taste rules are recommendations:** PART G motion rules and PART K presets no longer cap simultaneous elements, transition count or type, or easing. Linear motion (scrolls, tickers), `spring()`/overshoot, inline `Easing.*` and the agent's own animation components in `src/<name>/` are allowed.
- **Still strict (technical):** install consent, writes only under `marketing/videos/`, read-only inputs, audio required, format/fps/bitrate, no letter-by-letter Persian text, all text through `SafeText`/`KineticText`/`CaptionTrack`, `final.candidate.mp4` -> `final.mp4` only after H3, no `vq-ignore` or gate edits, no stock faking of the product UI. 3D stays disabled (PART I).
- **Quality gate (`quality-lib.js`):** the `linear` and `transition` rules were removed. `easing` now only flags an `EASE.*` name the kit does not have. CSS transition/animation moved to a new `css-motion` rule (still an error, because it is not frame-deterministic). The `component` rule for raw text tags stays an error, because `SafeText` provides auto-RTL, letter-spacing 0, the 80% width cap and whole-phrase animation for Persian. The kit is now version 4, so existing `_kit` installs re-sync and re-run `npm ci` once after the user's yes.
- **Tests:** `test/video-quality.test.js`, `test/video-kit-captions.test.js`, `test/prompts.test.js`, `test/orchestrator.test.js`, `test/agent-profiles.test.js`. The full suite passed (675/675) on 2026-11-28.

## Media tools: stock, transcription and captions (2026-11-28)

The video agent can fetch stock footage and audio and transcribe speech through a local MCP server, `damon_media`. Keys are stored by the app, not by the agent. Without a saved key the server is not attached to the agent.

- **MCP server:** `backend/stock/damon-media-mcp.js` exposes `stock_search`, `stock_download` and `transcribe_audio`. Logic lives in `src/main/media-tools.js`: stock search and download, and ElevenLabs transcription with model `scribe_v2`. Downloads are limited by path, host and size.
- **Keys:** `src/main/media-service.js` stores keys encrypted in the `mediaKeys` setting and runs a local bridge. The `video` agent receives only `DAMON_MEDIA_URL` and `DAMON_MEDIA_TOKEN`, never the raw keys.
- **Attachment:** `mediaMcp` is set for `video` in Claude and Codex (`agent-manager.js`, `agent-profiles.js`, `providers/claude-runtime.js`), and only when at least one key is saved.
- **IPC:** `media-keys:status`, `media-keys:save`, `media-keys:remove`, `media-keys:open-site`, plus the `mediaMcpFile` value. `MediaKeysCard.jsx` shows the card in the video MCP tab of `AgentProfileModal.jsx`.
- **Prompt:** `prompts.js` adds PART J (stock), PART K (motion, including the Persian-word motion exception handled through the kit) and PART L (captions). Whisper installation needs explicit consent. Audio upload has its own exception. `VIDEO_KIT.deps` lists the new dependency.
- **Local captions:** `backend/video-kit/scripts/transcribe-whisper.js` and `captions-lib.js` run whisper.cpp 1.5.5 (default model `medium`) inside `marketing/videos/_kit/whisper.cpp`. The kit uses `@remotion/install-whisper-cpp@4.0.546` and is now kit version 3.
- **Kit components:** `cinematic` and `pop` easings. `CinematicTransition`, `KineticText`, `Camera`, `MediaLayer` and `CaptionTrack` gained presets, and `captionPages.ts` and `words.ts` handle caption pages. Since 2026-11-28, presets may be mixed freely, and `quality-lib.js` no longer counts transition types.
- **Skills:** the new `bundled` skill type ships with the app and is never downloaded. `remotion-motion-library` and `caption-styling` are bundled. `skill-proposals.js` does not propose automatic installs for bundled skills. `electron-builder.yml` packages the `SKILL.md` files, and `.gitignore` excludes `whisper.cpp`.
- **Tests:** `test/media-service.test.js`, `test/video-kit-captions.test.js`, and the agent-skills, agent-profiles and prompts tests. Not run in this docs pass.
- **Known limitations:** the Whisper path and the stock/transcription calls have not been run end to end, and the bundled skills are not yet checked in a packaged build.

## Video agent acceptance checklist (2026-11-27)

- [x] The pinned dependencies in `VIDEO_KIT.deps` match the kit manifest. The starter uses `src/index.ts` and generated videos use their own `src/<name>/index.ts` inside the kit.
- [x] The existing `damonix-promo/final.mp4` passed the static and media checker, and calling `runVideoQualityGate` directly on that artifact returned `passed`.
- [x] `remotion-best-practices` is installed in the video agent's app directory. The shared dispatch code adds the installed skill's instructions and path to messages sent through Codex or Claude Code.
- [x] Codex CLI returned the expected response to a read-only model request.
- [ ] Verify Codex can read the installed skill from a Damonix video turn and render a new local deliverable. The CLI smoke test only checked model access.
- [ ] Register and authorize invideo in Codex. The current CLI configuration has no server named `invideo`. Verify that its tools are exposed in a video agent session and that an authorized request completes.
- [ ] Restore Claude account access and verify that a Damonix video turn reads the installed skill and renders a new local deliverable. Claude CLI reports signed in, but the model request was rejected with an Anthropic account-verification message.
- [ ] Authorize invideo in Claude Code. The official user-scope server is registered and reports `Needs authentication`. Verify tool discovery and a complete authorized request from the video agent.
- [ ] Align prompt A4 with the provider-aware invideo panel. The prompt still says there is no registration button and gives a Claude-only command.
- [ ] Verify the kit bootstrap and render on a fresh workspace. The existing workspace kit failed `node scripts/chrome-lib.js ready` because `.kit-version` and a valid `.kit-ready` were missing. Verify the packaged kit and Chrome setup as part of this check.
- [ ] Verify app routing from a video reply through post-render quality checks, including a failing output and the invideo and FFmpeg-only paths. The direct gate check used an existing Remotion artifact.
- [ ] Verify the screenshot fallback in a production run. The real-component route still lacks an approved SSIM reference. The 3D path remains disabled.

The `video` agent makes marketing videos and writes only to `marketing/videos/`. It tries engines in a fixed order: **invideo**, then **Remotion**, then **FFmpeg**. It never installs a tool without an explicit yes from the user. The prompt (`VIDEO_KIT`, exported from `src/main/prompts.js`) holds the kit rules; there is no separate install handler in the app.

**Example project (`marketing/videos/damonix-promo/`)**
- **Composition:** `src/index.ts`, `src/Root.tsx` and `src/Promo.tsx` register `DamonixPromo`. It uses only the kit's `Scene`, `SafeText` and `Transition`. The black and gold palette is set locally in the project; the kit's `theme.ts` is unchanged. The byline reads "by Damonix".
- **Kit package name:** `backend/video-kit/package.json` is named `damonix-video-kit`. The `appId` and legacy `damon-*` file names are unchanged (see [ADR 0007](../../../decisions/0007-keep-legacy-app-identifiers.md)).
- **Kit import path:** the video agent writes only under `marketing/videos/`, so the project imports the kit by relative path. The quality check accepts this with `--src marketing/videos/damonix-promo/src`.
- **Assets:** `public/` holds three cropped screenshots and the synthesized `music.wav`. Screenshots with a chat panel are cropped to the studio area so no private data is shown.
- **Music:** `music.filter` is the FFmpeg filter graph that regenerates `music.wav` with lavfi. Use it when invideo is unavailable. The installed FFmpeg needs `-/filter_complex <file>` instead of `-filter_complex_script`.
- **`node_modules`:** on Windows this is a junction to `backend/video-kit/node_modules`, so a project outside the kit can resolve `remotion`.
- **Chromium (Windows):** Remotion's Chromium download can time out on this machine. Pass `--browser-executable` with the local Chrome and `--chrome-mode=chrome-for-testing`. Kit Chrome handling lives in `scripts/chrome-lib.js` and `scripts/ensure-chrome.js` (both in `backend/video-kit/` and in the installed `_kit` copy), with `remotion.config.ts` changed in the same change. The error hints in `chrome-lib.js` (`markKitReady` and `launch`) say to run `node scripts/ensure-chrome.js`. Do not run `npx remotion browser ensure`: in Remotion 4.0.546 it ignores `--chrome-mode`. Tests: `test/video-kit-chrome.test.js`.
- **Audit result (2026-11-27):** the existing final passed `check:quality` and the direct app quality gate. A fresh render through an agent is still pending.

**Remotion spike (`marketing/videos/real-component-spike/`)**
- **Purpose:** checks whether a real app component can be rendered in Remotion. `src/Root.tsx` registers `RealComponentSpike`, and `src/Spike.tsx` renders the real `AgentAvatar` and `AgentBadge` from `src/renderer/components/` through a relative import.
- **Kit wrapping:** `Spike.tsx` wraps the scene in the kit's `Scene` and a `Transition` in and out. `Root.tsx` and `Spike.tsx` share `SPIKE_FRAMES`, so the composition length is set in one place.
- **Types:** `src/jsx.d.ts` types the `.jsx` imports loosely.
- **Webpack override:** `remotion.config.ts` aliases `react` and `react-dom` to `_kit/node_modules`, so only one React copy is used. `remotion` is not aliased. It resolves through the modules path.
- **Config gotcha:** `__dirname` cannot be used in `remotion.config.ts`. Compute paths another way.
- **Ignore:** `.gitignore` excludes `out/`.
- **Result (earlier run):** a real component renders deterministically. Frame hashes were identical across runs, taking about 48 s for 90 frames.
- **Latest render:** a re-render took 2m56s and exited 0. Determinism was not re-hashed in that session.
- **Historical decision (`REAL_COMPONENT`):** recorded in the [November 24 spike report](../../../agent-reports/coding/2026-11-24-remotion-real-component-spike-2.md).
- **Current decision (`SCREENSHOT_FALLBACK`):** phase 2 proceeds with screenshots. `[time]` The initial spike's total duration was not recorded. `[visual]` No approved visual reference is available to establish SSIM of at least 0.98. See the [fallback decision report](../../../agent-reports/coding/2026-11-27-remotion-spike-fallback.md).
- **Check commands:** `fallback-criteria.js` lists the exact `check:quality` commands for the spike. The spike's silent `out/spike.mp4` passes the full check only with `--allow-silent`. That flag is permanent for this spike, because it has no audio track by design.
- **Check results:** `check:quality --static-only` exits 0. The full check with ffprobe exits 0 with `--allow-silent` and exits 1 on the audio rule without it.
- **Open for phase 2:** Tailwind classes do not apply to the rendered component. `framer-motion` and components that use `window.api` are untested.
- **Caveat:** the spike imports app code by relative path. A per-video project that does the same depends on the file locations in `src/renderer/`. Moving those files breaks the render.
- **Fallback:** if the real-component route fails, the spike uses manual UI screenshots instead (`src/ScreenshotFallback.tsx`, `src/fallback-shots.ts`). `fallback-criteria.js` holds the mechanical decision. Any single failure selects the fallback, with no partial credit:
  - build: `remotion` bundle/render exit code must be 0;
  - determinism: the same frame rendered twice must hash identically (at least 2 hashes);
  - mock size: at most 3 mocked app modules and 60 lines of mock code;
  - time-box: at most 120 min for the spike, and `check:quality` fixed within 30 min;
  - visual: SSIM of the key frames against the user-approved reference stills must be at least 0.98 (`MIN_VISUAL_SSIM`).
  - Run `node fallback-criteria.js results.json`. Exit 0 means `REAL_COMPONENT`, exit 1 means `SCREENSHOT_FALLBACK`. While `PHASE3_3D_POLICY` is disabled, `threeD: true` selects `SCREENSHOT_FALLBACK` even with `qualityOk: true`. Tests: `test/video-spike-fallback.test.js`.
  - `src/Root.tsx` registers both compositions: `RealComponentSpike` (the real-component route) and `ScreenshotFallback` (`FALLBACK_FRAMES`, same 16:9 size and FPS). The render step picks the composition by the verdict; `Root.tsx` itself does not decide.

  **When the fallback activates:** only when `fallback-criteria.js` exits 1, i.e. when any one criterion above fails. The criteria and their numbers are defined only in `marketing/videos/real-component-spike/fallback-criteria.js` (`CRITERIA`, `PHASE3_3D_POLICY`); change them there and nowhere else. A Chrome version change only warns and does not select the fallback. The `ScreenshotFallback` composition is wired to the render through the verdict, not through any choice made in `Root.tsx`.
- **No app change:** no app source, IPC channel, setting or env var was changed.
- **Tailwind (solution B, pre-render CSS build):** `src/TailwindCanary.tsx` (registered in `src/Root.tsx`) uses Tailwind classes. `scripts/build-video-css.js` generates `src/video.css`, which is committed. `scripts/check-tailwind-canary.js` checks it. `src/jsx.d.ts` declares `*.css`. Tailwind is **not yet a kit dependency**.
- **Visual check (JS SSIM):** `scripts/visual-lib.js` computes SSIM in JavaScript, because the bundled FFmpeg lacks the `ssim` filter. `scripts/compare-reference.js` compares a render to a reference. `fallback-criteria.js` uses `MIN_VISUAL_SSIM` (0.98) and adds Chrome-version warnings in `warnings`. Tests: `test/video-spike-visual.test.js`.
- **Reference approval:** `reference.json` needs `approved: true` before it is used.
- **Spike location:** the spike may move out of `marketing/videos/real-component-spike/` if it becomes official. Not decided.
- **MCP registration (prompt A4):** the prompt has no "Register MCP" button. The user runs `claude mcp add` themselves; the agent never does.
- **Release gate:** the publish gate (`scripts/check-remotion-plan.js`, see [auto-update](../ops/auto-update.md)) is code only. Its docs part (item 10) is still open.

- **Engine order:** invideo first, then Remotion, then FFmpeg. The `video` prompt states this order.
- **Consent:** an install needs an explicit yes. The agent asks with a `WHY_QUESTION` block, which the app's existing question dialog handles. The older `INSTALL_REQUEST` block is removed from the invideo and FFmpeg paths, and the app has no handler for it.
- **Remotion kit:** one shared install at `marketing/videos/_kit/`. Versions are pinned in `backend/video-kit/package.json` and its lockfile. A marker file `.kit-ready` in the kit folder means the kit is ready. The agent checks for the marker, then Node and npm, and asks before it installs or downloads Chromium. Installs happen only inside `marketing/videos/_kit/`.
- **Starter project (`backend/video-kit/`):** a Remotion 4.0.546 project (React 19.3.1, TypeScript 5.9.3, `@remotion/google-fonts`) with scripts `studio`, `render`, `typecheck` and `check:quality`. `config.ts`, `easing.ts` and `theme.ts` hold the fixed FPS and resolutions, timings, 80% max text width, shared easing, palette and Vazirmatn font. `components/` holds `Scene`, `SafeText`, `Transition` and `TitleCard`. `SafeText` animates the whole phrase only, with letter-spacing 0, automatic RTL and the 80% width cap. `Root.tsx` registers a starter `Promo` composition (16:9, 6 s) with Persian and English title cards. Render output goes to `backend/video-kit/out/`, which is git-ignored.
- **Per-video files:** sources go in `marketing/videos/_kit/src/<name>/`, and rendered outputs go in `marketing/videos/<name>/`.
- **Assembly (PART E):** FFmpeg is the fallback engine and also the assembly tool for Remotion scenes. The prompt's "What you do" list is ordered: pick the engine (PART A), read the inputs, write the storyboard (PART G), build and render each scene separately (PART F), then join the scenes and add beat-synced audio.
- **Render and check:** the prompt gives the render command and an `ffprobe` check of the output. Scene files are temporary and are deleted only after `final.mp4` passes the PART G checks.
- **Render rules (PART F):** strict rules for Remotion and FFmpeg render work, including the scene-by-scene render and join.
- **Storyboard, motion and final checklist (PART G):** the storyboard is written before any build. Motion rules cover easing and beat-sync, and a final checklist must pass before the agent reports.
- **Quality gate (PART H) and 3D fallback (PART I):** PART H is the quality gate text in the prompt. PART I is the 3D fallback text. Both are in `src/main/prompts.js`.
- **Animation:** Remotion scenes must be deterministic, so the same frame always renders the same.
- **Quality rules (PART D):** Remotion bitrate guidance, and Persian font and right-to-left (RTL) rules for Persian text.
- **Quality check script:** `backend/video-kit/scripts/check-quality.js` (run with `npm run check:quality`), with rules in `scripts/quality-lib.js`. Exit codes: 0 pass, 1 findings, 2 usage error. Flags: `--src`, `--kit`, `--final`, `--scenes`, `--allow-silent`, `--static-only`, `--ffprobe <path>`, `--json`.
  - **Static rules** scan the composition source. Rule ids: `css-motion` (CSS transition/animation, not frame-deterministic), `easing` (an `EASE.*` name the kit does not have), `persian-text` (letter-by-letter Persian text), `component` (imports outside the kit/remotion/react/project, raw text tags instead of `SafeText`, unknown tags), `format` (FPS and resolution outside the fixed config). Since 2026-11-28 there is no `linear` or `transition` rule (see the section at the top).
  - **`embedded-scope`:** real app components come only from `<src>/embedded/`, and each must sit in a kit `Scene` that also holds a kit `Transition`.
  - **`embedded-motion`:** bans time and randomness sources in embedded motion, and now also three.js `useFrame` and `Clock`. The Clock check covers any namespace alias (`new THREE.Clock()` or `new <ns>.Clock()`) and named or aliased `Clock` imports from `'three'`.
  - **Media rules** read `ffprobe` output for scene and final files: resolution, fps, codec, and the final audio stream. Rule ids: `audio` (the delivered video needs an audio stream; `--allow-silent` downgrades this to a warning) and `tooling` (ffprobe missing or failed).
  - **ffprobe lookup order:** `--ffprobe <path>`, then the `FFPROBE_PATH` env var, then `ffprobe` on `PATH`, then the `ffprobe` bundled with the kit's Remotion (`node_modules/@remotion/compositor-*`). `--static-only` skips the media checks explicitly.
  - **Escape hatch:** a `// vq-ignore: <rule>` comment on the same or the previous line suppresses that rule for one line. The allowed rule list includes `embedded-motion` and `embedded-scope`. Ignored findings are still printed (under `IGNORED via vq-ignore`). Use it only for a justified exception.
- **No new surface:** no IPC channel, setting or migration was added. The consent flow reuses the `WHY_QUESTION` dialog. The quality check is a CLI script. After each `video` agent reply, the orchestrator runs `check:quality --final` (`src/main/video-quality-gate.js`, wired in `src/main/orchestrator.js`).
- **Agent profile (`video`):** `src/main/agent-profiles.js` defines the tool scope and its comment, which describes the three engines, the `_kit` copy, `check:quality` and the write scope `marketing/videos/`. The profile comment was rewritten in this change; behaviour did not change.

**Decision (not an ADR):** a single shared kit with a marker file, and consent through `WHY_QUESTION`, were chosen because they need no new IPC or UI. Revisit this if each video needs its own dependencies.

**Decision: orchestrator quality gate (item 5).** `check:quality --final` is enforced by the orchestrator, not by the prompt alone. This was chosen without a separate real-run study.

**Tests:** `test/prompts.test.js` (the invideo test was updated, a test for the Remotion kit was added, and PART H and PART I are covered). `test/video-quality.test.js` (each quality rule, the `vq-ignore` directive, mocked ffprobe media checks, CLI exit codes, compatibility of `backend/video-kit/package.json` with `VIDEO_KIT`, the `check:quality` script entry, the template files, the `embedded/` allowlist, `embedded-scope`, `embedded-motion` and a spike directory check; about 25 tests, of which the two added Clock cases cover aliased namespace and named or aliased imports). `test/video-spike-fallback.test.js` (fallback verdicts, including the Phase 3 3D policy). `test/video-kit-chrome.test.js` (Chrome scripts and error hints). `test/agent-profiles.test.js` (the `video` tool scope, its profile comment and the prompt's write rules). The kit itself has no tests; its checks are `npm run typecheck` and `npm run check:quality`. Two tests in the quality suite fail; they are unrelated to this change and were already failing (not named in the change summary).

**Known limitations**
- The `video` agent's profile row in [agents](../../architecture/agents.md) still lists the old FFmpeg-on-PATH requirement; it is updated to match this doc.
- Only the prompt text is covered by tests. The render and install steps are run by the agent, not by app code, so they are not checked by the test suite.
- The kit versions are pinned in `backend/video-kit/package.json` and its lockfile. Nothing checks that they stay current.
- **Packaging and copy (step B0):** `src/main/index.js` sets `DAMON_VIDEO_KIT` to the kit template path (packaged or dev), next to `DAMON_SCRAPER_PY`. On first use, the `video` prompt copies the template to `marketing/videos/_kit/` without overwriting, skipping `node_modules` and `out` (a tar copy at B0). The `npm ci` step runs from the template lockfile, for the VIDEO_KIT export only. `electron-builder.yml` `extraResources` includes the kit's `.ts`/`.tsx` sources and `.kit-version`, excluding `node_modules` and `out`. The role of `.kit-version` in the copy is not recorded in the change summary.
- **Known gap (not verified):** a real packaged build has not been run to confirm the contents of `resources/backend/video-kit`, including `.kit-version`. Manual follow-up needed.
- **Known gap (quality gate routing):** the gate passed when invoked directly on an existing render. The full orchestrator route still needs a live test.
- **Known gap (3D fallback, PART I):** the 3D fallback is covered by prompt tests only (`test/prompts.test.js`). No real 3D render is recorded.
- **Known gap (Chromium, clean machine):** the Chrome handling is not verified on a clean machine. No run is recorded in the change summary.
- **Known gap (release warning not added):** item 10 is docs only for now. No warning was added to the release script for a stale kit copy.
- **Known limitation (string contents):** `stripComments` keeps string contents, so a literal `"Date.now()"` inside `embedded/` is flagged by `embedded-motion`. Use a `// vq-ignore` only for a justified case.
- **Known gap (copy drift):** `marketing/videos/_kit/scripts/` holds copies of `check-quality.js`, `quality-lib.js`, `chrome-lib.js` and `ensure-chrome.js` from `backend/video-kit/scripts/`. They were synced in this change, but nothing checks that they stay equal.
