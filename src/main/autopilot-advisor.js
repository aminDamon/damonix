'use strict';
/**
 * Autopilot advisor: a plain chat inside the Autopilot panel, before (and during) a mission. The user talks it through:
 * is my Markdown file good, how many tokens / how much time / which power, help me write the brief. The advisor only
 * advises: read-only tools (Read/Grep/Glob) on the project, no MCP, no browser, never edits files. It may PROPOSE the
 * mission settings (brief, title, budget, time, power, weekly-limit cap); the app shows the proposal as a card and the
 * user applies it to the mission form (or to the live mission) or saves the brief as a .md file. Nothing is applied
 * without the user's click.
 *
 * One persistent agent process per project (manager session `autopilot-advisor:<projectKey>`, agent `advisor`), the
 * model the user picked.
 *
 * CONTEXT MANAGEMENT: the process keeps the conversation. Every turn sends the app's facts (small), the mission form only
 * when it changed, the user's text and attached files. When the process context passes COMPACT_AT tokens, the advisor
 * writes a summary of the chat (decisions, numbers, the brief, attached files) and the process is stopped; the next
 * message starts a fresh process from that summary + the latest messages (+ the text of their files, within a budget).
 * The same primer is used after an app restart or a model change. Only the newest KEEP_FILES attachment texts are stored.
 *
 * Persisted in the per-account store under `autopilotAdvisor`:
 *   { [projectKey]: { projectPath, model, messages, memory: null|{ summary, upTo, at }, context: null|{ tokens, window, at } } }
 *   message = { id, role: 'user'|'assistant'|'error', text, at, attachments?: [{ name, text, chars? }], proposal?, applied?, model? }
 */
const { randomUUID } = require('crypto');

const STORE_KEY = 'autopilotAdvisor';
const SID_PREFIX = 'autopilot-advisor:';
const AGENT_ID = 'advisor';
const LIMITS = {
  MESSAGES: 120, TEXT: 20000, REPLY: 60000, DRAFT_BRIEF: 30000, TIMEOUT_MS: 15 * 60000,
  FILES: 6, ATTACH: 120000, ATTACH_TOTAL: 200000, KEEP_FILES: 8, // attachments: per message, per file, all together; texts kept
  REPLAY: 24000, REPLAY_ATTACH: 40000, // what a fresh process gets of the latest messages / of their attached files (chars)
  COMPACT_AT: 60000, SUMMARY: 16000, // the process context (tokens) that triggers a summary; the summary's size (chars)
};

const ADVISOR_PROMPT = `You are the Autopilot ADVISOR of the Damonix desktop app. You only advise: you talk with the user BEFORE (or during) an
Autopilot mission so the mission is set up well. You never build anything and never change files (your tools are
read-only: Read, Grep, Glob on the project folder; use them when it helps, e.g. to see whether the folder is empty, what
stack it uses, or to read a file the user mentions).

HOW AUTOPILOT WORKS (explain it plainly when relevant):
- The user gives aminDamon (the director agent) ONE Markdown mission file, a token budget for the WHOLE mission, a time
  (1 hour to 90 days) and a power level. Optionally a cap on the share of the user's WEEKLY Claude limit, and a 5-hour
  guard (no new work session starts while the account's 5-hour window is at least that % used; default 80%).
- Tokens are counted as input + output + cache-write tokens of every agent (cache reads are not counted, but they do
  count toward the Claude subscription limits, which is why the weekly-limit share is measured separately).
- First an ASSESSMENT: aminDamon judges whether the time and tokens fit the brief. If not, the mission waits for the user.
- Then he works like a senior team: understand → foundation (structure, tooling) → design system → data/API → features in
  thin vertical slices (each built, tested and reviewed) → hardening → handover. He hires staff only if needed, installs
  skills and MCP servers himself, and spreads his work sessions over the time. Nothing asks the user after the assessment.
- Pacing: he plans to end at about 93% of the budget (a reserve is kept for the final report); the budget is released
  over the time, so he cannot burn most of it at the start. The work ends a little before the deadline so the final
  report is on time.
- Power: low = Haiku/Sonnet, cheapest; medium (default) = Sonnet, Opus only for the hard parts; high = Opus with high
  effort for planning, architecture, design system, core features and reviews (roughly 1.5-2x the tokens of medium).
- Rough sizes (tokens as counted above): a focused change of 1-3 files 100K-300K; one feature slice with tests and review
  300K-1M; a small app from zero 3M-10M; native/desktop stacks (Rust, Tauri, mobile) and strict quality bars cost more.
  Time: a work session is 20-60 minutes; sessions are spread out, so multi-phase products need days, not hours.
- He cannot: install system tools that need an installer or admin rights (SDKs, Rust, databases), sign code, test by
  hand on real devices, log in or pay anywhere. The app must stay open and online, and the computer must not sleep.
  Such steps should be listed for the user in the brief.

YOUR JOB:
- Talk like a calm, experienced tech lead. Be short and concrete. Answer in the user's language (Persian if they write
  Persian; keep code, file names and technical terms in English).
- When the goal is unclear, ask a FEW focused questions (at most 3-5 at once) before writing a brief: what to build or
  improve, who uses it, must-have features (MVP) vs later, stack constraints, design/language (RTL?), quality bar, what
  is out of scope, whether to commit to git and how, and what the user will do by hand.
- When you review a brief: say what is good, what is missing or risky (scope too big, open decisions, things Autopilot
  cannot do), and give the few lines to add. Recommend tokens, time, power and (if the user cares about the subscription)
  a weekly-limit cap, with a one-line reason each. Use the ACCOUNT facts you are given to translate % of the weekly limit
  into tokens; say plainly when the calibration is not measured yet.
- A good brief has: a title; an "Instructions for Autopilot" block (scope, language, decided open questions, commit
  policy, manual steps for the user); goal; scope (MVP) and out of scope; users and key flows; stack and architecture;
  design system; data model; acceptance criteria / definition of done.

PROPOSING THE MISSION (only when the user asks you to set things up / write the file, or agrees to your suggestion):
End your reply with ONE block in exactly this format (every field line is optional; include only what you propose;
leave the brief out to keep the user's current file):
MISSION_PROPOSAL
title: <short title>
budget_tokens: <integer, e.g. 2500000>
duration_hours: <integer hours, 1-2160>
power: low|medium|high
max_weekly_pct: <number or none>
five_hour_guard: <30-100 or off>
brief_name: <file-name.md>
BRIEF_BEGIN
<the complete Markdown mission file>
BRIEF_END
MISSION_PROPOSAL_END
The app shows it as a card with "Apply" and "Save .md" buttons; the user decides. Write the text of your reply before the
block; never mention the block's syntax to the user.`;

/** Split a reply into its text and the MISSION_PROPOSAL block (the last one), or proposal null. */
function parseProposal(reply) {
  const text = String(reply || '');
  const start = text.lastIndexOf('MISSION_PROPOSAL\n') >= 0 ? text.lastIndexOf('MISSION_PROPOSAL\n') : text.lastIndexOf('MISSION_PROPOSAL\r\n');
  if (start < 0) return { text: text.trim(), proposal: null };
  const endTag = text.indexOf('MISSION_PROPOSAL_END', start + 10);
  const block = text.slice(start + 'MISSION_PROPOSAL'.length, endTag < 0 ? undefined : endTag).replace(/\r\n/g, '\n');
  const before = text.slice(0, start).replace(/```\s*$/, '').trim();
  const after = endTag < 0 ? '' : text.slice(endTag + 'MISSION_PROPOSAL_END'.length).replace(/^\s*```/, '').trim();
  const p = {};
  let brief = null;
  const bi = block.indexOf('BRIEF_BEGIN');
  let head = block;
  if (bi >= 0) {
    const be = block.indexOf('BRIEF_END', bi);
    brief = block.slice(bi + 'BRIEF_BEGIN'.length, be < 0 ? undefined : be).replace(/^\n/, '').replace(/\s+$/, '');
    head = block.slice(0, bi);
  }
  for (const line of head.split('\n')) {
    const m = /^\s*([a-z_]+)\s*:\s*(.*?)\s*$/i.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase();
    const v = m[2];
    const num = (x) => { const y = Number(String(x).replace(/[,_\s]/g, '').replace(/^(\d+(?:\.\d+)?)([km])$/i, (_a, d, u) => String(Number(d) * (u.toLowerCase() === 'm' ? 1e6 : 1e3)))); return Number.isFinite(y) ? y : null; };
    if (k === 'title' && v) p.title = v.slice(0, 80);
    else if (k === 'budget_tokens') { const x = num(v); if (x) p.budgetTokens = Math.round(x); }
    else if (k === 'duration_hours') { const x = num(v); if (x) p.durationHours = Math.round(x); }
    else if (k === 'power' && ['low', 'medium', 'high'].includes(v.toLowerCase())) p.power = v.toLowerCase();
    else if (k === 'max_weekly_pct') { const x = /^(none|null|off|-|)$/i.test(v) ? null : num(v.replace('%', '')); p.maxWeeklyPct = x || null; }
    else if (k === 'five_hour_guard') { const x = /^(none|null|off|-|)$/i.test(v) ? null : num(v.replace('%', '')); p.fiveHourGuard = x || null; }
    else if (k === 'brief_name' && v) p.briefName = (/\.(md|markdown|txt)$/i.test(v) ? v : `${v}.md`).replace(/[\\/:*?"<>|]+/g, '-').slice(0, 120);
  }
  if (brief && brief.trim().length >= 20) { p.brief = brief.trim(); if (!p.briefName) p.briefName = 'mission.md'; }
  const proposal = Object.keys(p).length ? p : null;
  return { text: [before, after].filter(Boolean).join('\n\n') || (proposal ? 'Here is my proposal for the mission.' : ''), proposal };
}

const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
/** Attachments of a message (older messages stored a single `attachment`). */
const attsOf = (m) => (Array.isArray(m.attachments) ? m.attachments : m.attachment ? [m.attachment] : []);

const SUMMARY_PROMPT = `[COMPACT — a message from the app, not from the user]
This chat is getting long, so your context will be replaced by a summary you write now. Write it for yourself, to continue
the conversation without the history. Keep everything that still matters; drop small talk. Use these headings:
## The user and the goal
## The project (what you found in the folder; stack; state)
## The mission file (its current content in outline, or the full text if you wrote it and it is short; what is missing)
## Decisions and numbers (tokens, time, power, weekly cap, guard, and why)
## Open questions / next step
## Files the user attached (name and the key content of each)
At most about 1500 words. Write the summary only, no preamble, no MISSION_PROPOSAL block.`;

function createAdvisor({
  manager, // AgentManager (createSession / registry / sendToAgent / killSession / contextInfo), or () => AgentManager
  keyOf = (p) => String(p || ''),
  store = null, // electron-store-like
  provider = () => 'claude',
  models = () => [], // [{ id, label }]
  defaultModel = () => null,
  facts = () => '', // (projectPath) => text: current time, account limits, calibration, mission state
  gate = () => {}, // throws when a new task may not start (license)
  send = () => {}, // (channel, payload) to the renderer
  compactAt = LIMITS.COMPACT_AT, // context tokens of the advisor's process that trigger a compaction
  now = () => Date.now(),
  log = (...a) => console.warn('[advisor]', ...a),
} = {}) {
  const mgr = () => { const m = typeof manager === 'function' ? manager() : manager; if (!m) throw new Error('The agents are not ready yet.'); return m; };
  let data = (store && store.get(STORE_KEY)) || {};
  const busy = new Map(); // key -> { since, what: 'answer'|'compact' }
  const primed = new Set(); // keys whose agent process already has the conversation
  const draftSent = new Map(); // key -> last draft fingerprint the agent saw

  const processProviders = new Map();
  const modelField = () => provider() === 'codex' ? 'codexModel' : 'model';
  const selectedModel = (st) => st?.[modelField()] || null;

  function bind(accountStore) {
    store = accountStore;
    data = (store && store.get(STORE_KEY)) || {};
    for (const key of [...primed]) { try { mgr().killSession(SID_PREFIX + key); } catch { /* gone */ } }
    primed.clear();
    processProviders.clear();
    draftSent.clear();
  }

  const save = () => { if (store) store.set(STORE_KEY, data); };
  const stateOf = (projectPath, create = false) => {
    const key = keyOf(projectPath);
    if (!data[key] && create) data[key] = { projectPath, model: null, messages: [], memory: null, context: null };
    if (data[key]) data[key].projectPath = projectPath;
    return data[key] ? { key, st: data[key] } : { key, st: null };
  };
  const changed = (projectPath) => send('autopilot:advisor-changed', { projectPath });

  function get(projectPath) {
    const { key, st } = stateOf(projectPath);
    return {
      model: selectedModel(st),
      defaultModel: defaultModel() || null,
      messages: (st?.messages || []).map((m) => {
        const { attachment, attachments, ...rest } = m;
        const list = attsOf(m).map((x) => ({ name: x.name, chars: x.chars || (x.text || '').length, dropped: !x.text }));
        return list.length ? { ...rest, attachments: list } : rest;
      }),
      busy: busy.has(key) ? busy.get(key) : null,
      models: models(),
      // Context management, shown in the chat header.
      context: st?.context || null, // { tokens, window, at } of the advisor's process after its last turn
      compactAt,
      memory: st?.memory ? { at: st.memory.at, chars: st.memory.summary.length, upTo: st.memory.upTo } : null,
      live: primed.has(key),
    };
  }

  function stopProcess(key) {
    const sid = SID_PREFIX + key;
    try { mgr().killSession(sid); } catch { /* not running */ }
    try { mgr().registry.clearSession(sid); } catch { /* ignore */ }
    try { mgr().forgetResumeId?.(sid, AGENT_ID); } catch { /* ignore */ }
    if (provider() === 'codex' || processProviders.get(key) === 'codex') {
      try { mgr().forgetResumeId?.(sid, `${AGENT_ID}::codex`); } catch { /* ignore */ }
    }
    processProviders.delete(key);
    primed.delete(key);
    draftSent.delete(key);
  }

  function setModel(projectPath, model) {
    const list = models();
    const id = model ? String(model) : null;
    if (id && list.length && !list.some((m) => m.id === id)) throw new Error('Unknown model.');
    const { key, st } = stateOf(projectPath, true);
    if (busy.has(key)) throw new Error('Wait until the advisor has answered.');
    if (selectedModel(st) === id) return get(projectPath);
    st[modelField()] = id;
    st.context = null;
    stopProcess(key); // the next message starts a process with the new model: summary + recent messages
    save();
    changed(projectPath);
    return get(projectPath);
  }

  function reset(projectPath) {
    const { key, st } = stateOf(projectPath);
    if (busy.has(key)) throw new Error('Wait until the advisor has answered.');
    if (st) { st.messages = []; st.memory = null; st.context = null; save(); }
    stopProcess(key);
    changed(projectPath);
    return get(projectPath);
  }

  async function ensureAgent(projectPath, key, model, selectedProvider) {
    if (!['claude', 'codex'].includes(selectedProvider)) throw new Error('The Autopilot advisor requires Claude Code or Codex.');
    const sid = SID_PREFIX + key;
    const manager = mgr();
    if (processProviders.get(key) === selectedProvider && manager.sessions && manager.sessions.has(sid) && manager.registry.dynamicDef(sid, AGENT_ID)) return sid;
    stopProcess(key);
    await manager.createSession(sid, projectPath);
    processProviders.set(key, selectedProvider);
    const prompt = selectedProvider === 'codex' ? ADVISOR_PROMPT
      .replaceAll('Claude', 'Codex')
      .replace(/- Power: low = Haiku[\s\S]*?(?=\n- Rough sizes)/, '- Power: low uses the cheapest available model, medium uses a standard model and high uses the strongest model with high effort for hard tasks.')
      : ADVISOR_PROMPT;
    manager.registry.register(sid, { id: AGENT_ID, role: 'the Autopilot advisor (read-only consultant)', prompt, tools: ['Read', 'Grep', 'Glob'], project: false, model: model || null, effort: 'medium' });
    return sid;
  }

  /** Messages after the summary (or all of them when there is none). */
  function sinceMemory(st, messages) {
    const mem = st.memory;
    if (!mem) return messages;
    const i = messages.findIndex((m) => m.id === mem.upTo);
    return i >= 0 ? messages.slice(i + 1) : messages.filter((m) => m.at > mem.at);
  }

  /**
   * What a FRESH process is given (after a restart, a model change or a compaction): the summary it wrote, then the
   * newest messages since it (verbatim up to a budget), with the text of their attached files (newest first, up to a
   * budget; older files by name only).
   */
  function primer(st, earlier) {
    const parts = [];
    if (st.memory) parts.push(`[SUMMARY OF THIS CHAT SO FAR — written by you when the chat was compacted]\n${st.memory.summary}`);
    const msgs = sinceMemory(st, earlier).filter((m) => m.role !== 'error');
    if (!msgs.length) return parts.join('\n\n');
    const out = [];
    let left = LIMITS.REPLAY;
    let attLeft = LIMITS.REPLAY_ATTACH;
    for (const m of msgs.slice().reverse()) {
      const who = m.role === 'user' ? 'USER' : 'YOU (advisor)';
      let body = clip(m.text, Math.min(4000, Math.max(0, left)));
      for (const a of attsOf(m)) {
        if (a.text && a.text.length <= attLeft) { body += `\n[attached file ${a.name}]\n<<<\n${a.text}\n>>>`; attLeft -= a.text.length; }
        else body += `\n[attached file ${a.name}, ${a.chars || (a.text || '').length} chars — not repeated here; ask the user to attach it again if you need it]`;
      }
      if (m.proposal) body += '\n[you proposed mission settings here]';
      left -= Math.min(body.length, 4000) + 20;
      if (left < 0 && out.length) { out.push('…(older messages are in the summary or were cut)'); break; }
      out.push(`${who}: ${body}`);
    }
    parts.push(`[THE LATEST MESSAGES OF THIS CHAT — continue from here]\n${out.reverse().join('\n\n')}`);
    return parts.join('\n\n');
  }

  function draftBlock(key, draft) {
    if (!draft || typeof draft !== 'object') return '';
    const lines = [];
    if (draft.mission) lines.push(`A mission is ${draft.mission}.`);
    if (draft.title) lines.push(`title: ${clip(draft.title, 80)}`);
    if (draft.budgetTokens) lines.push(`token budget: ${Math.round(draft.budgetTokens).toLocaleString('en-US')}`);
    if (draft.durationHours) lines.push(`time: ${draft.durationHours} hours`);
    if (draft.power) lines.push(`power: ${draft.power}`);
    if (draft.maxWeeklyPct) lines.push(`weekly-limit cap: ${draft.maxWeeklyPct}%`);
    if (draft.fiveHourGuard !== undefined) lines.push(`5-hour guard: ${draft.fiveHourGuard ? `${draft.fiveHourGuard}%` : 'off'}`);
    const brief = draft.brief ? String(draft.brief) : '';
    const print = JSON.stringify([lines, brief.length, brief.slice(0, 200), brief.slice(-200)]);
    if (draftSent.get(key) === print) return ''; // the process already has this exact form: do not repeat it
    draftSent.set(key, print);
    if (brief) lines.push(`mission file ${draft.briefName || 'mission.md'} (${brief.length} chars):\n<<<\n${clip(brief, LIMITS.DRAFT_BRIEF)}${brief.length > LIMITS.DRAFT_BRIEF ? '\n…(cut; Read it from disk if it is in the project)' : ''}\n>>>`);
    else lines.push('mission file: none loaded yet');
    return lines.length ? `[THE MISSION FORM — what the user has filled in right now]\n${lines.join('\n')}` : '';
  }

  /** Validated attachments: [{ name, text }] (at most FILES, each at most ATTACH chars, all together at most ATTACH_TOTAL). */
  function cleanAttachments(list) {
    const raw = (Array.isArray(list) ? list : list ? [list] : []).filter((x) => x && typeof x.text === 'string' && x.text.trim());
    if (raw.length > LIMITS.FILES) throw new Error(`Attach at most ${LIMITS.FILES} files to one message.`);
    const out = raw.map((x) => ({ name: clip(String(x.name || 'file.txt').replace(/[\r\n]+/g, ' '), 120), text: String(x.text).replace(/\r\n/g, '\n') }));
    for (const a of out) if (a.text.length > LIMITS.ATTACH) throw new Error(`${a.name} is too long (${a.text.length.toLocaleString('en-US')} characters; at most ${LIMITS.ATTACH.toLocaleString('en-US')}).`);
    const total = out.reduce((n, a) => n + a.text.length, 0);
    if (total > LIMITS.ATTACH_TOTAL) throw new Error(`The attached files are too long together (${total.toLocaleString('en-US')} characters; at most ${LIMITS.ATTACH_TOTAL.toLocaleString('en-US')}). Send them in separate messages.`);
    return out;
  }

  /** Keep the text of the newest KEEP_FILES attachments only (older ones keep their name and size). */
  function pruneStored(st) {
    let kept = 0;
    for (const m of st.messages.slice().reverse()) {
      for (const a of attsOf(m)) {
        if (!a.text) continue;
        if (kept < LIMITS.KEEP_FILES) kept += 1;
        else { a.chars = a.text.length; a.text = ''; }
      }
    }
  }

  function sendTurn(sid, message, selectedProvider) {
    if (selectedProvider === 'codex' || selectedProvider !== provider()) {
      return mgr().sendToAgent(sid, AGENT_ID, message, LIMITS.TIMEOUT_MS, undefined, undefined, selectedProvider);
    }
    return mgr().sendToAgent(sid, AGENT_ID, message, LIMITS.TIMEOUT_MS);
  }

  /** Ask the running process to summarise the chat, then start the next message from that summary. */
  async function compactNow(projectPath, key, st) {
    const sid = SID_PREFIX + key;
    const last = st.messages[st.messages.length - 1];
    try {
      const out = await sendTurn(sid, SUMMARY_PROMPT, processProviders.get(key));
      const summary = String(out || '').replace(/MISSION_PROPOSAL[\s\S]*$/, '').trim();
      if (summary.length < 80) throw new Error('the summary was empty');
      st.memory = { summary: clip(summary, LIMITS.SUMMARY), upTo: last ? last.id : null, at: now(), tokensBefore: st.context ? st.context.tokens : null };
      log(`compacted (${st.context ? st.context.tokens : '?'} tokens → a ${summary.length}-char summary)`);
    } catch (err) {
      log(`compaction failed: ${err.message} (the next message starts from the latest messages)`);
    }
    stopProcess(key); // either way the next message starts a fresh process: summary + latest messages
    st.context = null;
  }

  async function withBusy(projectPath, key, what, fn) {
    busy.set(key, { since: now(), what });
    changed(projectPath);
    try { return await fn(); } finally { busy.delete(key); save(); changed(projectPath); }
  }

  /**
   * One user message → the advisor's reply. args: { text, attachments?: [{ name, text }], draft?: mission form values }.
   * Resolves to { message } (the assistant message, or an error message). A process whose context grew past compactAt
   * is compacted right after the reply (the chat is busy meanwhile).
   */
  async function ask(projectPath, { text = '', attachments = null, attachment = null, draft = null } = {}) {
    const body = String(text || '').trim();
    const atts = cleanAttachments(attachments || attachment);
    if (!body && !atts.length) throw new Error('Write a message first.');
    const { key, st } = stateOf(projectPath, true);
    if (busy.has(key)) throw new Error('The advisor is still answering.');
    gate();
    const earlier = st.messages.slice();
    const userMsg = { id: randomUUID(), role: 'user', text: clip(body || `(attached ${atts.map((a) => a.name).join(', ')})`, LIMITS.TEXT), at: now(), ...(atts.length ? { attachments: atts } : {}) };
    st.messages.push(userMsg);
    st.messages = st.messages.slice(-LIMITS.MESSAGES);
    let reply;
    await withBusy(projectPath, key, 'answer', async () => {
      try {
        const model = selectedModel(st) || defaultModel();
        const selectedProvider = provider();
        const sid = await ensureAgent(projectPath, key, model, selectedProvider);
        const previousTokens = primed.has(key) ? st.context?.tokens || 0 : 0;
        const parts = [`[FACTS — updated by the app, not written by the user]\n${facts(projectPath) || '(none)'}`];
        if (!primed.has(key)) { const p = primer(st, earlier); if (p) parts.push(p); }
        const d = draftBlock(key, draft);
        if (d) parts.push(d);
        parts.push(`[USER]\n${userMsg.text}`);
        for (const a of atts) parts.push(`[ATTACHED FILE ${a.name}]\n<<<\n${a.text}\n>>>`);
        const out = await sendTurn(sid, parts.join('\n\n'), selectedProvider);
        primed.add(key);
        const { text: clean, proposal } = parseProposal(out);
        reply = { id: randomUUID(), role: 'assistant', text: clip(clean || '(no answer)', LIMITS.REPLY), at: now(), model: model || null, ...(proposal ? { proposal } : {}) };
        const info = mgr().contextInfo ? mgr().contextInfo(sid, AGENT_ID) : null;
        if (processProviders.get(key) === 'codex' && !info?.tokens) {
          const chars = parts.join('\n\n').length + String(out || '').length;
          st.context = { tokens: previousTokens + Math.ceil(chars / 4), window: null, at: now() };
        } else st.context = info ? { tokens: info.tokens, window: info.window, at: now() } : st.context;
      } catch (err) {
        log(`ask failed: ${err.message}`);
        stopProcess(key);
        reply = { id: randomUUID(), role: 'error', text: clip(err.message || String(err), 600), at: now() };
      }
      st.messages.push(reply);
      st.messages = st.messages.slice(-LIMITS.MESSAGES);
      pruneStored(st);
      save();
    });
    if (reply.role === 'assistant' && st.context && st.context.tokens >= compactAt && primed.has(key)) {
      await withBusy(projectPath, key, 'compact', () => compactNow(projectPath, key, st));
    }
    return { message: reply };
  }

  /** The user asked to compact now ("Compact" in the chat header). */
  async function compact(projectPath) {
    const { key, st } = stateOf(projectPath);
    if (!st || !st.messages.length) throw new Error('Nothing to compact yet.');
    if (busy.has(key)) throw new Error('Wait until the advisor has answered.');
    if (!primed.has(key) || processProviders.get(key) !== provider()) throw new Error('The chat already starts from its summary and latest messages; nothing to compact.');
    gate();
    await withBusy(projectPath, key, 'compact', () => compactNow(projectPath, key, st));
    return get(projectPath);
  }

  /** The proposal of an assistant message (full brief included), or null. */
  function proposalOf(projectPath, messageId) {
    const { st } = stateOf(projectPath);
    const m = st?.messages.find((x) => x.id === messageId);
    return m && m.proposal ? { ...m.proposal } : null;
  }

  function markApplied(projectPath, messageId, how) {
    const { st } = stateOf(projectPath);
    const m = st?.messages.find((x) => x.id === messageId);
    if (!m || !m.proposal) return false;
    m.applied = { how: String(how || 'form').slice(0, 20), at: now() };
    save();
    changed(projectPath);
    return true;
  }

  const isAdvisorSession = (sid) => typeof sid === 'string' && sid.startsWith(SID_PREFIX);

  return { bind, get, ask, compact, setModel, reset, proposalOf, markApplied, isAdvisorSession, stopProcess };
}

module.exports = { createAdvisor, parseProposal, ADVISOR_PROMPT, SUMMARY_PROMPT, SID_PREFIX, STORE_KEY, LIMITS };
