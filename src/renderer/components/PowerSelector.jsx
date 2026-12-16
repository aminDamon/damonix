import React from 'react';
import { Gauge } from 'lucide-react';

// Power level of a chat (see src/main/power-level.js). Not the provider's per-agent "effort".
const LEVELS = [
  { id: 'low', label: 'Low', short: 'L', hint: 'Low: simplest models, low effort, review only for risky changes' },
  { id: 'medium', label: 'Medium', short: 'M', hint: 'Medium: balanced, any model as the task needs, normal review' },
  { id: 'high', label: 'High', short: 'H', hint: 'High: strongest models, high effort, strict review' },
];

/** compact: the one-letter version for a chat row in the project list. */
export default function PowerSelector({ value, onChange, compact = false, disabled = false }) {
  const current = LEVELS.some((l) => l.id === value) ? value : 'medium';
  return (
    <div className={`flex items-center ${compact ? 'gap-1' : 'gap-2'}`} onClick={(e) => e.stopPropagation()} data-testid="power-selector">
      {!compact && (
        <span className="flex items-center gap-1.5 text-[11px] text-text-dim shrink-0" title="How strong a team aminDamon runs in this chat. Applies from your next message.">
          <Gauge size={13} className="text-accent" /> Power
        </span>
      )}
      <div role="radiogroup" aria-label="Power level of this chat" className={`flex items-center rounded-md bg-black/20 border border-white/[0.06] p-0.5 ${compact ? '' : 'flex-1'}`}>
        {LEVELS.map((l) => (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={current === l.id}
            aria-label={l.label}
            disabled={disabled}
            onClick={() => current !== l.id && onChange(l.id)}
            title={`${l.hint}. Applies from your next message.`}
            className={`rounded text-center transition-colors disabled:opacity-40 ${compact ? 'w-4 h-4 text-[9px] leading-4' : 'flex-1 py-0.5 text-[11px]'} ${current === l.id ? 'bg-accent/20 text-accent font-semibold' : 'text-text-dim hover:text-text hover:bg-white/[0.07]'}`}
          >
            {compact ? l.short : l.label}
          </button>
        ))}
      </div>
    </div>
  );
}
