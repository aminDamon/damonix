const test = require('node:test');
const assert = require('node:assert');
const { SYSTEM_PROMPTS } = require('../src/main/prompts');
const { getProfile } = require('../src/main/agent-profiles');

test('writer agents other than docs are forbidden from writing documentation and must report CHANGES', () => {
  for (const id of ['coding', 'testing', 'security', 'seo']) {
    assert.match(SYSTEM_PROMPTS[id], /DOCUMENTATION RULE \(strict\)/, id);
    assert.match(SYSTEM_PROMPTS[id], /CHANGES:/, id);
  }
  for (const id of ['docs', 'aminDamon', 'flow', 'analyze', 'asking', 'idea']) {
    assert.doesNotMatch(SYSTEM_PROMPTS[id], /DOCUMENTATION RULE \(strict\)/, id);
  }
});

test('docs is the documentation writer and the auto-doc hand-off forwards CHANGES', () => {
  assert.match(SYSTEM_PROMPTS.docs, /ONLY agent allowed to write documentation/);
  // The orchestrator attaches the CHANGES sections and the standard task itself (credit saving): aminDamon must not retype them.
  assert.match(SYSTEM_PROMPTS.aminDamon, /do NOT copy the agent's CHANGES: section/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /"auto_doc":true,"model":"claude-haiku-5-5","effort":"low","context"/);
  assert.doesNotMatch(SYSTEM_PROMPTS.aminDamon, /"task":"Document the change that was just made/);
});

test('aminDamon may leave "task" empty only for a verbatim hand-off of the user message', () => {
  const a = SYSTEM_PROMPTS.aminDamon;
  assert.match(a, /TASK FIELD/);
  assert.match(a, /set "task": ""/);
  assert.match(a, /any route in a follow-up .*always write the full task/);
  assert.match(a, /after you asked a WHY_QUESTION: write the full task and include the user's answers/);
  assert.match(a, /"route_parallel": every task must be written out/);
});

test('aminDamon carries its static prompt as a cached system prompt file (Claude runtime)', () => {
  const fs = require('fs');
  const rt = require('../src/main/providers/claude-runtime');
  const p = getProfile('aminDamon');
  assert.strictEqual(p.promptAsSystem, true);
  const f = rt.systemPromptFile('aminDamon', SYSTEM_PROMPTS.aminDamon);
  assert.strictEqual(fs.readFileSync(f, 'utf8'), SYSTEM_PROMPTS.aminDamon);
  assert.strictEqual(rt.systemPromptFile('aminDamon', SYSTEM_PROMPTS.aminDamon), f, 'same content -> same file');
  const args = rt.buildArgs(p, { systemPromptFile: () => f });
  assert.ok(args.includes('--system-prompt-file') && !args.includes('--system-prompt'));
  // No file (write failed): the short inline system prompt is used and the manager prepends the prompt as before.
  const fallback = rt.buildArgs(p, { systemPromptFile: () => null });
  assert.ok(fallback.includes('--system-prompt') && !fallback.includes('--system-prompt-file'));
  // Other agents are untouched.
  assert.ok(!rt.buildArgs(getProfile('coding'), { systemPromptFile: () => f }).includes('--system-prompt-file'));
});

test('docs hand-off rules keep edits minimal and batched', () => {
  assert.match(SYSTEM_PROMPTS.docs, /ONE CHANGELOG entry/);
  assert.match(SYSTEM_PROMPTS.docs, /ONE edit per file/);
  assert.match(SYSTEM_PROMPTS.docs, /historical audit/);
});

test('security has no MCP by default, overridable with DAMON_MCP_SECURITY', () => {
  delete process.env.DAMON_MCP_SECURITY;
  assert.strictEqual(getProfile('security').mcp, 'none');
  process.env.DAMON_MCP_SECURITY = 'servers';
  try { assert.strictEqual(getProfile('security').mcp, 'servers'); } finally { delete process.env.DAMON_MCP_SECURITY; }
  process.env.DAMON_MCP_SECURITY = 'bogus';
  try { assert.strictEqual(getProfile('security').mcp, 'none'); } finally { delete process.env.DAMON_MCP_SECURITY; }
});

test('marketing: no Chrome / project CLAUDE.md by default, tool allowlist, Chrome opt-in via env, no NO_DOCS rule', () => {
  const p = getProfile('marketing');
  assert.strictEqual(p.chrome, false);
  assert.strictEqual(p.project, false);
  assert.strictEqual(p.mcp, 'servers');
  assert.strictEqual(p.model, 'claude-sonnet-5');
  assert.ok(Array.isArray(p.tools));
  for (const t of ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'WebSearch', 'WebFetch']) assert.ok(p.tools.includes(t), t);
  assert.ok(!p.tools.includes('Bash')); // email token in env: no shell (see agent-profiles.test.js)
  process.env.DAMON_CHROME_MARKETING = '1';
  try { assert.strictEqual(getProfile('marketing').chrome, true); } finally { delete process.env.DAMON_CHROME_MARKETING; }
  assert.strictEqual(getProfile('marketing').chrome, false);
  const s = SYSTEM_PROMPTS.marketing;
  assert.match(s, /WHY_QUESTION/);
  assert.match(s, /CABINET_PROPOSE/);
  assert.doesNotMatch(s, /DOCUMENTATION RULE \(strict\)/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /marketing →/);
});

test('reviewer: read-only profile, fixed verdict format, routed by aminDamon', () => {
  const p = getProfile('reviewer');
  assert.deepStrictEqual(p.tools, ['Read', 'Grep', 'Glob']);
  assert.strictEqual(p.mcp, 'none');
  assert.strictEqual(p.chrome, false);
  assert.strictEqual(p.project, true);
  assert.strictEqual(p.model, 'claude-sonnet-5');
  assert.strictEqual(p.effort, 'medium');
  const s = SYSTEM_PROMPTS.reviewer;
  assert.match(s, /VERDICT: APPROVE/);
  assert.match(s, /CHANGES_REQUESTED/);
  assert.match(s, /BLOCKER/);
  assert.match(s, /WHY_QUESTION/);
  assert.match(s, /CABINET_PROPOSE/);
  assert.doesNotMatch(s, /DOCUMENTATION RULE \(strict\)/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /reviewer →/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /security\|idea\|seo\|marketing\|blog\|reviewer/);
  assert.doesNotMatch(SYSTEM_PROMPTS.aminDamon, /code review requests/);
});

test('video: invideo MCP is the primary engine (bootstrap + INSTALL_REQUEST), FFmpeg fallback kept, routed first by aminDamon', () => {
  const s = SYSTEM_PROMPTS.video;
  assert.match(s, /PART A - BOOTSTRAP/);
  assert.match(s, /WHY_QUESTION: \{\s*"summary"[^]*"id": "engine"/);
  assert.match(s, /invideo auth status/);
  assert.match(s, /PART E - FFMPEG FALLBACK/);
  assert.match(s, /FFMPEG_BIN/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /video \(CHECK THIS BEFORE coding\)/);
});

test('video: Remotion kit installs only inside marketing/videos/_kit, pinned, and only after a WHY_QUESTION yes (app ignores INSTALL_REQUEST)', () => {
  const { VIDEO_KIT } = require('../src/main/prompts');
  const s = SYSTEM_PROMPTS.video;
  assert.strictEqual(VIDEO_KIT.dir, 'marketing/videos/_kit');
  for (const [name, ver] of Object.entries(VIDEO_KIT.deps)) assert.match(ver, /^\d+\.\d+\.\d+$/, `${name} must be pinned exactly`);
  // single source of truth: the kit template's package.json (the agent copies it, never hand-writes one)
  const kitPkg = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'backend', 'video-kit', 'package.json'), 'utf8'));
  assert.deepStrictEqual(VIDEO_KIT.deps, kitPkg.dependencies);
  assert.doesNotMatch(s, /with EXACTLY this content/);
  assert.match(s, /NEVER write or edit them by hand/);
  assert.match(s, /PART B - REMOTION KIT/);
  assert.match(s, /node --version ; npm --version/);
  assert.match(s, /node scripts\/ensure-chrome\.js/);
  assert.match(s, /Do NOT use npx remotion browser ensure/);
  assert.match(s, /NEVER install software without the user's explicit yes/);
  assert.match(s, /never use npm -g/);
  assert.doesNotMatch(s, /INSTALL_REQUEST/); // nothing in the app processes it
  assert.doesNotMatch(s, /\$\{/); // no un-interpolated template placeholders
});

test('video: PART G0 Creative Director runs before the storyboard (concepts, hook, look, arc, why per scene, no cliches, user picks for long/campaign)', () => {
  const s = SYSTEM_PROMPTS.video;
  const g0 = s.indexOf('PART G0 - CREATIVE DIRECTOR');
  assert.ok(g0 > 0 && g0 < s.indexOf('PART G - STORYBOARD'), 'G0 must come before PART G');
  const block = s.slice(g0, s.indexOf('PART G - STORYBOARD'));
  assert.match(block, /2-3 clearly DIFFERENT concepts/);
  assert.match(block, /Hook: one line for the first 2 seconds/);
  assert.match(block, /mood, colour palette[^]*typography[^]*rhythm/);
  assert.match(block, /hook -> problem -> solution or "wow" moment -> CTA/);
  assert.match(block, /why it is engaging/);
  assert.match(block, /Avoid cliches: no logo centred on screen with a plain fade, no plain text over a generic gradient/);
  assert.match(block, /longer than about 30 seconds, or any campaign[^]*WHY_QUESTION[^]*"choice"/);
  assert.match(s, /write the creative brief \(PART G0/);
});

test('video: taste rules are recommendations, technical rules stay strict', () => {
  const s = SYSTEM_PROMPTS.video;
  // removed / relaxed
  assert.doesNotMatch(s, /never animate more than three things at once/);
  assert.doesNotMatch(s, /ONE preset for the whole video/);
  assert.doesNotMatch(s, /Easing only EASE/);
  assert.doesNotMatch(s, /one transition style/);
  assert.match(s, /MOTION PRESETS \(SUGGESTIONS, not a limit/);
  assert.match(s, /write your own animation components in src\/<name>\//);
  assert.match(s, /linear\s+motion is fine for continuous movement such as scrolls, tickers/);
  assert.match(s, /spring\(\) and overshoot/);
  // kept
  assert.match(s, /NEVER use letter-by-letter typing animation on Persian/);
  assert.match(s, /Never deliver a video without an audio stream/);
  assert.match(s, /all motion from useCurrentFrame\(\)/);
  assert.match(s, /all on-screen text through SafeText, KineticText\s+or CaptionTrack/);
  assert.match(s, /the product UI is never faked with stock/);
  assert.match(s, /NEVER install software without the user's explicit yes/);
});

test('router: video always runs on Opus 5.5 (default) or Fable 5.2 (heavy creative), never sonnet/haiku unless the user asks', () => {
  const r = SYSTEM_PROMPTS.aminDamon;
  const v = r.slice(r.indexOf('- VIDEO (exception'), r.indexOf('Judge by the TASK'));
  assert.ok(v.length > 100);
  assert.match(v, /"model":"claude-opus-5-5", "effort":"high", "heavy":true/);
  assert.match(v, /campaign, a teaser[^]*"model":"claude-fable-5-2"/);
  assert.match(v, /NEVER route video\s+to sonnet or haiku/);
  assert.match(v, /requested_model/);
});

test('video: stock media, motion presets and captions are part of the workflow, Whisper only after consent', () => {
  const s = SYSTEM_PROMPTS.video;
  assert.match(s, /PART J - STOCK MEDIA/);
  assert.match(s, /BEFORE their|BEFORE its Remotion render/);
  assert.match(s, /mcp__damon_media__\*/);
  assert.match(s, /PART K - MOTION PRESETS/);
  assert.match(s, /PART L - CAPTIONS/);
  assert.match(s, /transcribe_audio/);
  assert.match(s, /transcribe-whisper\.js check/);
  assert.match(s, /only after a yes: node scripts\/transcribe-whisper\.js\s+install/);
});

test('github: git/gh specialist with Bash, safety rules, routed by aminDamon', () => {
  const { TARGET_AGENTS, AGENTS } = require('../src/shared/constants');
  assert.ok(TARGET_AGENTS.includes('github'));
  assert.strictEqual(AGENTS.github.icon, 'github');
  const p = getProfile('github');
  assert.ok(Array.isArray(p.tools)); // explicit allowlist: Bash, PowerShell, Edit (no Agent)
  assert.ok(p.tools.includes('Bash'));
  assert.ok(p.tools.includes('Edit'));
  assert.ok(!p.tools.includes('Agent')); // cannot spawn subagents
  assert.strictEqual(p.mcp, 'none');
  assert.strictEqual(p.chrome, false);
  const s = SYSTEM_PROMPTS.github;
  assert.match(s, /Conventional Commits/);
  assert.match(s, /NEVER run force-push/);
  assert.match(s, /Conflicts:/);
  assert.match(s, /WHY_QUESTION/);
  assert.match(s, /CABINET_PROPOSE/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /github →/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /reviewer\|github/);
});

test('flow is reserved for ambiguity; clear tasks and approved ideas go straight to coding', () => {
  const a = SYSTEM_PROMPTS.aminDamon;
  assert.match(a, /flow → ONLY when/);
  assert.match(a, /NEVER send a clear, concrete request to flow/);
  assert.doesNotMatch(a, /asking > docs > flow > coding/);
  const orch = require('fs').readFileSync(require('path').join(__dirname, '../src/main/orchestrator.js'), 'utf8');
  assert.match(orch, /do NOT add a flow planning pass/);
  assert.doesNotMatch(orch, /usually flow for planning or coding/);
});

test('cabinet items must carry a real description (idea -> cabinet)', () => {
  for (const id of ['coding', 'flow', 'docs', 'analyze']) assert.match(SYSTEM_PROMPTS[id], /DESCRIPTION RULE \(mandatory\)/, id);
  assert.match(SYSTEM_PROMPTS.aminDamon, /MUST carry a real "description"/);
  assert.doesNotMatch(SYSTEM_PROMPTS.aminDamon, /"description":"optional"/);
  const orch = require('fs').readFileSync(require('path').join(__dirname, '../src/main/orchestrator.js'), 'utf8');
  assert.match(orch, /full "description" built from its Summary, Approach/);
});

test('WHY is the mandatory way to ask: every agent incl. asking, and aminDamon for ambiguity', () => {
  for (const id of ['flow', 'coding', 'docs', 'analyze', 'testing', 'security', 'seo', 'idea', 'reviewer', 'asking']) {
    assert.match(SYSTEM_PROMPTS[id], /you MUST ask via WHY_QUESTION/, id);
    assert.match(SYSTEM_PROMPTS[id], /never end a reply with a question/, id);
  }
  assert.match(SYSTEM_PROMPTS.aminDamon, /ASKING THE USER \(WHY\)/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /do NOT route to flow and do NOT guess/);
});

test('token hygiene: lean seo/analyze profiles and a hygiene rule for every working agent', () => {
  const seo = getProfile('seo');
  assert.strictEqual(seo.chrome, false);
  assert.strictEqual(seo.project, false);
  assert.ok(Array.isArray(seo.tools) && seo.tools.includes('Bash') && seo.tools.includes('Edit'));
  assert.strictEqual(getProfile('analyze').project, false);
  assert.strictEqual(getProfile('analyze').chrome, 'on-demand', 'analyze gets the browser only when a task needs it');
  process.env.DAMON_CHROME_ANALYZE = '1';
  try { assert.strictEqual(getProfile('analyze').chrome, true); } finally { delete process.env.DAMON_CHROME_ANALYZE; }
  assert.match(SYSTEM_PROMPTS.aminDamon, /"browser": true/);
  for (const id of ['flow', 'coding', 'docs', 'analyze', 'testing', 'security', 'seo', 'idea', 'reviewer', 'github']) {
    assert.match(SYSTEM_PROMPTS[id], /TOKEN HYGIENE/, id);
    assert.strictEqual(SYSTEM_PROMPTS[id].split('TOKEN HYGIENE').length, 2, id + ' has exactly one hygiene block');
  }
  assert.match(SYSTEM_PROMPTS.aminDamon, /Only analyze has Chrome/); // testing uses Playwright MCP instead
});

test('pasted chat images: agents are told to Read the attached paths', () => {
  const { SYSTEM_PROMPTS } = require('../src/main/prompts');
  for (const id of ['aminDamon', 'coding', 'analyze', 'testing', 'asking']) {
    assert.match(SYSTEM_PROMPTS[id], /\[Attached images\]/, id);
  }
});

test('blog routing: article requests go to blog only when enabled, otherwise the user is told to send the activation JSON; blog stays a writer', () => {
  const fs = require('fs');
  const path = require('path');
  const p = SYSTEM_PROMPTS.aminDamon;
  assert.match(p, /blog → blog article ideas/);
  assert.match(p, /مقاله/);
  assert.match(p, /ONLY when it is enabled/);
  assert.match(p, /\{"enabled": true\}/);
  const orch = fs.readFileSync(path.join(__dirname, '../src/main/orchestrator.js'), 'utf8');
  assert.match(orch, /WRITER_AGENTS = \[[^\]]*'blog'/);
  assert.match(orch, /blog is NOT enabled for this project/);
});

test('blog prompt: three modes, mandatory length question, internal scraper only (no MCP)', () => {
  const { getProfile } = require('../src/main/agent-profiles');
  const p = SYSTEM_PROMPTS.blog;
  assert.match(p, /Three modes/);
  assert.match(p, /MODE format/);
  assert.match(p, /BLOG_FORMAT: \{json\}/);
  assert.match(p, /LENGTH QUESTION \(mandatory/);
  assert.match(p, /5 - Very long/);
  assert.match(p, /DAMON_SCRAPER_PY/);
  assert.match(p, /NO external MCP/);
  assert.strictEqual(getProfile('blog').mcp, 'none');
  assert.strictEqual(getProfile('seo').mcp, 'servers');
});

test('aminDamon is told how to grant Figma on demand ("figma": true), including in parallel routes', () => {
  assert.match(SYSTEM_PROMPTS.aminDamon, /"figma": "true ONLY/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /FIGMA ACCESS/);
  assert.match(SYSTEM_PROMPTS.aminDamon, /"figma":false}]}/);
});

test('video: kit template path comes from DAMON_VIDEO_KIT and is copied on first use (step B0)', () => {
  assert.match(SYSTEM_PROMPTS.video, /DAMON_VIDEO_KIT/);
  assert.match(SYSTEM_PROMPTS.video, /B0\) Kit template and version sync/);
});

test('video: B6 renders src/<name>/index.ts (kit uses .ts/.tsx, not .jsx) into final.candidate.mp4', () => {
  const s = SYSTEM_PROMPTS.video;
  assert.match(s, /remotion render src\/<name>\/index\.ts <CompositionId> \.\.\/<name>\/final\.candidate\.mp4/);
  assert.doesNotMatch(s, /index\.jsx|Root\.jsx/);
});

test('video: B0 syncs the template by .kit-version and B1/B5 use the .kit-ready JSON marker written by chrome-lib', () => {
  const s = SYSTEM_PROMPTS.video;
  assert.match(s, /\.kit-version/);
  assert.match(s, /tar -C "\$DAMON_VIDEO_KIT" --exclude=\.\/node_modules --exclude=\.\/out/);
  assert.match(s, /node scripts\/chrome-lib\.js ready/);
  assert.match(s, /node scripts\/chrome-lib\.js mark-ready/);
  assert.match(s, /never write that file by hand/);
  assert.match(s, /npm ci --no-audit --no-fund/);
  assert.ok(require('node:fs').existsSync(require('node:path').join(__dirname, '..', 'backend', 'video-kit', '.kit-version')));
});

test('video: timeouts are split into download / delay-render / launch and Chrome discovery skips the download', () => {
  const s = SYSTEM_PROMPTS.video;
  for (const w of ['TIMEOUTS are three different problems', '- download', '- delay-render', '- launch', 'chrome-lib.js classify', 'chrome-lib.js find', '--timeout=120000']) assert.ok(s.includes(w), w);
  assert.match(s, /skips the download when B2 found a Chrome/);
});

test('video: PART H wires check:quality in order: static before render, --scenes per scene, --final on the candidate, final.mp4 only on exit 0', () => {
  const s = SYSTEM_PROMPTS.video;
  const h = s.slice(s.indexOf('PART H - QUALITY GATE'), s.indexOf('PART I - 3D'));
  assert.ok(h.length > 500);
  const cmds = [
    'npm run check:quality -- --src src/<name> --static-only',
    'npm run check:quality -- --src src/<name> --scenes ../<name>/scenes/scene-NN.mp4',
    'npm run check:quality -- --src src/<name> --scenes ../<name>/scenes --final ../<name>/final.candidate.mp4',
    'mv -f ../<name>/final.candidate.mp4 ../<name>/final.mp4',
  ];
  let at = -1;
  for (const c of cmds) { const i = h.indexOf(c); assert.ok(i > at, `missing or out of order: ${c}`); at = i; }
  assert.match(h, /Only when H3 exits 0/);
  assert.match(h, /at most 2 fix rounds/);
  assert.match(h, /tooling, or exit code 2[^]*STOP and report/);
  assert.match(h, /FORBIDDEN[^]*vq-ignore[^]*--allow-silent/);
  assert.match(h, /ALWAYS written to \.\.\/<name>\/final\.candidate\.mp4/);
  assert.doesNotMatch(s, /-movflags \+faststart \.\.\/<name>\/final\.mp4/); // concat targets the candidate
});

test('video: 3D is officially a fallback (disabled) with a reopen condition, in the prompt and in PHASE3_3D_POLICY', () => {
  const s = SYSTEM_PROMPTS.video;
  const { PHASE3_3D_POLICY } = require('../marketing/videos/real-component-spike/fallback-criteria');
  assert.match(s, /PART I - 3D \(OFFICIAL FALLBACK; 3D IS DISABLED\)/);
  assert.match(s, /3D rendering is NOT supported/);
  assert.match(s, /Never install @remotion\/three/);
  assert.match(s, /PHASE3_3D_POLICY[^]*ENABLED is false/);
  assert.match(s, /REOPEN_CONDITION/);
  assert.strictEqual(PHASE3_3D_POLICY.ENABLED, false);
  assert.match(PHASE3_3D_POLICY.REOPEN_CONDITION, /@remotion\/three[^]*check:quality[^]*ADR/);
  assert.match(s, /@remotion\/three spike[^]*check:quality[^]*ADR/);
});

test('video: invideo is installed ONLY through the Settings dialog; the prompt never runs irm|iex or claude mcp add', () => {
  const s = SYSTEM_PROMPTS.video;
  assert.doesNotMatch(s, /invideoio\/cli\/main\/install\.ps1/);
  assert.match(s, /you NEVER install or register invideo yourself:\s+no\s+irm \| iex, no npm, no claude mcp add/);
  assert.match(s, /Settings -> Integrations -> invideo CLI/);
  assert.match(s, /Video profile -> MCP, connect invideo/);
  assert.doesNotMatch(s, /claude mcp add --transport/);
  assert.match(s, /DAMON_INVIDEO_BIN/);
});

test('electron-builder.yml packages video-kit sources (.js/.ts/.tsx/.json) but not its node_modules/out', () => {
  const yml = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron-builder.yml'), 'utf8');
  for (const pat of ['"**/*.js"', '"**/*.ts"', '"**/*.tsx"', '"**/*.json"', '"**/.kit-version"', '"!video-kit/node_modules/**"', '"!video-kit/out/**"']) {
    assert.ok(yml.includes(pat), pat);
  }
});

test('prompt audit fixes: valid SEO_RESULT example, one video routing entry, review/evidence rules', () => {
  const seo = SYSTEM_PROMPTS.seo;
  const line = seo.split('\n').find((l) => l.startsWith('SEO_RESULT: {'));
  assert.ok(line, 'SEO_RESULT example present');
  assert.doesNotThrow(() => JSON.parse(line.slice('SEO_RESULT: '.length)), 'the example a model copies must be valid JSON');
  assert.match(seo, /never invent an itemId/);
  const a = SYSTEM_PROMPTS.aminDamon;
  assert.strictEqual((a.match(/^video\b.*→/gm) || []).length, 1, 'video has exactly one routing entry');
  assert.doesNotMatch(a, /tell\s+coding to ask video/, 'agents never call each other');
  assert.match(a, /Agents \.\.\. ran in parallel and completed/);
  assert.match(a, /FINAL ANSWER QUALITY/);
  assert.match(SYSTEM_PROMPTS.reviewer, /already\s+loaded for you; do not re-read it/);
  assert.match(SYSTEM_PROMPTS.reviewer, /no markdown, no bold/);
  assert.match(SYSTEM_PROMPTS.security, /AUDIT is the default/);
  assert.match(SYSTEM_PROMPTS.testing, /do NOT change the source to make it pass/);
  assert.match(SYSTEM_PROMPTS.analyze, /Verified \(you saw it\) or Suspected/);
  assert.match(SYSTEM_PROMPTS.coding, /Never claim a check passed that\s+you\s+did not run|Never claim a check passed/);
  assert.doesNotMatch(SYSTEM_PROMPTS.marketing, /copywriting: blog posts/);
});
