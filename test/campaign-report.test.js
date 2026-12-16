'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildCampaignReport, parseArgs } = require('../backend/umami/campaign-report');
const { validateCampaignBrief, formatBriefForAgent } = require('../src/shared/campaign-brief');

const NOW = Date.parse('2026-11-20T00:00:00Z');
const DAY = 86400000;

// Fake Umami: before-period (ends before the launch) vs campaign period, keyed by startAt.
function fakeFetch(launch) {
  return async (route, { startAt }) => {
    const isAfter = Date.parse(startAt) >= launch;
    if (route === 'stats') {
      return { ok: true, data: isAfter
        ? { pageviews: { value: 2000 }, visitors: { value: 700 }, visits: { value: 1000 }, bounces: { value: 400 }, totaltime: { value: 150000 } }
        : { pageviews: { value: 800 }, visitors: { value: 350 }, visits: { value: 500 }, bounces: { value: 300 }, totaltime: { value: 50000 } } };
    }
    if (route === 'referrers') {
      return { ok: true, data: isAfter ? [{ x: 'instagram.com', y: 600 }, { x: '', y: 300 }] : [{ x: '', y: 400 }, { x: 'google.com', y: 100 }] };
    }
    return { ok: true, data: isAfter ? [{ x: 'CTA_Click', y: 120 }, { x: 'signup', y: 50 }] : [{ x: 'cta_click', y: 40 }, { x: 'signup', y: 10 }] };
  };
}

test('campaign report: snapshot, sources, cta and conversion deltas', async () => {
  const launch = NOW - 10 * DAY;
  const r = await buildCampaignReport(fakeFetch(launch), { campaign: 'Black Friday', startAt: new Date(launch).toISOString(), ctaEvents: ['cta_click'], conversionEvents: ['signup'] }, NOW);
  assert.equal(r.ok, true);
  assert.equal(r.snapshot.before.visits, 500);
  assert.equal(r.snapshot.after.visits, 1000);
  assert.equal(r.snapshot.delta.visits.pct, 100);
  assert.equal(r.snapshot.before.bounceRatePct, 60);
  assert.equal(r.snapshot.after.bounceRatePct, 40);
  assert.equal(r.snapshot.after.avgDurationSec, 150);
  assert.equal(r.sources[0].name, 'instagram.com');
  assert.ok(r.sources.some((s) => s.name === '(direct)' && s.before === 400 && s.after === 300));
  assert.equal(r.cta[0].name, 'cta_click');
  assert.equal(r.cta[0].before, 40);
  assert.equal(r.cta[0].after, 120);
  assert.equal(r.conversion.before.ratePct, 2);
  assert.equal(r.conversion.after.ratePct, 5);
  assert.equal(r.conversion.ratePointChange, 3);
  assert.equal(r.conversion.relativeChangePct, 150);
  assert.match(r.markdown, /^# Campaign report: Black Friday/);
  assert.match(r.markdown, /## Conversion rate/);
});

test('campaign report: baseline is the same length before the launch', () => {
  const launch = NOW - 10 * DAY;
  const p = parseArgs({ campaign: 'x', startAt: new Date(launch).toISOString() }, NOW);
  assert.equal(p.ok, true);
  assert.equal(p.value.before.endAt, launch - 1);
  assert.equal(p.value.before.startAt, launch - 10 * DAY);
});

test('campaign report: bad input and unavailable stats are errors, optional sections degrade to warnings', async () => {
  assert.equal(parseArgs({ startAt: '2026-01-01' }).code, 'BAD_ARGS');
  assert.equal(parseArgs({ campaign: 'x', startAt: 'nope' }).code, 'BAD_RANGE');
  assert.equal(parseArgs({ campaign: 'x', startAt: '2026-02-01', endAt: '2026-01-01' }).code, 'BAD_RANGE');
  const nc = await buildCampaignReport(async () => ({ ok: false, code: 'NOT_CONNECTED', error: 'no' }), { campaign: 'x', startAt: new Date(NOW - DAY).toISOString() }, NOW);
  assert.equal(nc.ok, false);
  assert.equal(nc.code, 'NOT_CONNECTED');
  const base = fakeFetch(NOW - 5 * DAY);
  const partial = await buildCampaignReport(async (route, r) => (route === 'events' ? { ok: false, code: 'HTTP_500', error: 'boom' } : base(route, r)), { campaign: 'x', startAt: new Date(NOW - 5 * DAY).toISOString() }, NOW);
  assert.equal(partial.ok, true);
  assert.equal(partial.cta, null);
  assert.ok(partial.warnings.some((w) => /events unavailable/i.test(w)));
});

test('campaign brief: validates, sanitizes and rejects bad sections', () => {
  const ok = validateCampaignBrief({ campaign: ' Spring ', goal: 'Sell', keywords: ['a'], blog: { topic: 'T', targetWords: 1200 }, video: { concept: 'C', aspect: '9:16', durationSec: 15 } });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.campaign, 'Spring');
  assert.equal(ok.value.video.aspect, '9:16');
  const bad = validateCampaignBrief({ campaign: 'x', blog: { topic: '' }, video: { concept: 'c', aspect: '4:3' } });
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.errors.map((e) => e.path).sort(), ['blog.topic', 'goal', 'video.aspect']);
  assert.equal(validateCampaignBrief('nope').ok, false);
});

test('campaign brief: formatted only for blog/video and carries just that agent section', () => {
  const { value } = validateCampaignBrief({ campaign: 'S', goal: 'g', blog: { topic: 'T' }, video: { concept: 'C' } });
  const b = formatBriefForAgent(value, 'blog');
  assert.match(b, /^\[CAMPAIGN BRIEF from marketing/);
  assert.ok(b.includes('"blog"') && !b.includes('"video"'));
  assert.ok(formatBriefForAgent(value, 'video').includes('"video"'));
  assert.equal(formatBriefForAgent(value, 'coding'), '');
  assert.equal(formatBriefForAgent(null, 'blog'), '');
});
