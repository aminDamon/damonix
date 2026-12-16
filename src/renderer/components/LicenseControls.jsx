import { useState, useEffect, useCallback } from 'react';
import { Lock, CreditCard, AlertTriangle } from 'lucide-react';

// Read-only license/credit status, polled from the main process. The renderer never decides plans or
// gates anything itself — it only displays what window.damon.license.status() reports. When the main
// process reports `enforced: false` (license system dormant, e.g. DAMON_LICENSE unset), every lock/banner
// stays hidden.
export function useLicense() {
  const api = typeof window !== 'undefined' ? window.damon?.license || null : null;
  const [status, setStatus] = useState(null);
  const load = useCallback(async () => {
    if (!api) { setStatus(null); return; }
    try { const r = await api.status(); setStatus(r); } catch { setStatus(null); }
  }, [api]);
  useEffect(() => { load(); const t = setInterval(load, 30000); return () => clearInterval(t); }, [load]);
  return status;
}

/** True when the given feature ('goal' | 'gmail' | 'blog') is locked by the license. Always false while dormant. */
export function isFeatureLocked(status, feature) {
  return !!(status && status.enforced && status.locked && status.locked[feature]);
}

/** Small lock glyph to overlay on a feature control once isFeatureLocked() is true for it. */
export function FeatureLockBadge({ title = 'Locked by your plan' }) {
  return <Lock size={11} title={title} className="text-warning" data-testid="feature-lock-badge" />;
}

/** Persistent credit-balance pill for the floor view, placed next to the Rules button. Placeholder "Upgrade" button only — no real upgrade flow yet. */
export default function LicenseBadge({ status, onUpgrade, className = '' }) {
  if (!status || !status.enforced) return null;
  const outOfCredits = status.ok === false && status.state !== 'offline_grace';
  return (
    <div
      data-testid="license-badge"
      title={status.reason || ''}
      className={`flex items-center gap-2 rounded-full border border-border bg-black/40 px-3 py-1.5 text-[11px] tracking-wider text-text-dim ${outOfCredits ? 'border-warning/60 text-warning' : ''} ${className}`}
    >
      <CreditCard size={13} className={outOfCredits ? 'text-warning' : 'text-accent'} />
      <span>{(status.credits ?? 0).toFixed(2)} credits</span>
      {status.resetAt && <span className="text-text-mute">· resets {new Date(status.resetAt).toLocaleDateString()}</span>}
      <button
        type="button"
        onClick={onUpgrade}
        title="Upgrade (coming soon)"
        className="rounded-full border border-accent/40 px-2 py-0.5 text-[10px] uppercase text-accent hover:bg-accent/10"
      >
        Upgrade
      </button>
    </div>
  );
}

/** Banner shown when credits have run out. Placeholder "Upgrade" button only — no real upgrade flow yet. */
export function OutOfCreditsBanner({ status, onUpgrade, onDismiss }) {
  if (!status || !status.enforced || status.ok !== false || status.state === 'offline_grace') return null;
  return (
    <div role="alert" data-testid="out-of-credits-banner" className="absolute left-1/2 top-10 z-40 w-[min(520px,90%)] -translate-x-1/2 rounded-lg border border-warning/30 bg-surface/95 p-3 shadow-xl backdrop-blur">
      <div className="flex items-start gap-2">
        <AlertTriangle size={16} className="mt-0.5 shrink-0 text-warning" />
        <div className="min-w-0 flex-1 text-xs text-text">
          <p className="font-medium">Out of credits</p>
          <p className="mt-1 text-text-dim">{status.reason || 'Your plan is out of credits. Upgrade to keep using locked features.'}</p>
        </div>
        <button type="button" onClick={onUpgrade} title="Upgrade (coming soon)" className="shrink-0 rounded-md border border-accent/40 px-2 py-1 text-[11px] uppercase text-accent hover:bg-accent/10">Upgrade</button>
        {onDismiss && <button type="button" onClick={onDismiss} title="Dismiss" className="shrink-0 rounded-md border border-line p-1 text-text-dim hover:text-text">×</button>}
      </div>
    </div>
  );
}
