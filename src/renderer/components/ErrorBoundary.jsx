import React from 'react';

/**
 * Last line of defence: an uncaught render error would otherwise unmount the whole tree and leave a blank screen
 * (on a phone there is no devtools to find out why). Shows the message with Reload and, in a plain browser, Re-pair.
 */
export default class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error('[ui] render crashed', error, info && info.componentStack); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const phone = !window.damon;
    const repair = () => { try { localStorage.removeItem('damon_mobile_token'); } catch { /* storage blocked */ } location.reload(); };
    return (
      <div role="alert" className="min-h-screen flex items-center justify-center bg-neutral-950 p-6 text-neutral-100">
        <div className="w-full max-w-sm space-y-4">
          <h1 className="text-lg font-semibold">Something went wrong</h1>
          <p className="break-words text-sm text-neutral-400">{String((error && error.message) || error)}</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => location.reload()} className="flex-1 rounded-lg bg-blue-600 py-2.5 text-sm font-medium active:bg-blue-500">Reload</button>
            {phone && <button type="button" onClick={repair} className="flex-1 rounded-lg border border-neutral-700 py-2.5 text-sm font-medium active:bg-neutral-800">Re-pair</button>}
          </div>
        </div>
      </div>
    );
  }
}
