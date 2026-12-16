const test = require('node:test');
const assert = require('node:assert');

test('untick needs tick, item edits need edit', () => {
  const { filterCabinetProposal: f } = require('../src/main/goal-cabinet');
  const p = { op: 'update', docId: 'x', changes: { uncompleteItems: ['a'], editItems: [{ item: 'a', text: 'b' }] } };
  const tickOnly = f(p, { read: true, tick: true, edit: false, add: false });
  assert.deepStrictEqual(tickOnly.proposal.changes, { uncompleteItems: ['a'] });
  assert.deepStrictEqual(tickOnly.dropped, ['edit not permitted (items)']);
  assert.deepStrictEqual(f(p, { read: true, tick: false, edit: true, add: false }).proposal.changes, { editItems: [{ item: 'a', text: 'b' }] });
});
