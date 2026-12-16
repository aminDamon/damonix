'use strict';
/**
 * Founder mode "training": the long-term memory of aminDamon and of every employee in ONE project (pure functions, no I/O).
 *
 * Nothing here fine-tunes a model. "Training" is the established memory pattern used by long-running LLM agents:
 *   1. capture   small, explicit lessons written by the agents themselves while they work (LEARNED: lines from employees,
 *                "learn" / "coach" fields from aminDamon) plus objective signals (task outcomes, review verdicts);
 *   2. curate    every lesson is typed (kind), deduplicated against what is already known (token Jaccard similarity):
 *                a repeated lesson REINFORCES the existing one (weight + 1, newest wording wins) instead of piling up;
 *   3. forget    each memory has a hard cap; when it is full the item with the lowest score (weight, kind importance,
 *                recency decay) is dropped, so the memory stays small and cheap to send on every task;
 *   4. recall    only the top-scored items are rendered into the prompt (char budget), never the whole history;
 *   5. reflect   every few tasks (or when a memory is nearly full) a separate consolidation turn rewrites the director's
 *                project brief and merges/cleans all memories (applyConsolidation validates and swaps them in).
 */

const KINDS = ['fact', 'preference', 'decision', 'direction', 'lesson', 'pitfall', 'skill', 'goal'];
// Importance of a kind when ranking: what the USER wants and has decided outlives incidental facts.
const KIND_WEIGHT = { preference: 3, decision: 2.5, direction: 2.5, goal: 2.5, pitfall: 2, lesson: 1.5, skill: 1.5, fact: 1 };
const TEXT_MAX = 300;
const SIMILAR = 0.6; // Jaccard similarity at which a new lesson counts as the same lesson
const DAY = 24 * 60 * 60 * 1000;

const clip = (s, n) => {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

/** Word set of a text (any script: Persian and English alike), words of 3+ chars, lower case. */
function tokens(text) {
  const words = String(text || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
  return new Set(words.filter((w) => w.length > 2));
}

function similarity(a, b) {
  const x = a instanceof Set ? a : tokens(a);
  const y = b instanceof Set ? b : tokens(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both);
}

/** Validate one raw lesson ({kind,text} or a plain string). Returns { kind, text } or null. */
function normalizeLesson(raw) {
  if (raw == null) return null;
  const obj = typeof raw === 'string' ? { text: raw } : raw;
  if (typeof obj !== 'object') return null;
  let text = clip(obj.text ?? obj.lesson ?? '', TEXT_MAX);
  let kind = String(obj.kind || '').trim().toLowerCase();
  // "[pitfall] never run X" written inline
  const inline = /^\[(\w+)\]\s*(.+)$/.exec(text);
  if (inline && KINDS.includes(inline[1].toLowerCase())) { kind = inline[1].toLowerCase(); text = inline[2].trim(); }
  if (!KINDS.includes(kind)) kind = 'lesson';
  if (text.length < 8) return null; // too short to carry a real lesson
  return { kind, text };
}

/** Ranking score: weight (how often it was confirmed) x kind importance, decaying slowly with age (half-life ~45 days). */
function score(item, now = Date.now()) {
  const age = Math.max(0, now - (item.updatedAt || item.createdAt || now)) / DAY;
  const decay = Math.pow(0.5, age / 45);
  return (1 + Math.log2(1 + (item.weight || 1))) * (KIND_WEIGHT[item.kind] || 1) * (0.35 + 0.65 * decay);
}

/**
 * Add lessons to a memory list (returns a NEW list + what happened). A lesson similar to an existing one reinforces it;
 * otherwise it is appended. The list is then trimmed to `cap` by score.
 */
function remember(list, lessons, { cap = 30, now = Date.now(), source = null, idGen = defaultId } = {}) {
  const out = (Array.isArray(list) ? list : []).map((m) => ({ ...m }));
  let added = 0;
  let reinforced = 0;
  for (const raw of Array.isArray(lessons) ? lessons : [lessons]) {
    const l = normalizeLesson(raw);
    if (!l) continue;
    const t = tokens(l.text);
    let best = null;
    let bestSim = 0;
    for (const m of out) {
      const s = similarity(t, m.text);
      if (s > bestSim) { bestSim = s; best = m; }
    }
    if (best && bestSim >= SIMILAR) {
      best.weight = (best.weight || 1) + 1;
      best.text = l.text; // the newest wording is the most current one
      if (KIND_WEIGHT[l.kind] > (KIND_WEIGHT[best.kind] || 0)) best.kind = l.kind;
      best.updatedAt = now;
      reinforced++;
    } else {
      out.push({ id: idGen(), kind: l.kind, text: l.text, weight: 1, createdAt: now, updatedAt: now, ...(source ? { source } : {}) });
      added++;
    }
  }
  const trimmed = trim(out, cap, now);
  return { list: trimmed, added, reinforced, dropped: out.length - trimmed.length };
}

function trim(list, cap, now = Date.now()) {
  if (list.length <= cap) return list;
  const keep = new Set([...list].sort((a, b) => score(b, now) - score(a, now)).slice(0, cap).map((m) => m.id));
  return list.filter((m) => keep.has(m.id));
}

/** The top items as prompt lines, best first, within a char budget. */
function render(list, { max = 12, chars = 1800, now = Date.now() } = {}) {
  const lines = [];
  let used = 0;
  for (const m of [...(list || [])].sort((a, b) => score(b, now) - score(a, now)).slice(0, max)) {
    const line = `- (${m.kind}${m.weight > 1 ? ` ×${m.weight}` : ''}) ${m.text}`;
    if (used + line.length > chars) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

const LEARNED_RE = /^[ \t]*[-*]?[ \t]*\**LEARNED:?\**[ \t]*(.+)$/gim;

/** Pull LEARNED: lines out of an employee reply. Returns { text (reply without them), lessons: [{kind,text}] }. */
function extractLearned(text, max = 5) {
  const lessons = [];
  const src = String(text || '');
  const cleaned = src.replace(LEARNED_RE, (_m, body) => {
    const l = normalizeLesson(body);
    if (l && lessons.length < max) lessons.push(l);
    return '';
  }).replace(/\n{3,}/g, '\n\n').trimEnd();
  return { text: lessons.length ? cleaned : src, lessons };
}

let seq = 0;
function defaultId() { seq = (seq + 1) % 1e6; return `m${Date.now().toString(36)}${seq.toString(36)}`; }

module.exports = { KINDS, KIND_WEIGHT, TEXT_MAX, SIMILAR, tokens, similarity, normalizeLesson, score, remember, trim, render, extractLearned };
