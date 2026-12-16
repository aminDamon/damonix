'use strict';
// Visual-similarity input for fallback-criteria.js (checklist item 7).
//   node scripts/compare-reference.js <referenceDir> <candidateDir> [--json]
// <referenceDir>/reference.json: { "approved": true, "approvedAt": "ISO date", "chrome": "158.0.8127.2", "frames": ["f000.png", ...] }
//   - "approved" must be true: the USER looks at the stills and approves them; an agent never approves its own reference.
//   - the chrome version is stored next to the frames (the render depends on it).
// <candidateDir> has the same file names (rendered with `remotion still`) and optionally candidate.json { "chrome": "..." }.
// Output: { visualSimilarity (MIN over frames), perFrame, referenceChrome, renderChrome, warnings }; exit 0 = >= MIN_VISUAL_SSIM,
// 1 = too different, 2 = tooling/input error. Feed visualSimilarity + both chrome versions into results.json.
const fs = require('node:fs');
const path = require('node:path');
const { decodePng, ssim } = require('./visual-lib');
const { CRITERIA } = require('../fallback-criteria');

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }

function compareReference(refDir, candDir) {
  let ref;
  try { ref = readJson(path.join(refDir, 'reference.json')); } catch (e) { throw new Error(`reference.json unreadable: ${e.message}`); }
  if (ref.approved !== true) throw new Error('the reference frames are not approved by the user (reference.json "approved" must be true)');
  if (!Array.isArray(ref.frames) || !ref.frames.length) throw new Error('reference.json lists no frames');
  if (!ref.chrome || typeof ref.chrome !== 'string') throw new Error('reference.json has no Chrome version');
  let cand = {};
  try { cand = readJson(path.join(candDir, 'candidate.json')); } catch { /* optional */ }
  const perFrame = ref.frames.map((f) => {
    if (path.basename(f) !== f) throw new Error(`frame name must be a plain file name: ${f}`);
    const a = decodePng(fs.readFileSync(path.join(refDir, f)));
    const b = decodePng(fs.readFileSync(path.join(candDir, f)));
    return { frame: f, ssim: ssim(a, b) };
  });
  const visualSimilarity = Math.min(...perFrame.map((x) => x.ssim));
  const warnings = [];
  if (cand.chrome && cand.chrome !== ref.chrome) warnings.push(`Chrome changed (${ref.chrome} -> ${cand.chrome}): re-approve the reference frames`);
  return { visualSimilarity, perFrame, referenceChrome: ref.chrome, renderChrome: cand.chrome || null, warnings, ok: visualSimilarity >= CRITERIA.MIN_VISUAL_SSIM };
}

module.exports = { compareReference };

if (require.main === module) {
  const [refDir, candDir] = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  if (!refDir || !candDir) { console.error('Usage: node scripts/compare-reference.js <referenceDir> <candidateDir> [--json]'); process.exit(2); }
  try {
    const r = compareReference(path.resolve(refDir), path.resolve(candDir));
    if (process.argv.includes('--json')) console.log(JSON.stringify(r));
    else {
      r.perFrame.forEach((f) => console.log(`${f.frame}  SSIM ${f.ssim.toFixed(4)}`));
      console.log(`visualSimilarity ${r.visualSimilarity.toFixed(4)} (min ${CRITERIA.MIN_VISUAL_SSIM}) -> ${r.ok ? 'OK' : 'TOO DIFFERENT'}`);
      r.warnings.forEach((w) => console.log(`  ! ${w}`));
    }
    process.exit(r.ok ? 0 : 1);
  } catch (e) { console.error(`compare-reference: ${e.message}`); process.exit(2); }
}
