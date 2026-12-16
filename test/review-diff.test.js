const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseChangedPaths, buildReviewDiff, REVIEW_DIFF_MAX_FILES } = require('../src/main/review-diff');

test('parseChangedPaths: extracts relative paths, drops unsafe/non-path entries and duplicates', () => {
  const changes = [
    '- src/a.js — fix the bug',
    '- `src/b.js` - add tests',
    '* **test/c.test.js**: new',
    '- src\\win\\d.js — windows separators',
    '- ./src/e.js (new) — created',
    '- src/a.js — again',
    '- ../outside.js — traversal',
    '- /etc/passwd — absolute',
    '- C:/x/y.js — drive',
    '- --output=evil — option',
    '- added a new IPC channel for x',
    'plain line',
  ].join('\n');
  assert.deepEqual(parseChangedPaths(changes), ['src/a.js', 'src/b.js', 'test/c.test.js', 'src/win/d.js', 'src/e.js']);
  const many = Array.from({ length: 40 }, (_, i) => `- f${i}.js — x`).join('\n');
  assert.equal(parseChangedPaths(many).length, REVIEW_DIFF_MAX_FILES);
});

test('buildReviewDiff: passes only the listed files to git after "--", lists diff-less files, caps the size', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rdiff-'));
  fs.writeFileSync(path.join(dir, 'new.js'), 'x');
  let seen;
  const diff = 'diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-old\n+new\n';
  const git = async (cwd, args) => { seen = { cwd, args }; return diff; };
  const out = await buildReviewDiff(dir, '- src/a.js — fix\n- new.js — created\n- gone.js — deleted', { git });
  assert.equal(seen.cwd, path.resolve(dir));
  assert.deepEqual(seen.args.slice(seen.args.indexOf('--') + 1), ['src/a.js', 'new.js', 'gone.js']);
  assert.match(out, /\+new/);
  assert.match(out, /No diff available[^\n]*\n- new\.js/);
  assert.ok(!/- gone\.js/.test(out), 'a missing file is not listed as readable');

  const big = async () => 'diff --git a/src/a.js b/src/a.js\n' + '+line\n'.repeat(5000);
  const capped = await buildReviewDiff(dir, '- src/a.js — fix', { git: big, max: 1000 });
  assert.ok(capped.length < 1600);
  assert.match(capped, /diff truncated/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('buildReviewDiff: best effort -> empty string when it cannot help', async () => {
  const git = async () => null; // git missing / not a repository / timeout
  assert.equal(await buildReviewDiff('/some/project', '- src/a.js — fix', { git }), '');
  assert.equal(await buildReviewDiff(null, '- src/a.js — fix', { git: async () => 'x' }), '');
  assert.equal(await buildReviewDiff('/some/project', 'no bullet list here', { git: async () => 'x' }), '');
  assert.equal(await buildReviewDiff(os.tmpdir(), '- definitely-missing-file.js — fix', { git: async () => '' }), '');
});
