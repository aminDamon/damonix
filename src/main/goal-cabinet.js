'use strict';
/**
 * Goal mode: cabinet permissions for the custom agents of the active goal (granted by aminDamon through the "cabinet"
 * field of an "agents" entry, no user approval) and the filter that decides which parts of an agent's CABINET_PROPOSE
 * may be auto-applied. Pure functions only; the main process (index.js) wires the actual cabinet store and the audit trail.
 *
 * Hard limits (validated here, never trusted from the model):
 *  - exactly four boolean permissions exist: read, edit, tick, add. Unknown keys are ignored; non-boolean values count as false.
 *  - there is NO delete permission: delete proposals and removeItems are never auto-applied.
 *  - QA documents are user-only; the cabinet store already hides them from agents (find/index), nothing here can reach them.
 */

const CABINET_PERM_KEYS = Object.freeze(['read', 'edit', 'tick', 'add']);

/**
 * Validate a requested permission object. Returns { perms, notes }: perms is a frozen { read, edit, tick, add } of strict
 * booleans (every key present) or null when nothing is granted; notes lists what was ignored.
 */
function normalizeCabinetPerms(raw) {
  const notes = [];
  if (raw == null) return { perms: null, notes };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { perms: null, notes: ['cabinet must be an object of booleans {read, edit, tick, add}'] };
  const perms = {};
  for (const k of CABINET_PERM_KEYS) perms[k] = raw[k] === true;
  for (const k of Object.keys(raw)) {
    if (!CABINET_PERM_KEYS.includes(k)) notes.push(`unknown cabinet permission "${k}" ignored (allowed: ${CABINET_PERM_KEYS.join(', ')}; there is no delete)`);
    else if (typeof raw[k] !== 'boolean') notes.push(`cabinet.${k} must be true/false (treated as false)`);
  }
  if (!CABINET_PERM_KEYS.some((k) => perms[k])) return { perms: null, notes };
  return { perms: Object.freeze(perms), notes };
}

/**
 * Reduce a (normalized, see cabinet-store.normalizeProposal) proposal to what `perms` allows.
 * Returns { proposal, dropped }: proposal is null when nothing is permitted; dropped lists the refused parts.
 *  add -> needs `add`. update: addItems needs `add`; completeItems/uncompleteItems need `tick`; title/body/appendBody/editItems need `edit`;
 *  removeItems and op delete are never allowed.
 */
function filterCabinetProposal(proposal, perms) {
  const dropped = [];
  if (!proposal || !perms) return { proposal: null, dropped: ['no cabinet permission'] };
  if (proposal.op === 'delete') return { proposal: null, dropped: ['delete is never permitted in goal mode'] };
  if (proposal.op === 'add') {
    if (!perms.add) return { proposal: null, dropped: ['add not permitted'] };
    return { proposal, dropped };
  }
  if (proposal.op !== 'update') return { proposal: null, dropped: [`unknown op "${proposal.op}"`] };
  const c = proposal.changes || {};
  const out = {};
  if (c.title || c.body != null || c.appendBody) {
    if (perms.edit) { if (c.title) out.title = c.title; if (c.body != null) out.body = c.body; if (c.appendBody) out.appendBody = c.appendBody; }
    else dropped.push('edit not permitted (title/body)');
  }
  if (Array.isArray(c.addItems) && c.addItems.length) {
    if (perms.add) out.addItems = c.addItems; else dropped.push('add not permitted (items)');
  }
  if (Array.isArray(c.completeItems) && c.completeItems.length) {
    if (perms.tick) out.completeItems = c.completeItems; else dropped.push('tick not permitted');
  }
  if (Array.isArray(c.uncompleteItems) && c.uncompleteItems.length) {
    if (perms.tick) out.uncompleteItems = c.uncompleteItems; else dropped.push('untick not permitted');
  }
  if (Array.isArray(c.editItems) && c.editItems.length) {
    if (perms.edit) out.editItems = c.editItems; else dropped.push('edit not permitted (items)');
  }
  if (Array.isArray(c.removeItems) && c.removeItems.length) dropped.push('removing items is never permitted in goal mode');
  if (!Object.keys(out).length) return { proposal: null, dropped };
  return { proposal: { ...proposal, changes: out }, dropped };
}

/** Compact one-line description of a proposal for the audit trail and status notes. */
function describeCabinetProposal(p) {
  if (!p) return '';
  if (p.op === 'add') return `add ${(p.doc && p.doc.kind) || 'doc'} "${String((p.doc && p.doc.title) || '').slice(0, 60)}"`;
  const c = p.changes || {};
  const parts = [];
  if (c.title) parts.push('title');
  if (c.body != null) parts.push('body');
  if (c.appendBody) parts.push('append');
  if (c.addItems && c.addItems.length) parts.push(`+${c.addItems.length} items`);
  if (c.completeItems && c.completeItems.length) parts.push(`tick ${c.completeItems.length}`);
  if (c.uncompleteItems && c.uncompleteItems.length) parts.push(`untick ${c.uncompleteItems.length}`);
  if (c.editItems && c.editItems.length) parts.push(`edit ${c.editItems.length} items`);
  return `update "${String(p.docTitle || p.docId || '').slice(0, 60)}" (${parts.join(', ') || 'no-op'})`;
}

module.exports = { CABINET_PERM_KEYS, normalizeCabinetPerms, filterCabinetProposal, describeCabinetProposal };
