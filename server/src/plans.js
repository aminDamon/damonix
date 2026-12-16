'use strict';
// Single source of truth for plans, credit packs and prices (pure data, no I/O).
// Money is integer cents; credits are whole credits, balances are kept in millicredits (mc) in credits.js.

// The ONE place that defines the cost <-> credit exchange rate: 10 credits per 1 USD of model cost.
const CREDITS_PER_USD = 10;
const MC_PER_CREDIT = 1000;

const PLANS = Object.freeze({
  free: Object.freeze({
    id: 'free',
    priceCents: 0,
    monthlyCredits: 0,
    features: Object.freeze([]),
  }),
  pro: Object.freeze({
    id: 'pro',
    priceCents: 500,
    monthlyCredits: 100,
    features: Object.freeze(['goal', 'gmail', 'blog']),
  }),
});

const PACKS = Object.freeze({
  pack100: Object.freeze({ id: 'pack100', priceCents: 500, credits: 100 }),
  pack1000: Object.freeze({ id: 'pack1000', priceCents: 1000, credits: 1000 }),
});

const DEFAULT_PLAN_ID = 'free';

function getPlan(id) {
  return Object.prototype.hasOwnProperty.call(PLANS, id) ? PLANS[id] : null;
}

function getPack(id) {
  return Object.prototype.hasOwnProperty.call(PACKS, id) ? PACKS[id] : null;
}

// Unknown/missing plan ids fall back to free (never grants pro features by accident).
function planHasFeature(planId, feature) {
  const plan = getPlan(planId) || PLANS[DEFAULT_PLAN_ID];
  return plan.features.includes(feature);
}

module.exports = { CREDITS_PER_USD, MC_PER_CREDIT, PLANS, PACKS, DEFAULT_PLAN_ID, getPlan, getPack, planHasFeature };
