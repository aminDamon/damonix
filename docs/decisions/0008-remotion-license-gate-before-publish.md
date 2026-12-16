# 0008. Require a confirmed Remotion plan before publishing a release

- **Status:** accepted
- **Date:** 2026-11-24
- **Area:** flow/video-production

## Context
The `video` agent renders videos with Remotion (`backend/video-kit/`) on behalf of the app's own users: each install runs Remotion locally to produce marketing/video output. Remotion's license distinguishes individual/small-team use (e.g. a "Creators" tier) from software that renders on behalf of its users (an "Automators"-type tier), and the team had not verified which tier applies before any public release shipped the video agent. Confirming the right plan requires a one-time manual check against the official Remotion pricing page; it is not something the code can determine on its own.

## Decision
We do not publish a release until a human has verified the required Remotion plan and recorded it explicitly. `scripts/check-remotion-plan.js` is a release gate used by `scripts/publish-update.sh`: it blocks (exit 2) unless `REMOTION_PLAN_CONFIRMED=<plan>` is set in the environment, and only warns (not blocks) when `DRY_RUN=1`.

## Alternatives considered
- **Trust the current plan silently and ship anyway** - rejected: the license question was never actually checked, and getting it wrong is a legal/compliance risk, not just a technical one.
- **A one-time code comment/TODO instead of a release gate** - rejected: TODOs get shipped past; a release-blocking check is the only way to guarantee the question is answered before every publish.
- **Hardcode the plan name in config** - rejected: the correct plan can change as Remotion's pricing changes or as usage grows, so the check must be re-affirmed per release rather than assumed once.

## Consequences
- Good: a release cannot go out without someone consciously confirming (or re-confirming) the Remotion plan; the confirmation string is visible in the release log.
- Cost / risk: adds one manual step to every release; `DRY_RUN=1` intentionally allows bypassing the block for local testing, so it must not be used for real publishes.
- Follow-ups: none open against this ADR; see the gate's own test coverage in `test/remotion-plan-gate.test.js`.

## References
- `scripts/check-remotion-plan.js`, `scripts/publish-update.sh`
- `docs/logic/flows/ops/auto-update.md` ("Release scripts" section)
- `test/remotion-plan-gate.test.js`
