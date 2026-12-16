'use strict';
// Release gate used by scripts/publish-update.sh (checklist item 10): the app renders videos automatically for its users
// with Remotion, which may fall under a different Remotion plan (e.g. Automators) than the one the team holds today.
// Publishing to users is refused until somebody has verified the required plan on the official Remotion site:
//   REMOTION_PLAN_CONFIRMED=<plan name>  bash scripts/publish-update.sh      (e.g. Automators, Creators, "not needed")
// DRY_RUN=1 only prints the warning (nothing is uploaded). Exit 0 = go on, exit 2 = blocked.
// Usage: node scripts/check-remotion-plan.js

/** @returns {{ ok: boolean, level: 'ok'|'warn'|'block', message: string }} */
function remotionPlanGate(env = process.env) {
  const plan = String(env.REMOTION_PLAN_CONFIRMED || '').trim();
  if (plan && !/^(0|false|no)$/i.test(plan)) {
    return { ok: true, level: 'ok', message: `Remotion plan confirmed by the releaser: "${plan.slice(0, 80)}".` };
  }
  const msg = [
    'Remotion licence gate: the required Remotion plan is NOT confirmed for this release.',
    'The app renders videos automatically for its users, which may need a different plan than the current one (Creators vs Automators).',
    'Check the official Remotion licence/pricing page, then re-run with REMOTION_PLAN_CONFIRMED=<plan> (see docs/decisions, Remotion licence ADR).',
  ].join('\n');
  if (String(env.DRY_RUN || '') === '1') return { ok: true, level: 'warn', message: `${msg}\n(DRY_RUN=1: continuing, nothing is uploaded.)` };
  return { ok: false, level: 'block', message: `${msg}\nPublishing is blocked.` };
}

module.exports = { remotionPlanGate };

if (require.main === module) {
  const r = remotionPlanGate();
  (r.ok && r.level === 'ok' ? console.log : console.error)(r.message);
  process.exit(r.ok ? 0 : 2);
}
