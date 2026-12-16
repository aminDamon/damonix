'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lib = require('../backend/video-kit/scripts/captions-lib');
const { checkStatic } = require('../backend/video-kit/scripts/quality-lib');

const KIT_SRC = path.join(__dirname, '..', 'backend', 'video-kit', 'src');
const item = (text, from, to) => ({ text, offsets: { from, to } });

test('whisper output becomes whole Persian words; punctuation sticks to its word and sound tags are dropped', () => {
  assert.deepStrictEqual(lib.toWords([item('', 0, 0), item(' سلام', 0, 400), item('،', 400, 450), item(' [MUSIC]', 450, 900), item(' دنیا', 900, 1300)]), [
    { text: 'سلام،', startMs: 0, endMs: 450 }, { text: 'دنیا', startMs: 900, endMs: 1300 },
  ]);
});

test('whisper script arguments: only known options, models and language codes', () => {
  assert.deepStrictEqual(lib.parseArgs(['run', '--input', 'a.mp3', '--out', 'c.json', '--force']), { command: 'run', options: { input: 'a.mp3', out: 'c.json', force: true } });
  for (const bad of [['run', '--model', 'huge'], ['run', '--language', 'fa;x'], ['run', '--url', 'x'], ['run', 'a.mp3']]) assert.throws(() => lib.parseArgs(bad));
  assert.ok(lib.isInside(path.resolve('videos'), path.resolve('videos', 'a', 'c.json')));
  assert.ok(!lib.isInside(path.resolve('videos'), path.resolve('c.json')));
});

function check(body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'damon-motion-'));
  // same layout as an installed kit (src/<name>/ next to src/components), on one drive
  const kitSrc = path.join(dir, 'src');
  fs.cpSync(KIT_SRC, kitSrc, { recursive: true });
  const project = path.join(kitSrc, 'demo');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'Video.tsx'), `import {Scene, Transition, CinematicTransition, KineticText} from '../components';\nexport const Video = () => (<>${body}</>);\n`);
  return checkStatic({ src: project, kitSrc, baseDir: project }).findings.filter((f) => f.severity === 'error');
}
const scene = (preset, mode) => `<Scene from={0} durationInFrames={60}><CinematicTransition preset="${preset}" mode="${mode}"><KineticText preset="word-rise">سلام دنیا</KineticText></CinematicTransition></Scene>`;

test('quality gate: the motion presets pass, also mixed (two transition presets, or preset + fade)', () => {
  assert.deepStrictEqual(check(scene('wipe', 'out') + scene('wipe', 'in')), []);
  assert.deepStrictEqual(check(scene('wipe', 'out') + scene('whip-pan', 'in')), []);
  assert.deepStrictEqual(check(`${scene('wipe', 'out')}<Transition mode="in" color="#000" />`), []);
});

test('kit components themselves use only kit easings', () => {
  const easing = fs.readFileSync(path.join(KIT_SRC, 'easing.ts'), 'utf8');
  for (const file of ['KineticText', 'Camera', 'CinematicTransition', 'CaptionTrack']) {
    const code = fs.readFileSync(path.join(KIT_SRC, 'components', `${file}.tsx`), 'utf8');
    assert.doesNotMatch(code, /Easing\.|Math\.random|Date\.now|transition\s*:/, file);
    for (const [, name] of code.matchAll(/EASE\.(\w+)/g)) assert.match(easing, new RegExp(`\\b${name}:`), `${file}: EASE.${name}`);
  }
});
