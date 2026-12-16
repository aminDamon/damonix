'use strict';
// Gate for starting a NEW task (sendPromptImpl: covers chat, Goal Mode iterations and the scheduler) plus the credit-based
// spending cap. Pure logic over the license client's canStartTask() answer; no Electron, no network.
//
//   checkLicenseGate(status, { budgetUsd })
//     -> { ok: true, budgetUsd }                      budgetUsd = min(requested cap, remaining credits in USD) (null cap = credits only)
//     -> { ok: false, code, error }                   code = 'LICENSE_EXPIRED' | 'NO_CREDITS'
//
// 1 USD = CREDITS_PER_USD credits (credit-meter.js), so the remaining credits are worth credits / CREDITS_PER_USD dollars.
// Capping the task at that amount stops it between hand-offs before it can overrun the balance (the cancel path is the same
// one the API-key spending cap uses).
const { CREDITS_PER_USD, MC_PER_CREDIT } = require('./credit-meter');

const mcToUsd = (mc) => Math.max(0, Number(mc) || 0) / (MC_PER_CREDIT * CREDITS_PER_USD);

function checkLicenseGate(status, { budgetUsd = null } = {}) {
  const s = status || {};
  if (!s.ok) {
    const why = s.clockRolledBack ? 'The system clock was set back; connect to the internet / fix the clock to continue.'
      : (s.reason || 'License is not active.');
    return { ok: false, code: 'LICENSE_EXPIRED', error: `License unavailable: ${why}` };
  }
  if (!(Number(s.creditsMc) > 0)) {
    return { ok: false, code: 'NO_CREDITS', error: 'No credits left. Top up your license to start new tasks.' };
  }
  const creditCapUsd = mcToUsd(s.creditsMc);
  const requested = Number(budgetUsd);
  const cap = requested > 0 ? Math.min(requested, creditCapUsd) : creditCapUsd;
  return { ok: true, budgetUsd: cap };
}

module.exports = { checkLicenseGate, mcToUsd };
