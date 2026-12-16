const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const RulesStore = require('../src/main/rules-store');

const memStore = () => { const m = {}; return { get: (k) => m[k], set: (k, v) => { m[k] = JSON.parse(JSON.stringify(v)); } }; };

test('selective mode: outline + snapshot file instead of the full body, tiny rules inlined', () => {
  const rs = new RulesStore(memStore());
  const big = ['# Style', 'intro', '## Naming', 'x'.repeat(900), '## Tests', 'body', '```', '# not a heading', '```', ''].join('\n');
  rs.create('global', null, { name: 'big.md', body: big });
  rs.create('global', null, { name: 'tiny.md', body: 'SMALL' });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-test-'));
  const r = rs.resolveAttached(null, 'go\n\n[Attached rules]\n- [global] big.md\n- [global] tiny.md', { dir });
  assert.match(r.text, /Naming \(lines 3-4\)/);
  assert.match(r.text, /Tests \(lines 5-10\)/);
  assert.doesNotMatch(r.text, /not a heading/);
  assert.doesNotMatch(r.text, /xxxxxxxxxx/);
  assert.match(r.text, /SMALL/);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'global__big.md'), 'utf8'), big);
  RulesStore.cleanup(dir);
  assert.strictEqual(fs.existsSync(dir), false);
});
