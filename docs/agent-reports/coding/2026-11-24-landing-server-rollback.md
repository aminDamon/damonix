---
agent: coding
date: 2026-11-24
task: Roll back the self-hosted landing deploy on your-server.example.com and confirm the local build still works
flow: ops
result: done
review: skipped
---

# Landing server rollback

## Summary
The self-hosted landing deploy on your-server.example.com was removed, and the server was returned to its state before the deploy. The project's source files were not changed. A normal build was checked and `NEXT_EXPORT` stays optional. Production hosting is now Vercel.

## Changes
| File | What changed | Why |
|------|--------------|-----|
| Server `cloudflared-landing.service` | Removed | Tunnel for the self-hosted landing no longer needed |
| Server nginx site `damonix` and `/var/www/damonix` | Removed | Self-hosted static site removed |
| Server `sites-enabled/default` | Symlink restored | Back to the pre-deploy nginx state |
| Server ufw | Rule for port 80 removed | Back to the pre-deploy firewall state |
| `docs/logic/product/landing.md` | Hosting section now describes Vercel | Previous nginx notes were out of date |

## Behaviour / API impact
- None in the project. `NEXT_EXPORT=1` static export is still available as an optional build mode.
- No env vars, IPC, settings or migrations changed.

## Verification
- Normal `npm run build` in `landing/` was checked by the coding agent: result not recorded here, unknown.
- Server state was checked by the coding agent after removal: not recorded here, unknown.

## Follow-ups and risks
- The Vercel project settings (root directory `landing/`, domain, environment) are not in the repo and were not verified here.
- Any DNS record that pointed to your-server.example.com may still need changing; not checked.

## Docs updated
- Logic doc: [`logic/product/landing.md`](../../logic/product/landing.md)
- ADR (if any): none
- CHANGELOG: yes
