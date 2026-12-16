import React, { useMemo, useState } from 'react';
import { motion } from 'framer-motion';
import { Check, Minus, Plus, HelpCircle } from 'lucide-react';
import AgentAvatar from './AgentAvatar.jsx';
import { AGENT_BY_ID, agentMeta } from '../lib/agents.js';

const FALLBACK = { label: 'agent', color: '#f59e0b' };
const KNOWN_TYPES = ['choice', 'multi_choice', 'toggle', 'number'];

const initialAnswers = (questions) => {
  const a = {};
  for (const q of questions) {
    if (q.type === 'toggle') a[q.id] = q.default === undefined ? false : !!q.default;
    else if (q.type === 'number') {
      const d = q.default != null && q.default !== '' ? Number(q.default) : q.min != null ? Number(q.min) : 0;
      a[q.id] = Number.isFinite(d) ? d : 0;
    } else if (q.type === 'multi_choice') a[q.id] = Array.isArray(q.default) ? q.default : [];
    else if (q.type === 'choice') a[q.id] = q.default ?? null;
    else a[q.id] = q.default ?? '';
  }
  return a;
};

// Choices are required by default; text is optional unless the agent says `required: true`.
const isRequired = (q) => (q.required !== undefined ? !!q.required : q.type === 'choice' || q.type === 'multi_choice');
const isAnswered = (q, v) => {
  if (q.type === 'multi_choice') return Array.isArray(v) && v.length > 0;
  if (q.type === 'choice') return v !== null && v !== undefined && v !== '';
  if (q.type === 'toggle' || q.type === 'number') return true; // always hold a value
  return String(v ?? '').trim().length > 0;
};

function ChoiceInput({ q, value, onChange, color, multi }) {
  const options = Array.isArray(q.options) ? q.options : [];
  const selected = (o) => (multi ? value.includes(o) : value === o);
  const toggle = (o) => {
    if (!multi) return onChange(o);
    onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o]);
  };
  return (
    <div className="flex flex-wrap gap-1.5" role={multi ? 'group' : 'radiogroup'}>
      {options.map((o) => {
        const on = selected(o);
        return (
          <motion.button
            key={String(o)}
            type="button"
            role={multi ? 'checkbox' : 'radio'}
            aria-checked={on}
            whileTap={{ scale: 0.95 }}
            onClick={() => toggle(o)}
            dir="auto"
            className="flex items-center gap-1.5 rounded-full px-3 py-1 text-[12px] border transition-colors"
            style={{
              borderColor: on ? color : 'rgba(255,255,255,0.14)',
              background: on ? color : 'transparent',
              color: on ? '#000' : 'var(--text-dim)',
              fontWeight: on ? 600 : 400,
              boxShadow: on ? `0 0 18px ${color}88` : 'none',
            }}
            onMouseEnter={(e) => { if (!on) e.currentTarget.style.background = `${color}1f`; }}
            onMouseLeave={(e) => { if (!on) e.currentTarget.style.background = 'transparent'; }}
          >
            {multi && on && (
              <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} className="flex"><Check size={13} strokeWidth={3} /></motion.span>
            )}
            {String(o)}
          </motion.button>
        );
      })}
    </div>
  );
}

function ToggleInput({ value, onChange, color }) {
  return (
    <div className="flex items-center gap-3 text-[13px]" dir="ltr">
      <span className={value ? 'text-text-mute' : 'text-text font-medium'}>No</span>
      <button
        type="button"
        role="switch"
        aria-checked={value}
        onClick={() => onChange(!value)}
        className="relative w-14 h-7 rounded-full border transition-colors"
        style={{
          background: value ? color : 'rgba(255,255,255,0.06)',
          borderColor: value ? color : 'rgba(255,255,255,0.18)',
          boxShadow: value ? `0 0 16px ${color}88` : 'none',
        }}
      >
        <motion.span
          className="absolute top-[2px] left-[2px] w-5 h-5 rounded-full bg-white shadow"
          animate={{ x: value ? 28 : 0 }}
          transition={{ type: 'spring', stiffness: 500, damping: 30 }}
        />
      </button>
      <span className={value ? 'text-text font-medium' : 'text-text-mute'}>Yes</span>
    </div>
  );
}

function TextInput({ value, onChange, color }) {
  const [focus, setFocus] = useState(false);
  return (
    <textarea
      dir="auto"
      rows={3}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onFocus={() => setFocus(true)}
      onBlur={() => setFocus(false)}
      placeholder="Explain..."
      className="w-full resize-none rounded-xl bg-bg px-3.5 py-2.5 text-[14px] text-text placeholder:text-text-mute outline-none transition-all select-text"
      style={{
        border: `1px solid ${focus ? color : 'rgba(255,255,255,0.1)'}`,
        boxShadow: focus ? `0 0 0 3px ${color}22, 0 0 18px ${color}33` : 'none',
      }}
    />
  );
}

function NumberInput({ q, value, onChange, color }) {
  const min = q.min != null && Number.isFinite(Number(q.min)) ? Number(q.min) : -Infinity;
  const max = q.max != null && Number.isFinite(Number(q.max)) ? Number(q.max) : Infinity;
  const step = Number.isFinite(Number(q.step)) && Number(q.step) > 0 ? Number(q.step) : 1;
  const clamp = (n) => Math.min(max, Math.max(min, n));
  const base = Number.isNaN(value) ? 0 : value;
  const btn =
    'w-9 h-9 rounded-lg border border-border flex items-center justify-center text-text-dim hover:bg-white/10 disabled:opacity-30 disabled:hover:bg-transparent transition-colors';
  return (
    <div className="flex items-center gap-2" dir="ltr">
      <button type="button" className={btn} disabled={base <= min} onClick={() => onChange(clamp(base - step))} aria-label="decrease">
        <Minus size={15} />
      </button>
      <input
        type="number"
        value={Number.isNaN(value) ? '' : value}
        min={Number.isFinite(min) ? min : undefined}
        max={Number.isFinite(max) ? max : undefined}
        onChange={(e) => onChange(e.target.value === '' ? NaN : clamp(Number(e.target.value)))}
        className="w-24 h-9 text-center rounded-lg bg-bg border border-border text-[14px] text-text outline-none select-text"
        style={{ borderColor: undefined }}
        onFocus={(e) => { e.currentTarget.style.borderColor = color; }}
        onBlur={(e) => { e.currentTarget.style.borderColor = ''; }}
      />
      <button type="button" className={btn} disabled={base >= max} onClick={() => onChange(clamp(base + step))} aria-label="increase">
        <Plus size={15} />
      </button>
      {(Number.isFinite(min) || Number.isFinite(max)) && (
        <span className="text-[11px] text-text-mute ml-1">
          {Number.isFinite(min) ? min : '…'} – {Number.isFinite(max) ? max : '…'}
        </span>
      )}
    </div>
  );
}

export default function WhyPanel({ agentName, reason, summary, questions, onSubmit }) {
  const info = agentMeta(agentName) || { ...FALLBACK, label: agentName || FALLBACK.label };
  const color = info.color;
  const qs = useMemo(() => (Array.isArray(questions) ? questions : []), [questions]);
  const [answers, setAnswers] = useState(() => initialAnswers(qs));
  const [extra, setExtra] = useState('');
  const withExtra = (a) => (extra.trim() ? { ...a, __extra: extra.trim() } : a);
  const set = (id, v) => setAnswers((a) => ({ ...a, [id]: v }));

  const allAnswered = qs.every((q) => !isRequired(q) || isAnswered(q, answers[q.id]));
  const numbersValid = qs.every((q) => q.type !== 'number' || !Number.isNaN(answers[q.id]));
  const canSubmit = allAnswered && numbersValid;

  const submit = () => canSubmit && onSubmit(withExtra(answers));
  const skip = () => onSubmit(withExtra({})); // empty answers: the agent continues with its best guess

  return (
    <motion.div
      role="dialog"
      aria-label="Question from agent"
      className="relative w-full min-h-0 flex flex-col rounded-2xl overflow-hidden bg-surface/90 border"
      style={{ borderColor: `${color}55`, boxShadow: `0 0 24px ${color}2e` }}
      initial={{ y: 20, opacity: 0 }}
      animate={{ y: 0, opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.2 } }}
    >
        <div className="absolute inset-x-0 top-0 h-px" style={{ background: `linear-gradient(90deg, transparent, ${color}, transparent)` }} />

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain" tabIndex={0} role="region" aria-label="Agent question details">
          {/* header */}
          <div className="flex items-start gap-3 px-3 pt-3 pb-2">
            <div className="relative shrink-0" style={{ width: 36, height: 36 }}>
              <motion.div
                className="absolute -inset-1 rounded-full"
                style={{ background: `radial-gradient(circle, ${color}66, transparent 70%)` }}
                animate={{ opacity: [0.4, 0.9, 0.4] }}
                transition={{ duration: 2.4, repeat: Infinity }}
              />
              <div className="relative">
                {AGENT_BY_ID[agentName] ? <AgentAvatar id={agentName} color={color} size={36} reason={reason} /> : <HelpCircle size={36} style={{ color }} />}
              </div>
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[11px] uppercase tracking-[0.25em] text-text-dim">
                why is asking… <span className="mx-1 opacity-50">·</span> <span style={{ color }}>{info.label}</span>
              </div>
              <div dir="auto" className="mt-1.5 text-[14px] leading-snug font-semibold text-text [overflow-wrap:anywhere]" style={{ textAlign: 'start' }}>
                {summary || 'The agent needs a few details to continue'}
              </div>
            </div>
          </div>

          {/* questions */}
          <div className="px-3 pb-2 space-y-4">
            {qs.map((q, i) => (
              <motion.div
                key={q.id}
                initial={{ opacity: 0, y: 14 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: 0.18 + i * 0.09, duration: 0.35 }}
              >
                <div dir="auto" className="mb-2.5 text-[14px] text-text font-medium" style={{ textAlign: 'start' }}>
                  {q.question}
                  {isRequired(q) && <span style={{ color }} className="mx-1">*</span>}
                </div>
                {q.type === 'choice' && <ChoiceInput q={q} value={answers[q.id]} onChange={(v) => set(q.id, v)} color={color} />}
                {q.type === 'multi_choice' && <ChoiceInput q={q} multi value={answers[q.id]} onChange={(v) => set(q.id, v)} color={color} />}
                {q.type === 'toggle' && <ToggleInput value={answers[q.id]} onChange={(v) => set(q.id, v)} color={color} />}
                {q.type === 'number' && <NumberInput q={q} value={answers[q.id]} onChange={(v) => set(q.id, v)} color={color} />}
                {!KNOWN_TYPES.includes(q.type) && <TextInput value={answers[q.id]} onChange={(v) => set(q.id, v)} color={color} />}
              </motion.div>
            ))}
            <div>
              <div dir="auto" className="mb-2.5 text-[14px] text-text font-medium" style={{ textAlign: 'start' }}>
                Additional text (optional)
              </div>
              <textarea
                dir="auto"
                rows={3}
                maxLength={5000}
                value={extra}
                onChange={(e) => setExtra(e.target.value)}
                placeholder="Add any extra details or context for the agent..."
                className="w-full resize-none rounded-xl bg-bg px-3.5 py-2.5 text-[14px] text-text placeholder:text-text-mute outline-none select-text border border-border focus:border-border"
              />
            </div>
          </div>

        </div>

        {/* footer */}
        <div className="flex items-center justify-end gap-3 px-3 py-3 shrink-0 border-t border-white/[0.06] mt-2">
          <button onClick={skip} className="px-4 py-2 rounded-xl text-[13px] text-text-mute hover:text-text-dim hover:bg-white/5 transition-colors">
            Skip / I don't know
          </button>
          <button onClick={submit} disabled={!canSubmit} className="btn-glow px-4 py-2 rounded-xl text-[13px] font-semibold text-black disabled:cursor-not-allowed">
            Submit Answers
          </button>
        </div>
    </motion.div>
  );
}
