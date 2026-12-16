'use strict';
// Explicit, mechanical failure criteria for the "real component" Remotion spike.
// If ANY criterion fails, the spike falls back to manual UI screenshots (src/ScreenshotFallback.tsx):
// no discussion, no partial credit. The numbers below ARE the decision; change them here only.
//
//   node fallback-criteria.js results.json   -> prints the verdict; exit 0 = real component, 1 = screenshot fallback
//
// results.json shape (all fields required):
//   { "bundleExitCode": 0,            // exit code of `remotion render`/`still` for the real-component composition
//     "frameHashes": ["md5", "md5"],  // md5 of the SAME frame rendered twice (>= 2 entries)
//     "mockedModules": 1,             // app modules replaced by a stub/mock to make the component render
//     "mockLines": 12,                // total lines of mock/stub code written for it
//     "spikeMinutes": 45,             // wall-clock minutes spent on the whole spike so far
//     "qualityOk": true,              // check:quality passes on the composition source
//     "qualityMinutesOpen": 0,        // minutes check:quality has been failing (0 when it passes)
//     "visualSimilarity": 0.995,      // MIN SSIM over the key frames vs the USER-APPROVED reference stills (scripts/compare-reference.js)
//     "referenceChrome": "158.0.8127.2", // optional; Chrome version that rendered the reference
//     "renderChrome": "158.0.8127.2", // optional; Chrome version of this render (a difference only WARNS: re-approve the reference)
//     "threeD": false }               // optional; true for Phase 3 (3D): check:quality must pass outright

// check:quality for THIS spike (run from backend/video-kit; spike.mp4 is a silent technical render, never delivered):
//   npm run check:quality -- --src ../../marketing/videos/real-component-spike/src --static-only
//   npm run check:quality -- --src ../../marketing/videos/real-component-spike/src --final ../../marketing/videos/real-component-spike/out/spike.mp4 --allow-silent
// --allow-silent is the correct permanent flag here: the audio rule protects DELIVERED videos (background music is
// required), the spike clip only proves that real components render and pass the static rules. A fake/generated
// audio track would hide the rule instead of satisfying it. Any real deliverable built from these scenes must NOT use it.
// Tailwind + visual checks (run from the spike folder; the render uses the kit's Remotion and Chrome):
//   node scripts/check-tailwind-canary.js                 exit 0 = bg-accent / dark: pixels are right; --without-css must exit 1 (negative control)
//   node scripts/compare-reference.js <refDir> <candDir>  min SSIM vs the user-approved reference stills -> results.json "visualSimilarity"
// Tailwind is built BEFORE the render (scripts/build-video-css.js -> src/video.css, Tailwind 3.4.x, absolute content globs).
// Phase 3 (3D scenes) is DISABLED and officially a fallback (also stated in the video agent prompt, PART I):
// 3D rendering is not supported, @remotion/three (three, @react-three/fiber) is never installed, and a brief that asks for 3D gets a
// 2D alternative or the manual UI screenshots (src/ScreenshotFallback.tsx). The policy below stays as the gate for a future reopening:
// 3D output must pass the very same `npm run check:quality` (static + ffprobe) as every other scene, and its motion may only come
// from useCurrentFrame() (a three.js useFrame()/Clock render loop is an embedded-motion error). With "threeD": true in results.json,
// a disabled policy always selects the screenshot fallback. The quality requirement applies immediately, with no grace window.
// Reopening = a code change here (ENABLED: true) after REOPEN_CONDITION is met; an agent never decides it.
const PHASE3_3D_POLICY = Object.freeze({
  ENABLED: false,
  FALLBACK: 'screenshot',
  MUST_PASS_CHECK_QUALITY: true,
  MOTION_SOURCE: 'useCurrentFrame',
  REOPEN_CONDITION: 'A pinned @remotion/three spike renders the same frame twice with identical hashes, passes check:quality with motion only from useCurrentFrame(), needs no GPU, and a new ADR approved by the user replaces this policy.',
});

const CRITERIA = Object.freeze({
  // 1. Build: the bundle/render must succeed. Any non-zero exit code fails.
  BUNDLE_EXIT_CODE_OK: 0,
  // 2. Determinism: the same frame rendered twice must hash identically (all hashes equal).
  MIN_FRAME_HASHES: 2,
  // 3. Mock size: more mocked app modules or more mock lines than this means the component is no longer "real".
  MAX_MOCKED_MODULES: 3,
  MAX_MOCK_LINES: 60,
  // 4. Time: the spike is time-boxed to one working session; check:quality must be fixed within its own window.
  MAX_SPIKE_MINUTES: 120,
  MAX_QUALITY_FIX_MINUTES: 30,
  // 5. Looks like the app: the key frames must match the user-approved reference stills (luma SSIM, scripts/visual-lib.js).
  //    A render without working Tailwind scores far below this (see scripts/check-tailwind-canary.js). No partial credit.
  MIN_VISUAL_SSIM: 0.98,
});

/** @returns {{ fallback: boolean, failed: {id: string, reason: string}[], warnings: string[] }} */
function evaluate(r) {
  const failed = [];
  const warnings = [];
  const fail = (id, reason) => failed.push({ id, reason });
  const num = (v) => typeof v === 'number' && Number.isFinite(v);

  if (!r || typeof r !== 'object') return { fallback: true, failed: [{ id: 'input', reason: 'no results object' }], warnings };

  if (r.bundleExitCode !== CRITERIA.BUNDLE_EXIT_CODE_OK) fail('build', `render/bundle exit code ${r.bundleExitCode} (must be 0)`);

  const h = Array.isArray(r.frameHashes) ? r.frameHashes : [];
  if (h.length < CRITERIA.MIN_FRAME_HASHES) fail('determinism', `need >= ${CRITERIA.MIN_FRAME_HASHES} frame hashes, got ${h.length}`);
  else if (new Set(h).size !== 1) fail('determinism', 'same frame rendered twice produced different hashes');

  if (!num(r.mockedModules) || r.mockedModules > CRITERIA.MAX_MOCKED_MODULES) fail('mock', `mocked modules ${r.mockedModules} > ${CRITERIA.MAX_MOCKED_MODULES}`);
  if (!num(r.mockLines) || r.mockLines > CRITERIA.MAX_MOCK_LINES) fail('mock', `mock lines ${r.mockLines} > ${CRITERIA.MAX_MOCK_LINES}`);

  if (!num(r.spikeMinutes)) fail('time', `missing measured spike duration (maximum ${CRITERIA.MAX_SPIKE_MINUTES} min)`);
  else if (r.spikeMinutes > CRITERIA.MAX_SPIKE_MINUTES) fail('time', `spike took ${r.spikeMinutes} min > ${CRITERIA.MAX_SPIKE_MINUTES}`);
  if (r.qualityOk !== true && (!num(r.qualityMinutesOpen) || r.qualityMinutesOpen > CRITERIA.MAX_QUALITY_FIX_MINUTES)) {
    fail('time', `check:quality still failing after ${r.qualityMinutesOpen} min > ${CRITERIA.MAX_QUALITY_FIX_MINUTES}`);
  }
  if (!num(r.visualSimilarity)) fail('visual', `missing measured SSIM against a user-approved reference (minimum ${CRITERIA.MIN_VISUAL_SSIM})`);
  else if (r.visualSimilarity < CRITERIA.MIN_VISUAL_SSIM) fail('visual', `visual similarity (SSIM) ${r.visualSimilarity} < ${CRITERIA.MIN_VISUAL_SSIM} against the approved reference`);
  // A different Chrome changes anti-aliasing a little: it never fails by itself, it asks the user to approve the reference again.
  if (r.referenceChrome && r.renderChrome && r.referenceChrome !== r.renderChrome) warnings.push(`Chrome changed (${r.referenceChrome} -> ${r.renderChrome}): re-approve the reference frames`);
  if (r.threeD === true) {
    if (!PHASE3_3D_POLICY.ENABLED) fail('3d-disabled', 'Phase 3 is disabled; use the manual UI screenshot composition');
    if (PHASE3_3D_POLICY.MUST_PASS_CHECK_QUALITY && r.qualityOk !== true) {
      fail('3d-quality', `3D output must pass check:quality (no grace window): motion only from ${PHASE3_3D_POLICY.MOTION_SOURCE}()`);
    }
  }
  return { fallback: failed.length > 0, failed, warnings };
}

module.exports = { CRITERIA, PHASE3_3D_POLICY, evaluate };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('Usage: node fallback-criteria.js results.json'); process.exit(2); }
  let res;
  try { res = JSON.parse(require('node:fs').readFileSync(file, 'utf8')); } catch (e) { console.error(`bad results file: ${e.message}`); process.exit(2); }
  const v = evaluate(res);
  if (v.fallback) {
    console.log('VERDICT: SCREENSHOT_FALLBACK');
    v.failed.forEach((f) => console.log(`  - [${f.id}] ${f.reason}`));
  } else console.log('VERDICT: REAL_COMPONENT');
  v.warnings.forEach((w) => console.log(`  ! ${w}`));
  process.exit(v.fallback ? 1 : 0);
}
