import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Pause, Play, Target, X } from 'lucide-react';

export const GOAL_INPUT_MAX = 4000;
const STORAGE_KEY = 'damon.goalMode';
const field = 'min-w-0 rounded-md bg-bg border border-border px-2 py-1.5 text-sm text-text focus:border-accent';
const button = 'shrink-0 rounded-md border border-white/15 px-2 py-1.5 text-xs hover:bg-white/10 disabled:opacity-40 focus-visible:outline-accent';
export const usd = (n) => `$${Number(n || 0).toFixed(4)}`;
const reasons = {
  user: 'Paused by you', budget: 'Spending paused', max_iterations: 'Iteration limit reached',
  stalled: 'Stalled', error: 'Iteration failed', restart: 'Interrupted by restart',
  team: 'Team setup failed', review: 'Review findings open', provider: 'Provider changed',
  feature_locked: 'Goal locked by your plan',
};

export function goalStatusOf(goal) {
  if (goal?.status === 'running') return goal.teamReady ? 'Running' : 'Building team';
  if (goal?.status === 'paused_question') return 'Waiting for answer';
  if (goal?.status === 'paused') return reasons[goal.pauseReason] || 'Paused';
  return goal?.status === 'done' ? 'Done' : goal?.status === 'cancelled' ? 'Cancelled' : 'No goal';
}

export const isGoalActive = (g) => !!g && ['running', 'paused', 'paused_question'].includes(g.status);

export function useGoalToggle() {
  const [enabled, setEnabled] = useState(() => { try { return localStorage.getItem(STORAGE_KEY) === '1'; } catch { return false; } });
  return [enabled, (value) => {
    setEnabled(value);
    try { localStorage.setItem(STORAGE_KEY, value ? '1' : '0'); } catch { /* storage unavailable */ }
  }];
}

export function useGoal(sessionId, onMessages) {
  const api = window.damon?.goal || null;
  const [states, setStates] = useState(() => new Map());
  const accept = React.useCallback((state) => {
    if (!state?.sessionId) return;
    setStates((prev) => {
      if ((prev.get(state.sessionId)?.revision ?? -1) >= state.revision) return prev;
      return new Map(prev).set(state.sessionId, state);
    });
  }, []);
  useEffect(() => api?.onUpdate((state) => {
    accept(state);
    if (state.messages?.length) onMessages?.(state.sessionId, state.messages);
  }), [api, accept, onMessages]);
  useEffect(() => {
    if (!api || !sessionId) return undefined;
    let open = true;
    api.get(sessionId).then((r) => {
      if (open && r?.ok && r.sessionId === sessionId) accept(r);
    }).catch(() => {});
    return () => { open = false; };
  }, [api, sessionId, accept]);
  const state = states.get(sessionId);
  return { api, accept, sessionId, goal: state?.goal, history: state?.history || [],
    draining: state?.draining, loaded: !!state, active: isGoalActive(state?.goal) };
}

function GoalSpend({ goal }) {
  return <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-dim" dir="ltr">
    {goal.actualUsd > 0 && <span>Reported {usd(goal.actualUsd)}</span>}
    {goal.estimatedUsd > 0 && <span>Estimated {usd(goal.estimatedUsd)}</span>}
    {goal.unknownTurns > 0 && <span>{goal.unknownTurns} unpriced {goal.unknownTurns === 1 ? 'request' : 'requests'}</span>}
    {!goal.unknownTurns && !goal.estimatedUsd && !goal.actualUsd && <span>{goal.steps?.length ? 'No cost recorded' : 'No usage yet'}</span>}
    {goal.budgetUsd != null && <span>Cap {usd(goal.budgetUsd)}</span>}
  </div>;
}

function GoalDetails({ state, close, run, busy, err, locked, agentQuestion }) {
  const { goal, history } = state;
  const [selectedId, select] = useState(goal?.id);
  const [cap, setCap] = useState('');
  const [answer, setAnswer] = useState('');
  const closeRef = useRef(null);
  useEffect(() => {
    closeRef.current?.focus();
    const escape = (event) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [close]);
  const item = history.find(({ id }) => id === selectedId) || goal;
  const current = item.id === goal.id;
  const log = item.history?.filter((entry) => entry.type === 'cabinet' || entry.type === 'stop') || [];
  const canPause = item.status === 'running' || (item.status === 'paused_question' && item.questionSource === 'agent');
  const canResume = item.status === 'paused' && item.pauseReason !== 'budget';
  const blocked = busy || state.draining;
  return createPortal(
    <section id="goal-details" role="dialog" aria-labelledby="goal-details-title"
      className="fixed right-2 top-10 z-[80] flex w-[26rem] max-w-[calc(100vw_-_1rem)] max-h-[42dvh] sm:max-h-[min(38rem,65dvh)] flex-col rounded-xl border border-white/15 bg-bg text-text shadow-2xl">
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
        <h2 id="goal-details-title" className="text-sm font-semibold">Goal details</h2>
        <button type="button" ref={closeRef} aria-label="Close Goal details" className={button} onClick={close}><X size={15} /></button>
      </header>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-3 text-sm">
        {!!history.length && (
          <label className="flex items-center gap-2 text-xs">Run
            <select className={`${field} flex-1 truncate`} value={item.id} onChange={(e) => select(e.target.value)}>
              {[goal, ...[...history].reverse()].map((g) => <option key={g.id} value={g.id}>{g.id === goal.id ? 'Latest' : new Date(g.startedAt).toLocaleDateString()} · {g.text.slice(0, 85)}</option>)}
            </select>
          </label>
        )}
        <p className="whitespace-pre-wrap break-words font-medium" dir="auto">{item.text}</p>
        <p className="text-xs text-accent">{goalStatusOf(item)} · {item.steps?.length || 0} steps</p>
        <GoalSpend goal={item} />
        {current && locked && <p className="text-xs text-warning">Goal is locked by your plan.</p>}
        {current && item.pauseReason === 'budget' && <p className="text-xs text-warning">Set a cap above {usd(item.budgetFloor ?? item.spentUsd)} to continue. Unpriced requests are listed separately.</p>}
        {current && item.pendingAnswer && <p className="text-xs text-text-dim">Your answer is saved for delivery.</p>}
        {current && item.status === 'paused_question' && (
          item.questionSource === 'agent' && agentQuestion ? agentQuestion : <div className="space-y-2 rounded-md border border-warning/30 p-2">
            <p dir="auto" className="break-words text-warning">{item.pendingQuestion}</p>
            {item.questionSource !== 'agent' && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run('answer', answer, () => setAnswer('')); }}>
              <textarea dir="auto" className={`${field} flex-1`} aria-label="Your answer" rows={2} value={answer} onChange={(e) => setAnswer(e.target.value)} />
              <button className={button} disabled={blocked || locked || !answer.trim()}>Send answer</button>
            </form>}
          </div>
        )}
        {current && isGoalActive(item) && <div className="flex flex-wrap gap-2">
          {canPause && <button className={button} disabled={busy} onClick={() => run('pause')}>Pause</button>}
          {canResume && <button className={button} disabled={blocked || locked} onClick={() => run('resume')}>Resume</button>}
          <button className={`${button} text-error`} disabled={busy} onClick={() => run('cancel')}>Cancel Goal</button>
          {item.status !== 'running' && item.questionSource !== 'agent' && (
            <form className="flex w-full gap-2" onSubmit={(e) => { e.preventDefault(); run('raiseBudget', Number(cap), () => setCap('')); }}>
              <input className={`${field} flex-1`} aria-label="New cap in USD" placeholder="New cap (USD)" dir="ltr" type="number" min="0" step="any" value={cap} onChange={(e) => setCap(e.target.value)} />
              <button className={button} disabled={blocked || locked || !(Number(cap) > 0)}>Set cap</button>
            </form>
          )}
        </div>}
        {current && err && <p role="alert" className="text-xs text-error">{err}</p>}
        {!!item.teamProblems?.length && <ul className="list-disc space-y-1 pl-5 text-xs text-warning">{item.teamProblems.map((note, i) => <li key={i}>{note}</li>)}</ul>}
        {item.review && <div><h3 className="mb-1 font-medium">Independent review</h3><p className="whitespace-pre-wrap break-words text-xs text-warning">{item.review.verdict}</p></div>}
        {!!item.agents?.length && <div>
          <h3 className="mb-1 font-medium">Team</h3>
          <ul className="space-y-1 text-xs">{item.agents.map((agent) => <li key={agent.id} dir="auto" className="break-words"><b>{agent.id}</b> · {[agent.role, agent.model, agent.effort].filter(Boolean).join(' · ')}</li>)}</ul>
        </div>}
        {item.finalResponse && <div>
          <h3 className="mb-1 font-medium">Final response</h3>
          <p dir="auto" className="whitespace-pre-wrap break-words text-xs">{item.finalResponse}</p>
        </div>}
        {!!item.steps?.length && <div><h3 className="mb-1 font-medium">Progress</h3>
          <ol className="space-y-2 text-xs">{[...item.steps].reverse().map((step) => <li key={step.n}>
            <div className="text-text-dim">#{step.n} · {step.agent}</div>
            <p dir="auto" className="whitespace-pre-wrap break-words">{step.summary}</p>
            {step.handoffs?.map((h, i) => <div key={i} dir="auto" className={`break-words ${h.ok ? 'text-text-dim' : 'text-warning'}`}>{h.agent} · {h.ok ? 'Completed' : 'Incomplete'} · {h.summary}</div>)}
          </li>)}</ol>
        </div>}
        {!!log.length && <div><h3 className="mb-1 font-medium">Cabinet and stop history</h3>
          <ul className="space-y-1 text-xs">{[...log].reverse().map((entry, i) => <li key={i} dir="auto" className="break-words">
            {entry.type === 'cabinet' ? `${entry.agent} · ${entry.ok ? 'Applied' : 'Refused'} · ${entry.summary}` : [reasons[entry.reason] || entry.reason, entry.message].filter(Boolean).join(' · ')}
          </li>)}</ul>
        </div>}
      </div>
    </section>, document.body,
  );
}

export default function GoalStatusBar({ state, collapsed, locked, agentQuestion }) {
  const { sessionId, api, accept, goal } = state;
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const trigger = useRef(null);
  const close = React.useCallback(() => {
    setOpen(false);
    trigger.current?.focus();
  }, []);
  if (!goal || !api) return null;
  const run = async (action, value, after) => {
    setBusy(true);
    setErr('');
    try {
      const args = value == null ? [sessionId, goal.id] : [sessionId, goal.id, value];
      const r = await api[action](...args);
      if (!r?.ok) { setErr(r?.error || 'Goal action failed.'); setOpen(true); }
      else { accept(r); after?.(); }
    } catch (e) { setErr(e.message); setOpen(true); }
    finally { setBusy(false); }
  };
  const pause = goal.status === 'running' || (goal.status === 'paused_question' && goal.questionSource === 'agent');
  const resume = goal.status === 'paused' && goal.pauseReason !== 'budget';
  const primary = pause ? 'Pause' : resume ? 'Resume' : goal.status === 'paused_question' ? 'Answer' : goal.pauseReason === 'budget' ? 'Set cap' : 'Details';
  const triggerProps = { type: 'button', ref: trigger, 'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': open ? 'goal-details' : undefined, onClick: () => setOpen(!open) };
  return <>
    {collapsed
      ? <button {...triggerProps} aria-label="Goal details" title={goalStatusOf(goal)} className={`${button} relative z-[2] p-2 text-accent`}><Target size={17} /></button>
      : <div data-testid="goal-status" className="relative z-[2] mx-3 mb-2 flex h-11 max-h-12 shrink-0 items-center gap-2 rounded-lg border border-white/10 px-2">
        <button {...triggerProps} className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-accent" aria-label="Goal details">
          <Target size={15} className="shrink-0 text-accent" />
          <span className="min-w-0">
            <span className="block truncate text-xs" dir="auto" title={goal.text}>{goal.text}</span>
            <span className="block truncate text-[10px] text-text-dim">{goalStatusOf(goal)}</span>
          </span>
        </button>
        {primary !== 'Details' && <button type="button" className={button} disabled={busy || (resume && (locked || state.draining))}
          onClick={() => pause ? run('pause') : resume ? run('resume') : setOpen(true)}>
          {(pause ? <Pause size={11} className="mr-1 inline" /> : resume ? <Play size={11} className="mr-1 inline" /> : null)}{primary}
        </button>}
      </div>}
    {open && <GoalDetails state={state} close={close} run={run} locked={locked} busy={busy} err={err} agentQuestion={agentQuestion} />}
  </>;
}
