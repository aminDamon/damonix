import React from 'react';
import { agentMeta } from '../lib/agents.js';

// Laplace-smoothed trust: no votes -> 50%, converges to the real up-ratio with more votes.
export function trustPercent(t) {
  const up = t?.up || 0;
  const down = t?.down || 0;
  return Math.round(((up + 1) / (up + down + 2)) * 100);
}

const trustColor = (pct) => (pct >= 70 ? '#10b981' : pct >= 40 ? '#f59e0b' : '#ef4444');

// Agent chip in the hand-off trail; shows the trust score once the agent has any feedback.
export default function AgentBadge({ agent, trust }) {
  const c = agentMeta(agent)?.color || '#a3a3a0';
  const votes = (trust?.up || 0) + (trust?.down || 0);
  const pct = trustPercent(trust);
  return (
    <span
      className="inline-flex items-center gap-1 text-[10px] px-1.5 py-px rounded-full border font-medium"
      style={{ color: c, borderColor: `${c}66`, background: `${c}14` }}
      title={votes ? `Trust ${pct}% — 👍 ${trust.up || 0} / 👎 ${trust.down || 0}` : 'No feedback yet'}
    >
      {agent}
      {votes > 0 && <span className="font-mono" style={{ color: trustColor(pct) }}>{pct}%</span>}
    </span>
  );
}
