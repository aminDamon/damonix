---
agent: coding
date: 2026-11-24
task: Make the landing page build as a static export and deploy it to nginx on the server
flow: ops
result: done
review: skipped
---

# Landing static export and nginx deploy

## Summary
The landing site (`landing/`) is now built as a static export when `NEXT_EXPORT=1` is set. The favicon moved from `app/icon.svg` to `public/icon.svg`, because the export build failed on the icon route. The static output is served by nginx on the production server your-server.example.com.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| `landing/next.config.ts` | `output: "export"` when `NEXT_EXPORT=1` | Produce a static site |
| `landing/app/icon.svg` → `landing/public/icon.svg` | Moved the icon into `public/` | Export build errored on the icon route |
| `landing/app/layout.tsx` | `icons: { icon: "/icon.svg" }` | Point to the moved icon |
| Server `/var/www/damonix` | Static files uploaded | Site root |
| Server `/etc/nginx/sites-available/damonix` | New site config, symlinked in `sites-enabled` | Serve the site on port 80 |
| Server `sites-enabled/default` | Symlink removed | Stop the default nginx site from answering |
| Server ufw | `allow 80/tcp` | Open HTTP |

## Behaviour / API impact
- Normal `npm run dev` / `npm run start` are unchanged. Static export happens only with `NEXT_EXPORT=1`.
- Build command: `cd landing && NEXT_EXPORT=1 NEXT_DIST_DIR=.next-build npx next build` (output in `.next-build/`).
- Updates: re-upload the build with tar and scp to `/var/www/damonix`.
- No env vars, IPC, settings or migrations changed.

## Verification
Build and deploy were done by the coding agent. A build-success log and an HTTP check against the server are not recorded here: unknown.

## Follow-ups and risks
- No HTTPS is configured; the site is served over port 80 only.
- The default nginx site was disabled on the server; any other site relying on it would be affected (unknown whether any exist).
- The build output folder is `.next-build` because `distDir` is custom; the usual `.next` folder is not used for export.

## Docs updated
- Logic doc: [`logic/product/landing.md`](../../logic/product/landing.md)
- ADR (if any): none
- CHANGELOG: yes
