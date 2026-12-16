'use strict';
const { MODEL_CATALOG } = require('../../shared/constants');

const providerName = (provider) => provider === 'codex' ? 'Codex' : 'Claude';

const EFFORT = { low: 'low', medium: 'medium', high: 'high', xhigh: 'high', max: 'high' };
const missionEffort = (provider, effort) => provider === 'codex' ? EFFORT[effort] || null : effort;

// Classify only IDs present in the CLI or bundled catalog. With premium IDs
// alone, leave routine hires on the account default.
function codexTiers(catalog = MODEL_CATALOG.codex) {
  const ids = (catalog || MODEL_CATALOG.codex).map((row) => typeof row === 'string' ? row : row.id);
  const heavy = ids.filter((id) => /-astra(?:$|-)/i.test(id));
  const ordinary = ids.filter((id) => !heavy.includes(id));
  const standard = ordinary.find((id) => /-sol(?:$|-)/i.test(id)) || ordinary[0] || null;
  const cheap = ordinary.find((id) => /-(luna|mini)(?:$|-)/i.test(id)) || standard;
  return { cheap, standard, strongest: heavy[0] || standard, heavy };
}

function codexPower(catalog) {
  const tiers = codexTiers(catalog);
  const cheap = tiers.cheap || 'the lowest-cost available model';
  const standard = tiers.standard || 'the account default';
  const strong = tiers.strongest || 'the strongest available model';
  return {
    low: `POWER LOW: use ${cheap} with low effort. Reserve ${standard} at medium effort for complex work. Avoid premium upgrades.`,
    medium: `POWER MEDIUM: use ${standard} at medium effort, ${cheap} for simple work. Upgrade to ${strong} at high effort for architecture, complex logic or a stubborn bug, with an "upgrade_reason".`,
    high: `POWER HIGH: plan, design, implement core features and review on ${strong} at high effort with an "upgrade_reason". Use ${standard} for routine work.`,
  };
}

module.exports = { providerName, codexTiers, codexPower, missionEffort };
