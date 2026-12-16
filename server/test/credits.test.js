'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const plans = require('../src/plans');
const c = require('../src/credits');

test('plans: free/pro/packs match the price list', () => {
  assert.equal(plans.PLANS.pro.priceCents, 500);
  assert.equal(plans.PLANS.pro.monthlyCredits, 100);
  assert.deepEqual([...plans.PLANS.pro.features], ['goal', 'gmail', 'blog']);
  assert.equal(plans.PLANS.free.priceCents, 0);
  assert.equal(plans.getPack('pack100').priceCents, 500);
  assert.equal(plans.getPack('pack100').credits, 100);
  assert.equal(plans.getPack('pack1000').priceCents, 1000);
  assert.equal(plans.getPack('pack1000').credits, 1000);
  assert.equal(plans.CREDITS_PER_USD, 10);
  assert.equal(plans.getPlan('nope'), null);
  assert.equal(plans.getPlan('__proto__'), null);
});

test('planHasFeature: unknown plan falls back to free', () => {
  assert.equal(plans.planHasFeature('pro', 'goal'), true);
  assert.equal(plans.planHasFeature('free', 'goal'), false);
  assert.equal(plans.planHasFeature('bogus', 'gmail'), false);
});

test('usdToMc: 10 credits per USD, rounds up, bad input is 0', () => {
  assert.equal(c.usdToMc(1), 10000);
  assert.equal(c.usdToMc(0.0001), 1);
  assert.equal(c.usdToMc(0.00001), 1);
  assert.equal(c.usdToMc(0.5), 5000);
  assert.equal(c.usdToMc(0), 0);
  assert.equal(c.usdToMc(-3), 0);
  assert.equal(c.usdToMc(NaN), 0);
  assert.equal(c.usdToMc('abc'), 0);
});

test('deduct: monthly first, then purchased, never negative', () => {
  const b = { monthlyMc: 3000, purchasedMc: 5000, monthlyPeriod: '2026-11' };
  const r1 = c.deduct(b, 2000);
  assert.deepEqual(r1.balance, { monthlyMc: 1000, purchasedMc: 5000, monthlyPeriod: '2026-11' });
  assert.equal(r1.shortfallMc, 0);
  const r2 = c.deduct(b, 4000);
  assert.equal(r2.balance.monthlyMc, 0);
  assert.equal(r2.balance.purchasedMc, 4000);
  assert.equal(r2.chargedMonthlyMc, 3000);
  assert.equal(r2.chargedPurchasedMc, 1000);
  const r3 = c.deduct(b, 9000);
  assert.equal(r3.balance.monthlyMc, 0);
  assert.equal(r3.balance.purchasedMc, 0);
  assert.equal(r3.shortfallMc, 1000);
  assert.equal(b.monthlyMc, 3000); // input not mutated
  assert.equal(c.canAfford(b, 8000), true);
  assert.equal(c.canAfford(b, 8001), false);
});

test('resetMonthlyIfDue: lazy, sets (not adds), keeps purchased', () => {
  const b = { monthlyMc: 10, purchasedMc: 777, monthlyPeriod: '2026-10' };
  const r = c.resetMonthlyIfDue(b, 'pro', Date.UTC(2026, 10, 3));
  assert.deepEqual(r, { monthlyMc: 100000, purchasedMc: 777, monthlyPeriod: '2026-11' });
  const same = c.resetMonthlyIfDue({ ...r, monthlyMc: 5 }, 'pro', Date.UTC(2026, 10, 30));
  assert.equal(same.monthlyMc, 5);
  const fresh = c.resetMonthlyIfDue(c.emptyBalance(), 'pro', Date.UTC(2026, 0, 1));
  assert.equal(fresh.monthlyMc, 100000);
  assert.equal(c.resetMonthlyIfDue(c.emptyBalance(), 'free', Date.UTC(2026, 0, 1)).monthlyMc, 0);
  assert.equal(c.periodKey(Date.UTC(2026, 11, 31, 23, 59)), '2026-12');
  assert.throws(() => c.periodKey('x'));
});

test('addPack adds to purchased only', () => {
  const b = c.addPack({ monthlyMc: 5, purchasedMc: 0, monthlyPeriod: null }, 'pack100');
  assert.equal(b.purchasedMc, 100000);
  assert.equal(b.monthlyMc, 5);
  assert.throws(() => c.addPack(b, 'nope'));
});
