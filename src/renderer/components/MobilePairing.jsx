import React, { useState } from 'react';
import { getMobileToken, setMobileToken, takeMobileError, verifyMobileToken } from '../lib/mobileBridge.js';

const MESSAGES = {
  unauthorized: 'That token was not accepted. Copy it again from Settings > Mobile on the computer. / توکن اشتباه است.',
  rate_limited: 'Too many wrong attempts. Wait a minute and try again. / چند دقیقه صبر کن.',
  unreachable: 'Cannot reach the computer. Make sure the desktop app is open and this phone is on the same Wi-Fi. / ارتباط با کامپیوتر برقرار نشد.',
};

/**
 * Browser/phone only (no Electron preload): asks for the pairing token before the app renders.
 * The token is shown on the computer in Settings > Mobile and is kept in localStorage. It is checked against the
 * gateway first, so a typo or an unreachable computer is explained here instead of leaving a dead app behind.
 */
export default function MobilePairing({ children }) {
  const [paired] = useState(() => !!getMobileToken());
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(() => takeMobileError());
  if (paired) return children;
  const submit = async (e) => {
    e.preventDefault();
    const token = value.trim();
    if (!token || busy) return;
    setBusy(true);
    setError('');
    const result = await verifyMobileToken(token);
    if (result !== 'ok') { setBusy(false); setError(MESSAGES[result] || MESSAGES.unreachable); return; }
    setMobileToken(token);
    location.reload(); // App.jsx picks the bridge at load time, so reload with the token stored
  };
  return (
    <div className="flex min-h-[100dvh] items-center justify-center bg-neutral-950 p-6 text-neutral-100" style={{ paddingTop: 'max(1.5rem, env(safe-area-inset-top))', paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
      <form onSubmit={submit} className="w-full max-w-sm space-y-4">
        <h1 className="text-xl font-semibold">Connect to your computer</h1>
        <p className="text-sm text-neutral-400">Paste the pairing token from Settings &gt; Mobile in the desktop app.</p>
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        <input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          type="password"
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          disabled={busy}
          placeholder="Pairing token"
          className="w-full rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-3 text-base outline-none focus:border-blue-500"
        />
        <button type="submit" disabled={busy || !value.trim()} className="w-full rounded-lg bg-blue-600 py-3 text-sm font-medium hover:bg-blue-500 disabled:opacity-60">{busy ? 'Checking…' : 'Connect'}</button>
      </form>
    </div>
  );
}
