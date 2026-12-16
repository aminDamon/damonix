// Number/time formatting of the Autopilot panel (AutopilotFloor.jsx, AutopilotAdvisor.jsx).
export function fmtTok(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v < 1000) return String(v);
  if (v < 1e6) return `${(v / 1e3).toFixed(v < 1e4 ? 1 : 0).replace(/\.0$/, '')}K`;
  return `${(v / 1e6).toFixed(v < 1e7 ? 2 : 1).replace(/\.?0+$/, '')}M`;
}
/** "2m", "500k", "1.5M", "1,500,000" -> number (NaN when unreadable). */
export function parseTok(s) {
  const m = /^\s*([\d.,]+)\s*([kKmM]?)\s*$/.exec(String(s || ''));
  if (!m) return NaN;
  const n = Number(m[1].replace(/,/g, ''));
  return Math.round(n * (/m/i.test(m[2]) ? 1e6 : /k/i.test(m[2]) ? 1e3 : 1));
}
/** "3 hours", "1 day 6 hours", "2 weeks". */
export function fmtHours(hours) {
  const h = Math.max(0, Math.round(Number(hours) || 0));
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'}`;
  if (h % 168 === 0) return `${h / 168} week${h === 168 ? '' : 's'}`;
  const d = Math.floor(h / 24);
  const r = h % 24;
  return `${d} day${d === 1 ? '' : 's'}${r ? ` ${r}h` : ''}`;
}
/** "2h 15m", "3d 4h", "40m", "12s". */
export function fmtSpan(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  if (sec < 60) return `${sec}s`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h${m % 60 ? ` ${m % 60}m` : ''}`;
  return `${Math.floor(h / 24)}d${h % 24 ? ` ${h % 24}h` : ''}`;
}
/** "3.6%", "0.4%", "12%" (one decimal under 10). */
export function fmtPct(x) {
  const v = Number(x);
  if (!Number.isFinite(v)) return '—';
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, '') : Math.round(v)}%`;
}
