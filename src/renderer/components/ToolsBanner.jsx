import { useState } from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';

// Shown when external tools the app shells out to (claude/codex CLI, Python, Node/npx, Git) are missing on this
// machine: what is missing, what stops working because of it, and how to install it. `onRecheck` re-runs the check.
export default function ToolsBanner({ missing, onRecheck, onDismiss }) {
  const [checking, setChecking] = useState(false);
  if (!missing || !missing.length) return null;
  const recheck = async () => { setChecking(true); try { await onRecheck(); } finally { setChecking(false); } };
  return (
    <div role="alert" data-testid="tools-banner" className="absolute left-1/2 top-10 z-40 w-[min(640px,90%)] -translate-x-1/2 rounded-lg border border-warning/30 bg-surface/95 p-3 shadow-xl backdrop-blur">
      <div className="flex items-start gap-2">
        <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1 text-xs text-text">
          <p className="font-medium">Some tools this app needs were not found: {missing.map((m) => m.label).join(', ')}</p>
          <ul className="mt-1.5 space-y-1.5 text-text-dim">
            {missing.map((m) => (
              <li key={m.id} data-testid={`tool-missing-${m.id}`}>
                <span className="text-text">{m.label}</span>{m.affects ? <span className="text-warning/80"> — unavailable: {m.affects}</span> : null}
                <div>{m.hint}</div>
              </li>
            ))}
          </ul>
        </div>
        <button type="button" onClick={recheck} disabled={checking} title="Check again" className="shrink-0 rounded-md border border-line p-1 text-text-dim hover:text-accent disabled:opacity-40">
          <RefreshCw size={13} className={checking ? 'animate-spin' : ''} />
        </button>
        <button type="button" onClick={onDismiss} title="Dismiss" className="shrink-0 rounded-md border border-line p-1 text-text-dim hover:text-text"><X size={13} /></button>
      </div>
    </div>
  );
}
