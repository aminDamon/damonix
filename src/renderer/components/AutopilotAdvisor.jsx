import React, { useCallback, useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { MessagesSquare, Send, Paperclip, Loader2, RotateCcw, FileText, Download, Check, X, Wand2, AlertTriangle, Eye, Archive } from 'lucide-react';
import { fmtTok, fmtHours } from '../lib/autopilotFormat.js';

/* ──────────────────────────────────────────────────────────────────────────
   AdvisorChat — a plain chat inside the Autopilot panel (main:
   autopilot-advisor.js). The user talks a mission through before starting
   it: is my file good, how many tokens/how much time/which power, write the
   brief with me. The advisor is read-only (it can look at the project, never
   changes it). When it proposes the mission settings, a card offers "Apply"
   (to the mission form, or to the live mission) and "Save .md".
   ────────────────────────────────────────────────────────────────────────── */

const CSS = `
.adv {
  --adv-gap: var(--ap-s3);
  --adv-bubble: var(--ap-r-md);
  --adv-user: color-mix(in srgb, var(--accent) 10%, var(--surface));
  --adv-rule: color-mix(in srgb, var(--accent) 27%, var(--border));
  display: flex; flex-direction: column; min-width: 0; min-height: 0; gap: var(--adv-gap);
  container: advisor / inline-size;
}
.ap-records .adv { padding: 0; border: 0; background: transparent }
.adv-head {
  display: grid; grid-template-columns: auto minmax(0,1fr) auto; align-items: start;
  gap: var(--ap-s2); padding-bottom: var(--ap-s3); border-bottom: 1px solid var(--line);
}
.adv-head > svg { grid-column: 1; margin-top: 2px; color: var(--ap-accent-ink) }
.adv-head .ap-input { grid-column: 2; justify-self: start; max-width: 100%; width: auto; font-size: 12px }
.adv-head > button { grid-column: 3; grid-row: 1 }
.adv-ctx {
  display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px;
  padding: 4px 8px; border-radius: var(--ap-r-sm); background: var(--ap-well);
  color: var(--ap-muted); font-size: var(--ap-meta);
}
.adv-ctx .ap-meter { width: 52px; height: 4px; flex: none }
.adv-ctx button { padding-inline: var(--ap-s2); border-radius: 6px; color: var(--ap-secondary); background: var(--surface) }
.adv-list { display: flex; flex-direction: column; align-items: stretch; gap: var(--adv-gap); min-height: 120px; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable; padding: 4px }
.adv-msg {
  min-width: 0; max-width: 94%; flex: none; padding: 10px 14px; border-radius: var(--adv-bubble);
  font-size: var(--ap-body); line-height: 1.65; color: var(--text); overflow-wrap: anywhere; user-select: text;
}
.adv-msg.user { align-self: flex-end; background: var(--adv-user); box-shadow: inset 0 0 0 1px var(--adv-rule); border-bottom-right-radius: 4px; white-space: pre-wrap }
.adv-msg.assistant { align-self: flex-start; background: var(--ap-well); border-bottom-left-radius: 4px }
.adv-msg.assistant:has(.adv-prop) { width: min(94%, 58ch) }
.adv-msg.error { align-self: stretch; color: var(--ap-error); background: color-mix(in srgb, var(--error) 8%, var(--surface)) }
.adv-msg .ap-md { line-height: 1.7 }
.adv-att {
  display: inline-flex; align-items: center; gap: 4px; max-width: 100%; margin-top: var(--ap-s1);
  padding: 3px 8px; border: 1px solid var(--border); border-radius: var(--ap-r-sm);
  background: var(--surface); color: var(--ap-secondary); font-size: var(--ap-meta); white-space: normal;
}
.adv-att svg { flex: none }
.adv-att[title] { border-style: dashed; background: transparent; color: var(--ap-muted) }
.adv-sep { display: flex; align-items: center; gap: var(--ap-s2); color: var(--ap-muted); font-size: var(--ap-meta); text-align: center }
.adv-sep::before, .adv-sep::after { content: ''; flex: 1; height: 1px; background: var(--border) }
.adv-prop { margin-top: var(--ap-s3); padding: var(--ap-s4); border: 1px solid var(--adv-rule); border-inline-start: 3px solid var(--ap-accent-ink); border-radius: var(--ap-r-md); background: var(--surface) }
.adv-prop dl { display: grid; grid-template-columns: fit-content(40%) minmax(0,1fr); gap: 5px var(--ap-s4); margin-block: var(--ap-s3); padding-block: var(--ap-s3); border-block: 1px solid var(--line); font-size: 12px }
.adv-prop dt { color: var(--ap-muted) }
.adv-prop dd { color: var(--text); font-weight: 550; margin: 0 }
.adv-comp { display: flex; flex-direction: column; gap: var(--ap-s2); padding-top: var(--ap-s3); border-top: 1px solid var(--line) }
.adv-comp textarea { resize: none; min-height: 66px; max-height: 160px; padding: var(--ap-s3); line-height: 1.6 }
.adv-chips { display: grid; gap: var(--ap-s2) }
.adv-chip { padding: 6px 10px; text-align: start; border: 1px solid var(--line); border-radius: var(--ap-r-sm); color: var(--ap-secondary); font-size: 12px }
.adv-chip:enabled:hover { border-color: var(--adv-rule) }
.adv[data-over] { outline: 2px dashed var(--border-focus); outline-offset: -3px }
@container advisor (min-width: 540px) {
  .adv-head { grid-template-columns: auto minmax(0,1fr) auto auto }
  .adv-head .ap-input { grid-column: 3; grid-row: 1 }
  .adv-head > button { grid-column: 4 }
}
`;

// Text files the advisor can read (as text). Binary files (PDF, images, Office) are not supported here.
const TEXT_FILE = /\.(md|markdown|txt|text|json|jsonc|ya?ml|toml|ini|cfg|conf|csv|tsv|xml|html?|css|scss|less|js|jsx|mjs|cjs|ts|tsx|py|rs|go|java|kt|swift|c|h|cpp|hpp|cs|rb|php|sql|sh|ps1|bat|gradle|prisma|graphql|gql|vue|svelte|dart|lua|r|tex|log)$/i;
const MAX_FILES = 6;
const MAX_FILE_BYTES = 480000;
const readText = (file) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result || '')); r.onerror = () => reject(new Error(`Could not read ${file.name}.`)); r.readAsText(file); });
const fmtK = (n) => (n >= 1000 ? `${Math.round(n / 1000)}K` : String(n || 0));

const STARTERS = [
  'Is the mission file in the form good for Autopilot? What is missing?',
  'Help me write a mission file. Ask me what you need.',
  'How many tokens, how much time and which power do I need?',
  'How much of my weekly Claude limit will this take?',
];

function useAdvisor(ap, projectPath, providerName) {
  const adv = ap?.advisor;
  const [st, setSt] = useState(null);
  const [error, setError] = useState('');
  const cur = useRef(projectPath);
  cur.current = projectPath;
  const reload = useCallback(async () => {
    if (!adv || !projectPath) { setSt(null); return; }
    const r = await adv.get(projectPath).catch((err) => ({ ok: false, error: err.message }));
    if (cur.current !== projectPath) return;
    if (r?.ok) { setSt(r.advisor); setError(''); } else setError(r?.error || 'The advisor is not available.');
  }, [adv, projectPath, providerName]);
  useEffect(() => { setSt(null); reload(); }, [reload]);
  useEffect(() => {
    if (!adv?.onChanged) return undefined;
    return adv.onChanged((d) => {
      const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
      if (!d?.projectPath || norm(d.projectPath) === norm(cur.current)) reload();
    });
  }, [adv, reload]);
  const wrap = (fn) => async (...a) => {
    if (!adv || !projectPath) return { ok: false, error: 'The advisor is only available in the desktop app.' };
    const r = await fn(...a).catch((err) => ({ ok: false, error: err.message }));
    if (r?.advisor) setSt(r.advisor);
    if (!r?.ok) setError(r?.error || 'That did not work.'); else setError('');
    return r;
  };
  return {
    st, error, reload, available: !!adv,
    send: wrap((msg) => adv.send(projectPath, msg)),
    setModel: wrap((model) => adv.setModel(projectPath, model)),
    reset: wrap(() => adv.reset(projectPath)),
    compact: wrap(() => adv.compact(projectPath)),
    apply: wrap((id, target) => adv.apply(projectPath, id, target)),
    save: wrap((id) => adv.save(projectPath, id)),
  };
}

function Elapsed({ since }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  return <span>{Math.max(0, Math.round((now - since) / 1000))}s</span>;
}

function Proposal({ msg, live, onApply, onSave, busy }) {
  const p = msg.proposal;
  const [confirm, setConfirm] = useState(false);
  const rows = [
    p.title && ['Title', p.title],
    p.budgetTokens && ['Tokens', fmtTok(p.budgetTokens)],
    p.durationHours && ['Time', fmtHours(p.durationHours)],
    p.power && ['Power', p.power],
    p.maxWeeklyPct !== undefined && ['Weekly cap', p.maxWeeklyPct ? `${p.maxWeeklyPct}% of the weekly limit` : 'none'],
    p.fiveHourGuard !== undefined && ['5-hour guard', p.fiveHourGuard ? `${p.fiveHourGuard}%` : 'off'],
    p.brief && ['File', `${p.briefName || 'mission.md'} · ${p.brief.length.toLocaleString()} chars`],
  ].filter(Boolean);
  return (
    <div className="adv-prop" data-testid="advisor-proposal">
      <div className="flex items-center gap-2 text-[14px] font-semibold text-text"><Wand2 size={12} style={{ color: 'var(--ap-accent-ink)' }} />Proposed mission settings</div>
      <dl>{rows.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd dir="auto">{v}</dd></React.Fragment>)}</dl>
      {p.brief && (
        <details className="mb-2">
          <summary className="cursor-pointer text-[11px] text-text-dim inline-flex items-center gap-1"><Eye size={11} />Preview the file</summary>
          <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-border p-2.5 ap-md" dir="auto"><Markdown>{p.brief}</Markdown></div>
        </details>
      )}
      {msg.applied
        ? <div className="flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--ap-good)' }}><Check size={12} />Applied {msg.applied.how === 'mission' ? 'to the mission' : 'to the form'}{p.brief && <button className="ap-btn ml-auto" disabled={busy} onClick={() => onSave(msg.id)}><Download size={12} />Save .md…</button>}</div>
        : (
          <div className="flex flex-wrap gap-1.5 items-center">
            {!confirm && <button className="ap-btn primary" disabled={busy} onClick={() => (live ? setConfirm(true) : onApply(msg.id, 'form'))} data-testid="advisor-apply"><Check size={12} />{live ? 'Apply to the mission' : 'Apply to the form'}</button>}
            {confirm && <><span className="text-[11px] text-text-dim">Change the running mission?</span><button className="ap-btn primary" disabled={busy} onClick={() => { setConfirm(false); onApply(msg.id, 'mission'); }}><Check size={12} />Yes, apply</button><button className="ap-btn" onClick={() => setConfirm(false)}><X size={12} /></button></>}
            {p.brief && <button className="ap-btn" disabled={busy} onClick={() => onSave(msg.id)} title="Save the proposed mission file (you pick where)"><Download size={12} />Save .md…</button>}
          </div>
        )}
      {!msg.applied && <div className="text-[10.5px] text-text-mute mt-1.5">{live ? 'Nothing changes until you apply it.' : 'Fills the form; you still press “Check & start”.'}</div>}
    </div>
  );
}

/**
 * props: ap (window.damon.autopilot), projectPath, draft (current form values or null), live (a mission is running),
 * onApplyToForm(proposal), maxHeight (list height).
 */
export default function AdvisorChat({ providerName = 'Claude', ap, projectPath, draft = null, live = false, onApplyToForm, maxHeight = 460 }) {
  const a = useAdvisor(ap, projectPath, providerName);
  const [text, setText] = useState('');
  const [atts, setAtts] = useState([]);
  const [over, setOver] = useState(false);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState('');
  const listRef = useRef(null);
  const fileRef = useRef(null);
  const msgs = a.st?.messages || [];
  const busy = !!a.st?.busy || sending;

  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight; }, [msgs.length, busy]);

  if (!a.available) return null;

  /** Files from the picker or a drop: text files only, at most MAX_FILES per message. */
  const pick = async (fileList) => {
    const files = [...(fileList || [])];
    if (!files.length) return;
    const skipped = [];
    const add = [];
    for (const f of files) {
      if (!TEXT_FILE.test(f.name)) { skipped.push(`${f.name} (not a text file)`); continue; }
      if (f.size > MAX_FILE_BYTES) { skipped.push(`${f.name} (too large)`); continue; }
      try { add.push({ name: f.name, text: await readText(f) }); } catch (err) { skipped.push(err.message); }
    }
    setAtts((cur) => {
      const merged = [...cur.filter((x) => !add.some((y) => y.name === x.name)), ...add];
      if (merged.length > MAX_FILES) skipped.push(`only ${MAX_FILES} files per message`);
      return merged.slice(0, MAX_FILES);
    });
    setNote(skipped.length ? `Not attached: ${skipped.join(', ')}.` : '');
  };

  const send = async (override) => {
    const body = (override ?? text).trim();
    if ((!body && !atts.length) || busy) return;
    setSending(true); setNote('');
    const r = await a.send({ text: body, attachments: atts, draft: draft || undefined });
    setSending(false);
    if (r?.ok) { setText(''); setAtts([]); }
  };

  const apply = async (id, target) => {
    const r = await a.apply(id, target);
    if (r?.ok && target === 'form' && r.proposal) { onApplyToForm?.(r.proposal); setNote('Applied to the form. Check it and press “Check & start”.'); }
    if (r?.ok && target === 'mission') setNote('Applied to the mission.');
  };
  const save = async (id) => {
    const r = await a.save(id);
    if (r?.ok && r.path) setNote(`Saved to ${r.path}`);
  };

  const models = a.st?.models || [];
  const ctx = a.st?.context;
  const compactAt = a.st?.compactAt || 60000;
  const memIdx = a.st?.memory?.upTo ? msgs.findIndex((m) => m.id === a.st.memory.upTo) : -1;
  const compacting = a.st?.busy?.what === 'compact';
  return (
    <div
      className="ap-card adv" data-testid="autopilot-advisor" data-over={over || undefined}
      onDragOver={(e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(false); }}
      onDrop={(e) => { e.preventDefault(); setOver(false); if (!busy) pick(e.dataTransfer.files); }}
    >
      <style>{CSS}</style>
      <div className="adv-head">
        <MessagesSquare size={15} style={{ color: 'var(--ap-accent-ink)' }} />
        <div className="min-w-0 flex-1">
          <div className="text-[16px] font-semibold text-text">Advisor</div>
          <div className="text-[10.5px] text-text-mute leading-snug">Talk your mission through before you start. It only reads your project, never changes it.</div>
        </div>
        {models.length > 0 && (
          <select className="ap-input" value={a.st?.model || ''} disabled={busy} onChange={(e) => a.setModel(e.target.value || null)} aria-label="Advisor model" title="Model of the advisor">
            <option value="">{`Default${a.st?.defaultModel ? ` (${(models.find((m) => m.id === a.st.defaultModel) || {}).label || a.st.defaultModel})` : ''}`}</option>
            {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        )}
        {msgs.length > 0 && <button className="ap-btn" style={{ padding: '4px 7px' }} disabled={busy} onClick={() => a.reset()} title="Start a new conversation"><RotateCcw size={12} /></button>}
      </div>
      {(ctx || a.st?.memory) && (
        <div className="adv-ctx" title={`The advisor's working memory. Past ${fmtK(compactAt)} tokens it writes a summary of the chat and continues from it (decisions, numbers, the brief and your files are kept), so long chats stay fast and cheap.`}>
          {ctx && <><span>Context {fmtK(ctx.tokens)}</span><div className="ap-meter" data-warn={ctx.tokens >= compactAt * 0.8 || undefined}><i style={{ width: `${Math.min(100, (ctx.tokens / compactAt) * 100)}%` }} /></div><span>compacts at {fmtK(compactAt)}</span></>}
          {a.st?.memory && <span>· summary of earlier messages in use</span>}
          {a.st?.live && msgs.length > 1 && <button className="ml-auto inline-flex items-center gap-1 hover:text-text" disabled={busy} onClick={() => a.compact()} title="Summarise the chat now and continue from the summary"><Archive size={10} />Compact</button>}
        </div>
      )}

      <div className="adv-list" ref={listRef} style={{ maxHeight }}>
        {!msgs.length && (
          <div className="py-2">
            <div className="text-[11.5px] text-text-dim mb-2">Ask anything about the mission, or start with:</div>
            <div className="adv-chips">{STARTERS.map((s) => s.replace('Claude', providerName)).map((s) => <button key={s} className="adv-chip" disabled={busy} onClick={() => send(s)}>{s}</button>)}</div>
          </div>
        )}
        {msgs.map((m, i) => (
          <React.Fragment key={m.id}>
          <div className={`adv-msg ${m.role}`} dir="auto">
            {m.role === 'assistant' ? <div className="ap-md"><Markdown>{m.text}</Markdown></div> : m.role === 'error' ? <span className="inline-flex gap-1.5"><AlertTriangle size={12} className="mt-0.5 shrink-0" />{m.text}</span> : m.text}
            {(m.attachments || []).length > 0 && <div className="flex flex-wrap gap-1">{m.attachments.map((f) => <span key={f.name} className="adv-att" title={f.dropped ? 'Older file: its text is no longer kept (it is in the advisor\'s summary)' : undefined}><FileText size={10} />{f.name} · {f.chars.toLocaleString()} chars{f.dropped ? ' · summarised' : ''}</span>)}</div>}
            {m.role === 'assistant' && m.proposal && <Proposal msg={m} live={live} onApply={apply} onSave={save} busy={busy} />}
          </div>
          {i === memIdx && <div className="adv-sep">earlier messages are summarised for the advisor</div>}
          </React.Fragment>
        ))}
        {busy && <div className="adv-msg assistant text-text-dim inline-flex items-center gap-2"><Loader2 size={12} className="animate-spin" />{compacting ? 'Summarising the chat to keep it lean…' : 'Thinking…'} {a.st?.busy?.since && <Elapsed since={a.st.busy.since} />}</div>}
      </div>

      <div className="adv-comp">
        {atts.length > 0 && <div className="flex flex-wrap gap-1">{atts.map((f) => <span key={f.name} className="adv-att"><FileText size={10} />{f.name} · {f.text.length.toLocaleString()} chars<button onClick={() => setAtts((cur) => cur.filter((x) => x.name !== f.name))} aria-label={`Remove ${f.name}`}><X size={10} /></button></span>)}</div>}
        <textarea
          className="ap-input" dir="auto" rows={2} value={text} disabled={busy} data-testid="advisor-input"
          placeholder={draft?.brief ? 'Ask about the mission file in the form, or anything else…' : 'Describe what you want to build, or ask a question…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); } }}
        />
        <div className="flex items-center gap-2">
          <button className="ap-btn" style={{ padding: '4px 8px' }} disabled={busy} onClick={() => fileRef.current?.click()} title={`Attach up to ${MAX_FILES} text files (.md, .txt, .json, code…) — or drop them on the chat`}><Paperclip size={12} /></button>
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { pick(e.target.files); e.target.value = ''; }} data-testid="advisor-file" />
          <span className="text-[10.5px] text-text-mute flex-1 leading-snug">{draft?.brief ? 'The advisor sees the form (file, tokens, time, power).' : 'Enter to send · Shift+Enter new line · drop files here'}</span>
          <button className="ap-btn primary" disabled={busy || (!text.trim() && !atts.length)} onClick={() => send()} data-testid="advisor-send">{busy ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}Send</button>
        </div>
        {(note || a.error) && <div className={`text-[11px] ${a.error ? 'text-error' : 'text-text-dim'}`} dir="auto">{a.error || note}</div>}
      </div>
    </div>
  );
}
