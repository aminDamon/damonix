import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { motion, useReducedMotion } from 'framer-motion';
import {
  Rocket, FileText, Upload, Gauge, CalendarClock, Pause, Play, Square, Flag, Download, ChevronDown, ChevronRight,
  Loader2, CheckCircle2, XCircle, Clock, Compass, Hand, Users, ScrollText, Target, MessageSquare, Pencil, X, History, AlertTriangle,
  Search, Zap, Lightbulb, RefreshCw, Sparkles, MessagesSquare, ShieldCheck, RotateCcw, MoreHorizontal, LayoutDashboard,
  Eye, Check, Info,
} from 'lucide-react';
import { fmtTok, parseTok, fmtHours, fmtSpan, fmtPct } from '../lib/autopilotFormat.js';
import AdvisorChat from './AutopilotAdvisor.jsx';

export { fmtTok, parseTok, fmtHours, fmtSpan };

/* ──────────────────────────────────────────────────────────────────────────
   AutopilotFloor — the office of a project in Autopilot mode (main:
   autopilot-store.js / autopilot-main.js). Without a mission it shows the
   mission form (Markdown brief + token budget for the whole mission +
   duration + power) next to the advisor. Then aminDamon first checks whether
   the time and tokens fit (the user decides when they do not). With a mission
   it is mission control.

   The layout follows the width of the panel (ResizeObserver, not the window,
   because the app has side panels):
   - phone  (< 720px):  sticky header (title, status, main action, "⋯" sheet)
                        + side-scrolling section tabs (Overview, Reports, …)
   - tablet (< 1100px): one column; the side cards sit in a grid under "Live now"
   - desk:              main column + side column
   Edit and the action menu open as a bottom sheet on a phone and as a dialog
   on a desktop. The setup form has numbered steps and a sticky start bar; when
   the panel is narrow the advisor sits behind a "Mission form | Advisor" switch.
   ────────────────────────────────────────────────────────────────────────── */

const CSS = `
.ap {
  --ap-r-sm: 8px;
  --ap-r-md: 12px;
  --ap-r-lg: 16px;
  --ap-s1: 4px;
  --ap-s2: 8px;
  --ap-s3: 12px;
  --ap-s4: 16px;
  --ap-s6: 24px;
  --ap-s8: 32px;
  --ap-meta: 11.5px;
  --ap-body: 13px;
  --ap-section: 14.5px;
  --ap-motion: 160ms ease-out;
  --ap-muted: color-mix(in srgb, var(--text) 62%, var(--surface));
  --ap-secondary: color-mix(in srgb, var(--text) 80%, var(--surface));
  --ap-tint: color-mix(in srgb, var(--accent) 9%, var(--surface));
  --ap-well: color-mix(in srgb, var(--text) 4.5%, var(--surface));
  --ap-accent-ink: color-mix(in srgb, var(--accent) 45%, var(--text));
  --ap-amber: #f59e0b;
  --ap-violet: #a78bfa;
  --ap-warn: color-mix(in srgb, var(--ap-amber) 50%, var(--text));
  --ap-good: color-mix(in srgb, var(--success) 50%, var(--text));
  --ap-error: color-mix(in srgb, var(--error) 57%, var(--text));
  --ap-info: color-mix(in srgb, var(--info) 52%, var(--text));
  --ap-pad: clamp(12px, 2.4cqi, 32px);
  --ap-cp: var(--ap-s6);
  container: mission / inline-size;
  min-width: 0;
  overflow: auto;
  overscroll-behavior: contain;
  background: var(--bg);
  color: var(--text);
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
  -webkit-tap-highlight-color: transparent;
}
.ap .text-text-mute { color: var(--ap-muted) }
.ap .text-text-dim { color: var(--ap-secondary) }
.ap .text-error { color: var(--ap-error) }

/* ── page frame ── */
.ap-wrap { max-width: 1440px; margin-inline: auto; padding: 0 var(--ap-pad) var(--ap-s8); display: flex; flex-direction: column; gap: var(--ap-s4) }
.ap-wrap.setup { max-width: 1320px; padding-top: var(--ap-s4) }
.ap-cols { display: grid; grid-template-columns: minmax(0,1fr) clamp(300px, 28%, 380px); gap: var(--ap-s4); align-items: start }
.ap-col { min-width: 0; display: flex; flex-direction: column; gap: var(--ap-s4) }
.ap-tgrid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(300px,100%), 1fr)); gap: var(--ap-s4); align-items: start }

/* ── cards ── */
.ap-card, .ap-live, .ap-final {
  min-width: 0; padding: var(--ap-cp);
  border: 1px solid var(--line); border-radius: var(--ap-r-lg); background: var(--surface);
}
.ap-col.side > .ap-card, .ap-tgrid > .ap-card { --ap-cp: var(--ap-s4) }
.ap-h {
  display: flex; align-items: center; gap: var(--ap-s2); margin-bottom: var(--ap-s3);
  color: var(--text); font-size: var(--ap-section); line-height: 1.35; font-weight: 650;
}
.ap-h > svg { flex: none; width: 15px; height: 15px; color: var(--ap-muted) }
.ap-h .ap-h-aside { margin-inline-start: auto; font-size: var(--ap-meta); font-weight: 500; color: var(--ap-muted) }
.ap-link { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 550; color: var(--ap-accent-ink); border-radius: 6px; padding: 2px 4px }
.ap .ap-h .ap-link { color: var(--ap-accent-ink) }
.ap-empty { padding: var(--ap-s6) var(--ap-s3); text-align: center; color: var(--ap-muted); font-size: 12.5px; line-height: 1.6 }
.ap-empty svg { margin: 0 auto var(--ap-s2); opacity: .7 }

/* ── sticky header (mission control) ── */
.ap-top {
  position: sticky; top: 0; z-index: 15;
  margin-inline: calc(-1 * var(--ap-pad)); padding: var(--ap-s3) var(--ap-pad);
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  -webkit-backdrop-filter: blur(16px) saturate(1.4); backdrop-filter: blur(16px) saturate(1.4);
  border-bottom: 1px solid var(--line);
}
.ap-top-row { display: flex; align-items: center; gap: var(--ap-s3); min-width: 0 }
.ap-icon {
  width: 44px; height: 44px; display: grid; place-items: center; flex: none;
  border-radius: var(--ap-r-md); border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--line));
  color: var(--ap-accent-ink); background: linear-gradient(145deg, var(--ap-tint), var(--surface));
}
.ap-top-title { min-width: 0; flex: 1 }
.ap-top-title h1 { font-size: clamp(16px, 1.8cqi, 21px); font-weight: 650; line-height: 1.3; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.ap-top-meta { display: flex; align-items: center; gap: 6px; margin-top: 2px; font-size: 12px; color: var(--ap-muted); white-space: nowrap; overflow: hidden }
.ap-top-meta > span:last-child { overflow: hidden; text-overflow: ellipsis }
.ap-top-actions { display: flex; align-items: center; gap: 6px; flex: none }
.ap-chips { display: flex; flex-wrap: wrap; gap: 6px }
.ap-top .ap-chips { margin-top: var(--ap-s2); padding-inline-start: 56px }
.ap-chip {
  --chip-tone: var(--ap-secondary);
  display: inline-flex; align-items: center; gap: 6px; min-height: 22px; padding: 2px 9px; flex: none;
  border-radius: 999px; font-size: 11px; font-weight: 600; line-height: 1.4; white-space: nowrap;
  color: var(--chip-tone); background: color-mix(in srgb, var(--chip-tone) 11%, var(--surface));
}
.ap-chip i, .ap-pulse { width: 6px; height: 6px; border-radius: 50%; flex: none; background: currentColor }
.ap-chip:is([data-s=running],[data-s=completed],[data-s=ok]) { --chip-tone: var(--ap-good) }
.ap-chip:is([data-s=assessing],[data-s=kickoff],[data-s=finishing]) { --chip-tone: var(--ap-info) }
.ap-chip:is([data-s=review],[data-s=ahead]) { --chip-tone: var(--ap-warn) }
.ap-chip:is([data-s=error],[data-s=interrupted]) { --chip-tone: var(--ap-error) }
.ap-chip:is([data-s=paused],[data-s=stopped]) { --chip-tone: var(--ap-muted) }
.ap-chip:is([data-s=running],[data-s=assessing],[data-s=kickoff],[data-s=finishing]) i { animation: ap-working 1.8s ease-in-out infinite }

/* section tabs: phone header + records card */
.ap-tabs { display: flex; gap: 2px; overflow-x: auto; scrollbar-width: none; scroll-snap-type: x proximity; border-bottom: 1px solid var(--line) }
.ap-tabs::-webkit-scrollbar { display: none }
.ap-top .ap-tabs { margin: var(--ap-s2) calc(-1 * var(--ap-pad)) calc(-1 * var(--ap-s3)); padding-inline: calc(var(--ap-pad) - 4px); border-bottom: 0 }
.ap-records .ap-tabs { margin: calc(-1 * var(--ap-s2)) 0 var(--ap-s4) }
.ap-tab {
  flex: none; display: inline-flex; align-items: center; gap: 6px; scroll-snap-align: start;
  min-height: 40px; padding: 0 12px; margin-bottom: -1px; border-bottom: 2px solid transparent;
  font-size: 13px; font-weight: 550; color: var(--ap-muted); white-space: nowrap;
}
.ap-tab[aria-selected=true] { color: var(--text); border-bottom-color: var(--ap-accent-ink) }
.ap-tab em { font-style: normal; font-size: 10.5px; min-width: 18px; text-align: center; color: var(--ap-secondary); background: var(--line); border-radius: 999px; padding: 0 5px }
.ap-tab em[data-hot] { color: #111; background: var(--ap-amber); font-weight: 700 }
.ap .ap-tab:enabled:hover { background: transparent; color: var(--text) }

/* ── attention (decision / needs you / notes) ── */
.ap-attn {
  display: flex; gap: var(--ap-s3); align-items: flex-start; min-width: 0;
  padding: var(--ap-s4); border-radius: var(--ap-r-lg);
  border: 1px solid color-mix(in srgb, var(--ap-amber) 34%, var(--line));
  background: color-mix(in srgb, var(--ap-amber) 7%, var(--surface));
}
.ap-attn > svg { flex: none; margin-top: 2px; color: var(--ap-warn) }
.ap-attn-b { min-width: 0; flex: 1 }
.ap-attn-t { font-size: 14px; font-weight: 650; color: var(--text) }
.ap-attn ul { margin-top: 6px; display: grid; gap: 4px; font-size: 12.5px; color: var(--ap-secondary); line-height: 1.5 }
.ap-attn li { display: flex; gap: 8px }
.ap-attn li::before { content: '•'; color: var(--ap-warn) }
.ap-attn[data-kind=error] { border-color: color-mix(in srgb, var(--error) 40%, var(--line)); background: color-mix(in srgb, var(--error) 7%, var(--surface)) }
.ap-attn[data-kind=error] > svg, .ap-attn[data-kind=error] .ap-attn-b { color: var(--ap-error) }
.ap-attn[data-kind=note] { border-color: var(--line); background: var(--surface) }
.ap-attn[data-kind=note] > svg { color: var(--ap-muted) }
.ap-attn[data-kind=note] .ap-attn-b { color: var(--ap-secondary) }

/* ── KPIs ── */
.ap-kpis { display: grid; grid-template-columns: repeat(4, minmax(0,1fr)); gap: var(--ap-s3) }
.ap-kpi { min-width: 0; padding: var(--ap-s4); border: 1px solid var(--line); border-radius: var(--ap-r-lg); background: var(--surface); display: flex; flex-direction: column; gap: 6px }
.ap-kpi-l { display: flex; align-items: center; gap: 6px; text-transform: uppercase; font-weight: 650; letter-spacing: .07em; font-size: 10.5px; line-height: 1.4; color: var(--ap-muted) }
.ap-kpi-l svg { width: 12px; height: 12px }
.ap-kpi b { font-size: clamp(18px, 1.9cqi, 25px); line-height: 1.2; letter-spacing: -.02em; font-weight: 650; white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
.ap-kpi b small { font-size: .6em; font-weight: 550; color: var(--ap-muted); letter-spacing: 0 }
.ap-kpi-s { font-size: 11.5px; line-height: 1.45; color: var(--ap-muted) }
.ap-meter { position: relative; height: 6px; margin-block: 2px; background: color-mix(in srgb, var(--text) 13%, var(--surface)); border-radius: 99px }
.ap-meter i { display: block; height: 100%; background: var(--accent); border-radius: inherit; transition: width var(--ap-motion) }
.ap-meter[data-warn] i { background: var(--ap-amber) }
.ap-meter[data-full] i { background: var(--error) }
.ap-meter u { position: absolute; top: -3px; bottom: -3px; width: 2px; background: var(--ap-secondary); box-shadow: 0 0 0 1px var(--surface); border-radius: 2px }
.ap-meter u.rel { background: var(--ap-violet) }
.ap-legend { display: flex; flex-wrap: wrap; gap: 4px 10px; font-size: 10.5px; color: var(--ap-muted) }
.ap-legend span { display: inline-flex; align-items: center; gap: 4px }
.ap-legend span::before { content: ''; width: 2px; height: 10px; border-radius: 1px; background: var(--ap-secondary) }
.ap-legend span.rel::before { background: var(--ap-violet) }

/* ── account limits ── */
.ap-acct { display: grid; gap: var(--ap-s3) }
.ap-acct-row { display: grid; gap: var(--ap-s1) }
.ap-acct-row > div:first-child { display: flex; align-items: baseline; justify-content: space-between; gap: var(--ap-s2); color: var(--ap-secondary) }
.ap-acct-row > div:first-child > span { text-transform: uppercase; font-weight: 600; letter-spacing: .07em; font-size: 10.5px }
.ap-acct-row b { font-size: 16px; font-weight: 600 }

/* ── live ── */
.ap-live { border-color: color-mix(in srgb, var(--info) 30%, var(--line)); background: linear-gradient(160deg, color-mix(in srgb, var(--info) 6%, var(--surface)), var(--surface) 55%) }
.ap-pulse { color: var(--success); box-shadow: 0 0 0 3px color-mix(in srgb, var(--success) 22%, transparent); animation: ap-working 1.8s ease-in-out infinite }
@keyframes ap-working { 50% { opacity: .45 } }
.ap-feed, .ap-log { overflow: auto; scrollbar-gutter: stable; overscroll-behavior: contain }
.ap-feed { height: 9.5rem; margin-top: var(--ap-s3); padding: var(--ap-s2) var(--ap-s3); background: var(--ap-well); border-radius: var(--ap-r-md); overflow-anchor: none }
.ap-feed > div, .ap-log-row { display: grid; grid-template-columns: max-content minmax(0,1fr); gap: var(--ap-s3); padding-block: 5px; font-size: 12.5px; line-height: 1.5; color: var(--ap-muted) }
.ap-feed > div:nth-child(-n+3) { color: var(--ap-secondary) }
.ap-feed > div:first-child { color: var(--text) }
.ap-feed time, .ap-log-row time { color: var(--ap-muted); font: 11px/1.7 ui-monospace, Consolas, monospace }
.ap-log { max-height: 560px }
.ap-log-row { grid-template-columns: 16ch minmax(0,1fr); padding-block: var(--ap-s2) }
.ap-log-row + .ap-log-row { border-top: 1px solid var(--line) }

/* ── timeline ── */
.ap-next { padding: var(--ap-s3); border-radius: var(--ap-r-md); background: var(--ap-tint); border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--line)) }
.ap-next-when { display: flex; align-items: center; gap: 6px; font-size: 11.5px; font-weight: 600; color: var(--ap-accent-ink) }
.ap-tl { margin-block: var(--ap-s3); margin-inline-start: 4px; border-inline-start: 1px solid var(--border) }
.ap-tl-item { position: relative; margin-inline-start: 12px; padding: var(--ap-s2) var(--ap-s3); border-radius: var(--ap-r-sm) }
.ap-tl-item + .ap-tl-item { margin-block-start: 2px }
.ap-tl-item::before { content: ''; position: absolute; inset-inline-start: -17px; top: 14px; width: 9px; height: 9px; background: var(--surface); border: 1.5px solid var(--ap-muted); border-radius: 50% }
.ap-tl-item[data-next] { background: var(--ap-tint) }
.ap-tl-item[data-next]::before { background: var(--ap-accent-ink); border-color: var(--ap-accent-ink); box-shadow: 0 0 0 3px var(--ap-tint) }
.ap-tl-t { font-size: 13px; font-weight: 600; color: var(--text); margin-block: 2px }
.ap-badge { display: inline-block; margin-inline-start: 6px; padding: 0 6px; border-radius: 4px; background: var(--line); color: var(--ap-secondary); font-size: 10.5px; font-weight: 550 }

/* ── runs / milestones / rows ── */
.ap-run + .ap-run { border-top: 1px solid var(--line) }
.ap-run-h { display: flex; align-items: center; gap: var(--ap-s3); width: 100%; min-height: 52px; padding: 8px 6px; text-align: start; border-radius: var(--ap-r-sm) }
.ap-run-b { padding: 0 var(--ap-s2) var(--ap-s4) 48px }
.ap-tile { width: 30px; height: 30px; flex: none; display: grid; place-items: center; border-radius: 8px; background: var(--ap-tint); color: var(--ap-accent-ink) }
.ap-ms, .ap-row { display: flex; align-items: flex-start; gap: var(--ap-s2); font-size: var(--ap-body); line-height: 1.55; color: var(--ap-secondary) }
.ap-ms { padding-block: 10px; gap: var(--ap-s3) }
.ap-ms + .ap-ms { border-top: 1px solid var(--line) }
.ap-ms-doing { --ap-ms-tone: var(--ap-info) }
.ap-ms-blocked { --ap-ms-tone: var(--ap-warn) }
.ap-ms-done { --ap-ms-tone: var(--ap-good) }
.ap-ms-todo { --ap-ms-tone: var(--ap-muted) }
.ap-row + .ap-row { margin-top: 10px }
.ap-sub { margin-top: var(--ap-s6) }

/* ── assessment / final ── */
.ap-assess { padding: var(--ap-cp); border-radius: var(--ap-r-lg); border: 1px solid color-mix(in srgb, var(--ap-amber) 36%, var(--line)); background: linear-gradient(160deg, color-mix(in srgb, var(--ap-amber) 8%, var(--surface)), var(--surface) 60%) }
.ap-assess[data-ok] { border-color: color-mix(in srgb, var(--info) 30%, var(--line)); background: linear-gradient(160deg, color-mix(in srgb, var(--info) 6%, var(--surface)), var(--surface) 60%) }
.ap-verdicts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(190px,100%), 1fr)); gap: var(--ap-s2); margin-bottom: var(--ap-s4) }
.ap-verdict { padding: var(--ap-s3); border-radius: var(--ap-r-md); background: var(--ap-well); display: grid; gap: 4px }
.ap-verdict > span { font-size: 10.5px; text-transform: uppercase; letter-spacing: .07em; font-weight: 650; color: var(--ap-muted) }
.ap-verdict b { font-size: 17px; font-weight: 650 }
.ap-verdict small { font-size: 12px; color: var(--ap-secondary) }
.ap-final { border-color: color-mix(in srgb, var(--success) 30%, var(--line)); background: linear-gradient(160deg, color-mix(in srgb, var(--success) 7%, var(--surface)), var(--surface) 55%) }

/* ── markdown ── */
.ap-md { min-width: 0; max-width: 78ch; font-size: var(--ap-body); line-height: 1.75; color: var(--ap-secondary); user-select: text }
.ap-md > * + * { margin-block-start: .7em }
.ap-md :is(h1,h2,h3,h4,h5,h6) { margin-block: 1em .3em; font-weight: 650; color: var(--text); line-height: 1.4 }
.ap-md h1 { font-size: 1.4em }
.ap-md h2 { font-size: 1.22em }
.ap-md h3 { font-size: 1.08em }
.ap-md > :first-child { margin-block-start: 0 }
.ap-md strong { color: var(--text) }
.ap-md ul, .ap-md ol { padding-inline-start: 1.6em }
.ap-md ul { list-style: disc }
.ap-md ol { list-style: decimal }
.ap-md li + li { margin-block-start: .25em }
.ap-md blockquote { border-inline-start: 2px solid var(--ap-accent-ink); padding-inline-start: var(--ap-s3) }
.ap-md code, .ap-md pre { direction: ltr; unicode-bidi: isolate; font: .94em/1.6 ui-monospace, Consolas, monospace; background: var(--ap-well) }
.ap-md code { padding: 1px 5px; border-radius: 4px }
.ap-md pre { max-width: 100%; padding: var(--ap-s3); border-radius: var(--ap-r-sm); border: 1px solid var(--line); overflow-x: auto; text-align: left }
.ap-md pre code { background: none; padding: 0; font-size: inherit }
.ap-md table { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; font-size: 12px }
.ap-md :is(th,td) { text-align: start; border: 1px solid var(--border); padding: 4px 8px }
.ap-md th { color: var(--text); background: var(--ap-well) }
.ap-md a { color: var(--ap-accent-ink); text-decoration: underline; text-underline-offset: 3px }
.ap-scroll { max-height: 600px; overflow: auto; overscroll-behavior: contain }

/* ── controls ── */
.ap-btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 6px; flex: none;
  min-height: 34px; padding: 0 12px; border: 1px solid var(--border); border-radius: 10px;
  font-size: 12.5px; font-weight: 550; color: var(--ap-secondary); background: var(--surface); white-space: nowrap;
}
.ap-btn.lg { min-height: 44px; padding: 0 18px; font-size: 14px; border-radius: 12px }
.ap-btn.icon { padding: 0; width: 34px }
.ap-btn.icon.lg { width: 44px }
.ap-btn.ghost { border-color: transparent; background: transparent }
.ap .ap-btn.primary { color: var(--bg); background: color-mix(in srgb, var(--accent) 24%, var(--text)); border-color: transparent; font-weight: 650 }
.ap .ap-btn.primary:enabled:hover { background: color-mix(in srgb, var(--accent) 12%, var(--text)); color: var(--bg) }
.ap .ap-btn.danger { color: var(--ap-error) }
.ap .ap-btn.danger:enabled:hover { color: var(--ap-error); border-color: var(--ap-error); background: color-mix(in srgb, var(--error) 8%, var(--surface)) }
.ap .ap-btn.solid-danger, .ap .ap-btn.solid-danger:enabled:hover { color: #fff; background: color-mix(in srgb, var(--error) 80%, #000); border-color: transparent }
.ap-input { min-width: 0; max-width: 100%; width: 100%; min-height: 38px; padding: 6px 12px; border: 1px solid var(--border); border-radius: 10px; background: var(--ap-well); color: var(--text); font-size: var(--ap-body) }
.ap-input::placeholder { color: var(--ap-muted) }
.ap-input option { background: var(--surface); color: var(--text) }
.ap-input.ap-invalid { border-color: var(--ap-error) }
.ap-label { display: grid; gap: 6px; font-size: 12px; font-weight: 550; color: var(--ap-secondary) }
.ap :is(button,summary,[role=button]) { min-height: 32px; min-width: 32px }
.ap :is(button,summary,[role=button],a,.ap-input) { transition: background-color var(--ap-motion), color var(--ap-motion), border-color var(--ap-motion), box-shadow var(--ap-motion) }
.ap :is(button,summary,[role=button],input,textarea,select,a):focus-visible { outline: 2px solid var(--border-focus); outline-offset: 2px }
.ap button:enabled:hover, .ap summary:hover { background-color: var(--ap-well); color: var(--text) }
.ap :is(.ap-btn,.ap-choice,.ap-power button):enabled:hover { border-color: var(--ap-muted) }
.ap :is(button,input,textarea,select):disabled { cursor: default; color: var(--ap-muted); background-color: var(--ap-well); opacity: .75 }
.ap .ap-btn.primary:disabled { background: var(--ap-well); color: var(--ap-muted); border-color: var(--border) }
.ap :is(.ap-h,.ap-row,.adv-att) button:has(> svg:only-child) { display: inline-grid; place-items: center; border-radius: var(--ap-r-sm) }
.ap-seg { display: flex; padding: 3px; gap: 3px; border-radius: 12px; background: var(--ap-well); border: 1px solid var(--line) }
.ap-seg button { flex: 1; display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 36px; padding: 0 12px; border-radius: 9px; font-size: 13px; font-weight: 550; color: var(--ap-muted) }
.ap .ap-seg button[aria-pressed=true] { background: var(--surface); color: var(--text); box-shadow: 0 1px 2px rgb(0 0 0 / .25), inset 0 0 0 1px var(--border) }

/* ── setup form ── */
.ap-setup-grid { display: grid; grid-template-columns: minmax(0,1.5fr) minmax(340px,1fr); gap: var(--ap-s4); align-items: start }
.ap-setup-side { position: sticky; top: var(--ap-s4); display: flex; flex-direction: column; gap: var(--ap-s4); min-width: 0 }
.ap-intro { display: flex; align-items: flex-start; gap: var(--ap-s4); padding-bottom: var(--ap-s4) }
.ap-intro h1 { font-size: clamp(19px, 2.2cqi, 26px); font-weight: 650; line-height: 1.25 }
.ap-intro p { max-width: 70ch; margin-top: 6px; font-size: 13px; line-height: 1.6; color: var(--ap-secondary) }
.ap-sec { padding-block: var(--ap-s6); border-top: 1px solid var(--line) }
.ap-sec-h { display: flex; align-items: center; gap: 10px; margin-bottom: var(--ap-s3) }
.ap-sec-h h2 { font-size: 15px; font-weight: 650; color: var(--text) }
.ap-sec-h .ap-h-aside { margin-inline-start: auto; font-size: 12px; color: var(--ap-muted); font-weight: 500 }
.ap-num { width: 24px; height: 24px; flex: none; display: grid; place-items: center; border-radius: 50%; font-size: 12px; font-weight: 700; color: var(--ap-secondary); background: var(--ap-well); border: 1px solid var(--border) }
.ap-num[data-done] { color: #0b0b0b; background: var(--ap-good); border-color: transparent }
.ap-hint { margin-top: var(--ap-s2); font-size: 12px; line-height: 1.6; color: var(--ap-muted) }
.ap-hint.err { color: var(--ap-error) }
.ap-drop { display: grid; place-items: center; gap: 6px; padding: var(--ap-s8) var(--ap-s4); border: 1.5px dashed var(--border); background: var(--ap-well); border-radius: var(--ap-r-md); cursor: pointer; text-align: center; color: var(--ap-secondary) }
.ap-drop svg { color: var(--ap-accent-ink) }
.ap-drop:is(:hover,[data-over]) { background: var(--ap-tint); border-color: var(--border-focus) }
.ap-file { display: flex; align-items: center; gap: var(--ap-s2); padding: var(--ap-s3); border: 1px solid var(--border); border-radius: var(--ap-r-md); background: var(--ap-well) }
.ap-file .ap-tile { width: 40px; height: 40px; border-radius: 10px }
.ap-choices { display: grid; grid-template-columns: repeat(auto-fill, minmax(88px, 1fr)); gap: var(--ap-s2) }
.ap-choice { min-height: 40px; padding: 6px 8px; border: 1px solid var(--border); border-radius: 10px; font-size: 13px; font-weight: 600; color: var(--ap-secondary); background: var(--surface) }
.ap .ap-choice[aria-pressed=true], .ap .ap-power button[aria-pressed=true] { background: var(--ap-tint); color: var(--text); border-color: var(--ap-accent-ink); box-shadow: inset 0 0 0 1px var(--ap-accent-ink) }
.ap-custom { display: flex; align-items: center; gap: var(--ap-s2); margin-top: var(--ap-s2); flex-wrap: wrap; font-size: 12px; color: var(--ap-muted) }
.ap-power { display: grid; gap: var(--ap-s2); grid-template-columns: repeat(3, minmax(0,1fr)) }
.ap-power button { padding: var(--ap-s3); text-align: start; border: 1px solid var(--border); border-radius: var(--ap-r-md); color: var(--ap-secondary); background: var(--surface) }
.ap-opt { border: 1px solid var(--line); border-radius: var(--ap-r-md); background: var(--ap-well) }
.ap-opt > summary { list-style: none; display: flex; align-items: center; flex-wrap: wrap; gap: 4px var(--ap-s2); min-height: 48px; padding: 8px var(--ap-s4); cursor: pointer; font-size: 13px; font-weight: 600; color: var(--text); border-radius: var(--ap-r-md) }
.ap-opt > summary::-webkit-details-marker { display: none }
.ap-opt > summary > .chev { margin-inline-start: auto; color: var(--ap-muted); transition: transform var(--ap-motion) }
.ap-opt[open] > summary > .chev { transform: rotate(180deg) }
.ap-opt-b { padding: 0 var(--ap-s4) var(--ap-s4); display: grid; gap: var(--ap-s4) }
.ap-steps { display: grid; grid-template-columns: repeat(3, minmax(0,1fr)); gap: var(--ap-s2) }
.ap-steps > div { padding: var(--ap-s3); border-radius: var(--ap-r-md); background: var(--ap-well); font-size: 12px; line-height: 1.55; color: var(--ap-secondary) }
.ap-steps b { display: flex; align-items: center; gap: 6px; margin-bottom: 4px; font-size: 12.5px; color: var(--text) }
.ap-warnline { display: flex; align-items: flex-start; gap: 8px; margin-top: var(--ap-s3); padding: var(--ap-s3); border-radius: var(--ap-r-md); font-size: 12px; line-height: 1.55; color: var(--ap-warn); background: color-mix(in srgb, var(--ap-amber) 7%, var(--surface)) }
.ap-startbar {
  position: sticky; bottom: 0; z-index: 5;
  margin: 0 calc(-1 * var(--ap-cp)) calc(-1 * var(--ap-cp)); padding: var(--ap-s3) var(--ap-cp);
  display: flex; align-items: center; gap: var(--ap-s2) var(--ap-s3); flex-wrap: wrap;
  border-top: 1px solid var(--line); border-radius: 0 0 var(--ap-r-lg) var(--ap-r-lg);
  background: color-mix(in srgb, var(--surface) 90%, transparent);
  -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
}
.ap-sum { flex: 1 1 220px; min-width: 0; display: grid; gap: 2px }
.ap-sum-v { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: 13.5px; font-weight: 650; color: var(--text) }
.ap-sum-v span { display: inline-flex; align-items: center; gap: 5px }
.ap-sum-v svg { width: 14px; height: 14px; color: var(--ap-muted) }
.ap-sum-m { font-size: 11.5px; color: var(--ap-muted) }
.ap-sum-m.err { color: var(--ap-warn) }

/* ── sheet / dialog ── */
.ap-scrim { position: fixed; inset: 0; z-index: 70; display: grid; place-items: center; padding: var(--ap-s4); background: rgb(0 0 0 / .58); animation: ap-fade .15s ease-out }
.ap-sheet { width: min(660px, 100%); max-height: min(88dvh, 820px); display: flex; flex-direction: column; overflow: hidden; background: var(--surface); border: 1px solid var(--border); border-radius: 18px; box-shadow: 0 30px 80px rgb(0 0 0 / .5); animation: ap-pop .18s ease-out }
.ap-sheet.narrow { width: min(420px, 100%) }
.ap-sheet-h { display: flex; align-items: center; gap: var(--ap-s2); padding: var(--ap-s2) var(--ap-s2) var(--ap-s2) var(--ap-s4); border-bottom: 1px solid var(--line); font-size: 15px; font-weight: 650 }
.ap-sheet-b { padding: var(--ap-s4); overflow: auto; overscroll-behavior: contain }
.ap-sheet-f { display: flex; justify-content: flex-end; gap: var(--ap-s2); padding: var(--ap-s3) var(--ap-s4); border-top: 1px solid var(--line) }
.ap-menu { display: grid; gap: 2px }
.ap-menu button { display: flex; align-items: center; gap: var(--ap-s3); width: 100%; min-height: 52px; padding: 8px 12px; border-radius: 12px; text-align: start; font-size: 14px; font-weight: 550; color: var(--text) }
.ap-menu button > svg { flex: none; width: 18px; height: 18px; color: var(--ap-muted) }
.ap-menu button small { display: block; font-size: 11.5px; font-weight: 400; color: var(--ap-muted) }
.ap-menu button.danger, .ap-menu button.danger > svg { color: var(--ap-error) }
.ap-menu hr { border: 0; border-top: 1px solid var(--line); margin: 4px 0 }
@keyframes ap-fade { from { opacity: 0 } }
@keyframes ap-pop { from { opacity: 0; transform: translateY(6px) scale(.985) } }
@keyframes ap-up { from { transform: translateY(100%) } }

/* ── responsive (panel width) ── */
@container mission (max-width: 760px) {
  .ap { --ap-cp: var(--ap-s4) }
  .ap-kpis { grid-template-columns: repeat(2, minmax(0,1fr)); gap: var(--ap-s2) }
  .ap-kpi { padding: var(--ap-s3) }
  .ap-steps { grid-template-columns: minmax(0,1fr) }
  .ap-log-row { grid-template-columns: minmax(0,1fr); gap: 2px }
  .ap-run-b { padding-inline-start: var(--ap-s2) }
  .ap-sec { padding-block: var(--ap-s4) }
}
@container mission (max-width: 520px) {
  .ap-power { grid-template-columns: minmax(0,1fr) }
  .ap-choices { grid-template-columns: repeat(3, minmax(0,1fr)) }
  .ap-startbar .ap-btn.lg { flex: 1 }
  .ap-intro .ap-icon { display: none }
}
@media (max-width: 767px) {
  .ap :is(button,summary,[role=button],select) { min-height: 44px }
  .ap .ap-btn { min-height: 44px }
  .ap .ap-btn.icon { width: 44px }
  .ap .ap-tab { min-height: 46px; font-size: 13.5px }
  .ap-input { min-height: 44px; font-size: 16px }
  .ap-choice { min-height: 46px }
  .ap-scrim { place-items: end stretch; padding: 0 }
  .ap-sheet, .ap-sheet.narrow { width: 100%; max-height: 92dvh; border-radius: 20px 20px 0 0; border-bottom: 0; padding-bottom: env(safe-area-inset-bottom); animation: ap-up .22s cubic-bezier(.2,.8,.2,1) }
  .ap-sheet::before { content: ''; width: 40px; height: 4px; margin: 8px auto 0; border-radius: 2px; background: var(--border); flex: none }
  .ap-sheet-f .ap-btn { flex: 1 }
}
@media (prefers-reduced-motion: reduce) {
  .ap *, .ap *::before, .ap *::after { animation: none !important; transition: none !important }
}
`;

const STATUS = {
  assessing: 'Checking time & budget', review: 'Needs your decision', kickoff: 'Starting', running: 'Running', paused: 'Paused',
  finishing: 'Writing final report', completed: 'Completed', stopped: 'Stopped',
};
const RUN_STATUS = { running: 'Running', ok: 'Done', error: 'Failed', stopped: 'Stopped', interrupted: 'Interrupted' };
const RUN_KIND = {
  assess: { label: 'Assessment', Icon: Search }, kickoff: { label: 'Kickoff', Icon: Rocket }, checkin: { label: 'Check-in', Icon: Compass },
  auto: { label: 'Work session', Icon: CalendarClock }, final: { label: 'Final report', Icon: Flag },
};
const BUDGETS = [300000, 1000000, 2000000, 5000000, 10000000, 20000000];
const DURATIONS = [
  { h: 1, l: '1 hour' }, { h: 3, l: '3 hours' }, { h: 6, l: '6 hours' }, { h: 12, l: '12 hours' }, { h: 24, l: '1 day' },
  { h: 72, l: '3 days' }, { h: 168, l: '1 week' }, { h: 336, l: '2 weeks' }, { h: 720, l: '1 month' },
];
const POWERS = [
  { id: 'low', label: 'Low', note: 'Cheapest models (Haiku/Sonnet), light review. For simple work.' },
  { id: 'medium', label: 'Medium', note: 'Sonnet for most work, Opus for the hard parts. Balanced.' },
  { id: 'high', label: 'High', note: 'Opus with high effort for planning, design and core work; strict review.' },
];
const MS_ICON = { done: CheckCircle2, doing: Loader2, blocked: AlertTriangle, todo: Target };
const MS_COLOR = { done: 'var(--success)', doing: '#38bdf8', blocked: '#f59e0b', todo: 'var(--text-mute)' };
const LEVEL_TEXT = { ok: 'Fits', too_little: 'Too little', too_much: 'More than needed' };

/**
 * The time ran out with budget left (or planned sessions were missed while the app was off): the user extends the
 * time; the missed sessions move to after now. The final report is written on its own only when the budget is used up.
 */
function ExtendCard({ hint, m, now, busy, onExtend, onFinish }) {
  const [hours, setHours] = useState(String(hint.suggestHours));
  const h = Number(String(hours).replace(',', '.'));
  const ok = Number.isFinite(h) && h >= 1;
  const picks = [...new Set([hint.suggestHours, 24, 48, 72])].sort((a, b) => a - b);
  const title = hint.timeUp ? 'The time is over, but the budget is not' : 'Planned sessions were missed';
  return (
    <div className="ap-attn" data-testid="autopilot-extend" role="region" aria-label={title}>
      <CalendarClock size={16} />
      <div className="ap-attn-b">
        <div className="ap-attn-t">{title}</div>
        <div className="text-[12.5px] text-text-dim mt-1 leading-relaxed">
          {fmtTok(hint.workLeft)} tokens of the work budget are left
          {hint.downtimeMs ? <> · the app was off or offline for ≈ {fmtSpan(hint.downtimeMs)}</> : null}.
          {' '}{hint.timeUp ? 'The final report waits until the budget is used up. Extend the time and the sessions that did not run move to after now.' : 'Extend the time and these sessions move to after now.'}
        </div>
        {hint.missed.length > 0 && (
          <ul>{hint.missed.slice(0, 6).map((x) => <li key={x.at}><span><b className="text-text">{x.title}</b> · was {when(x.at)}</span></li>)}
            {hint.missed.length > 6 && <li><span>+{hint.missed.length - 6} more</span></li>}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-2 mt-3">
          <span className="text-[12.5px] text-text-dim">Extend by</span>
          {picks.map((x) => (
            <button key={x} type="button" className="ap-choice" style={{ minHeight: 30, paddingInline: 10 }} aria-pressed={h === x} onClick={() => setHours(String(x))}>
              {fmtHours(x)}{x === hint.suggestHours ? ' · suggested' : ''}
            </button>
          ))}
          <input className={`ap-input ${ok ? '' : 'ap-invalid'}`} style={{ width: 80 }} inputMode="decimal" value={hours} onChange={(e) => setHours(e.target.value.replace(/[^\d.,]/g, ''))} aria-label="Hours to extend" />
          <span className="text-[12px] text-text-mute">hours</span>
        </div>
        {ok && <div className="text-[12px] text-text-mute mt-2">New deadline ≈ {when(now + h * 3600000)}{hint.missed.length ? ` · the first moved session starts ≈ ${when(now + 600000)}` : ''}</div>}
        <div className="flex flex-wrap gap-2 mt-3">
          <button className="ap-btn primary" disabled={!ok || !!busy || m.running} onClick={() => onExtend(h)} data-testid="autopilot-extend-go">
            {busy === 'extend' ? <Loader2 size={14} className="animate-spin" /> : <CalendarClock size={14} />}Extend & reschedule
          </button>
          {hint.timeUp && m.status === 'paused' && (
            <button className="ap-btn" disabled={!!busy} onClick={onFinish}>{busy === 'finish' ? <Loader2 size={14} className="animate-spin" /> : <Flag size={14} />}Write the final report now</button>
          )}
        </div>
        {m.running && <div className="text-[12px] text-text-mute mt-2">A run is going: extend when it ends.</div>}
      </div>
    </div>
  );
}

const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—');
const clock = (ms) => (ms ? new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '');
function rel(ms, now = Date.now()) {
  if (!ms) return '';
  const d = ms - now;
  if (Math.abs(d) < 60000) return 'now';
  return d > 0 ? `in ${fmtSpan(d)}` : `${fmtSpan(-d)} ago`;
}
const firstHeading = (md, name = '') => {
  const h = /^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/m.exec(String(md || ''));
  return (h ? h[1] : String(name).replace(/\.[a-z0-9]+$/i, '')).replace(/[*_`]/g, '').trim().slice(0, 80);
};
const pct = (a, b) => (b ? Math.max(0, Math.min(100, (a / b) * 100)) : 0);

/** A clock that ticks every `ms` while mounted (live elapsed times). */
function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

/** Width of an element (the panel, not the window: the app has side panels). 0 until measured. */
function useWidth(el) {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    if (!el) return undefined;
    setW(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return w;
}
const layoutOf = (w) => (!w || w >= 1100 ? 'desk' : w >= 720 ? 'tablet' : 'phone');

function Md({ children }) {
  return <div className="ap-md" dir="auto"><Markdown>{String(children || '')}</Markdown></div>;
}

/** A dialog on a desktop, a bottom sheet on a phone. Esc / tap outside closes it. */
function Sheet({ title, icon: Icon, onClose, children, footer, narrow = false, testid }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="ap-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`ap-sheet ${narrow ? 'narrow' : ''}`} role="dialog" aria-modal="true" aria-label={title} data-testid={testid}>
        <div className="ap-sheet-h">
          {Icon && <Icon size={16} className="shrink-0" style={{ color: 'var(--ap-muted)' }} />}
          <span className="min-w-0 flex-1 truncate">{title}</span>
          <button className="ap-btn icon ghost" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="ap-sheet-b">{children}</div>
        {footer && <div className="ap-sheet-f">{footer}</div>}
      </div>
    </div>
  );
}

/** Duration picker: presets + a custom number with hours/days. */
function DurationPicker({ hours, setHours, custom, setCustom, unit, setUnit, invalid }) {
  return (
    <>
      <div className="ap-choices" role="group" aria-label="Mission time">
        {DURATIONS.map((x) => <button key={x.h} type="button" className="ap-choice" aria-pressed={!custom && hours === x.h} onClick={() => { setHours(x.h); setCustom(''); }}>{x.l}</button>)}
      </div>
      <div className="ap-custom">
        <span>Or custom:</span>
        <input className={`ap-input ${invalid ? 'ap-invalid' : ''}`} style={{ width: 96 }} placeholder="e.g. 10" inputMode="numeric" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^\d]/g, ''))} aria-label="Custom duration" />
        <select className="ap-input" style={{ width: 100 }} value={unit} onChange={(e) => setUnit(e.target.value)} aria-label="Duration unit">
          <option value="h">hours</option><option value="d">days</option>
        </select>
      </div>
    </>
  );
}
const pickedHours = (hours, custom, unit) => (custom ? Math.round(Number(custom)) * (unit === 'd' ? 24 : 1) : hours);

const accountName = (account) => account?.provider === 'codex' ? 'Codex' : 'Claude';
const missingWindow = (account, window) => account?.provider === 'codex' && !account.latest?.[window];
function WindowNote({ account }) {
  const missing = ['week', 'five'].filter((w) => missingWindow(account, w)).map((w) => w === 'week' ? 'weekly' : '5-hour');
  return missing.length ? <div className="ap-hint" style={{ marginTop: 0, marginBottom: 8 }}>Codex has not reported a {missing.join(' or ')} window. Its limit control is inactive. The token budget still applies.</div> : null;
}
const codexPowerNotes = {
  low: 'Cheapest available models, light review. For simple work.',
  medium: 'Standard model for most work, premium for the hard parts.',
  high: 'Strongest model with high effort for planning, design and core work; strict review.',
};
function PowerPicker({ value, onChange, account }) {
  return (
    <div className="ap-power" role="group" aria-label="Power">
      {POWERS.map((p) => (
        <button key={p.id} type="button" aria-pressed={value === p.id} onClick={() => onChange(p.id)} data-testid={`autopilot-power-${p.id}`}>
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-text"><Zap size={13} style={{ color: value === p.id ? 'var(--ap-accent-ink)' : 'var(--ap-muted)' }} />{p.label}{p.id === 'medium' && <span className="ap-badge" style={{ marginInlineStart: 'auto' }}>default</span>}</div>
          <div className="text-[11.5px] leading-snug mt-1">{account?.provider === 'codex' ? codexPowerNotes[p.id] : p.note}</div>
        </button>
      ))}
    </div>
  );
}

// ───────────────────────────── the account's limits ─────────────────────────────
/** Tokens that 1% of the weekly limit is worth on this account (calibrated), or null. */
const tokPerWeekPct = (account) => account?.provider === 'codex' && !account.latest?.week ? null : account?.rates?.week?.tokensPerPct || null;
const CONF_TEXT = { high: 'well measured', medium: 'measured', low: 'first measurement' };

/** The account's 5-hour and weekly use now, the learned rate, and (with a mission) the mission's share. */
function AccountCard({ account, onRefresh, pace = null, compact = false }) {
  const [busy, setBusy] = useState(false);
  const l = account?.latest;
  const w = account?.rates?.week;
  const refresh = async () => { setBusy(true); await onRefresh?.(); setBusy(false); };
  const bar = (used, marks = []) => (
    <div className="ap-meter" data-warn={used >= 70 || undefined} data-full={used >= 90 || undefined}>
      <i style={{ width: `${Math.max(2, Math.min(100, used))}%` }} />
      {marks.map((mk) => <u key={mk.key} className={mk.cls} style={{ left: `${Math.max(0, Math.min(100, mk.at))}%` }} title={mk.title} />)}
    </div>
  );
  const wk = pace?.week;
  const five = pace?.five;
  return (
    <div className="ap-card ap-limits" data-testid="autopilot-account">
      <div className="ap-h"><ShieldCheck size={14} />Your {accountName(account)} limits
        {onRefresh && <button className="ml-auto text-text-mute hover:text-text" onClick={refresh} disabled={busy} title="Read the limits now" aria-label="Read the limits now"><RefreshCw size={14} className={busy ? 'animate-spin' : ''} /></button>}
      </div>
      {!l ? <div className="text-[12px] text-text-mute leading-relaxed">{account?.error ? account.error : `Not read yet. The app reads them from the ${accountName(account)} CLI every few minutes (it uses no tokens).`}</div> : (
        <div className="ap-acct">
          {l.five && <div className="ap-acct-row"><div><span>5-hour window</span><b className="text-text">{Math.round(l.five.used)}%</b></div>{bar(l.five.used, five?.guard ? [{ key: 'g', at: five.guard, title: `No new mission session starts at ${five.guard}% or more` }] : [])}<div className="text-[11px] text-text-mute">{l.five.resetsAt ? `resets ${rel(l.five.resetsAt)}` : ''}{five?.hold ? ' · Autopilot waits for the reset' : ''}{five?.missionPct != null ? ` · mission ≈ ${fmtPct(five.missionPct)} of it` : ''}</div></div>}
          {l.week && <div className="ap-acct-row"><div><span>Weekly</span><b className="text-text">{Math.round(l.week.used)}%</b></div>{bar(l.week.used)}<div className="text-[11px] text-text-mute">{l.week.resetsAt ? `resets ${when(l.week.resetsAt)}` : ''} · read {rel(l.at)}</div></div>}
          {wk && (wk.used != null || wk.cap) && (
            <div className="ap-acct-row" title={wk.source === 'account' ? 'Not calibrated yet: this is the whole account’s increase since the mission began (also your own use elsewhere), so it is on the safe side.' : 'From the mission’s own tokens and the measured spend per 1% of the weekly limit.'}>
              <div><span>This mission{wk.cap ? ` (cap ${fmtPct(wk.cap)})` : ''}</span><b className="text-text">{wk.used != null ? `≈ ${fmtPct(wk.used)}` : '—'}</b></div>
              {wk.cap ? bar(wk.used != null ? (wk.used / wk.cap) * 100 : 0, [{ key: 't', at: (wk.target / wk.cap) * 100, title: `Planned end ≈ ${fmtPct(wk.target)}` }, ...(wk.released != null && pace?.started ? [{ key: 'r', cls: 'rel', at: (wk.released / wk.cap) * 100, title: `Released by now ≈ ${fmtPct(wk.released)}` }] : [])]) : null}
              <div className="text-[11px] text-text-mute">{wk.source === 'account' ? 'whole-account increase (not calibrated yet)' : `of the weekly limit${wk.crossCheck != null ? ` · account-based check ≈ ${fmtPct(wk.crossCheck)}` : ''}`}</div>
            </div>
          )}
          {!compact && <div className="text-[11px] text-text-mute leading-snug">{w ? `1% of your weekly limit ≈ ${fmtTok(w.tokensPerPct)} tokens (${CONF_TEXT[w.confidence] || w.confidence}, ${w.segments} samples${account?.provider === 'codex' ? '' : '; Opus uses it faster'}).` : `Calibrating: the app learns how many tokens 1% of your weekly limit is while ${accountName(account)} is used on this computer.`}</div>}
        </div>
      )}
    </div>
  );
}

// ───────────────────────────── mission form ─────────────────────────────
function MissionSetup({ limits, onStart, onCancel, hasCompany, account, prefill, onDraft }) {
  const [brief, setBrief] = useState('');
  const [briefName, setBriefName] = useState('');
  const [title, setTitle] = useState('');
  const [titleTouched, setTitleTouched] = useState(false);
  const [budget, setBudget] = useState(2000000);
  const [customBudget, setCustomBudget] = useState('');
  const [hours, setHours] = useState(24);
  const [customDur, setCustomDur] = useState('');
  const [unit, setUnit] = useState('h');
  const [power, setPower] = useState('medium');
  const [weeklyPct, setWeeklyPct] = useState('');
  const [guard, setGuard] = useState(80);
  const [paste, setPaste] = useState(false);
  const [preview, setPreview] = useState(false);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fileRef = useRef(null);
  const maxChars = limits?.BRIEF || 120000;

  const load = (file) => {
    if (!file) return;
    if (!/\.(md|markdown|txt)$/i.test(file.name)) { setErr('Choose a Markdown (.md) or text file.'); return; }
    if (file.size > maxChars * 4) { setErr('That file is too large for a mission brief.'); return; }
    const r = new FileReader();
    r.onload = () => {
      const text = String(r.result || '');
      setBrief(text); setBriefName(file.name); setErr(''); setPaste(false);
      if (!titleTouched) setTitle(firstHeading(text, file.name));
    };
    r.onerror = () => setErr('Could not read that file.');
    r.readAsText(file);
  };

  // The advisor's proposal fills the form (the user still presses "Check & start").
  useEffect(() => {
    const p = prefill?.proposal;
    if (!p) return;
    if (p.brief) { setBrief(p.brief); setBriefName(p.briefName || 'mission.md'); setPaste(false); if (!p.title && !titleTouched) setTitle(firstHeading(p.brief, p.briefName)); }
    if (p.title) { setTitle(p.title); setTitleTouched(true); }
    if (p.budgetTokens) { if (BUDGETS.includes(p.budgetTokens)) { setBudget(p.budgetTokens); setCustomBudget(''); } else setCustomBudget(fmtTok(p.budgetTokens)); }
    if (p.durationHours) { const preset = DURATIONS.find((x) => x.h === p.durationHours); if (preset) { setHours(preset.h); setCustomDur(''); } else if (p.durationHours % 24 === 0) { setCustomDur(String(p.durationHours / 24)); setUnit('d'); } else { setCustomDur(String(p.durationHours)); setUnit('h'); } }
    if (p.power) setPower(p.power);
    if (p.maxWeeklyPct !== undefined) setWeeklyPct(p.maxWeeklyPct ? String(p.maxWeeklyPct) : '');
    if (p.fiveHourGuard !== undefined) setGuard(p.fiveHourGuard || 0);
  }, [prefill]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = customBudget ? parseTok(customBudget) : budget;
  const dur = pickedHours(hours, customDur, unit);
  const pctVal = missingWindow(account, 'week') || weeklyPct.trim() === '' ? null : Number(weeklyPct.replace(',', '.'));
  const pctOk = pctVal == null || (Number.isFinite(pctVal) && pctVal >= (limits?.MIN_PCT || 0.5) && pctVal <= (limits?.MAX_PCT || 100));
  const fiveHourGuard = missingWindow(account, 'five') ? null : guard || null;
  const perPct = tokPerWeekPct(account);
  useEffect(() => {
    onDraft?.({ title: title.trim() || undefined, brief, briefName: briefName || undefined, budgetTokens: Number.isFinite(total) ? total : undefined, durationHours: Number.isFinite(dur) ? dur : undefined, power, maxWeeklyPct: pctOk ? pctVal : undefined, fiveHourGuard });
  }, [title, brief, briefName, total, dur, power, pctVal, pctOk, fiveHourGuard]); // eslint-disable-line react-hooks/exhaustive-deps
  const budgetOk = Number.isFinite(total) && total >= (limits?.MIN_BUDGET || 100000) && total <= (limits?.MAX_BUDGET || 1e9);
  const durOk = Number.isFinite(dur) && dur >= (limits?.MIN_HOURS || 1) && dur <= (limits?.MAX_HOURS || 2160);
  const briefOk = brief.trim().length >= 20 && brief.length <= maxChars;
  const missing = !briefOk ? (brief.length > maxChars ? 'The brief is too long.' : 'Add the mission brief (step 1).')
    : !budgetOk ? 'Pick a valid token budget (step 2).'
      : !durOk ? 'Pick a valid time (step 3).'
        : !pctOk ? 'Fix the weekly-limit cap (subscription limits).' : '';
  const ready = !missing;

  const start = async () => {
    if (!ready || busy) return;
    setBusy(true); setErr('');
    const r = await onStart({ title: title.trim() || undefined, brief, briefName: briefName || 'mission.md', budgetTokens: total, durationHours: dur, power, maxWeeklyPct: pctVal, fiveHourGuard });
    setBusy(false);
    if (!r?.ok) setErr(r?.error || 'Could not start the mission.');
  };

  const limitsSummary = [pctVal ? `≤ ${pctVal}% weekly` : null, fiveHourGuard ? `5-hour guard ${fiveHourGuard}%` : null].filter(Boolean).join(' · ') || 'no cap';

  return (
    <div className="ap-card ap-form" data-testid="autopilot-setup">
      <div className="ap-intro">
        <div className="ap-icon"><Rocket size={22} /></div>
        <div className="min-w-0">
          <h1>New Autopilot mission</h1>
          <p>Give aminDamon one Markdown brief, a token budget and a time. He checks that they fit, then plans, picks the team, spreads his work sessions over the time and reports back. After the check nothing asks you for approval.</p>
        </div>
      </div>

      {/* 1 · brief */}
      <section className="ap-sec">
        <div className="ap-sec-h"><span className="ap-num" data-done={briefOk || undefined}>{briefOk ? <Check size={13} /> : 1}</span><h2>Mission brief</h2></div>
        <div className="ap-seg" style={{ marginBottom: 12, maxWidth: 380 }} role="group" aria-label="Brief source">
          <button type="button" aria-pressed={!paste} onClick={() => setPaste(false)}><Upload size={14} />Upload file</button>
          <button type="button" aria-pressed={paste} onClick={() => setPaste(true)}><Pencil size={14} />Write / paste</button>
        </div>
        {!paste && (briefName ? (
          <>
            <div className="ap-file">
              <span className="ap-tile"><FileText size={18} /></span>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] font-semibold text-text truncate" dir="auto">{briefName}</div>
                <div className="text-[11.5px] text-text-mute">{brief.length.toLocaleString()} characters</div>
              </div>
              <button type="button" className="ap-btn icon" onClick={() => setPreview((v) => !v)} title="Preview" aria-label="Preview the brief" aria-pressed={preview}><Eye size={15} /></button>
              <button type="button" className="ap-btn icon" onClick={() => fileRef.current?.click()} title="Replace" aria-label="Replace the file"><Upload size={15} /></button>
              <button type="button" className="ap-btn icon danger" onClick={() => { setBrief(''); setBriefName(''); setPreview(false); if (!titleTouched) setTitle(''); }} title="Remove" aria-label="Remove the file"><X size={15} /></button>
            </div>
            {preview && <div className="mt-3 max-h-72 overflow-auto rounded-xl border border-border p-4"><Md>{brief.slice(0, 20000)}</Md></div>}
          </>
        ) : (
          <div
            className="ap-drop" data-over={over || undefined} role="button" tabIndex={0}
            onClick={() => fileRef.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current?.click(); } }}
            onDragOver={(e) => { e.preventDefault(); setOver(true); }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); load(e.dataTransfer.files?.[0]); }}
          >
            <Upload size={22} />
            <span className="text-[13.5px] font-semibold text-text">Choose a .md file</span>
            <span className="text-[12px] text-text-mute">or drop it here · e.g. “Build a sales management app: …”</span>
          </div>
        ))}
        <input ref={fileRef} type="file" accept=".md,.markdown,.txt,text/markdown,text/plain" hidden onChange={(e) => { load(e.target.files?.[0]); e.target.value = ''; }} />
        {paste && (
          <textarea
            className={`ap-input ${brief && !briefOk ? 'ap-invalid' : ''}`} rows={10} dir="auto" placeholder={'# My mission\n\nBuild a sales management web app with…'}
            style={{ lineHeight: 1.6, padding: 12 }} aria-label="Mission brief"
            value={brief} onChange={(e) => { setBrief(e.target.value); setBriefName('mission.md'); if (!titleTouched) setTitle(firstHeading(e.target.value)); }}
          />
        )}
        {paste && <div className="ap-hint">{brief.length.toLocaleString()} / {maxChars.toLocaleString()} characters{brief && brief.trim().length < 20 ? ' · write at least a few sentences' : ''}</div>}
        <label className="ap-label" style={{ marginTop: 16 }}>Title
          <input className="ap-input" dir="auto" value={title} maxLength={80} placeholder="Taken from the brief's first heading" onChange={(e) => { setTitle(e.target.value); setTitleTouched(true); }} />
        </label>
      </section>

      {/* 2 · budget */}
      <section className="ap-sec">
        <div className="ap-sec-h"><span className="ap-num" data-done={budgetOk || undefined}>{budgetOk ? <Check size={13} /> : 2}</span><h2>Token budget</h2><span className="ap-h-aside">for the whole mission</span></div>
        <div className="ap-choices" role="group" aria-label="Token budget">
          {BUDGETS.map((b) => <button key={b} type="button" className="ap-choice" aria-pressed={!customBudget && budget === b} onClick={() => { setBudget(b); setCustomBudget(''); }}>{fmtTok(b)}</button>)}
        </div>
        <div className="ap-custom">
          <span>Or custom:</span>
          <input className={`ap-input ${!budgetOk && customBudget ? 'ap-invalid' : ''}`} style={{ width: 140 }} placeholder="e.g. 3.5M" value={customBudget} onChange={(e) => setCustomBudget(e.target.value)} aria-label="Custom token budget" />
        </div>
        <div className={`ap-hint ${!budgetOk && customBudget ? 'err' : ''}`}>{!budgetOk && customBudget ? 'Enter 100K to 1000M.' : `Input + output + cache-write tokens of every agent in the mission. He plans to finish at about 93%${budgetOk ? ` (≈ ${fmtTok(total * 0.93)})` : ''} and never goes over.`}</div>
      </section>

      {/* 3 · time */}
      <section className="ap-sec">
        <div className="ap-sec-h"><span className="ap-num" data-done={durOk || undefined}>{durOk ? <Check size={13} /> : 3}</span><h2>Time</h2><span className="ap-h-aside">starts after the check</span></div>
        <DurationPicker hours={hours} setHours={setHours} custom={customDur} setCustom={setCustomDur} unit={unit} setUnit={setUnit} invalid={!durOk && !!customDur} />
        <div className={`ap-hint ${!durOk && customDur ? 'err' : ''}`}>{!durOk && customDur ? 'Enter 1 hour to 90 days.' : 'The final report is written in the last part of the time, so it is ready before the deadline.'}</div>
      </section>

      {/* 4 · power */}
      <section className="ap-sec">
        <div className="ap-sec-h"><span className="ap-num" data-done><Check size={13} /></span><h2>Power</h2><span className="ap-h-aside">model strength and review</span></div>
        <WindowNote account={account} />
        <PowerPicker account={account} value={power} onChange={setPower} />
      </section>

      {/* optional limits */}
      <section className="ap-sec">
        <details className="ap-opt">
          <summary><ShieldCheck size={15} style={{ color: 'var(--ap-muted)' }} />{accountName(account)} subscription limits<span className="text-[11.5px] font-normal text-text-mute">optional · {limitsSummary}</span><ChevronDown size={16} className="chev" /></summary>
          <div className="ap-opt-b">
            <div>
              <label className="ap-label">Max share of the weekly limit
                <span className="flex items-center gap-2">
                  <input className={`ap-input ${!pctOk ? 'ap-invalid' : ''}`} style={{ width: 110 }} inputMode="decimal" disabled={missingWindow(account, 'week')} placeholder="no cap" value={weeklyPct} onChange={(e) => setWeeklyPct(e.target.value.replace(/[^\d.,]/g, ''))} aria-label="Max share of the weekly limit" data-testid="autopilot-weekly-pct" />
                  <span className="text-[12px] text-text-mute font-normal">%</span>
                </span>
              </label>
              <div className={`ap-hint ${!pctOk ? 'err' : ''}`}>
                {!pctOk ? `Enter ${limits?.MIN_PCT || 0.5}% to ${limits?.MAX_PCT || 100}%, or leave it empty.`
                  : pctVal && perPct ? <>≈ {fmtTok(pctVal * perPct)} tokens at your measured rate. <button type="button" className="ap-link" onClick={() => { const t = Math.max(limits?.MIN_BUDGET || 100000, Math.round(pctVal * perPct)); setCustomBudget(fmtTok(t)); }}>Use as the token budget</button></>
                    : pctVal ? 'Not calibrated yet: until it is, the whole account’s weekly increase counts (your other use too), so it stops on the safe side.'
                      : 'Empty = no cap. With a cap the mission is paced to end near 93% of it and never goes over.'}
              </div>
            </div>
            <div>
              <label className="flex items-center gap-2 text-[12.5px] text-text-dim flex-wrap">
                <input type="checkbox" style={{ width: 18, height: 18 }} disabled={missingWindow(account, 'five')} checked={!!guard} onChange={(e) => setGuard(e.target.checked ? 80 : 0)} />
                Keep my 5-hour window free: no new session at
                <input className="ap-input" style={{ width: 70 }} inputMode="numeric" disabled={!guard || missingWindow(account, 'five')} value={guard || ''} onChange={(e) => setGuard(Math.max(0, Math.min(100, Number(e.target.value.replace(/[^\d]/g, '')) || 0)))} aria-label="5-hour guard percent" />%
              </label>
              <div className="ap-hint">While your 5-hour window is that full, Autopilot waits for it to reset (a running session finishes).</div>
            </div>
            {account?.latest && <div className="ap-hint" style={{ marginTop: 0 }}>Now: 5-hour {account.latest.five ? `${Math.round(account.latest.five.used)}%` : '—'} · weekly {account.latest.week ? `${Math.round(account.latest.week.used)}%` : '—'}{perPct ? ` · 1% weekly ≈ ${fmtTok(perPct)} tokens` : ' · calibrating'}</div>}
          </div>
        </details>
      </section>

      {/* what happens */}
      <section className="ap-sec">
        <div className="ap-steps">
          <div><b><Search size={13} />1. Check</b>He tells you whether {budgetOk ? fmtTok(total) : '…'} tokens and {durOk ? fmtHours(dur) : '…'} fit the brief. If not, he waits for your decision.</div>
          <div><b><Compass size={13} />2. Work</b>Plans like a senior team, {hasCompany ? 'keeps or grows the current staff' : 'hires only if needed'} and spreads his sessions over the time, paced to the budget.</div>
          <div><b><ScrollText size={13} />3. Report</b>You see what he does live, the planned sessions, a report per run and a final report.</div>
        </div>
        <div className="ap-warnline"><AlertTriangle size={14} className="shrink-0 mt-0.5" />He changes files in this folder without asking. Commit or back up the project first. The app must stay open and online for the scheduled sessions to run.</div>
      </section>

      <div className="ap-startbar">
        <div className="ap-sum">
          <div className="ap-sum-v">
            <span><Gauge />{budgetOk ? fmtTok(total) : '—'}</span>
            <span><CalendarClock />{durOk ? fmtHours(dur) : '—'}</span>
            <span><Zap />{POWERS.find((x) => x.id === power)?.label}</span>
          </div>
          <div className={`ap-sum-m ${err || missing ? 'err' : ''}`} role="status">{err || missing || 'Ready. He checks the values before any work starts.'}</div>
        </div>
        {onCancel && <button type="button" className="ap-btn lg" onClick={onCancel}>Cancel</button>}
        <button type="button" className="ap-btn lg primary" disabled={!ready || busy} onClick={start} data-testid="autopilot-start">
          {busy ? <Loader2 size={16} className="animate-spin" /> : <Rocket size={16} />}Check & start
        </button>
      </div>
    </div>
  );
}

// ───────────────────────────── edit (sheet) ─────────────────────────────
function EditMission({ account, mission, onSave, onClose }) {
  const [budget, setBudget] = useState(fmtTok(mission.budgetTokens));
  const startH = mission.durationHours;
  const [custom, setCustom] = useState(String(startH % 24 === 0 && startH >= 24 ? startH / 24 : startH));
  const [unit, setUnit] = useState(startH % 24 === 0 && startH >= 24 ? 'd' : 'h');
  const [power, setPower] = useState(mission.power || 'medium');
  const [weeklyPct, setWeeklyPct] = useState(mission.maxWeeklyPct ? String(mission.maxWeeklyPct) : '');
  const [guard, setGuard] = useState(mission.fiveHourGuard || 0);
  const [brief, setBrief] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const fileRef = useRef(null);
  const save = async () => {
    const patch = {};
    const w = parseTok(budget);
    if (w !== mission.budgetTokens) patch.budgetTokens = w;
    const h = pickedHours(0, custom, unit);
    if (h !== mission.durationHours) patch.durationHours = h;
    if (power !== mission.power) patch.power = power;
    const pv = weeklyPct.trim() === '' ? null : Number(weeklyPct.replace(',', '.'));
    if (!missingWindow(account, 'week') && pv !== (mission.maxWeeklyPct ?? null)) patch.maxWeeklyPct = pv;
    if (!missingWindow(account, 'five') && (guard || null) !== (mission.fiveHourGuard ?? null)) patch.fiveHourGuard = guard || null;
    if (brief) { patch.brief = brief.text; patch.briefName = brief.name; }
    if (!Object.keys(patch).length) { onClose(); return; }
    setBusy(true); setErr('');
    const r = await onSave(patch);
    setBusy(false);
    if (r?.ok) onClose(); else setErr(r?.error || 'Could not save.');
  };
  const load = (file) => {
    if (!file) return;
    const r = new FileReader();
    r.onload = () => setBrief({ name: file.name, text: String(r.result || '') });
    r.readAsText(file);
  };
  return (
    <Sheet
      title="Edit mission" icon={Pencil} onClose={onClose} testid="autopilot-edit"
      footer={<><button className="ap-btn lg" onClick={onClose}>Cancel</button><button className="ap-btn lg primary" onClick={save} disabled={busy}>{busy ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />}Save changes</button></>}
    >
      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(200px,100%),1fr))' }}>
        <label className="ap-label">Tokens for the whole mission<input className="ap-input" value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
        <div className="ap-label">Time{mission.startedAt ? ' (from the start)' : ''}
          <div className="flex gap-2">
            <input className="ap-input" inputMode="numeric" value={custom} onChange={(e) => setCustom(e.target.value.replace(/[^\d]/g, ''))} aria-label="Duration" />
            <select className="ap-input" style={{ width: 100 }} value={unit} onChange={(e) => setUnit(e.target.value)} aria-label="Duration unit"><option value="h">hours</option><option value="d">days</option></select>
          </div>
        </div>
        <label className="ap-label">Max % of the weekly limit<input className="ap-input" inputMode="decimal" disabled={missingWindow(account, 'week')} placeholder="no cap" value={weeklyPct} onChange={(e) => setWeeklyPct(e.target.value.replace(/[^\d.,]/g, ''))} /></label>
        <label className="ap-label">5-hour guard (%, 0 = off)<input className="ap-input" inputMode="numeric" disabled={missingWindow(account, 'five')} value={guard} onChange={(e) => setGuard(Math.max(0, Math.min(100, Number(e.target.value.replace(/[^\d]/g, '')) || 0)))} /></label>
      </div>
      <div className="ap-label" style={{ marginTop: 16 }}>Mission brief
        <button className="ap-btn lg w-full" style={{ justifyContent: 'flex-start' }} onClick={() => fileRef.current?.click()}><Upload size={15} /><span className="truncate" dir="auto">{brief ? brief.name : 'Replace the brief…'}</span></button>
        <input ref={fileRef} type="file" accept=".md,.markdown,.txt" hidden onChange={(e) => { load(e.target.files?.[0]); e.target.value = ''; }} />
      </div>
      {brief && mission.startedAt && <div className="ap-hint">aminDamon gets a check-in right away to re-plan against the new brief.</div>}
      <div className="ap-label" style={{ marginTop: 16, marginBottom: 8 }}>Power</div>
      <WindowNote account={account} />
      <PowerPicker account={account} value={power} onChange={setPower} />
      {err && <div className="text-[12.5px] text-error mt-3">{err}</div>}
    </Sheet>
  );
}

// ───────────────────────────── assessment ─────────────────────────────
function Assessment({ m, busy, act, update, onEdit }) {
  const a = m.assessment;
  if (m.status === 'assessing' || (m.status === 'paused' && !a && !m.startedAt)) {
    const run = (m.runs || []).find((r) => r.kind === 'assess' && r.status === 'running');
    return (
      <div className="ap-assess" data-ok data-testid="autopilot-assessing">
        <div className="ap-h" style={{ color: 'var(--ap-info)' }}><Search size={14} />Checking time and budget</div>
        <div className="flex items-center gap-2 text-[13px] text-text">
          {run ? <Loader2 size={15} className="animate-spin shrink-0" style={{ color: 'var(--ap-info)' }} /> : <Clock size={15} className="shrink-0" />}
          {run ? `aminDamon is reading the brief and the project (${fmtTok(run.tokens)} tokens so far).` : 'The check starts as soon as the app is online and has a free task slot.'}
        </div>
        <div className="ap-hint">The clock has not started. If {fmtTok(m.budgetTokens)} tokens and {fmtHours(m.durationHours)} fit the brief, the work starts by itself; otherwise he asks you here.</div>
      </div>
    );
  }
  if (!a || m.startedAt) return null;
  const suggest = a.suggestTokens || a.suggestHours;
  const useSuggested = async () => {
    const patch = {};
    if (a.suggestTokens && a.suggestTokens !== m.budgetTokens) patch.budgetTokens = a.suggestTokens;
    if (a.suggestHours && a.suggestHours !== m.durationHours) patch.durationHours = a.suggestHours;
    if (Object.keys(patch).length) { const r = await update(patch); if (!r?.ok) return; }
    act('accept');
  };
  const tone = (v) => (v === 'ok' ? 'var(--ap-good)' : 'var(--ap-warn)');
  return (
    <div className="ap-assess" data-testid="autopilot-review">
      <div className="ap-h" style={{ color: 'var(--ap-warn)', fontSize: 15.5 }}><AlertTriangle size={16} />Your decision: aminDamon checked the mission</div>
      <div className="ap-verdicts">
        <div className="ap-verdict"><span>Time · you gave {fmtHours(m.durationHours)}</span><b style={{ color: tone(a.time) }}>{LEVEL_TEXT[a.time] || 'Unknown'}</b>{a.estimateHours ? <small>He needs about {fmtHours(a.estimateHours)}</small> : null}</div>
        <div className="ap-verdict"><span>Tokens · you gave {fmtTok(m.budgetTokens)}</span><b style={{ color: tone(a.tokens) }}>{LEVEL_TEXT[a.tokens] || 'Unknown'}</b>{a.estimateTokens ? <small>He estimates about {fmtTok(a.estimateTokens)}</small> : null}</div>
        {suggest ? <div className="ap-verdict" style={{ background: 'var(--ap-tint)' }}><span>He suggests</span><b>{[a.suggestTokens && `${fmtTok(a.suggestTokens)} tokens`, a.suggestHours && fmtHours(a.suggestHours)].filter(Boolean).join(' · ')}</b></div> : null}
      </div>
      {a.summary && <Md>{a.summary}</Md>}
      {a.approach && <details className="mt-3"><summary className="cursor-pointer text-[12.5px] text-text-dim inline-flex items-center gap-1"><ChevronRight size={14} />His intended approach</summary><div className="mt-2"><Md>{a.approach}</Md></div></details>}
      <div className="grid gap-2 mt-4" style={{ gridTemplateColumns: 'repeat(auto-fit,minmax(min(200px,100%),1fr))' }}>
        {suggest ? <button className="ap-btn lg primary" disabled={!!busy} onClick={useSuggested} data-testid="autopilot-use-suggested"><Sparkles size={15} />Use his suggestion & start</button> : null}
        <button className={`ap-btn lg ${suggest ? '' : 'primary'}`} disabled={!!busy} onClick={() => act('accept')} data-testid="autopilot-accept"><Play size={15} />Start with my values</button>
        <button className="ap-btn lg" disabled={!!busy} onClick={onEdit}><Pencil size={15} />Change values</button>
        <button className="ap-btn lg" disabled={!!busy} onClick={() => act('reassess')} title="Check the current values again"><RefreshCw size={15} />Check again</button>
      </div>
      <div className="ap-hint">The clock starts when you start the mission.</div>
    </div>
  );
}

// ───────────────────────────── live + timeline ─────────────────────────────
function LiveNow({ m, account, now, onOpenChat }) {
  const run = (m.runs || []).find((r) => r.status === 'running');
  const p = m.pace || {};
  if (!run) {
    let text = null;
    const rs = m.resume;
    const rsWhy = rs && ({ restart: 'the app was closed during it', network: 'the internet was lost', limit: `a ${accountName(account)} usage limit was hit`, error: 'it failed' }[rs.reason] || rs.reason);
    if (rs && m.status !== 'paused') text = `The ${rs.kind === 'auto' ? `work session “${rs.title}”` : rs.kind === 'final' ? 'final report' : rs.kind} was cut off (${rsWhy}). It continues from where it stopped, in the same chat, ${rs.notBefore > now + 60000 ? `around ${clock(rs.notBefore)} (${rel(rs.notBefore, now)})` : 'in a moment'}${rs.reason === 'network' ? ' once the internet is back' : ''} · try ${rs.tries}.`;
    else if ((m.status === 'running' || m.status === 'kickoff') && p.five?.hold) text = `Your 5-hour ${accountName(account)} window is ${Math.round(p.five.used)}% used (guard ${p.five.guard}%): the next work starts after it resets ${rel(p.five.hold, now)}.`;
    else if (m.status === 'running' && p.ahead) text = `Ahead of the pace (budget or weekly-limit share): the next work starts ${p.nextAt ? `around ${clock(p.nextAt)} (${rel(p.nextAt, now)})` : 'later'}.`;
    else if (m.status === 'running') text = 'Idle until the next planned session.';
    else if (m.status === 'kickoff') text = 'The kickoff starts as soon as the app is online and has a free task slot.';
    else if (m.status === 'finishing') text = 'The final report starts in a moment.';
    else if (m.status === 'paused') text = 'No new run starts until you resume.';
    if (!text) return null;
    return (
      <div className="ap-card" data-testid="autopilot-live">
        <div className="flex items-start gap-3">
          <span className="ap-tile" style={{ width: 34, height: 34, background: 'var(--ap-well)', color: 'var(--ap-muted)' }}>{m.status === 'paused' ? <Pause size={16} /> : <Clock size={16} />}</span>
          <div className="min-w-0">
            <div className="text-[13.5px] font-semibold text-text">{m.status === 'paused' ? 'Paused' : 'Waiting'}</div>
            <div className="text-[12.5px] text-text-dim leading-relaxed mt-0.5">{text}</div>
          </div>
        </div>
      </div>
    );
  }
  const k = RUN_KIND[run.kind] || RUN_KIND.auto;
  const cap = run.cap || 0;
  return (
    <div className="ap-live" data-testid="autopilot-live">
      <div className="flex items-center gap-2.5 flex-wrap">
        <span className="ap-pulse" />
        <span className="text-[11px] font-bold uppercase tracking-[.08em]" style={{ color: 'var(--ap-good)' }}>Live now</span>
        <div className="flex-1" />
        {run.sessionId && onOpenChat && <button className="ap-btn" onClick={() => onOpenChat(run.sessionId)}><MessageSquare size={14} />Open chat</button>}
      </div>
      <div className="flex items-center gap-2 mt-2 min-w-0">
        <k.Icon size={16} className="shrink-0" style={{ color: 'var(--ap-accent-ink)' }} />
        <span className="text-[15px] text-text font-semibold truncate" dir="auto">{run.kind === 'auto' ? run.title || k.label : k.label}</span>
      </div>
      <div className="text-[12px] text-text-mute mt-1">started {clock(run.startedAt)} · running {fmtSpan(now - run.startedAt)} · {fmtTok(run.tokens)} tokens</div>
      {cap > 0 && (
        <div className="mt-3">
          <div className="flex justify-between text-[11px] text-text-mute mb-1"><span>Tokens this run</span><span>{fmtTok(run.tokens)} / {fmtTok(cap)} cap</span></div>
          <div className="ap-meter" data-warn={pct(run.tokens, cap) >= 75 || undefined} data-full={pct(run.tokens, cap) >= 100 || undefined}><i style={{ width: `${Math.max(2, pct(run.tokens, cap))}%` }} /></div>
        </div>
      )}
      <div className="ap-feed" aria-live="polite">
        {(run.live || []).length
          ? run.live.slice(0, 12).map((l, i) => <div key={i}><time>{clock(l.at)}</time><span dir="auto">{l.text}</span></div>)
          : <div><time>{clock(run.startedAt)}</time><span>aminDamon is reading the situation…</span></div>}
      </div>
    </div>
  );
}

/** The next planned session as one card (phone overview). */
function NextUp({ m, now, onAll }) {
  const up = (m.schedule || []).filter((x) => x.at >= now);
  const x = up[0];
  return (
    <div className="ap-card">
      <div className="ap-h"><CalendarClock size={14} />Next session{onAll && up.length > 0 && <button className="ap-link ap-h-aside" onClick={onAll}>All {up.length}<ChevronRight size={13} /></button>}</div>
      {x ? (
        <div className="ap-next">
          <div className="ap-next-when"><Clock size={12} />{rel(x.at, now)} · {when(x.at)}</div>
          <div className="ap-tl-t mt-1" dir="auto">{x.title}</div>
          {x.goal && <div className="text-[12px] text-text-dim leading-snug" dir="auto">{x.goal}</div>}
          {(x.tokens || x.milestone) && <div className="text-[11px] text-text-mute mt-1">{x.tokens ? `${fmtTok(x.tokens)} tokens` : ''}{x.milestone ? `${x.tokens ? ' · ' : ''}${x.milestone}` : ''}</div>}
        </div>
      ) : <div className="text-[12.5px] text-text-mute">{m.startedAt ? 'Nothing planned yet. aminDamon plans his sessions at kickoff.' : 'Planned after the check.'}</div>}
    </div>
  );
}

function Timeline({ m, tasks, now, bare = false }) {
  const planned = m.schedule || [];
  const upcoming = planned.filter((x) => x.at >= now - 30 * 60000);
  const past = planned.filter((x) => x.at < now - 30 * 60000);
  const plannedTokens = upcoming.reduce((s, x) => s + (x.tokens || 0), 0);
  const nextIdx = upcoming.findIndex((x) => x.at >= now);
  const body = (
    <>
      {upcoming.length ? (
        <>
          <div className="text-[11.5px] text-text-mute">{upcoming.length} session(s) ahead · {fmtTok(plannedTokens)} tokens planned of {fmtTok(m.pace?.workLeft)} left for work{past.length ? ` · ${past.length} earlier` : ''}</div>
          <div className="ap-tl">
            {upcoming.slice(0, bare ? 40 : 8).map((x, i) => (
              <div key={`${x.at}-${i}`} className="ap-tl-item" data-next={i === nextIdx || undefined}>
                <div className="text-[11.5px] text-text-mute">{when(x.at)} · {rel(x.at, now)}{x.tokens ? ` · ${fmtTok(x.tokens)}` : ''}{x.milestone ? <span className="ap-badge">{x.milestone}</span> : null}</div>
                <div className="ap-tl-t" dir="auto">{x.title}</div>
                {x.goal && <div className="text-[12px] text-text-dim leading-snug" dir="auto">{x.goal}</div>}
              </div>
            ))}
          </div>
          {!bare && upcoming.length > 8 && <div className="text-[11.5px] text-text-mute">+{upcoming.length - 8} more</div>}
        </>
      ) : <div className="ap-empty"><CalendarClock size={22} />{m.startedAt ? 'aminDamon lists his sessions here when he plans them (kickoff).' : 'Planned after the check.'}</div>}
      {tasks.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[12px] text-text-dim inline-flex items-center gap-1"><ChevronRight size={14} />Auto tasks behind the schedule ({tasks.length})</summary>
          <div className="mt-2">
            {tasks.slice(0, 20).map((t) => (
              <div key={t.id} className="ap-row">
                <Clock size={13} className="shrink-0 mt-1" style={{ color: t.status === 'active' ? 'var(--ap-accent-ink)' : 'var(--text-mute)' }} />
                <div className="min-w-0">
                  <div className="text-text truncate" dir="auto">{t.title}</div>
                  <div className="text-[11px] text-text-mute">{t.status !== 'active' ? t.status : t.nextRunAt ? `next ${when(t.nextRunAt)} (${rel(t.nextRunAt, now)})` : 'nothing left to run'}</div>
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
    </>
  );
  if (bare) return <div data-testid="autopilot-timeline">{body}</div>;
  return (
    <div className="ap-card ap-schedule" data-testid="autopilot-timeline">
      <div className="ap-h"><CalendarClock size={14} />Planned sessions</div>
      {body}
    </div>
  );
}

// ───────────────────────────── pieces ─────────────────────────────
function RunItem({ r, open, onToggle, onOpenChat, account }) {
  const rate = (r.provider || 'claude') === (account?.provider || 'claude') ? account?.rates?.week : null;
  const weeklyPct = r.provider === 'codex'
    ? (rate?.tokensPerPct && account.latest?.week && r.tokens / rate.tokensPerPct)
    : (rate?.usdPerPct && r.weightedUsd / rate.usdPerPct);
  const k = RUN_KIND[r.kind] || RUN_KIND.auto;
  const Icon = r.status === 'running' ? Loader2 : k.Icon;
  return (
    <div className="ap-run" data-testid={`autopilot-run-${r.id}`}>
      <button className="ap-run-h" onClick={onToggle} aria-expanded={open}>
        <span className="ap-tile"><Icon size={15} className={r.status === 'running' ? 'animate-spin' : ''} /></span>
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-text truncate" dir="auto">{r.kind === 'auto' ? r.title || k.label : k.label}</div>
          <div className="text-[11.5px] text-text-mute">{when(r.startedAt)}{r.endedAt ? ` · ${fmtSpan(r.endedAt - r.startedAt)}` : ''} · {fmtTok(r.tokens)}{r.cap ? ` / ${fmtTok(r.cap)}` : ''} tokens{weeklyPct ? ` · ≈ ${fmtPct(weeklyPct)} weekly` : ''}</div>
        </div>
        <span className="ap-chip" data-s={r.status}><i />{RUN_STATUS[r.status] || r.status}</span>
        {open ? <ChevronDown size={15} className="text-text-mute shrink-0" /> : <ChevronRight size={15} className="text-text-mute shrink-0" />}
      </button>
      {open && (
        <div className="ap-run-b">
          {r.report ? <Md>{r.report}</Md> : <div className="text-[12.5px] text-text-mute">{r.status === 'running' ? 'Working… the report arrives when this run ends (see “Live now”).' : `No report${r.error ? `: ${r.error}` : '.'}`}</div>}
          {r.error && r.report && <div className="text-[12px] text-error mt-2">{r.error}</div>}
          {r.sessionId && onOpenChat && <button className="ap-btn mt-3" onClick={() => onOpenChat(r.sessionId)}><MessageSquare size={14} />Open this run's chat</button>}
        </div>
      )}
    </div>
  );
}

function Milestones({ list }) {
  if (!list?.length) return <div className="text-[12.5px] text-text-mute">aminDamon defines the milestones at kickoff.</div>;
  return (
    <div>
      {list.map((m) => {
        const Icon = MS_ICON[m.status] || Target;
        const tone = `var(--ap-ms-tone, ${MS_COLOR[m.status]})`;
        return (
          <div key={m.id} className={`ap-ms ap-ms-${m.status}`}>
            <Icon size={16} className={`shrink-0 mt-0.5 ${m.status === 'doing' ? 'animate-spin' : ''}`} style={{ color: tone }} />
            <div className="min-w-0 flex-1">
              <div className="text-text" dir="auto" style={m.status === 'done' ? { textDecoration: 'line-through', opacity: 0.7 } : null}>{m.title}</div>
              {m.note && <div className="text-[12px] text-text-dim" dir="auto">{m.note}</div>}
            </div>
            <span className="ap-chip" style={{ '--chip-tone': tone }}>{m.status}</span>
          </div>
        );
      })}
    </div>
  );
}

function Kpi({ icon: Icon, label, value, sub, meter, marks = [], warn, full, title, legend }) {
  return (
    <div className="ap-kpi" title={title}>
      <span className="ap-kpi-l">{Icon && <Icon />}{label}</span>
      <b>{value}</b>
      {meter != null && (
        <div className="ap-meter" data-warn={warn || undefined} data-full={full || undefined}>
          <i style={{ width: `${Math.max(2, Math.min(100, meter))}%` }} />
          {marks.map((mk) => <u key={mk.key} className={mk.cls} style={{ left: `${Math.max(0, Math.min(100, mk.at))}%` }} title={mk.title} />)}
        </div>
      )}
      {sub && <span className="ap-kpi-s">{sub}</span>}
      {legend}
    </div>
  );
}

function TeamCard({ employees, statuses, onShowCompany }) {
  return (
    <div className="ap-card">
      <div className="ap-h"><Users size={14} />Team<span className="ap-h-aside">{employees.length || ''}</span></div>
      {employees.length
        ? employees.slice(0, 12).map((e) => {
          const on = statuses[e.id] === 'working' || statuses[e.id] === 'thinking';
          return (
            <div key={e.id} className="ap-row" style={{ alignItems: 'center' }}>
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: on ? 'var(--ap-good)' : 'var(--border)' }} title={on ? 'working' : 'idle'} />
              <span className="min-w-0 truncate"><span className="text-text" dir="ltr">{e.id}</span> <span className="text-text-mute" dir="auto">· {e.title}</span></span>
            </div>
          );
        })
        : <div className="text-[12.5px] text-text-mute">aminDamon works alone so far. He hires only if the mission needs it.</div>}
      {onShowCompany && <button className="ap-btn mt-4 w-full" onClick={onShowCompany}><Users size={14} />Open the company view</button>}
    </div>
  );
}

function NeedsYou({ actions, full = false }) {
  if (!actions.length) return null;
  return (
    <div className="ap-attn" data-testid="autopilot-needs-you">
      <Hand size={18} />
      <div className="ap-attn-b">
        <div className="ap-attn-t">Needs you ({actions.length})</div>
        <ul>{actions.slice(0, full ? 20 : 3).map((a) => <li key={a.id}><span dir="auto">{a.text}</span></li>)}</ul>
        {!full && actions.length > 3 && <div className="text-[11.5px] text-text-mute mt-1">+{actions.length - 3} more in the Team tab</div>}
        <div className="text-[11.5px] text-text-mute mt-2">aminDamon worked around these and keeps going. Mark them done in the company view.</div>
      </div>
    </div>
  );
}

// ───────────────────────────── main ─────────────────────────────
export default function AutopilotFloor({ autopilot, founderState, onOpenChat, onShowCompany, statuses = {} }) {
  const reduced = useReducedMotion();
  const { state, limits, mission, account } = autopilot;
  const [rootEl, setRootEl] = useState(null);
  const width = useWidth(rootEl);
  const layout = layoutOf(width);
  const phone = layout === 'phone';
  const [prefill, setPrefill] = useState(null);
  const [draft, setDraft] = useState(null);
  const [newMission, setNewMission] = useState(false);
  const [editing, setEditing] = useState(false);
  const [menu, setMenu] = useState(false);
  const [tab, setTab] = useState('reports');
  const [ptab, setPtab] = useState('overview');
  const [setupView, setSetupView] = useState('form');
  const [openRuns, setOpenRuns] = useState(() => new Set());
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [confirmStop, setConfirmStop] = useState(false);
  const [noteText, setNoteText] = useState('');
  const now = useNow(mission && (mission.running || ['assessing', 'kickoff', 'running', 'finishing'].includes(mission.status)) ? 1000 : 30000);

  const ended = !mission || mission.status === 'completed' || mission.status === 'stopped';
  const showSetup = !mission || (ended && newMission);
  const employees = founderState?.employees || [];
  const openActions = (founderState?.actions || []).filter((a) => a.status === 'open');
  const ownTasks = new Set(mission?.autoTaskIds || []);
  const tasks = useMemo(() => (founderState?.autoTasks || [])
    .filter((t) => ownTasks.has(t.id) || t.status === 'active')
    .sort((a, b) => (a.nextRunAt || Infinity) - (b.nextRunAt || Infinity)), [founderState, mission]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (action) => {
    setBusy(action); setErr('');
    const r = await autopilot.control(action);
    setBusy(''); setConfirmStop(false); setMenu(false);
    if (!r?.ok) setErr(r?.error || 'That did not work.');
    return r;
  };
  const doExport = async (id) => {
    setBusy(`export:${id || ''}`); setErr(''); setMenu(false);
    const r = await autopilot.exportReport(id);
    setBusy('');
    if (!r?.ok) setErr(r?.error || 'Export failed.');
    else if (r.path) setNoteText(`Saved to ${r.path}`);
  };
  const toggleRun = (id) => setOpenRuns((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const goPhoneTab = (id) => { setPtab(id); rootEl?.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' }); };

  if (!state?.on && !mission) return null;

  // ─────────── setup ───────────
  if (showSetup) {
    const hasAdvisor = !!autopilot.api?.advisor;
    const stacked = !!width && width < 1020;
    const advisor = hasAdvisor && <AdvisorChat providerName={accountName(account)} ap={autopilot.api} projectPath={autopilot.projectPath} draft={draft} onApplyToForm={(proposal) => { setPrefill({ proposal, at: Date.now() }); setSetupView('form'); }} maxHeight={stacked ? 520 : 480} />;
    const form = (
      <MissionSetup
        limits={limits} hasCompany={employees.length > 0} account={account} prefill={prefill} onDraft={setDraft}
        onStart={async (mm) => { const r = await autopilot.start(mm); if (r?.ok) setNewMission(false); return r; }} onCancel={mission ? () => setNewMission(false) : null}
      />
    );
    return (
      <div className="ap flex-1 min-h-0" data-testid="autopilot-floor" data-layout={layout} ref={setRootEl}>
        <style>{CSS}</style>
        <div className="ap-wrap setup">
          {stacked ? (
            <>
              {hasAdvisor && (
                <div className="ap-seg" role="group" aria-label="Setup view">
                  <button type="button" aria-pressed={setupView === 'form'} onClick={() => setSetupView('form')}><Rocket size={15} />Mission form</button>
                  <button type="button" aria-pressed={setupView === 'advisor'} onClick={() => setSetupView('advisor')}><MessagesSquare size={15} />Ask the advisor</button>
                </div>
              )}
              {/* both stay mounted, so the form keeps its values and the chat its state */}
              <div style={{ display: setupView === 'form' || !hasAdvisor ? 'contents' : 'none' }}>
                {form}
                <AccountCard account={account} onRefresh={autopilot.refreshAccount} compact />
                {(state?.archive || []).length > 0 && <Archive list={state.archive} onExport={doExport} busy={busy} />}
              </div>
              {hasAdvisor && <div style={{ display: setupView === 'advisor' ? 'contents' : 'none' }}>{advisor}</div>}
            </>
          ) : (
            <div className="ap-setup-grid">
              <div className="ap-col">
                {form}
                {(state?.archive || []).length > 0 && <Archive list={state.archive} onExport={doExport} busy={busy} />}
              </div>
              <div className="ap-setup-side">
                {advisor}
                <AccountCard account={account} onRefresh={autopilot.refreshAccount} compact />
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // ─────────── mission control ───────────
  const m = mission;
  const p = m.pace || { budget: m.budgetTokens, used: m.usage?.total || 0, target: m.budgetTokens * 0.93, workCap: m.budgetTokens * 0.9, workLeft: 0, released: 0 };
  const used = p.used;
  const started = !!m.startedAt;
  const timePct = started ? pct(now - m.startedAt, m.endsAt - m.startedAt) : 0;
  const workEndPct = started && p.workEnd ? pct(p.workEnd - m.startedAt, m.endsAt - m.startedAt) : 0;
  const runs = m.runs || [];
  const live = !ended;
  const ceo = statuses.aminDamon || 'idle';
  const working = live && (ceo === 'working' || ceo === 'thinking' || m.running);
  const msDone = (m.milestones || []).filter((x) => x.status === 'done').length;
  const needsDecision = live && m.status === 'review';
  const upcomingCount = (m.schedule || []).filter((x) => x.at >= now - 30 * 60000).length;
  const archive = state?.archive || [];

  const meta = !started && live ? `${fmtHours(m.durationHours)} · ${fmtTok(m.budgetTokens)} tokens · the clock starts after the check`
    : live ? (phone ? `Deadline ${rel(m.endsAt, now)}` : `Started ${when(m.startedAt)} · work ends ${clock(p.workEnd)} · deadline ${when(m.endsAt)} (${rel(m.endsAt, now)})`)
      : `${m.endReason ? `${m.endReason[0].toUpperCase()}${m.endReason.slice(1)} · ` : ''}ended ${when(m.endedAt)}`;

  // The main action in the header. The others sit next to it on a desktop and in the "⋯" sheet on a phone.
  const primary = !live
    ? <button className="ap-btn primary" onClick={() => setNewMission(true)}><Rocket size={14} />New mission</button>
    : m.status === 'paused'
      ? <button className="ap-btn primary" disabled={!!busy} onClick={() => act('resume')}>{busy === 'resume' ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}Resume</button>
      : <button className="ap-btn" disabled={!!busy} onClick={() => act('pause')} title="No new runs start; the current run finishes">{busy === 'pause' ? <Loader2 size={14} className="animate-spin" /> : <Pause size={14} />}Pause</button>;

  const flagChips = (
    <>
      {working && <span className="ap-chip" data-s="kickoff"><Loader2 size={11} className="animate-spin" />aminDamon is working</span>}
      {live && m.status === 'running' && p.ahead && !p.five?.hold && <span className="ap-chip" data-s="ahead"><Pause size={11} />Ahead of pace</span>}
      {live && m.resume && <span className="ap-chip" data-s="ahead" title="A cut-off run continues from where it stopped"><RotateCcw size={11} />Resuming a cut-off run</span>}
      {live && p.five?.hold && <span className="ap-chip" data-s="ahead" title={`Your 5-hour ${accountName(account)} window is above the guard: no new session until it resets`}><ShieldCheck size={11} />Waiting for the 5-hour window</span>}
      <span className="ap-chip" title="Power level of the mission"><Zap size={11} />{m.power || 'medium'} power</span>
      {m.tier && <span className="ap-chip" title={`Project tier (aminDamon's judgment): how many specialists, skills and security/performance checks the mission buys${m.tierWhy ? ` — ${m.tierWhy}` : ''}`}><ShieldCheck size={11} />{m.tier}</span>}
    </>
  );

  const kpis = (
    <div className="ap-kpis">
      <Kpi icon={Target} label="Progress" value={`${m.progress || 0}%`} meter={m.progress || 0} sub={`${msDone}/${(m.milestones || []).length} milestones · his estimate`} />
      <Kpi
        icon={Gauge} label="Budget" value={<>{fmtTok(used)} <small>/ {fmtTok(p.budget)}</small></>} meter={pct(used, p.budget)} warn={pct(used, p.budget) >= 80} full={used >= p.budget}
        marks={[{ key: 't', at: pct(p.target, p.budget), title: `Planned end ≈ ${fmtTok(p.target)} (93%)` }, ...(started && live ? [{ key: 'r', cls: 'rel', at: pct(p.released, p.budget), title: `Released by now: ${fmtTok(p.released)}` }] : [])]}
        sub={live ? `${fmtTok(p.left)} left${started && !phone ? ` · released now ${fmtTok(p.released)}` : ''}` : `${fmtTok(used)} used`}
        title="Input + output + cache-write tokens of every agent in the mission's chats. Grey mark: planned end (93%). Purple mark: the share released by now (the pace)."
        legend={!phone && started && live ? <div className="ap-legend"><span>plan end</span><span className="rel">released now</span></div> : null}
      />
      <Kpi
        icon={Clock} label="Time" value={!started ? fmtHours(m.durationHours) : live ? <>{fmtSpan(Math.max(0, m.endsAt - now))} <small>left</small></> : 'Over'} meter={started ? timePct : 0}
        marks={started ? [{ key: 'w', at: workEndPct, title: `Work ends ${when(p.workEnd)}; the final report after that` }] : []}
        sub={!started ? 'starts after the check' : live ? `work ends ${rel(p.workEnd, now)}` : fmtHours(m.durationHours)}
      />
      <Kpi icon={ScrollText} label="Runs" value={runs.length} sub={`${runs.filter((r) => r.status === 'ok').length} done${runs.length ? ` · ≈ ${fmtTok(used / Math.max(1, runs.filter((r) => r.status !== 'running').length))} each` : ''}${m.usage?.costUsd ? ` · $${Number(m.usage.costUsd).toFixed(2)}` : ''}`} />
    </div>
  );

  const notes = (err || noteText) ? (
    <div className="ap-attn" data-kind={err ? 'error' : 'note'} role={err ? 'alert' : 'status'}>
      {err ? <XCircle size={16} /> : <Info size={16} />}
      <div className="ap-attn-b text-[12.5px]">{err || noteText}</div>
      <button className="ap-btn icon ghost" style={{ minHeight: 28, width: 28 }} onClick={() => { setErr(''); setNoteText(''); }} aria-label="Dismiss"><X size={14} /></button>
    </div>
  ) : null;

  const extend = async (hours) => {
    setBusy('extend'); setErr('');
    const r = await autopilot.control('extend', { hours });
    setBusy('');
    if (!r?.ok) setErr(r?.error || 'That did not work.');
    else setNoteText(`Time extended${r.moved ? `: ${r.moved} planned session(s) moved to after now` : ''}.`);
  };
  const extendCard = m.extendHint ? <ExtendCard key={`${m.status}:${m.endsAt}`} hint={m.extendHint} m={m} now={now} busy={busy} onExtend={extend} onFinish={() => act('finish')} /> : null;

  const finalCard = m.final ? (
    <div className="ap-final" data-testid="autopilot-final">
      <div className="ap-h" style={{ color: 'var(--ap-good)' }}><Flag size={14} />Final report<span className="ap-h-aside">{when(m.final.at)}</span></div>
      <Md>{m.final.report}</Md>
      <button className="ap-btn mt-4" disabled={busy === 'export:'} onClick={() => doExport()}><Download size={14} />Export as Markdown</button>
    </div>
  ) : null;

  const reportsList = runs.length
    ? runs.map((r, i) => <RunItem key={r.id} r={r} open={openRuns.has(r.id) !== (i === 0)} onToggle={() => toggleRun(r.id)} onOpenChat={onOpenChat} account={account} />)
    : <div className="ap-empty"><ScrollText size={22} />No runs yet. The first one is the check of time and budget.</div>;
  const planBody = (
    <div>
      <div className="ap-h"><Target size={14} />Milestones<span className="ap-h-aside">{msDone}/{(m.milestones || []).length} done</span></div>
      <Milestones list={m.milestones} />
      <div className="ap-sub">
        <div className="ap-h"><Compass size={14} />Plan{m.planAt ? <span className="ap-h-aside">updated {rel(m.planAt, now)}</span> : null}</div>
        {m.plan ? <Md>{m.plan}</Md> : <div className="text-[12.5px] text-text-mute">aminDamon writes the plan at kickoff.</div>}
      </div>
      <div className="ap-sub">
        <div className="ap-h"><Lightbulb size={14} />His additions to the brief<span className="ap-h-aside">{(m.additions || []).length || ''}</span></div>
        {(m.additions || []).length
          ? <div>{m.additions.map((x, i) => <div key={i} className="ap-row"><Lightbulb size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--ap-warn)' }} /><span dir="auto">{x}</span></div>)}<div className="ap-hint">Things aminDamon added because a real product needs them. The brief's own requirements come first.</div></div>
          : <div className="text-[12.5px] text-text-mute">No additions to the brief so far.</div>}
      </div>
    </div>
  );
  const journalBody = (m.log || []).length
    ? <div className="ap-log">{m.log.map((l, i) => <div key={i} className="ap-log-row"><time>{when(l.at)}</time><span dir="auto">{l.text}</span></div>)}</div>
    : <div className="ap-empty"><History size={22} />Nothing logged yet.</div>;
  const briefBody = <div className="ap-scroll"><Md>{m.brief}</Md></div>;
  const advisorBody = autopilot.api?.advisor ? <AdvisorChat providerName={accountName(account)} ap={autopilot.api} projectPath={autopilot.projectPath} live={live} maxHeight={phone ? 460 : 520} /> : null;

  const decision = live ? <Assessment m={m} busy={busy} act={act} update={autopilot.update} onEdit={() => setEditing(true)} /> : null;
  const liveCard = live && started ? <LiveNow account={account} m={m} now={now} onOpenChat={onOpenChat} /> : null;
  const editSheet = editing && live ? <EditMission account={account} mission={m} onSave={autopilot.update} onClose={() => setEditing(false)} /> : null;

  // ── phone ──
  if (phone) {
    const PTABS = [
      { id: 'overview', label: 'Overview', Icon: LayoutDashboard, hot: needsDecision || openActions.length > 0 },
      { id: 'reports', label: 'Reports', Icon: ScrollText, n: runs.length },
      { id: 'schedule', label: 'Schedule', Icon: CalendarClock, n: upcomingCount },
      { id: 'plan', label: 'Plan', Icon: Target, n: (m.milestones || []).length },
      { id: 'team', label: 'Team', Icon: Users, n: openActions.length || employees.length, hotN: openActions.length > 0 },
      { id: 'journal', label: 'Journal', Icon: History },
      { id: 'brief', label: 'Brief', Icon: FileText },
      ...(autopilot.api?.advisor ? [{ id: 'advisor', label: 'Advisor', Icon: MessagesSquare }] : []),
    ];
    return (
      <div className="ap flex-1 min-h-0" data-testid="autopilot-floor" data-layout={layout} ref={setRootEl}>
        <style>{CSS}</style>
        <div className="ap-wrap">
          <header className="ap-top">
            <div className="ap-top-row">
              <div className="ap-top-title">
                <h1 dir="auto" title={m.title}>{m.title}</h1>
                <div className="ap-top-meta">
                  <span className="ap-chip" data-s={m.status} style={{ minHeight: 18, padding: '0 7px', fontSize: 10.5 }}><i />{STATUS[m.status] || m.status}</span>
                  <span>{meta}</span>
                </div>
              </div>
              <div className="ap-top-actions">
                {primary}
                <button className="ap-btn icon" onClick={() => setMenu(true)} aria-label="More actions" aria-haspopup="dialog" data-testid="autopilot-more"><MoreHorizontal size={18} /></button>
              </div>
            </div>
            <div className="ap-tabs" role="tablist" aria-label="Mission sections">
              {PTABS.map(({ id, label, Icon, n, hot, hotN }) => (
                <button key={id} role="tab" aria-selected={ptab === id} className="ap-tab" onClick={() => goPhoneTab(id)}>
                  <Icon size={15} />{label}{hot ? <em data-hot>!</em> : n ? <em data-hot={hotN || undefined}>{n}</em> : null}
                </button>
              ))}
            </div>
          </header>
          {notes}
          {extendCard}
          {ptab === 'overview' && (
            <>
              {decision}
              <NeedsYou actions={openActions} />
              <div className="ap-chips">{flagChips}</div>
              {kpis}
              {liveCard}
              {finalCard}
              {live && started && <NextUp m={m} now={now} onAll={() => goPhoneTab('schedule')} />}
              {runs[0] && (
                <div className="ap-card" style={{ '--ap-cp': '12px' }}>
                  <div className="ap-h" style={{ paddingInline: 4 }}><ScrollText size={14} />Latest report<button className="ap-link ap-h-aside" onClick={() => goPhoneTab('reports')}>All {runs.length}<ChevronRight size={13} /></button></div>
                  <RunItem r={runs[0]} open={!openRuns.has(runs[0].id)} onToggle={() => toggleRun(runs[0].id)} onOpenChat={onOpenChat} account={account} />
                </div>
              )}
              <AccountCard account={account} onRefresh={autopilot.refreshAccount} pace={live ? p : null} compact />
            </>
          )}
          {ptab === 'reports' && <div className="ap-card ap-records" style={{ '--ap-cp': '8px 12px' }}>{reportsList}</div>}
          {ptab === 'schedule' && <div className="ap-card"><div className="ap-h"><CalendarClock size={14} />Planned sessions</div><Timeline m={m} tasks={tasks} now={now} bare /></div>}
          {ptab === 'plan' && <div className="ap-card">{planBody}</div>}
          {ptab === 'team' && (
            <>
              <NeedsYou actions={openActions} full />
              <TeamCard employees={employees} statuses={statuses} onShowCompany={onShowCompany} />
              <AccountCard account={account} onRefresh={autopilot.refreshAccount} pace={live ? p : null} />
              {archive.length > 0 && <Archive list={archive} onExport={doExport} busy={busy} compact />}
            </>
          )}
          {ptab === 'journal' && <div className="ap-card">{journalBody}</div>}
          {ptab === 'brief' && <div className="ap-card">{briefBody}</div>}
          {ptab === 'advisor' && advisorBody}
        </div>
        {editSheet}
        {menu && (
          <Sheet title="Mission actions" icon={MoreHorizontal} narrow onClose={() => { setMenu(false); setConfirmStop(false); }} testid="autopilot-actions">
            {!confirmStop ? (
              <div className="ap-menu">
                {live && m.status !== 'paused' && <button onClick={() => act('pause')} disabled={!!busy}><Pause /><span>Pause<small>No new runs start; the current run finishes.</small></span></button>}
                {live && m.status === 'paused' && <button onClick={() => act('resume')} disabled={!!busy}><Play /><span>Resume</span></button>}
                {live && started && m.status !== 'finishing' && <button onClick={() => act('finish')} disabled={!!busy}><Flag /><span>Finish now<small>End now and let aminDamon write the final report.</small></span></button>}
                {live && <button onClick={() => { setMenu(false); setEditing(true); }}><Pencil /><span>Edit mission<small>Budget, time, power, limits or the brief.</small></span></button>}
                <button onClick={() => doExport()} disabled={busy === 'export:'}><Download /><span>Export<small>The mission and every report as Markdown.</small></span></button>
                {onShowCompany && <button onClick={() => { setMenu(false); onShowCompany(); }}><Users /><span>Company view</span></button>}
                {!live && <button onClick={() => { setMenu(false); setNewMission(true); }}><Rocket /><span>New mission</span></button>}
                {live && <><hr /><button className="danger" onClick={() => setConfirmStop(true)} disabled={!!busy}><Square /><span>Stop mission<small>Ends without a final report.</small></span></button></>}
              </div>
            ) : (
              <div>
                <div className="text-[15px] text-text font-semibold">Stop this mission for good?</div>
                <div className="ap-hint">It ends at once, without a final report, and cannot be undone. To get a final report, use “Finish now”.</div>
                <div className="grid gap-2 mt-4">
                  <button className="ap-btn lg solid-danger" onClick={() => act('stop')} disabled={!!busy}><Square size={15} />Stop for good</button>
                  <button className="ap-btn lg" onClick={() => setConfirmStop(false)}>Keep it running</button>
                </div>
              </div>
            )}
          </Sheet>
        )}
      </div>
    );
  }

  // ── tablet / desk ──
  const TABS = [
    { id: 'reports', label: 'Reports', Icon: ScrollText, n: runs.length },
    { id: 'plan', label: 'Plan & milestones', Icon: Target, n: (m.milestones || []).length },
    { id: 'journal', label: 'Journal', Icon: History, n: (m.log || []).length },
    { id: 'brief', label: 'Brief', Icon: FileText },
    ...(autopilot.api?.advisor ? [{ id: 'advisor', label: 'Advisor', Icon: MessagesSquare }] : []),
  ];
  const activeTab = TABS.some((t) => t.id === tab) ? tab : 'reports';
  const records = (
    <div className="ap-card ap-records">
      <div className="ap-tabs" role="tablist" aria-label="Mission records">
        {TABS.map(({ id, label, Icon, n }) => (
          <button key={id} role="tab" aria-selected={activeTab === id} className="ap-tab" onClick={() => setTab(id)}>
            <Icon size={14} />{label}{n ? <em>{n}</em> : null}
          </button>
        ))}
      </div>
      {activeTab === 'reports' && reportsList}
      {activeTab === 'plan' && planBody}
      {activeTab === 'journal' && journalBody}
      {activeTab === 'brief' && briefBody}
      {activeTab === 'advisor' && advisorBody}
    </div>
  );
  const sideCards = (
    <>
      <Timeline m={m} tasks={tasks} now={now} />
      <AccountCard account={account} onRefresh={autopilot.refreshAccount} pace={live ? p : null} />
      <TeamCard employees={employees} statuses={statuses} onShowCompany={onShowCompany} />
      {archive.length > 0 && <Archive list={archive} onExport={doExport} busy={busy} compact />}
    </>
  );

  return (
    <div className="ap flex-1 min-h-0" data-testid="autopilot-floor" data-layout={layout} ref={setRootEl}>
      <style>{CSS}</style>
      <div className="ap-wrap">
        <header className="ap-top">
          <div className="ap-top-row">
            <div className="ap-icon">{m.status === 'completed' ? <Flag size={20} /> : <Rocket size={20} />}</div>
            <div className="ap-top-title">
              <h1 dir="auto" title={m.title}>{m.title}</h1>
              <div className="ap-top-meta"><span>{meta}</span>{m.briefName && <span dir="auto">· {m.briefName}</span>}</div>
            </div>
            <div className="ap-top-actions">
              {live && started && m.status !== 'finishing' && <button className="ap-btn" disabled={!!busy} onClick={() => act('finish')} title="End now and let aminDamon write the final report"><Flag size={14} />Finish now</button>}
              {live && <button className="ap-btn" disabled={!!busy} onClick={() => setEditing(true)}><Pencil size={14} />Edit</button>}
              <button className="ap-btn" disabled={busy === 'export:'} onClick={() => doExport()} title="Save the mission and every report as Markdown"><Download size={14} />Export</button>
              {live && !confirmStop && <button className="ap-btn danger" disabled={!!busy} onClick={() => setConfirmStop(true)} title="End without a final report"><Square size={13} />Stop</button>}
              {live && confirmStop && <><button className="ap-btn solid-danger" onClick={() => act('stop')}><Square size={13} />Stop for good</button><button className="ap-btn icon" onClick={() => setConfirmStop(false)} aria-label="Cancel stop"><X size={14} /></button></>}
              {primary}
            </div>
          </div>
          <div className="ap-chips"><span className="ap-chip" data-s={m.status}><i />{STATUS[m.status] || m.status}</span>{flagChips}</div>
        </header>
        {notes}
        {extendCard}
        {decision}
        <NeedsYou actions={openActions} full={layout === 'desk'} />
        <motion.div initial={reduced ? false : { opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }}>{kpis}</motion.div>
        {layout === 'desk' ? (
          <div className="ap-cols">
            <div className="ap-col">
              {liveCard}
              {finalCard}
              {records}
            </div>
            <div className="ap-col side">{sideCards}</div>
          </div>
        ) : (
          <>
            {liveCard}
            {finalCard}
            <div className="ap-tgrid">{sideCards}</div>
            {records}
          </>
        )}
      </div>
      {editSheet}
    </div>
  );
}

function Archive({ list, onExport, busy, compact = false }) {
  const [open, setOpen] = useState(null);
  return (
    <div className="ap-card">
      <div className="ap-h"><History size={14} />Earlier missions<span className="ap-h-aside">{list.length}</span></div>
      {list.map((m) => (
        <div key={m.id} className="ap-row" style={{ flexDirection: 'column', alignItems: 'stretch' }}>
          <div className="flex items-center gap-2">
            {m.status === 'completed' ? <CheckCircle2 size={14} className="shrink-0" style={{ color: 'var(--ap-good)' }} /> : <XCircle size={14} className="shrink-0 text-text-mute" />}
            <button className="min-w-0 flex-1 text-start text-text truncate hover:underline" dir="auto" onClick={() => setOpen(open === m.id ? null : m.id)} aria-expanded={open === m.id}>{m.title}</button>
            <button className="text-text-mute hover:text-text" title="Export as Markdown" aria-label="Export as Markdown" disabled={busy === `export:${m.id}`} onClick={() => onExport(m.id)}><Download size={14} /></button>
          </div>
          <div className="text-[11px] text-text-mute ps-6">{when(m.startedAt || m.createdAt)} · {m.status} · {fmtTok(m.usage?.total)} tokens</div>
          {open === m.id && <div className={`mt-2 ${compact ? 'max-h-72' : 'max-h-96'} overflow-auto rounded-lg border border-border p-3`}><Md>{m.final?.report || '_No final report._'}</Md></div>}
        </div>
      ))}
    </div>
  );
}
