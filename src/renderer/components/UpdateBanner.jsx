import { useState } from 'react';
import { Download, X } from 'lucide-react';

// In-app update banner (replaces the old native dialog). Visible only while an update is downloading or ready.
// Errors / "up to date" never show here: automatic check failures are log-only, the manual result lives in Settings.
// Installing is always a user click: `onInstall` -> update:install -> quitAndInstall(true, true).
export default function UpdateBanner({ status, onInstall }) {
  const [dismissedFor, setDismissedFor] = useState(null);
  if (!status || (status.state !== 'downloading' && status.state !== 'downloaded')) return null;
  const key = `${status.state}:${status.version || ''}`;
  if (dismissedFor === key) return null;
  const ready = status.state === 'downloaded';
  const pct = Math.max(0, Math.min(100, Number(status.percent) || 0));
  return (
    <div role="status" data-testid="update-banner" className="absolute right-4 top-10 z-40 w-[min(360px,90%)] rounded-lg border border-accent/30 bg-surface/95 p-3 shadow-xl backdrop-blur">
      <div className="flex items-start gap-2">
        <Download size={16} className="mt-0.5 shrink-0 text-accent" />
        <div className="min-w-0 flex-1 text-xs text-text">
          {ready ? (
            <>
              <p className="font-medium">Damonix {status.version || ''} is ready to install</p>
              <p className="mt-0.5 text-text-dim">It installs automatically when you quit, or restart now.</p>
              <button type="button" data-testid="update-install" onClick={onInstall} className="mt-2 rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-bg hover:opacity-90">
                Restart &amp; install
              </button>
            </>
          ) : (
            <>
              <p className="font-medium">Downloading update{status.version ? ` ${status.version}` : ''}… {pct}%</p>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
                <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
              </div>
            </>
          )}
        </div>
        <button type="button" onClick={() => setDismissedFor(key)} title={ready ? 'Later' : 'Hide'} className="shrink-0 rounded-md border border-line p-1 text-text-dim hover:text-text"><X size={13} /></button>
      </div>
    </div>
  );
}
