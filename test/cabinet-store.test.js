const test = require('node:test');
const assert = require('node:assert');
const CabinetStore = require('../src/main/cabinet-store');
const { normalizeItem, cleanItemFields, normalizeProposal } = CabinetStore;

const memStore = () => { const m = {}; return { get: (k) => m[k], set: (k, v) => { m[k] = v; } }; };

test('normalizeItem applies defaults', async () => {
  const i = normalizeItem('buy milk');
  assert.strictEqual(i.text, 'buy milk');
  assert.strictEqual(i.description, '');
  assert.strictEqual(i.priority, 'normal');
  assert.deepStrictEqual(i.tags, []);
  assert.strictEqual(normalizeItem('   '), null);
});

test('normalizeItem sanitizes description, priority and tags', async () => {
  const i = normalizeItem({ text: 'x', description: '  d  '.repeat(1000), priority: 'urgent', tags: ['#A', 'a', ' b ', '', 'x'.repeat(100)] });
  assert.strictEqual(i.description.length <= 2000, true);
  assert.strictEqual(i.priority, 'normal');
  assert.deepStrictEqual(i.tags.slice(0, 2), ['A', 'b']);
  assert.strictEqual(i.tags[2].length, 30);
  assert.strictEqual(normalizeItem({ text: 'x', tags: Array.from({ length: 30 }, (_, n) => `t${n}`) }).tags.length, 10);
  assert.deepStrictEqual(normalizeItem({ text: 'x', tags: 'a, #b,a' }).tags, ['a', 'b']);
  assert.strictEqual(normalizeItem({ text: 'x', priority: 'high' }).priority, 'high');
});

test('cleanItemFields only returns present keys', async () => {
  assert.deepStrictEqual(cleanItemFields({ text: 'x' }), {});
  assert.deepStrictEqual(cleanItemFields(null), {});
  assert.deepStrictEqual(cleanItemFields({ priority: 'low' }), { priority: 'low' });
});

test('updateItem patches new fields and leaves others untouched', async () => {
  const s = new CabinetStore(memStore());
  const doc = await s.create('/p', { kind: 'checklist', title: 't', items: [{ text: 'a', priority: 'high', tags: ['k'] }] });
  const id = doc.items[0].id;
  let d = await s.updateItem('/p', doc.id, id, { description: 'more' });
  assert.strictEqual(d.items[0].description, 'more');
  assert.strictEqual(d.items[0].priority, 'high');
  d = await s.updateItem('/p', doc.id, id, { tags: ['x', 'y'], priority: 'bogus' });
  assert.deepStrictEqual(d.items[0].tags, ['x', 'y']);
  assert.strictEqual(d.items[0].priority, 'normal');
});

test('addItem keeps the new fields; legacy stored items still work', async () => {
  const s = new CabinetStore(memStore());
  const doc = await s.create('/p', { kind: 'checklist', title: 't' });
  const d = await s.addItem('/p', doc.id, { text: 'b', priority: 'low', description: 'dd', tags: ['z'] });
  assert.deepStrictEqual([d.items[0].priority, d.items[0].description, d.items[0].tags], ['low', 'dd', ['z']]);
  // legacy item without the new fields
  s.store.set('cabinet', { '/q': [{ id: 'old1234567', kind: 'checklist', title: 'old', body: '', createdBy: 'user', createdAt: 1, updatedAt: 1, items: [{ id: 'i1', text: 'legacy', done: false, doneAt: null, dueAt: null, assign: null }] }] });
  const u = await s.updateItem('/q', 'old1234567', 'i1', { done: true });
  assert.strictEqual(u.items[0].done, true);
  assert.strictEqual(u.items[0].priority, undefined);
  assert.ok((await s.index('/q')).includes('legacy') || (await s.index('/q')).includes('old'));
});

test('proposals carry description/priority/tags through apply', async () => {
  const s = new CabinetStore(memStore());
  const add = normalizeProposal({ op: 'add', doc: { title: 'T', kind: 'checklist', items: [{ text: 'a', priority: 'high', tags: ['t1'], description: 'why' }, 'plain'] } });
  assert.strictEqual(add.doc.items[0].priority, 'high');
  assert.strictEqual(add.doc.items[1].priority, undefined);
  const { doc } = await s.apply('/p', add, 'coding');
  assert.strictEqual(doc.items[0].priority, 'high');
  assert.deepStrictEqual(doc.items[0].tags, ['t1']);
  assert.strictEqual(doc.items[1].priority, 'normal');
  const upd = normalizeProposal({ op: 'update', docTitle: 'T', changes: { addItems: [{ text: 'n', tags: 'q', priority: 'low' }] } });
  const r = await s.apply('/p', upd, 'coding');
  const added = r.doc.items.find((i) => i.text === 'n');
  assert.deepStrictEqual([added.priority, added.tags], ['low', ['q']]);
});

test('normalizeAttachment accepts only plain relative project paths', async () => {
  const { normalizeAttachment } = CabinetStore;
  const a = normalizeAttachment({ rel: './docs/spec.pdf' });
  assert.strictEqual(a.rel, 'docs/spec.pdf');
  assert.strictEqual(a.name, 'spec.pdf');
  assert.strictEqual(normalizeAttachment({ rel: ['a', 'b.png'].join(String.fromCharCode(92)) }).rel, 'a/b.png');
  for (const bad of ['', '/etc/x', 'C:/x.png', '../x.png', 'a/../b.png', 'a//b.png', 'a' + String.fromCharCode(0) + 'b.png', null, {}]) {
    assert.strictEqual(normalizeAttachment(bad), null, String(bad));
  }
});

test('attachments: notes only, dedupe, cap, remove, legacy docs', async () => {
  const s = new CabinetStore(memStore());
  const note = await s.create('/p', { kind: 'note', title: 'n', attachments: ['a.png', 'A.PNG', '../bad'] });
  assert.deepStrictEqual(note.attachments.map((a) => a.rel), ['a.png']);
  let d = await s.addAttachment('/p', note.id, { rel: 'sub/b.pdf', name: 'Spec' });
  assert.strictEqual(d.attachments.length, 2);
  assert.strictEqual(d.attachments[1].name, 'Spec');
  d = await s.addAttachment('/p', note.id, { rel: 'SUB/b.pdf' });
  assert.strictEqual(d.attachments.length, 2);
  d = await s.addAttachment('/p', note.id, { rel: '../x' });
  assert.strictEqual(d.attachments.length, 2);
  d = await s.removeAttachment('/p', note.id, d.attachments[0].id);
  assert.deepStrictEqual(d.attachments.map((a) => a.rel), ['sub/b.pdf']);
  // checklists never get attachments
  const cl = await s.create('/p', { kind: 'checklist', title: 'c', items: ['x'], attachments: ['a.png'] });
  assert.deepStrictEqual(cl.attachments, []);
  assert.deepStrictEqual((await s.addAttachment('/p', cl.id, { rel: 'a.png' })).attachments, []);
  // cap
  const big = await s.create('/p', { kind: 'note', title: 'big' });
  for (let i = 0; i < CabinetStore.MAX_ATTACHMENTS + 5; i++) await s.addAttachment('/p', big.id, { rel: `f${i}.png` });
  assert.strictEqual((await s.list('/p')).find((x) => x.id === big.id).attachments.length, CabinetStore.MAX_ATTACHMENTS);
  // legacy doc without the field
  const m = memStore(); m.set('cabinet', { '/p': [{ id: 'old', kind: 'note', title: 'o', body: '', items: [], createdAt: 1, updatedAt: 1 }] });
  const s2 = new CabinetStore(m);
  assert.strictEqual((await s2.addAttachment('/p', 'old', { rel: 'a.png' })).attachments.length, 1);
});

test('article docs keep JSON body + articleMeta; index shows only the title', async () => {
  const s = new CabinetStore(memStore());
  const json = JSON.stringify({ title: 'T', slug: 'my-slug', metaDescription: 'md', body: '# Hi', keywords: ['a', 'A', 'b'], wordCount: 2 });
  const doc = await s.create('/p', { kind: 'article', title: 'My article', body: json, items: [{ text: 'x' }], attachments: ['a.txt'] }, 'blog');
  assert.equal(doc.kind, 'article');
  assert.equal(doc.body, json);
  assert.deepEqual(doc.items, []);
  assert.deepEqual(doc.attachments, []);
  assert.deepEqual(doc.articleMeta, { slug: 'my-slug', metaDescription: 'md', keywords: ['a', 'b'], wordCount: 2 });
  const idx = await s.index('/p');
  assert.ok(idx.includes('article "My article"'));
  assert.ok(!idx.includes('my-slug') && !idx.includes('# Hi'));
});

test('article: large body allowed, non-JSON body gives empty meta, updateDoc refreshes meta', async () => {
  const s = new CabinetStore(memStore());
  const big = await s.create('/p', { kind: 'article', title: 'Big', body: 'x'.repeat(50000) }, 'blog');
  assert.equal(big.body.length, 50000);
  assert.deepEqual(big.articleMeta, { slug: '', metaDescription: '', keywords: [], wordCount: 0 });
  const upd = await s.updateDoc('/p', big.id, { body: JSON.stringify({ slug: 'new', wordCount: 7 }) });
  assert.equal(upd.articleMeta.slug, 'new');
  assert.equal(upd.articleMeta.wordCount, 7);
  const note = await s.create('/p', { kind: 'note', title: 'N', body: 'y'.repeat(30000) });
  assert.equal(note.body.length, 20000);
  assert.equal(note.articleMeta, undefined);
});

test('article proposals: add keeps kind, update replaces body without appending', async () => {
  const prop = normalizeProposal({ op: 'add', doc: { kind: 'article', title: 'A', body: JSON.stringify({ slug: 's1' }) } });
  assert.equal(prop.doc.kind, 'article');
  const s = new CabinetStore(memStore());
  const r = await s.apply('/p', prop, 'blog');
  assert.equal(r.doc.articleMeta.slug, 's1');
  const up = await s.apply('/p', normalizeProposal({ op: 'update', docId: r.doc.id, changes: { body: JSON.stringify({ slug: 's2' }), appendBody: 'junk', addItems: [{ text: 'z' }] } }), 'blog');
  assert.equal(up.doc.articleMeta.slug, 's2');
  assert.equal(up.doc.body, JSON.stringify({ slug: 's2' }));
  assert.deepEqual(up.doc.items, []);
});

test('article update proposal keeps a body over 20000 chars; non-article bodies are still clamped', async () => {
  const s = new CabinetStore(memStore());
  const art = await s.create('/p', { kind: 'article', title: 'Long', body: '{}' }, 'blog');
  const bigJson = JSON.stringify({ slug: 'long', body: 'w '.repeat(30000) });
  assert.ok(bigJson.length > 20000);
  const up = await s.apply('/p', normalizeProposal({ op: 'update', docId: art.id, changes: { body: bigJson } }), 'blog');
  assert.equal(up.doc.body, bigJson);
  assert.equal(JSON.parse(up.doc.body).slug, 'long');
  assert.equal(up.doc.articleMeta.slug, 'long');
  const note = await s.create('/p', { kind: 'note', title: 'N' });
  const n = await s.apply('/p', normalizeProposal({ op: 'update', docId: note.id, changes: { body: 'z'.repeat(50000) } }), 'x');
  assert.equal(n.doc.body.length, 20000);
});

test('QA docs: user-only, no tags/due, image path validated, hidden from agents', async () => {
  const s = new CabinetStore(memStore());
  const qa = await s.create('/p', { kind: 'qa', title: 'Bugs', items: [{ text: 'Crash', priority: 'high', image: 'shots' + String.fromCharCode(92) + 'a.png', tags: ['x'], dueAt: 5 }, { text: 'Bad', image: '../x.png' }, { text: 'NoImg', image: 'a.txt' }] }, 'user');
  assert.strictEqual(qa.kind, 'qa');
  assert.deepStrictEqual(Object.keys(qa.items[0]).sort(), ['description', 'done', 'doneAt', 'id', 'image', 'priority', 'text']);
  assert.strictEqual(qa.items[0].image, 'shots/a.png');
  assert.strictEqual(qa.items[1].image, '');
  assert.strictEqual(qa.items[2].image, '');
  await s.updateItem('/p', qa.id, qa.items[0].id, { done: true, priority: 'low', tags: ['z'] });
  const it = (await s.list('/p'))[0].items[0];
  assert.ok(it.done && it.priority === 'low' && !('tags' in it));
  // agents: cannot create, find, index, or apply on QA
  assert.strictEqual((await s.create('/p', { kind: 'qa', title: 'sneaky' }, 'coding')).kind, 'note');
  assert.strictEqual((await s.index('/p')).includes('Bugs'), false);
  assert.strictEqual(await s.find('/p', qa.id), null);
  assert.strictEqual(normalizeProposal({ op: 'add', doc: { kind: 'qa', title: 't' } }).doc.kind, undefined);
  assert.strictEqual((await s.apply('/p', { op: 'delete', docId: qa.id }, 'coding')).ok, false);
  assert.strictEqual((await s.list('/p')).some((d) => d.id === qa.id), true);
});

test('legacy reminder docs are read as checklists', async () => {
  const m = memStore();
  m.set('cabinet', { '/p': [{ id: 'abcdef12', kind: 'reminder', title: 'old', body: '', items: [], attachments: [], createdAt: 1, updatedAt: 1 }] });
  assert.strictEqual((await new CabinetStore(m).list('/p'))[0].kind, 'checklist');
});

test('agent proposal can untick and edit existing items (uncompleteItems / editItems)', async () => {
  const s = new CabinetStore(memStore());
  const doc = await s.create('/p', { kind: 'checklist', title: 'Fix messenger', items: [{ text: 'Auth on media URLs' }, { text: 'WS reconnect', done: true }] });
  const shortId = doc.items[0].id.slice(0, 8);
  const p = normalizeProposal({ op: 'update', docId: doc.id.slice(0, 8), changes: {
    uncompleteItems: ['WS reconnect'],
    editItems: [{ item: shortId, text: 'Signed token on media URLs', description: 'Use a short-lived signed token.', priority: 'high', dueAt: '2026-12-01T09:00', tags: ['security'] }, { item: 'nothing like this' }],
  } });
  assert.deepStrictEqual(p.changes.uncompleteItems, ['WS reconnect']);
  assert.strictEqual(p.changes.editItems.length, 1); // an edit with no field to change is dropped
  const r = await s.apply('/p', p, 'aminDamon');
  assert.strictEqual(r.ok, true);
  const [a, b] = r.doc.items;
  assert.deepStrictEqual([a.id, a.text, a.description, a.priority, a.tags], [doc.items[0].id, 'Signed token on media URLs', 'Use a short-lived signed token.', 'high', ['security']]);
  assert.ok(a.dueAt > 0);
  assert.deepStrictEqual([b.done, b.doneAt], [false, null]);
});

test('full index lists every document and every item (done too) with short ids', async () => {
  const s = new CabinetStore(memStore());
  const items = Array.from({ length: 12 }, (_, n) => ({ text: `step ${n + 1}`, done: n === 0 }));
  const doc = await s.create('/p', { kind: 'checklist', title: 'Big plan', items });
  for (let n = 0; n < 7; n++) await s.create('/p', { kind: 'note', title: `note ${n}`, body: 'x' });
  const compact = await s.index('/p');
  const full = await s.index('/p', { full: true });
  assert.doesNotMatch(compact, /step 12/);
  assert.match(full, /Big plan/);
  assert.ok(full.includes(`[x] [${doc.items[0].id.slice(0, 8)}] step 1\n`));
  assert.match(full, /\[ \] \[[0-9a-f]{8}\] step 12/);
  assert.match(full, /note 6/);
});
