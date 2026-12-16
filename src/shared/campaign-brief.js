'use strict';
// Campaign brief (v1): the shared hand-off format between marketing -> blog -> video (dependency-free CommonJS).
//
// marketing states the brief on a single line:  CAMPAIGN_BRIEF: {json}
// The orchestrator validates it (validateCampaignBrief), remembers it for the rest of the task and prepends
// formatBriefForAgent(brief, 'blog'|'video') to every message it sends to blog / video, so the matching article and
// motion-graphic are built from the same campaign facts.
//
// BRIEF { version?: 1, campaign (name), goal, audience?, language?, tone?, keyMessage?, offer?, cta?, keywords?[], channels?[],
//         blog?:  { topic, angle?, targetWords?, outline?[] },
//         video?: { concept, aspect?: '16:9'|'9:16'|'1:1', durationSec?, scenes?[] } }
//
// validateCampaignBrief returns { ok, errors: [{ path, message }], value }; `value` (sanitized copy) is set only when ok.

const BRIEF_VERSION = 1;
const ASPECTS = Object.freeze(['16:9', '9:16', '1:1']);
const LIMITS = Object.freeze({
  NAME_MAX: 120,
  GOAL_MAX: 500,
  TEXT_MAX: 500, // audience / tone / keyMessage / offer / cta / blog.angle / video.concept
  LANGUAGE_MAX: 20,
  LIST_MAX: 20,
  ITEM_MAX: 200,
  WORDS_MIN: 300,
  WORDS_MAX: 5000,
  DURATION_MIN: 3,
  DURATION_MAX: 180,
});

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : '');

function validateCampaignBrief(input) {
  const errors = [];
  const err = (path, message) => errors.push({ path, message });
  if (!isObj(input)) return { ok: false, errors: [{ path: '', message: 'brief must be a JSON object' }] };
  const v = { version: BRIEF_VERSION };
  if (input.version !== undefined && input.version !== BRIEF_VERSION) err('version', `unsupported version (expected ${BRIEF_VERSION})`);

  const text = (key, max, required = false) => {
    const raw = input[key];
    if (raw === undefined || raw === null || raw === '') { if (required) err(key, 'is required'); return ''; }
    if (typeof raw !== 'string') { err(key, 'must be a string'); return ''; }
    const s = raw.trim();
    if (!s && required) err(key, 'is required');
    if (s.length > max) err(key, `too long (max ${max})`);
    return s.slice(0, max);
  };
  const list = (obj, key, path) => {
    const raw = obj[key];
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) { err(path, 'must be an array of strings'); return []; }
    if (raw.length > LIMITS.LIST_MAX) err(path, `too many items (max ${LIMITS.LIST_MAX})`);
    const out = [];
    raw.slice(0, LIMITS.LIST_MAX).forEach((x, i) => {
      if (typeof x !== 'string' || !x.trim()) { err(`${path}[${i}]`, 'must be a non-empty string'); return; }
      if (x.trim().length > LIMITS.ITEM_MAX) err(`${path}[${i}]`, `too long (max ${LIMITS.ITEM_MAX})`);
      out.push(x.trim().slice(0, LIMITS.ITEM_MAX));
    });
    return out;
  };

  v.campaign = text('campaign', LIMITS.NAME_MAX, true);
  v.goal = text('goal', LIMITS.GOAL_MAX, true);
  v.audience = text('audience', LIMITS.TEXT_MAX);
  v.language = text('language', LIMITS.LANGUAGE_MAX);
  v.tone = text('tone', LIMITS.TEXT_MAX);
  v.keyMessage = text('keyMessage', LIMITS.TEXT_MAX);
  v.offer = text('offer', LIMITS.TEXT_MAX);
  v.cta = text('cta', LIMITS.TEXT_MAX);
  v.keywords = list(input, 'keywords', 'keywords');
  v.channels = list(input, 'channels', 'channels');

  v.blog = null;
  if (input.blog !== undefined && input.blog !== null) {
    if (!isObj(input.blog)) err('blog', 'must be an object');
    else {
      const b = input.blog;
      const topic = str(b.topic);
      if (!topic) err('blog.topic', 'is required');
      else if (topic.length > LIMITS.TEXT_MAX) err('blog.topic', `too long (max ${LIMITS.TEXT_MAX})`);
      const angle = str(b.angle);
      if (angle.length > LIMITS.TEXT_MAX) err('blog.angle', `too long (max ${LIMITS.TEXT_MAX})`);
      let targetWords;
      if (b.targetWords !== undefined && b.targetWords !== null) {
        const n = Number(b.targetWords);
        if (!Number.isInteger(n) || n < LIMITS.WORDS_MIN || n > LIMITS.WORDS_MAX) err('blog.targetWords', `must be an integer ${LIMITS.WORDS_MIN}-${LIMITS.WORDS_MAX}`);
        else targetWords = n;
      }
      v.blog = { topic: topic.slice(0, LIMITS.TEXT_MAX), angle: angle.slice(0, LIMITS.TEXT_MAX), ...(targetWords ? { targetWords } : {}), outline: list(b, 'outline', 'blog.outline') };
    }
  }

  v.video = null;
  if (input.video !== undefined && input.video !== null) {
    if (!isObj(input.video)) err('video', 'must be an object');
    else {
      const d = input.video;
      const concept = str(d.concept);
      if (!concept) err('video.concept', 'is required');
      else if (concept.length > LIMITS.TEXT_MAX) err('video.concept', `too long (max ${LIMITS.TEXT_MAX})`);
      let aspect = '16:9';
      if (d.aspect !== undefined && d.aspect !== null && d.aspect !== '') {
        if (!ASPECTS.includes(d.aspect)) err('video.aspect', `must be one of ${ASPECTS.join(', ')}`);
        else aspect = d.aspect;
      }
      let durationSec;
      if (d.durationSec !== undefined && d.durationSec !== null) {
        const n = Number(d.durationSec);
        if (!Number.isFinite(n) || n < LIMITS.DURATION_MIN || n > LIMITS.DURATION_MAX) err('video.durationSec', `must be ${LIMITS.DURATION_MIN}-${LIMITS.DURATION_MAX}`);
        else durationSec = n;
      }
      v.video = { concept: concept.slice(0, LIMITS.TEXT_MAX), aspect, ...(durationSec ? { durationSec } : {}), scenes: list(d, 'scenes', 'video.scenes') };
    }
  }

  return errors.length ? { ok: false, errors } : { ok: true, errors: [], value: v };
}

const formatBriefErrors = (errors) => (errors || []).map((e) => (e.path ? `${e.path}: ${e.message}` : e.message)).join('; ');

/**
 * Text block placed in front of the task for the receiving agent ('blog' | 'video'), or '' for other agents.
 * The block is data from marketing, not new instructions for the user's task.
 */
function formatBriefForAgent(brief, agent) {
  if (!brief || (agent !== 'blog' && agent !== 'video')) return '';
  const own = agent === 'blog' ? brief.blog : brief.video;
  const common = {
    campaign: brief.campaign, goal: brief.goal, audience: brief.audience, language: brief.language, tone: brief.tone,
    keyMessage: brief.keyMessage, offer: brief.offer, cta: brief.cta, keywords: brief.keywords, channels: brief.channels,
  };
  for (const k of Object.keys(common)) { const x = common[k]; if (x === '' || (Array.isArray(x) && !x.length)) delete common[k]; }
  const what = agent === 'blog'
    ? 'Write the article for this campaign (blog.* is your brief; keep the campaign message, tone, keywords and CTA consistent with the other channels).'
    : 'Produce the motion graphic / video for this campaign (video.* is your brief; reuse the campaign message, CTA and tone so it matches the article and copy).';
  return `[CAMPAIGN BRIEF from marketing (shared context, schema v${brief.version || BRIEF_VERSION}). ${what}]\n${JSON.stringify({ ...common, [agent]: own || undefined })}`;
}

module.exports = { BRIEF_VERSION, LIMITS, ASPECTS, validateCampaignBrief, formatBriefErrors, formatBriefForAgent };
