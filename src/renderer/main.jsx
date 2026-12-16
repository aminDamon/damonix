import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
// [FREE-BUILD] Login / registration screen turned off (main signs the local account in on start). To restore, uncomment.
// import AuthGate from './components/LoginScreen.jsx';
import MobilePairing from './components/MobilePairing.jsx';
import ErrorBoundary from './components/ErrorBoundary.jsx';
import './styles/index.css';

// Electron (real preload): unchanged. Plain browser / phone PWA: pairing screen first, then the app, which reads the
// stored token when it loads (pairing reloads the page). `?demo` keeps the old stub-only browser preview.
const pairFirst = !window.damon && !/[?&]demo\b/.test(location.search);

createRoot(document.getElementById('root')).render(
  <ErrorBoundary>
    {pairFirst ? <MobilePairing><App /></MobilePairing> : <App />}
    {/* [FREE-BUILD] was: <AuthGate><App /></AuthGate> */}
  </ErrorBoundary>,
);
