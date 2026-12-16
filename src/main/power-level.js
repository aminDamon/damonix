/**
 * Power level of a chat (low | medium | high): how strong and expensive a team aminDamon runs. It is the app's own
 * setting, separate from the provider's per-agent "effort". Stored per chat (session.power), default medium.
 *
 * Agent system prompts do not change. The level acts in two places: a short note added to aminDamon's first message of
 * every task (routerNote), and limits the orchestrator enforces: on his model/effort picks for the built-in team
 * (teamPickPolicy) and on the mandatory review. Founder mode keeps its own cost policy: there only the note and the
 * review follow the level.
 */
const POWER_LEVELS = ['low', 'medium', 'high'];
const DEFAULT_POWER = 'medium';

function normalizePower(value) {
  const v = String(value || '').trim().toLowerCase();
  return POWER_LEVELS.includes(v) ? v : DEFAULT_POWER;
}

const HEAD = (level) => `POWER LEVEL of this chat: ${level.toUpperCase()} (set by the user; it applies to this request and replaces any earlier level).`;

const LOW_REVIEW = '- Review: code changes are NOT reviewed automatically. Add "review": true to a route (or parallel task) only when the change is risky: security, authentication, money, data loss or migration, deletion of important code.';

const TEAM_NOTES = {
  low: [
    'This overrides MODEL AND EFFORT, including the VIDEO rule. Save as much as possible. Set "model" and "effort" on every route.',
    '- Use the simplest model of the active provider (on Claude: claude-haiku-5-5). Only for a task you judge really complex use a somewhat stronger one (claude-sonnet-5, at most claude-sonnet-5-5). Never Opus or Fable.',
    '- Effort: low, at most medium.',
    '- video also runs on claude-sonnet-5-5 with effort medium.',
    LOW_REVIEW,
  ],
  medium: [
    'Normal balance: follow MODEL AND EFFORT. Depending on the task you may use anything from the weakest to the strongest model and effort (Opus still needs "heavy": true and is for genuinely hard tasks).',
    '- Review: the normal automatic review.',
  ],
  high: [
    'This overrides the cost-saving rules of MODEL AND EFFORT. Quality first. Set "model" and "effort" on every route.',
    '- Normally use the strongest model (on Claude: claude-opus-5-5; claude-fable-5-2 for exceptionally hard work), with "heavy": true, and effort high. Use xhigh only for exceptionally hard work.',
    '- Only for clearly light work (a typo, a lookup, a simple git command, a short answer) use a weaker model and lower effort.',
    '- Review: every change is reviewed, strictly, and the fix of a rejected change is reviewed again.',
  ],
};

const FOUNDER_NOTES = {
  low: [
    'Save as much as possible. Route employees on the simplest model that can do the task (claude-haiku-5-5 on Claude), a somewhat stronger one (Sonnet) only for really complex work, effort low or at most medium. Do not upgrade to Opus or Fable. Hire on cheap defaults.',
    LOW_REVIEW,
  ],
  medium: [
    'Normal balance: your usual rules for models, effort and review. Depending on the task you may go from the weakest to the strongest.',
  ],
  high: [
    'Quality first. Route real work on the strongest model with effort high (xhigh only for exceptionally hard work); every Opus/Fable or high-effort pick still needs its "upgrade_reason". Only clearly light work stays on weaker models.',
    '- Review: every change is reviewed, strictly. Tell your reviewer to be thorough.',
  ],
};

/** The note aminDamon gets with the user's message. */
function routerNote(level, { founder = false, provider = 'claude' } = {}) {
  const lv = normalizePower(level);
  if (founder && provider === 'codex') {
    const notes = {
      low: ['Use the cheapest available model for routine work, medium effort at most.', LOW_REVIEW],
      medium: FOUNDER_NOTES.medium,
      high: ['Use the strongest available model at high effort for hard work with an "upgrade_reason".', FOUNDER_NOTES.high[1]],
    };
    return [HEAD(lv), ...notes[lv]].join('\n');
  }
  return [HEAD(lv), ...(founder ? FOUNDER_NOTES : TEAM_NOTES)[lv]].join('\n');
}

// Per provider: the cheapest and the strongest model, used when aminDamon names none. Codex models come from the
// account's own catalog (no fixed ids), so only the effort has a default there.
const TIER_MODELS = {
  claude: { low: 'claude-haiku-5-5', high: 'claude-opus-5-5' },
  anthropic: { low: 'claude-haiku-5-5', high: 'claude-opus-5-5' },
  'openai-compatible': { low: 'gpt-5-mini', high: 'gpt-5' },
  'google-genai': { low: 'gemini-3-flash', high: 'gemini-3-pro' },
};
const isClaudeIds = (providerId) => providerId === 'claude' || providerId === 'anthropic';

/**
 * Limits on aminDamon's picks for the built-in team. null for medium (the normal rules stay).
 * { heavy: 'never'|'free', floor: boolean, efforts, clampEffort(e), defaults(agent) -> { model?, effort } }
 */
function teamPickPolicy(level, providerId) {
  const lv = normalizePower(level);
  if (lv === 'medium') return null;
  const tier = TIER_MODELS[providerId] || {};
  if (lv === 'low') {
    return {
      heavy: 'never',
      floor: false,
      efforts: ['low', 'medium'],
      clampEffort: (e) => (['high', 'xhigh', 'max'].includes(e) ? 'medium' : e),
      defaults: (agent) => (agent === 'video'
        ? { model: isClaudeIds(providerId) ? 'claude-sonnet-5-5' : tier.low, effort: 'medium' }
        : { model: tier.low, effort: 'low' }),
    };
  }
  return {
    heavy: 'free',
    floor: true,
    efforts: providerId === 'codex' ? ['low', 'medium', 'high'] : ['low', 'medium', 'high', 'xhigh'],
    clampEffort: (e) => (e === 'max' ? (providerId === 'codex' ? 'high' : 'xhigh') : e),
    defaults: () => ({ model: tier.high, effort: 'high' }),
  };
}

/** Model/effort of the built-in reviewer for the mandatory review (null = its normal profile). */
function reviewerPick(level, providerId) {
  const lv = normalizePower(level);
  if (lv === 'high') return { model: TIER_MODELS[providerId]?.high, effort: 'high' };
  if (lv === 'low') return { model: isClaudeIds(providerId) ? 'claude-sonnet-5' : undefined, effort: 'medium' };
  return null;
}

const REVIEW_NOTES = {
  low: 'Keep it short: report only BLOCKER and MAJOR defects.',
  high: 'STRICT REVIEW: be demanding. Check edge cases, error handling, input validation, security, concurrency, backwards compatibility and missing tests, including the callers of what changed. Report MINOR findings too, with their severity.',
};
const reviewNote = (level) => REVIEW_NOTES[normalizePower(level)] || '';

/** Independent reviews of the built-in team per prompt. */
const teamReviewRounds = (level) => (normalizePower(level) === 'high' ? 2 : 1);

module.exports = { POWER_LEVELS, DEFAULT_POWER, normalizePower, routerNote, teamPickPolicy, reviewerPick, reviewNote, teamReviewRounds };
