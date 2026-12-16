import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';

// The dev server injects an inline React-refresh script and talks to Vite over a websocket, so the strict CSP in
// index.html is loosened for `vite` (serve) only; production builds keep it as written.
const devCsp = {
  name: 'damon-dev-csp',
  transformIndexHtml(html, ctx) {
    if (!ctx.server) return html;
    return html.replace(/(<meta http-equiv="Content-Security-Policy" content=")[^"]*(")/, `$1default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' data: blob:; worker-src 'self' blob:; connect-src 'self' ws://127.0.0.1:5173 http://127.0.0.1:5173; object-src 'none'; base-uri 'self'$2`);
  },
};

export default defineConfig({
  root: path.resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react(), devCsp],
  build: { outDir: path.resolve(__dirname, 'src/renderer/dist'), emptyOutDir: true },
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
});
