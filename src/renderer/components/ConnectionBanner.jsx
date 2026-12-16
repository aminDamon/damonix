import React from 'react';
import { WifiOff, Loader2, RefreshCw } from 'lucide-react';

/**
 * Phone only: shows the live link to the desktop app. Hidden while online; while connecting or offline it sits on top
 * of the screen with a Retry button, so a dead connection is never a silent blank page.
 */
export default function ConnectionBanner({ status, onRetry }) {
  if (!status || status === 'online') return null;
  const offline = status === 'offline';
  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed inset-x-0 bottom-0 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] z-[60] flex items-center justify-center gap-2 px-3 py-2 text-[12px] leading-snug backdrop-blur ${offline ? 'bg-error/90 text-white' : 'bg-surface-2/95 text-text-dim'}`}
    >
      {offline ? <WifiOff size={14} className="shrink-0" /> : <Loader2 size={14} className="shrink-0 animate-spin" />}
      <span className="min-w-0 text-center">
        {offline ? "Cannot reach your computer: is the app open, on the same Wi-Fi? / ارتباط قطع است" : 'Connecting to your computer… / در حال اتصال…'}
      </span>
      {offline && onRetry && (
        <button type="button" onClick={onRetry} className="touch-dense pointer-events-auto inline-flex shrink-0 items-center gap-1 rounded-md border border-white/40 px-2 py-1 text-[11px] font-medium active:bg-white/20">
          <RefreshCw size={12} /> Retry
        </button>
      )}
    </div>
  );
}
