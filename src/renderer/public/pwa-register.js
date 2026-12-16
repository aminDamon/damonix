// Registers the service worker only where it can work: a real http(s) origin (not Electron's file://, not the Vite dev server).
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol) && location.port !== '5173') {
  window.addEventListener('load', () => { navigator.serviceWorker.register('./sw.js').catch(() => {}); });
}
