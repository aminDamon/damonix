import React, { useEffect, useMemo, useState } from 'react';
import Markdown from 'react-markdown';
import { X, Loader2, AlertTriangle, FileWarning, Scissors } from 'lucide-react';
import { dirOf } from '../lib/rtl.js';

const isMarkdown = (rel) => /\.(md|markdown|mdx)$/i.test(rel || '');
const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || p;
const fmtSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

const Banner = ({ tone = 'amber', icon: Icon, children }) => {
  const tones = {
    amber: 'border-warning/40 bg-warning/10 text-warning',
    red: 'border-error/40 bg-error/10 text-error',
  };
  return (
    <div className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-[12px] ${tones[tone]}`}>
      <Icon size={14} className="shrink-0" /><span>{children}</span>
    </div>
  );
};

/**
 * Read-only viewer for a project file, fetched through the guarded fs:read channel.
 * Props: { api, projectPath, rel, onClose }
 */
export default function FileViewer({ api, projectPath, rel, onClose }) {
  const [state, setState] = useState({ loading: true, data: null, error: '' });

  useEffect(() => {
    let cancelled = false; // ignore responses for a previous file / unmounted viewer
    setState({ loading: true, data: null, error: '' });
    Promise.resolve(api.fs.read(projectPath, rel))
      .then((r) => {
        if (cancelled) return;
        if (r?.ok) setState({ loading: false, data: r, error: '' });
        else setState({ loading: false, data: null, error: r?.error || 'Failed to read file.' });
      })
      .catch((err) => { if (!cancelled) setState({ loading: false, data: null, error: err?.message || 'Failed to read file.' }); });
    return () => { cancelled = true; };
  }, [api, projectPath, rel]);

  const { loading, data, error } = state;
  const content = data?.content || '';
  const md = isMarkdown(rel);
  const lines = useMemo(() => (md || !content ? [] : content.replace(/\r\n/g, '\n').split('\n')), [content, md]);
  const gutter = String(lines.length).length;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-bg">
      <div className="flex items-center gap-3 px-5 py-3 border-b border-line">
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold text-text leading-tight truncate" title={rel}>{baseName(rel)}</h2>
          <p className="text-[11px] text-text-dim truncate" dir="ltr" title={rel}>
            {rel}{data ? ` · ${fmtSize(data.size)}` : ''}{lines.length ? ` · ${lines.length} lines` : ''}
          </p>
        </div>
        {onClose && (
          <button onClick={onClose} className="text-text-dim hover:text-text" aria-label="close"><X size={18} /></button>
        )}
      </div>

      <div className="px-5 pt-3 space-y-2 empty:hidden">
        {error && <Banner tone="red" icon={AlertTriangle}>{error}</Banner>}
        {data?.binary && <Banner icon={FileWarning}>Binary file ({fmtSize(data.size)}) — preview not available.</Banner>}
        {data?.truncated && <Banner icon={Scissors}>File is large ({fmtSize(data.size)}); showing only the first part.</Banner>}
      </div>

      <div className="flex-1 min-h-0 p-5">
        {loading ? (
          <div className="h-full flex items-center justify-center text-text-dim"><Loader2 className="animate-spin" /></div>
        ) : !data || data.binary ? null : md ? (
          <div dir={dirOf(content)} className="h-full overflow-y-auto rounded-xl bg-black/20 border border-line p-5 text-[13px] text-text [&_h1]:text-xl [&_h1]:font-bold [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:mt-4 [&_h3]:font-semibold [&_ul]:list-disc [&_ul]:ps-5 [&_ol]:list-decimal [&_ol]:ps-5 [&_code]:bg-white/10 [&_code]:px-1 [&_code]:rounded [&_pre]:bg-black/40 [&_pre]:p-3 [&_pre]:rounded-lg [&_pre]:overflow-x-auto [&_table]:border-collapse [&_td]:border [&_td]:border-line [&_td]:px-2 [&_th]:border [&_th]:border-line [&_th]:px-2 space-y-2">
            <Markdown>{content}</Markdown>
          </div>
        ) : !content ? (
          <p className="text-[13px] text-text-dim">Empty file.</p>
        ) : (
          <div className="h-full overflow-auto rounded-xl bg-black/30 border border-line py-3 font-mono text-[12.5px] leading-relaxed text-text">
            <div className="min-w-max">
              {lines.map((line, i) => (
                <div key={i} className="flex">
                  <span dir="ltr" className="sticky left-0 shrink-0 select-none text-right pe-3 ps-3 text-text-mute bg-black/40" style={{ minWidth: `${gutter + 2}ch` }}>{i + 1}</span>
                  <span dir="auto" className="whitespace-pre pe-4 ps-3 [unicode-bidi:plaintext]">{line || ' '}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
