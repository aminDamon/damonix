'use strict';
// Pure credit math (no DB, no clock reads: callers pass `now`). Unit: millicredit (mc), always an integer.
// Balance shape: { monthlyMc, purchasedMc, monthlyPeriod }  (monthlyPeriod = UTC month key 'YYYY-MM' or null)
const { CREDITS_PER_USD, MC_PER_CREDIT, DEFAULT_PLAN_ID, getPlan, getPack } = require('./plans');

function toInt(n) {
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

// USD model cost -> mc. Rounds UP (never undercharge); the 1e-6 snap absorbs float noise like 0.0001*10000.
function usdToMc(usd) {
  const n = Number(usd);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const mc = n * CREDITS_PER_USD * MC_PER_CREDIT;
  return Math.ceil(Math.round(mc * 1e6) / 1e6);
}

function creditsToMc(credits) {
  return toInt(Number(credits) * MC_PER_CREDIT);
}

function mcToCredits(mc) {
  return (Number(mc) || 0) / MC_PER_CREDIT;
}

function periodKey(now) {
  const d = new Date(now);
  if (Number.isNaN(d.getTime())) throw new Error('invalid now');
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function emptyBalance() {
  return { monthlyMc: 0, purchasedMc: 0, monthlyPeriod: null };
}

function totalMc(balance) {
  return toInt(balance.monthlyMc) + toInt(balance.purchasedMc);
}

// Lazy monthly reset: when the stored period differs from the current UTC month, monthly credits are set
// (not added) to the plan allowance. Purchased credits are never touched. Returns a new object.
function resetMonthlyIfDue(balance, planId, now) {
  const key = periodKey(now);
  if (balance.monthlyPeriod === key) return { ...balance };
  const plan = getPlan(planId) || getPlan(DEFAULT_PLAN_ID);
  return { ...balance, monthlyMc: creditsToMc(plan.monthlyCredits), monthlyPeriod: key };
}

// Deduct costMc: monthly credits first, then purchased. Never goes negative; any uncovered part is `shortfallMc`
// (caller decides whether to block/allow). Does NOT reset the month; call resetMonthlyIfDue first.
function deduct(balance, costMc) {
  const cost = toInt(costMc);
  const monthly = toInt(balance.monthlyMc);
  const purchased = toInt(balance.purchasedMc);
  const fromMonthly = Math.min(monthly, cost);
  const fromPurchased = Math.min(purchased, cost - fromMonthly);
  return {
    balance: { ...balance, monthlyMc: monthly - fromMonthly, purchasedMc: purchased - fromPurchased },
    chargedMonthlyMc: fromMonthly,
    chargedPurchasedMc: fromPurchased,
    shortfallMc: cost - fromMonthly - fromPurchased,
  };
}

function canAfford(balance, costMc) {
  return totalMc(balance) >= toInt(costMc);
}

// Add a purchased pack (goes to purchasedMc, which never expires or resets). Unknown pack -> throws.
function addPack(balance, packId) {
  const pack = getPack(packId);
  if (!pack) throw new Error(`unknown pack: ${packId}`);
  return { ...balance, purchasedMc: toInt(balance.purchasedMc) + creditsToMc(pack.credits) };
}

module.exports = { usdToMc, creditsToMc, mcToCredits, periodKey, emptyBalance, totalMc, resetMonthlyIfDue, deduct, canAfford, addPack };
