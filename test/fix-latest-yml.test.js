const test = require('node:test');
const assert = require('node:assert');
const { fixLatestYml } = require('../scripts/fix-latest-yml');

const BARE = [
  'version: 1.0.0',
  'files:',
  '  - url: Damonix-Setup-1.0.0.exe',
  '    sha512: abc==',
  '    size: 10',
  'path: Damonix-Setup-1.0.0.exe',
  'sha512: abc==',
  'releaseDate: 2026-01-01',
  '',
].join('\n');

test('fixLatestYml: prefixes url and path with win/<version>/', () => {
  const r = fixLatestYml(BARE);
  assert.strictEqual(r.changed, 2);
  assert.match(r.text, /^ {2}- url: win\/1\.0\.0\/Damonix-Setup-1\.0\.0\.exe$/m);
  assert.match(r.text, /^path: win\/1\.0\.0\/Damonix-Setup-1\.0\.0\.exe$/m);
});

test('fixLatestYml: idempotent (second run changes nothing)', () => {
  const once = fixLatestYml(BARE);
  const twice = fixLatestYml(once.text);
  assert.strictEqual(twice.changed, 0);
  assert.strictEqual(twice.text, once.text);
});

test('fixLatestYml: throws when there is no version line', () => {
  assert.throws(() => fixLatestYml('path: a.exe\n'), /no version/);
});

test('fixLatestYml: keeps quotes and CRLF line endings', () => {
  const r = fixLatestYml("version: '2.0.0'\r\npath: 'a.exe'\r\n");
  assert.strictEqual(r.changed, 1);
  assert.ok(r.text.includes("path: 'win/2.0.0/a.exe'\r\n"));
});
