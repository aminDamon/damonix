const test = require('node:test');
const assert = require('node:assert');
const RulesStore = require('../src/main/rules-store');

const memStore = () => { const m = {}; return { get: (k) => m[k], set: (k, v) => { m[k] = JSON.parse(JSON.stringify(v)); } }; };

test('create/list/update/delete per scope, names unique and normalised', () => {
  const rs = new RulesStore(memStore());
  const g = rs.create('global', null, { name: 'style', body: 'A' });
  assert.strictEqual(g.name, 'style.md');
  assert.throws(() => rs.create('global', null, { name: 'STYLE.md', body: 'x' }), /already exists/);
  rs.create('project', '/p', { name: 'style.md', body: 'P' }); // same name in another scope is fine
  const l = rs.list('/p');
  assert.strictEqual(l.global.length, 1);
  assert.strictEqual(l.project.length, 1);
  assert.strictEqual(rs.list('/other').project.length, 0);
  rs.update('global', null, g.id, { body: 'B', name: 'renamed' });
  assert.strictEqual(rs.list().global[0].name, 'renamed.md');
  assert.strictEqual(rs.remove('global', null, g.id), true);
  assert.strictEqual(rs.list().global.length, 0);
  assert.throws(() => rs.create('project', null, { name: 'x' }), /No project/);
  assert.strictEqual(RulesStore.cleanName('../evil/..' + String.fromCharCode(92) + 'y'), 'evil .. y.md');
});

test('resolveAttached loads current content from the "[Attached rules]" block', () => {
  const rs = new RulesStore(memStore());
  rs.create('global', null, { name: 'g.md', body: 'GLOBAL' });
  rs.create('project', '/p', { name: 'p.md', body: 'PROJECT' });
  const prompt = 'do it\n\n[Attached rules]\n- [global] g.md\n- [project] p.md\n- [project] gone.md';
  const r = rs.resolveAttached('/p', prompt);
  assert.deepStrictEqual(r.names, ['g.md', 'p.md']);
  assert.deepStrictEqual(r.missing, ['[project] gone.md']);
  assert.match(r.text, /GLOBAL/);
  assert.match(r.text, /PROJECT/);
  assert.strictEqual(rs.resolveAttached('/p', 'no block').text, '');
  assert.strictEqual(rs.resolveAttached('/other', prompt).names.length, 1); // project rule of another project is not visible
});

test('proposals are validated and only change things through apply', () => {
  const rs = new RulesStore(memStore());
  assert.strictEqual(rs.normalizeProposal({ op: 'add', scope: 'global', name: 'x' }), null); // no body
  assert.strictEqual(rs.normalizeProposal({ op: 'nope', name: 'x' }), null);
  const add = rs.normalizeProposal({ op: 'add', scope: 'global', name: 'x', body: 'one' });
  assert.strictEqual(rs.list().global.length, 0); // proposing writes nothing
  assert.strictEqual(rs.apply('/p', add, 'aminDamon').ok, true);
  const upd = rs.normalizeProposal({ op: 'update', scope: 'global', name: 'x.md', appendBody: 'two' });
  assert.strictEqual(rs.describe('/p', upd).missing, false);
  assert.strictEqual(rs.apply('/p', upd, 'aminDamon').ok, true);
  assert.strictEqual(rs.list().global[0].body, 'one\n\ntwo');
  const del = rs.normalizeProposal({ op: 'delete', scope: 'global', name: 'x' });
  assert.strictEqual(rs.apply('/p', del, 'aminDamon').ok, true);
  assert.strictEqual(rs.apply('/p', del, 'aminDamon').ok, false);
});
