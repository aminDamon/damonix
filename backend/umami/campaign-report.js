'use strict';
/**
 * Standard "campaign report" built from Umami data (dependency-free CommonJS, no network code of its own).
 *
 * buildCampaignReport(fetchRoute, args, now?) compares the period BEFORE a campaign launch with the campaign period
 * (launch -> end, default now) and returns a stable JSON shape plus a ready-to-save markdown rendering:
 *   - snapshot  : visits / visitors / pageviews / bounce rate / avg visit duration, before vs after (+ deltas)
 *   - sources   : traffic sources (Umami "referrer" metric), before vs after, top MAX_SOURCES
 *   - cta       : click-style custom events (ctaEvents, or the top events when none are named)
 *   - conversion: conversionEvents count / visits, before vs after (rate change in points and relative %)
 *
 * `fetchRoute(route, { startAt, endAt })` must resolve to { ok:true, data } | { ok:false, code, error }, where route is one of
 * 'stats' | 'referrers' | 'events' (the damon-umami-mcp.js callApi routes). Used by the `umami_campaign_report` MCP tool.
 *
 * Args: { campaign (name), startAt (launch, ISO), endAt? (ISO, default now), baselineDays? (default = campaign length, max 90),
 *         ctaEvents?: string[], conversionEvents?: string[] }
 */

const DAY = 86400000;
const MAX_SPAN_DAYS = 366;
const MAX_BASELINE_DAYS = 90;
const MAX_SOURCES = 10;
const MAX_EVENTS = 10;
const MAX_NAMES = 20;
const NAME_LEN = 100;

/** Umami returns either a plain number (old) or { value, prev|change } (current) for each stats field. */
const num = (x) => {
  const v = x && typeof x === 'object' ? x.value : x;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round = (n, d = 2) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
const pct = (before, after) => (before > 0 ? round(((after - before) / before) * 100, 1) : null);
const iso = (ms) => new Date(ms).toISOString();

function cleanNames(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const x of v) {
    const s = String(x == null ? '' : x).trim().slice(0, NAME_LEN);
    if (s && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
    if (out.length >= MAX_NAMES) break;
  }
  return out;
}

/** Validate args and derive the two periods. Returns { ok:true, value } or { ok:false, code, error }. */
function parseArgs(args, now = Date.now()) {
  const a = args && typeof args === 'object' ? args : {};
  const campaign = String(a.campaign || '').trim().slice(0, 120);
  if (!campaign) return { ok: false, code: 'BAD_ARGS', error: 'campaign (name) is required.' };
  const start = Date.parse(a.startAt);
  if (!Number.isFinite(start)) return { ok: false, code: 'BAD_RANGE', error: 'startAt (campaign launch) must be a valid ISO date.' };
  const end = a.endAt ? Date.parse(a.endAt) : now;
  if (!Number.isFinite(end)) return { ok: false, code: 'BAD_RANGE', error: 'endAt must be a valid ISO date.' };
  if (end <= start) return { ok: false, code: 'BAD_RANGE', error: 'endAt must be after startAt.' };
  if (end - start > MAX_SPAN_DAYS * DAY) return { ok: false, code: 'BAD_RANGE', error: `The campaign period may not exceed ${MAX_SPAN_DAYS} days.` };
  let len = end - start;
  if (a.baselineDays !== undefined && a.baselineDays !== null && a.baselineDays !== '') {
    const d = Number(a.baselineDays);
    if (!Number.isFinite(d) || d <= 0) return { ok: false, code: 'BAD_ARGS', error: 'baselineDays must be a positive number.' };
    len = Math.min(d, MAX_BASELINE_DAYS) * DAY;
  } else {
    len = Math.min(len, MAX_BASELINE_DAYS * DAY);
  }
  return {
    ok: true,
    value: {
      campaign,
      before: { startAt: start - len, endAt: start - 1 },
      after: { startAt: start, endAt: end },
      ctaEvents: cleanNames(a.ctaEvents),
      conversionEvents: cleanNames(a.conversionEvents),
    },
  };
}

function summarizeStats(data) {
  const d = data && typeof data === 'object' ? data : {};
  const visits = num(d.visits);
  const pageviews = num(d.pageviews);
  return {
    visits,
    visitors: num(d.visitors),
    pageviews,
    bounceRatePct: visits > 0 ? round((num(d.bounces) / visits) * 100, 1) : null,
    avgDurationSec: visits > 0 ? round(num(d.totaltime) / visits, 1) : null,
  };
}

function metricMap(data, normalize = (x) => x) {
  const m = new Map();
  for (const row of Array.isArray(data) ? data : []) {
    if (!row || typeof row !== 'object') continue;
    const key = normalize(String(row.x == null ? '' : row.x).trim());
    m.set(key, (m.get(key) || 0) + num(row.y));
  }
  return m;
}

function compareMaps(before, after, keys) {
  return keys.map((k) => {
    const b = before.get(k) || 0;
    const a = after.get(k) || 0;
    return { name: k, before: b, after: a, delta: a - b, deltaPct: pct(b, a) };
  });
}

function buildDelta(b, a) {
  const d = {};
  for (const k of ['visits', 'visitors', 'pageviews']) d[k] = { abs: a[k] - b[k], pct: pct(b[k], a[k]) };
  for (const k of ['bounceRatePct', 'avgDurationSec']) d[k] = { abs: b[k] == null || a[k] == null ? null : round(a[k] - b[k], 1), pct: null };
  return d;
}

/**
 * @param {(route:string, range:{startAt:string,endAt:string}) => Promise<{ok:boolean,data?:any,code?:string,error?:string}>} fetchRoute
 */
async function buildCampaignReport(fetchRoute, args, now = Date.now()) {
  const p = parseArgs(args, now);
  if (!p.ok) return p;
  const { campaign, before, after, ctaEvents, conversionEvents } = p.value;
  const rng = (r) => ({ startAt: iso(r.startAt), endAt: iso(r.endAt) });
  const warnings = [];
  const get = async (route, r) => {
    try { return await fetchRoute(route, rng(r)); } catch (e) { return { ok: false, code: 'NETWORK', error: e.message }; }
  };
  const [sB, sA, rB, rA, eB, eA] = await Promise.all([
    get('stats', before), get('stats', after),
    get('referrers', before), get('referrers', after),
    get('events', before), get('events', after),
  ]);
  // The overview is the backbone: without it (not connected, bad token, ...) there is no report.
  for (const r of [sB, sA]) if (!r.ok) return { ok: false, code: r.code || 'ERROR', error: r.error || 'Umami stats request failed.' };

  const snapBefore = summarizeStats(sB.data);
  const snapAfter = summarizeStats(sA.data);

  let sources = null;
  if (rB.ok && rA.ok) {
    const direct = (x) => x || '(direct)';
    const mb = metricMap(rB.data, direct);
    const ma = metricMap(rA.data, direct);
    const total = [...ma.values()].reduce((s, v) => s + v, 0);
    const keys = [...new Set([...ma.keys(), ...mb.keys()])]
      .sort((x, y) => (ma.get(y) || 0) - (ma.get(x) || 0) || (mb.get(y) || 0) - (mb.get(x) || 0))
      .slice(0, MAX_SOURCES);
    sources = compareMaps(mb, ma, keys).map((s) => ({ ...s, sharePct: total > 0 ? round((s.after / total) * 100, 1) : null }));
  } else warnings.push(`Traffic sources unavailable (${(!rB.ok ? rB : rA).error || 'request failed'}).`);

  let cta = null;
  let conversion = null;
  if (eB.ok && eA.ok) {
    const lower = (x) => x.toLowerCase();
    const mb = metricMap(eB.data, lower);
    const ma = metricMap(eA.data, lower);
    const display = new Map();
    for (const row of [...(Array.isArray(eA.data) ? eA.data : []), ...(Array.isArray(eB.data) ? eB.data : [])]) {
      const raw = String(row && row.x != null ? row.x : '').trim();
      if (raw && !display.has(raw.toLowerCase())) display.set(raw.toLowerCase(), raw);
    }
    const label = (k) => display.get(k) || k;
    let keys;
    if (ctaEvents.length) keys = ctaEvents.map(lower);
    else keys = [...new Set([...ma.keys(), ...mb.keys()])].sort((x, y) => (ma.get(y) || 0) - (ma.get(x) || 0)).slice(0, MAX_EVENTS);
    cta = compareMaps(mb, ma, keys).map((e) => ({ ...e, name: ctaEvents.find((c) => lower(c) === e.name) || label(e.name) }));
    if (!ctaEvents.length) warnings.push('No ctaEvents named: showing the top custom events instead.');

    if (conversionEvents.length) {
      const sum = (m) => conversionEvents.reduce((s, n) => s + (m.get(lower(n)) || 0), 0);
      const cb = sum(mb);
      const ca = sum(ma);
      const rateB = snapBefore.visits > 0 ? (cb / snapBefore.visits) * 100 : null;
      const rateA = snapAfter.visits > 0 ? (ca / snapAfter.visits) * 100 : null;
      conversion = {
        events: conversionEvents,
        before: { count: cb, visits: snapBefore.visits, ratePct: round(rateB) },
        after: { count: ca, visits: snapAfter.visits, ratePct: round(rateA) },
        ratePointChange: rateB == null || rateA == null ? null : round(rateA - rateB),
        relativeChangePct: rateB == null || rateB === 0 || rateA == null ? null : round(((rateA - rateB) / rateB) * 100, 1),
      };
    } else warnings.push('No conversionEvents named: conversion change not computed.');
  } else warnings.push(`Custom events unavailable (${(!eB.ok ? eB : eA).error || 'request failed'}).`);

  const report = {
    ok: true,
    campaign,
    generatedAt: iso(now),
    periods: { before: rng(before), after: rng(after) },
    snapshot: { before: snapBefore, after: snapAfter, delta: buildDelta(snapBefore, snapAfter) },
    sources,
    cta,
    conversion,
    warnings,
    notes: [
      'Before/after is a correlation, not proof the campaign caused the change (seasonality, other channels).',
      'Conversion rate = conversion event occurrences / visits in the same period (Umami counts event occurrences, not unique converting visitors).',
    ],
  };
  report.markdown = renderCampaignReportMarkdown(report);
  return report;
}

const fmt = (v, suffix = '') => (v == null ? 'n/a' : `${v}${suffix}`);
const signed = (v, suffix = '') => (v == null ? 'n/a' : `${v > 0 ? '+' : ''}${v}${suffix}`);
const cell = (s) => String(s).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const day = (s) => String(s).slice(0, 10);

function renderCampaignReportMarkdown(r) {
  const L = [];
  const { before, after } = r.periods;
  L.push(`# Campaign report: ${r.campaign}`, '');
  L.push(`- Generated: ${r.generatedAt}`);
  L.push(`- Before (baseline): ${day(before.startAt)} -> ${day(before.endAt)}`);
  L.push(`- Campaign period: ${day(after.startAt)} -> ${day(after.endAt)}`, '');

  const s = r.snapshot;
  L.push('## Snapshot before / after', '', '| Metric | Before | After | Change |', '|---|---:|---:|---:|');
  for (const [k, label, suf] of [['visits', 'Visits', ''], ['visitors', 'Visitors', ''], ['pageviews', 'Pageviews', ''], ['bounceRatePct', 'Bounce rate', '%'], ['avgDurationSec', 'Avg visit duration', ' s']]) {
    const d = s.delta[k];
    const change = d.pct != null ? `${signed(d.abs)} (${signed(d.pct, '%')})` : signed(d.abs, k === 'bounceRatePct' ? ' pts' : suf);
    L.push(`| ${label} | ${fmt(s.before[k], suf)} | ${fmt(s.after[k], suf)} | ${change} |`);
  }
  L.push('');

  L.push('## Traffic sources (referrers)', '');
  if (r.sources && r.sources.length) {
    L.push('| Source | Before | After | Change | Share of campaign traffic |', '|---|---:|---:|---:|---:|');
    for (const x of r.sources) L.push(`| ${cell(x.name)} | ${x.before} | ${x.after} | ${signed(x.delta)}${x.deltaPct != null ? ` (${signed(x.deltaPct, '%')})` : ''} | ${fmt(x.sharePct, '%')} |`);
  } else L.push('_Not available._');
  L.push('');

  L.push('## CTA clicks / custom events', '');
  if (r.cta && r.cta.length) {
    L.push('| Event | Before | After | Change |', '|---|---:|---:|---:|');
    for (const x of r.cta) L.push(`| ${cell(x.name)} | ${x.before} | ${x.after} | ${signed(x.delta)}${x.deltaPct != null ? ` (${signed(x.deltaPct, '%')})` : ''} |`);
  } else L.push('_Not available._');
  L.push('');

  L.push('## Conversion rate', '');
  if (r.conversion) {
    const c = r.conversion;
    L.push(`Conversion events: ${c.events.map(cell).join(', ')}`, '', '| | Before | After |', '|---|---:|---:|');
    L.push(`| Conversions | ${c.before.count} | ${c.after.count} |`, `| Visits | ${c.before.visits} | ${c.after.visits} |`, `| Rate | ${fmt(c.before.ratePct, '%')} | ${fmt(c.after.ratePct, '%')} |`, '');
    L.push(`Change: ${signed(c.ratePointChange, ' pts')}${c.relativeChangePct != null ? ` (${signed(c.relativeChangePct, '% relative')})` : ''}`);
  } else L.push('_Not computed (no conversion events given or events unavailable)._');
  L.push('');

  if (r.warnings.length) L.push('## Warnings', '', ...r.warnings.map((w) => `- ${w}`), '');
  L.push('## Notes', '', ...r.notes.map((n) => `- ${n}`), '');
  return L.join('\n');
}

module.exports = { buildCampaignReport, renderCampaignReportMarkdown, parseArgs };
