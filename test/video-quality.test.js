'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const KIT = path.join(__dirname, '..', 'backend', 'video-kit');
const KIT_SRC = path.join(KIT, 'src');
const { runChecks, summarizeProbe, stripComments } = require(path.join(KIT, 'scripts', 'quality-lib.js'));

const probeJson = (o = {}) => ({
  streams: [
    { codec_type: 'video', codec_name: o.codec || 'h264', width: o.w || 1920, height: o.h || 1080, avg_frame_rate: o.fps || '30/1' },
    ...(o.noAudio ? [] : [{ codec_type: 'audio', codec_name: 'aac', duration: '6.0' }]),
  ],
});

// Temp projects live under the kit's gitignored out/ dir so imports of the kit are plain relative paths
// (os.tmpdir() can be on another drive on Windows, where no relative path exists).
const made = [];
test.after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
function project(files) {
  fs.mkdirSync(path.join(KIT, 'out'), { recursive: true });
  const dir = fs.mkdtempSync(path.join(KIT, 'out', 'vq-'));
  made.push(dir);
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  return dir;
}
// Project files import the kit by an absolute-looking relative path, so we resolve it from the temp dir.
const kitRel = (dir) => path.relative(dir, KIT_SRC).split(path.sep).join('/');
const run = (dir, extra = {}) => runChecks({ src: dir, kitSrc: KIT_SRC, staticOnly: true, baseDir: dir, ...extra });
const rules = (r) => r.errors.map((e) => e.rule);

const GOOD = (dir) => `
import React from 'react';
import {interpolate, useCurrentFrame} from 'remotion';
import {EASE} from '${kitRel(dir)}/easing';
import {TitleCard, SafeText, Scene} from '${kitRel(dir)}/components';
export const A = () => {
  const f = useCurrentFrame();
  const o = interpolate(f, [0, 10], [0, 1], {easing: EASE.out});
  return <Scene from={0} durationInFrames={90}><SafeText>سلام</SafeText><TitleCard from={0} durationInFrames={30} title="x" /></Scene>;
};`;

test('video-quality: a kit-conformant composition passes the static checks', () => {
  const dir = project({});
  fs.writeFileSync(path.join(dir, 'A.tsx'), GOOD(dir));
  const r = run(dir);
  assert.deepStrictEqual(r.errors, []);
});

test('video-quality: the shipped kit starter itself passes', () => {
  const r = runChecks({ src: KIT_SRC, kitSrc: KIT_SRC, staticOnly: true });
  assert.deepStrictEqual(r.errors, []);
});

test('video-quality: linear motion is a free creative choice (Easing.linear, EASE.linear, interpolate without easing)', () => {
  const dir = project({});
  fs.writeFileSync(path.join(dir, 'a.tsx'), `import {interpolate, Easing} from 'remotion';
import {EASE} from '${kitRel(dir)}/easing';
export const a = (f: number) => interpolate(f, [0, 1], [0, 1]);
export const b = (f: number) => interpolate(f, [0, 1], [0, 1], {easing: Easing.linear});
export const c = (f: number) => interpolate(f, [0, 1], [0, 1], {easing: EASE.linear});`);
  const r = run(dir);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.warnings, []);
});

test('video-quality: any easing is allowed (inline Easing.*, custom curve, spring/overshoot); only a missing EASE name and CSS-clock motion fail', () => {
  const dir = project({});
  fs.writeFileSync(path.join(dir, 'ok.tsx'), `import {interpolate, Easing, spring} from 'remotion';
import {EASE} from '${kitRel(dir)}/easing';
const myEase = Easing.back(2);
export const a = (f: number) => interpolate(f, [0, 1], [0, 1], {easing: Easing.bezier(1, 0, 0, 1)});
export const b = (f: number) => interpolate(f, [0, 1], [0, 1], {easing: myEase});
export const c = (f: number) => interpolate(f, [0, 1], [0, 1], {easing: Easing.elastic(1)});
export const d = (f: number) => spring({frame: f, fps: 30, config: {damping: 8}});
export const e = (f: number) => interpolate(f, [0, 1], [0, 1], {easing: EASE.pop});`);
  assert.deepStrictEqual(run(dir).errors, []);
  fs.writeFileSync(path.join(dir, 'bad.tsx'), `const b = interpolate(f, [0, 1], [0, 1], {easing: EASE.bounce});
const e = {transition: 'all 1s ease-in'};
const k = '@keyframes spin { to { transform: rotate(1turn) } }';
const g = {animationDuration: '2s'};`);
  const r = run(dir);
  assert.match(r.errors.filter((e) => e.rule === 'easing').map((e) => e.message).join('|'), /EASE\.bounce does not exist/);
  const css = r.errors.filter((e) => e.rule === 'css-motion');
  assert.ok(css.length >= 2, 'CSS transition and animation stay errors (not frame-deterministic)');
  assert.ok(css.every((e) => /frame-deterministic/.test(e.message)));
});

test('video-quality: transitions are free (several types, presets mixed, own transition components, different durations)', () => {
  const dir = project({});
  fs.writeFileSync(path.join(dir, 'a.tsx'), `import {Transition, CinematicTransition, TitleCard, Scene} from '${kitRel(dir)}/components';
const MaskWipeTransition = ({children}: {children: React.ReactNode}) => <>{children}</>;
export const A = () => <Scene from={0} durationInFrames={90}>
  <Transition mode="in" color="#000" durationInFrames={8} />
  <Transition mode="out" color="#000" durationInFrames={14} />
  <CinematicTransition preset="whip-pan" mode="in" />
  <CinematicTransition preset="light-leak" mode="out" />
  <TitleCard from={0} durationInFrames={30} title="x" />
  <MaskWipeTransition />
</Scene>;`);
  const r = run(dir);
  assert.deepStrictEqual(r.errors, []);
  assert.ok(!r.warnings.some((w) => w.rule === 'transition'));
});

test('video-quality: letter-by-letter typing and letter-spacing are errors (Persian-safe text)', () => {
  const dir = project({
    'a.tsx': `export const T = ({text}: {text: string}) => {
  const n = Math.floor(frame / 2);
  const shown = text.slice(0, n);
  const letters = text.split('');
  return <div style={{letterSpacing: 4}}>{shown}</div>;
};`,
  });
  const r = run(dir);
  const pt = r.errors.filter((e) => e.rule === 'persian-text');
  assert.ok(pt.some((e) => /growing slice/.test(e.message)));
  assert.ok(pt.some((e) => /letters/.test(e.message)));
  assert.ok(pt.some((e) => /letterSpacing 4/.test(e.message)));
});

test('video-quality: components outside the kit (foreign package, foreign path, raw text tag, unknown tag)', () => {
  const dir = project({
    'a.tsx': `import {motion} from 'framer-motion';
import Foo from '../../elsewhere/Foo';
export const A = () => <div><motion.div /><p>hi</p><Mystery /></div>;`,
  });
  const msgs = run(dir).errors.filter((e) => e.rule === 'component').map((e) => e.message).join('|');
  assert.match(msgs, /framer-motion/);
  assert.match(msgs, /elsewhere\/Foo/);
  assert.match(msgs, /raw <p>/);
  assert.match(msgs, /<Mystery>/);
});

test('video-quality: Composition must use FPS/RESOLUTIONS; Scene must not set format', () => {
  const dir = project({});
  fs.writeFileSync(
    path.join(dir, 'Root.tsx'),
    `import {Composition} from 'remotion';
import {Scene} from '${kitRel(dir)}/components';
export const R = () => <><Composition id="x" component={X} fps={60} width={1280} height={720} /><Scene from={0} durationInFrames={9} fps={24}>a</Scene></>;`,
  );
  const f = run(dir).errors.filter((e) => e.rule === 'format');
  assert.ok(f.some((e) => /fps must be \{FPS\}/.test(e.message)));
  assert.ok(f.some((e) => /width must come from RESOLUTIONS/.test(e.message)));
  assert.ok(f.some((e) => /Scene must not set/.test(e.message)));
});

test('video-quality: vq-ignore suppresses a rule on that line and reports it', () => {
  const dir = project({ 'a.tsx': `const s = {transition: 'opacity 1s'}; // vq-ignore: css-motion justified exception` });
  const r = run(dir);
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.ignored.length, 1);
  assert.strictEqual(stripComments('a // vq-ignore\nb').ignores.get(2).has('all'), true);
});

test('video-quality: comments and strings do not trigger false positives', () => {
  const dir = project({ 'a.tsx': `// Easing.linear and typewriter are banned\nconst msg = "never use Easing.linear";\nexport const x = 1;` });
  const r = run(dir);
  assert.ok(!rules(r).includes('persian-text'));
  assert.ok(r.errors.every((e) => e.rule !== 'easing'));
});

test('video-quality: summarizeProbe reads size, fps, codec and audio', () => {
  const s = summarizeProbe(probeJson());
  assert.deepStrictEqual(s.video, { width: 1920, height: 1080, fps: 30, codec: 'h264' });
  assert.strictEqual(s.audio.codec, 'aac');
  assert.strictEqual(summarizeProbe(probeJson({ noAudio: true })).audio, null);
});

function media(files, probes, extra = {}) {
  const dir = project({});
  for (const f of files) fs.writeFileSync(path.join(dir, f), 'x');
  return runChecks({
    src: dir,
    kitSrc: KIT_SRC,
    baseDir: dir,
    final: path.join(dir, 'final.mp4'),
    scenes: [dir],
    probe: (file) => probes[path.basename(file)] || probeJson(),
    ...extra,
  });
}

test('video-quality: consistent scenes + final with audio pass', () => {
  const r = media(['s1.mp4', 's2.mp4', 'final.mp4'], {});
  assert.deepStrictEqual(r.errors, []);
  assert.strictEqual(r.stats.mediaFiles, 3);
});

test('video-quality: scenes with different resolution / fps / codec fail', () => {
  const r = media(['s1.mp4', 's2.mp4', 's3.mp4', 'final.mp4'], {
    's2.mp4': probeJson({ w: 1280, h: 720 }),
    's3.mp4': probeJson({ fps: '24/1', codec: 'hevc' }),
  });
  const msg = r.errors.map((e) => e.message).join('|');
  assert.match(msg, /resolution 1280x720/);
  assert.match(msg, /fps 24/);
  assert.match(msg, /video codec hevc/);
});

test('video-quality: missing audio stream in the final is an error (warning with allowSilent)', () => {
  const probes = { 'final.mp4': probeJson({ noAudio: true }) };
  const r = media(['final.mp4'], probes);
  assert.ok(r.errors.some((e) => e.rule === 'audio' && /no audio stream/.test(e.message)));
  const quiet = media(['final.mp4'], probes, { allowSilent: true });
  assert.ok(!quiet.errors.some((e) => e.rule === 'audio'));
  assert.ok(quiet.warnings.some((e) => e.rule === 'audio'));
});

test('video-quality: scene clips may be silent; only the final needs audio', () => {
  const r = media(['s1.mp4', 'final.mp4'], { 's1.mp4': probeJson({ noAudio: true }) });
  assert.deepStrictEqual(r.errors, []);
});

test('video-quality: no video given is an error unless --static-only; missing final is an error', () => {
  const dir = project({});
  const r = runChecks({ src: dir, kitSrc: KIT_SRC, baseDir: dir, probe: () => probeJson() });
  assert.ok(r.errors.some((e) => /no video to verify/.test(e.message)));
  const missing = runChecks({ src: dir, kitSrc: KIT_SRC, baseDir: dir, final: path.join(dir, 'nope.mp4'), probe: () => probeJson() });
  assert.ok(missing.errors.some((e) => /final video does not exist/.test(e.message)));
});

test('video-quality: CLI exit codes (0 pass, 1 violations, 2 usage)', () => {
  const cli = path.join(KIT, 'scripts', 'check-quality.js');
  const dir = project({ 'a.tsx': `const s = {transition: 'opacity 1s'};` });
  const bad = spawnSync(process.execPath, [cli, '--src', dir, '--static-only'], { encoding: 'utf8' });
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stdout, /QUALITY CHECK FAILED/);
  const good = spawnSync(process.execPath, [cli, '--static-only', '--json'], { encoding: 'utf8' });
  assert.strictEqual(good.status, 0);
  assert.strictEqual(JSON.parse(good.stdout).ok, true);
  assert.strictEqual(spawnSync(process.execPath, [cli, '--bogus'], { encoding: 'utf8' }).status, 2);
});

test('video-kit: package.json pins exact versions, matches the prompt\'s Remotion version and exposes check:quality', () => {
  const { VIDEO_KIT } = require('../src/main/prompts');
  const pkg = JSON.parse(fs.readFileSync(path.join(KIT, 'package.json'), 'utf8'));
  for (const [name, ver] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
    assert.match(ver, /^\d+\.\d+\.\d+$/, `${name} must be pinned exactly`);
  }
  assert.deepStrictEqual(pkg.dependencies, VIDEO_KIT.deps); // the prompt mirrors the template's dependencies exactly
  assert.strictEqual(pkg.scripts['check:quality'], 'node scripts/check-quality.js');
  for (const f of ['src/Root.tsx', 'src/config.ts', 'src/easing.ts', 'scripts/check-quality.js', 'scripts/quality-lib.js', 'scripts/chrome-lib.js', 'scripts/ensure-chrome.js', '.kit-version', 'package-lock.json']) {
    assert.ok(fs.existsSync(path.join(KIT, f)), `${f} must ship with the kit template`);
  }
});

// ---------------------------------------------------------------- real app components: src/embedded/ allowlist
const REAL = `import React from 'react';
export default function Real({id}) { return <div data-id={id} style={{display: 'flex'}} />; }
`;
const EMBED_INDEX = `export {default as Real} from './Real.jsx';\n`;
const sceneWith = (dir, body, extraImports = '') => `
import React from 'react';
import {interpolate, useCurrentFrame} from 'remotion';
import {EASE} from '${kitRel(dir)}/easing';
import {Scene, Transition} from '${kitRel(dir)}/components';
import {theme} from '${kitRel(dir)}/theme';
import {Real} from './embedded';
${extraImports}
export const S = () => {
  const f = useCurrentFrame();
  const o = interpolate(f, [0, 10], [0, 1], {easing: EASE.out});
  return ${body};
};`;
const IN_SCENE = '<Scene from={0} durationInFrames={90}><Real id="a" /><Transition mode="in" color={theme.colors.background} /></Scene>';
const embeddedProject = (bodyFn, files = {}) => {
  const dir = project({ 'embedded/Real.jsx': REAL, 'embedded/index.js': EMBED_INDEX, ...files });
  fs.writeFileSync(path.join(dir, 'S.tsx'), bodyFn(dir));
  return dir;
};

test('embedded: a real component inside a kit Scene + Transition passes linear/easing/transition/persian-text/format with no exceptions', () => {
  const dir = embeddedProject((d) => sceneWith(d, IN_SCENE));
  const r = run(dir);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.warnings, []);
  assert.deepStrictEqual(r.ignored, []);
});

test('embedded: the allowlisted folder is exempt from kit component rules (raw <p>, non-kit packages)', () => {
  const dir = embeddedProject((d) => sceneWith(d, IN_SCENE), {
    'embedded/Real.jsx': `import React from 'react';\nimport {Bot} from 'lucide-react';\nexport default function Real() { return <p><Bot /></p>; }\n`,
  });
  assert.deepStrictEqual(run(dir).errors, []);
});

test('embedded-scope: a real component outside any Scene is an error', () => {
  const dir = embeddedProject((d) => sceneWith(d, '<div><Real id="a" /></div>'));
  const r = run(dir);
  assert.ok(rules(r).includes('embedded-scope'));
  assert.match(r.errors.find((e) => e.rule === 'embedded-scope').message, /inside a kit <Scene>/);
});

test('embedded-scope: the Scene holding a real component must contain a kit Transition', () => {
  const dir = embeddedProject((d) => sceneWith(d, '<Scene from={0} durationInFrames={90}><Real id="a" /></Scene>'));
  const r = run(dir);
  assert.deepStrictEqual(rules(r), ['embedded-scope']);
  assert.match(r.errors[0].message, /must also contain a kit <Transition>/);
});

test('embedded-scope: a Transition in a sibling Scene does not count; each Scene needs its own', () => {
  const body = `<>
    <Scene from={0} durationInFrames={90}><Real id="a" /><Transition mode="in" color={theme.colors.background} /></Scene>
    <Scene from={90} durationInFrames={90}><Real id="b" /></Scene>
  </>`;
  const r = run(embeddedProject((d) => sceneWith(d, body)));
  assert.deepStrictEqual(rules(r), ['embedded-scope']);
});

test('embedded-scope: a real component nested deeper inside Scene still passes', () => {
  const body = '<Scene from={0} durationInFrames={90}><div><div><Real id="a" /></div></div><Transition mode="out" color={theme.colors.background} sceneDuration={90} /></Scene>';
  assert.deepStrictEqual(run(embeddedProject((d) => sceneWith(d, body))).errors, []);
});

test('embedded: app code outside the project must come through embedded/, a direct import is an error', () => {
  const dir = embeddedProject((d) => sceneWith(d, IN_SCENE, `import Direct from '${kitRel(d)}/../scripts/quality-lib.js';`));
  const r = run(dir);
  const e = r.errors.find((x) => x.rule === 'component');
  assert.ok(e, 'direct import must be flagged');
  assert.match(e.message, /embedded\//);
});

// embedded-motion: one negative (violation) and one positive (the frame-driven equivalent) per forbidden construct
const MOTION = [
  ['CSS transition', `const s = {transition: 'opacity 0.3s ease'};`, 'const s = {opacity: 1};'],
  ['CSS animation', `const s = {animation: 'spin 1s infinite'};`, `const s = {transform: 'rotate(10deg)'};`],
  ['CSS @keyframes', 'const css = `@keyframes spin { to { transform: rotate(1turn) } }`;', 'const css = `.a { color: red }`;'],
  ['framer-motion (real-time)', `import {motion} from 'framer-motion';\nconst M = motion.div;`, `import {useCurrentFrame} from 'remotion';\nconst f = useCurrentFrame;`],
  ['setTimeout', `setTimeout(() => {}, 100);`, `const later = () => {};`],
  ['setInterval', `setInterval(() => {}, 100);`, `const later = () => {};`],
  ['Date.now', `const t = Date.now();`, `const t = 0;`],
  ['Math.random', `const r = Math.random();`, `const r = 0.5;`],
  ['requestAnimationFrame', `requestAnimationFrame(() => {});`, `const raf = null;`],
  ['3D useFrame loop', `import {useFrame} from '@react-three/fiber';\nuseFrame(() => {});`, `import {useCurrentFrame} from 'remotion';\nconst f = useCurrentFrame();`],
  ['3D Clock', `const c = new THREE.Clock();`, `const c = null;`],
  ['3D Clock via aliased namespace', `import * as T from 'three';
const c = new T.Clock();`, `import * as T from 'three';
const v = new T.Vector3();`],
  ['3D Clock via named/aliased import', `import {Clock as C} from 'three';
const c = new C();`, `import {Vector3 as V} from 'three';
const v = new V();`],
];
for (const [name, bad, good] of MOTION) {
  test(`embedded-motion: ${name} is an error inside embedded/ and its frame-driven equivalent passes`, () => {
    const mk = (extra) => embeddedProject((d) => sceneWith(d, IN_SCENE), {
      'embedded/Real.jsx': `import React from 'react';\n${extra}\nexport default function Real() { return <div />; }\n`,
    });
    assert.ok(rules(run(mk(bad))).includes('embedded-motion'), `${name} must be flagged`);
    assert.deepStrictEqual(run(mk(good)).errors, [], `${name}: equivalent must pass`);
  });
}

test('embedded-motion: the rule is scoped to embedded/ (the scene file itself is not flagged by it)', () => {
  const dir = embeddedProject((d) => sceneWith(d, IN_SCENE, 'const stamp = Date.now();'));
  assert.ok(!rules(run(dir)).includes('embedded-motion'));
});

test('embedded-motion: app files imported (transitively) from embedded/ are scanned too', () => {
  const dir = embeddedProject((d) => sceneWith(d, IN_SCENE), {
    'embedded/Real.jsx': `import React from 'react';\nimport {stamp} from './deep/util.js';\nexport default function Real() { return <div>{stamp}</div>; }\n`,
    'embedded/deep/util.js': `export const stamp = Date.now();\n`,
  });
  const r = run(dir);
  assert.deepStrictEqual(rules(r), ['embedded-motion']);
  assert.match(r.errors[0].file, /util\.js$/);
});

test('embedded-motion: Tailwind motion classes are flagged; comments are not (no false positives)', () => {
  const mk = (jsx) => embeddedProject((d) => sceneWith(d, IN_SCENE), {
    'embedded/Real.jsx': `import React from 'react';\n// setTimeout, Date.now() and transition: are only mentioned here\nexport default function Real() { return ${jsx}; }\n`,
  });
  assert.ok(rules(run(mk('<div className="transition-all duration-300" />'))).includes('embedded-motion'));
  assert.deepStrictEqual(run(mk('<div className="flex gap-2" />')).errors, []);
});

test('embedded-motion: vq-ignore works and is reported', () => {
  const dir = embeddedProject((d) => sceneWith(d, IN_SCENE), {
    'embedded/Real.jsx': `import React from 'react';\n// vq-ignore: embedded-motion\nconst t = Date.now();\nexport default function Real() { return <div />; }\n`,
  });
  const r = run(dir);
  assert.deepStrictEqual(r.errors, []);
  assert.deepStrictEqual(r.ignored.map((i) => i.rule), ['embedded-motion']);
});

test('embedded: the real-component spike scenes pass the whole static check (CLI exit 0, no exceptions on the embedded scene)', (t) => {
  const spike = path.join(__dirname, '..', 'marketing', 'videos', 'real-component-spike', 'src');
  if (!fs.existsSync(spike)) return t.skip('spike project not present');
  const r = runChecks({ src: spike, kitSrc: KIT_SRC, staticOnly: true, baseDir: spike });
  assert.deepStrictEqual(r.errors, []);
  assert.ok(!r.ignored.some((i) => /Spike\.tsx$/.test(i.file)), 'Spike.tsx must not rely on vq-ignore');
  const cli = spawnSync(process.execPath, [path.join(KIT, 'scripts', 'check-quality.js'), '--src', spike, '--static-only'], { encoding: 'utf8' });
  assert.strictEqual(cli.status, 0, cli.stdout);
});
