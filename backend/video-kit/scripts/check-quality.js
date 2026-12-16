#!/usr/bin/env node
'use strict';
// Pre-delivery quality gate for the video agent. Exit 0 = pass, 1 = violations (do NOT deliver), 2 = bad usage.
//
//   node scripts/check-quality.js --src src/<project> --final ../<project>/final.mp4 [--scenes <dir|file>]...
//        [--kit src] [--allow-silent] [--static-only] [--ffprobe <path>] [--json]
//
// Static rules (source scan) check only what breaks a render or its text, never taste: no CSS-clock motion (css-motion),
// no non-existent EASE.* name (easing), no letter-by-letter Persian text (persian-text), text only through the kit
// SafeText/KineticText/CaptionTrack and imports only from the kit, remotion, react or the project (component), format
// from config.ts (format). Easing curves, spring/overshoot, linear motion and the number/mix of transitions are free
// creative choices. Media rules (ffprobe): scene/final files share resolution, fps and codec (and match the kit), and
// the final video has an audio stream.
// Escape hatch for a justified exception: a `// vq-ignore: <rule>` comment on the same or previous line
// (rules: css-motion, easing, persian-text, component, format, audio, embedded-motion, embedded-scope);
// it is listed in the report. The video agent is forbidden to use it (prompts.js PART H).
// Real app components live ONLY in <src>/embedded/ (explicit allowlist): scenes import them from there, render them
// inside a kit <Scene> that also holds a kit <Transition> (embedded-scope), and files under embedded/ (plus the app
// files they import) may not animate on their own clock: no CSS transition/animation, framer-motion, setTimeout/
// setInterval, Date.now or Math.random (embedded-motion); all motion comes from useCurrentFrame().
const path = require('node:path');
const { runChecks } = require('./quality-lib');

const HELP = `Usage: node scripts/check-quality.js --src <composition dir> [--final <video>] [--scenes <dir|file>]...
Options:
  --src <dir>       composition source to scan (default: the kit src dir)
  --kit <dir>       kit src dir holding easing.ts / config.ts / components (default: ../src next to this script)
  --final <file>    the deliverable video (must contain an audio stream)
  --scenes <p>      scene clip file or directory (repeatable); compared with the final for resolution/fps/codec
  --allow-silent    downgrade the missing-audio error to a warning (only when the user chose a silent video)
  --static-only     skip the media (ffprobe) checks explicitly
  --ffprobe <path>  ffprobe binary (else FFPROBE_PATH, PATH, or the one bundled with the kit's Remotion)
  --json            machine-readable output`;

function parseArgs(argv) {
  const o = { scenes: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--src') o.src = val();
    else if (a === '--kit') o.kitSrc = val();
    else if (a === '--final') o.final = val();
    else if (a === '--scenes') o.scenes.push(val());
    else if (a === '--ffprobe') o.ffprobe = val();
    else if (a === '--allow-silent') o.allowSilent = true;
    else if (a === '--static-only') o.staticOnly = true;
    else if (a === '--json') o.json = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new Error(`unknown option ${a}`);
  }
  return o;
}

function main(argv) {
  let o;
  try {
    o = parseArgs(argv);
  } catch (e) {
    console.error(`check-quality: ${e.message}\n${HELP}`);
    return 2;
  }
  if (o.help) {
    console.log(HELP);
    return 0;
  }
  const defaultKit = path.resolve(__dirname, '..', 'src');
  o.kitSrc = o.kitSrc || defaultKit;
  o.src = o.src || o.kitSrc;
  let res;
  try {
    res = runChecks(o);
  } catch (e) {
    console.error(`check-quality: ${e.message}`);
    return 2;
  }
  if (o.json) {
    console.log(JSON.stringify({ ok: res.errors.length === 0, ...res }, null, 2));
    return res.errors.length ? 1 : 0;
  }
  const fmt = (f) => `  [${f.rule}] ${f.file}${f.line ? `:${f.line}` : ''} - ${f.message}`;
  if (res.errors.length) console.log(`ERRORS (${res.errors.length}):\n${res.errors.map(fmt).join('\n')}`);
  if (res.warnings.length) console.log(`WARNINGS (${res.warnings.length}):\n${res.warnings.map(fmt).join('\n')}`);
  if (res.ignored.length) console.log(`IGNORED via vq-ignore (${res.ignored.length}):\n${res.ignored.map(fmt).join('\n')}`);
  console.log(res.errors.length ? `\nQUALITY CHECK FAILED: fix the errors above, re-render, run again. Do not deliver.` : `\nQUALITY CHECK PASSED (${res.stats.sourceFiles} source file(s), ${res.stats.mediaFiles} media file(s)).`);
  return res.errors.length ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
