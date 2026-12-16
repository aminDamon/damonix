// Allowlisted folder for REAL Damonix renderer components (check:quality: src/embedded/).
// Scenes import app components only through here; the quality check skips the kit component/easing rules for these
// files and the app files they import, and instead enforces "embedded-motion" (no framer-motion, CSS transitions,
// timers, Date.now/Math.random...): all motion comes from the scene wrapper via useCurrentFrame() + interpolate + EASE.*.
export {default as AgentAvatar} from '../../../../../src/renderer/components/AgentAvatar.jsx';
export {default as AgentBadge} from '../../../../../src/renderer/components/AgentBadge.jsx';
export {AGENTS} from '../../../../../src/renderer/lib/agents.js';
