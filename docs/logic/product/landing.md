---
title: Landing page (landing/)
area: product
status: current
updated: 2026-11-24
summary: Standalone Next.js marketing page in landing/. Not part of the Electron app. Lists its sections, scripts, static export build, the single download link setting and the Guardrails scroll behaviour.
sources:
  - landing/package.json
  - landing/app/page.tsx
  - landing/app/layout.tsx
  - landing/next.config.ts
  - landing/public/icon.svg
  - landing/lib/config.ts
  - landing/components/sections/Guardrails.tsx
  - landing/components/ui/DownloadButton.tsx
---

# Landing page (`landing/`)

`landing/` is a separate project with its own `package.json` and lockfile. It is not wired into the Electron app and is not built by the root `npm` scripts.

## Stack
Next.js 15, TypeScript, Tailwind CSS v4, Framer Motion.

## Scripts
Run inside `landing/`:
- `npm run dev`, `npm run build`, `npm run start`
- `npm run lint`: runs `tsc --noEmit` (type check only, no ESLint).

## Build and hosting
- `next.config.ts` sets `output: "export"` only when `NEXT_EXPORT=1`. Normal `dev`/`start`/`build` are unchanged, and `NEXT_EXPORT` is optional.
- Static export build (optional): `cd landing && NEXT_EXPORT=1 NEXT_DIST_DIR=.next-build npx next build`. The output goes to `landing/.next-build/` because `distDir` is custom.
- The favicon is `landing/public/icon.svg`, referenced from `app/layout.tsx` (`icons: { icon: "/icon.svg" }`). It was previously `app/icon.svg`, which broke the export build.
- Production deploy: **Vercel**, root directory `landing/`, live at https://damonix-site-beta.vercel.app/. An earlier self-hosted nginx setup was removed.

## Sections
Hero, TeamSection, HowItWorks, Features, Pricing, Footer. Components live in `landing/components/` (sections in `components/sections/`). Shared helpers include `ParticleGrid`, `Reveal`, `GlowCard`, `StatusDot` and `icons`.

## Download link
- **Single setting:** `landing/lib/config.ts` exports `DOWNLOAD_URL`. It is an empty placeholder until the installer is published; set it there and nowhere else.
- **Default target:** `components/ui/DownloadButton.tsx` uses `DOWNLOAD_URL` when no `href` is passed. If the constant is empty, it falls back to `#download`.
- **Explicit `href`:** buttons with their own `href` (for example Hero's `#how`) keep it unchanged.
- **External links:** an http(s) `href` opens in a new tab with `target="_blank"` and `rel="noopener noreferrer"`. In-page anchors get neither attribute.

## Guardrails section
`components/sections/Guardrails.tsx` shows a numbered list of rules as the visitor scrolls.
- The active step is one React state value, derived from the page's scroll progress (`useMotionValueEvent`).
- Only one step (`Rule` and `Numeral`) is rendered at a time, inside `AnimatePresence mode="wait"`, so steps never overlap on screen.
- Both `Rule` and `Numeral` take their scroll window from the shared `ruleWindow(i)` helper, so each rule's fade-out finishes before the next rule's fade-in begins.
- It replaced four scroll-linked opacity/position windows, which could overlap during fast scrolling.

## Tests
None. `npm run lint` (`tsc --noEmit`) is the only check.

## Known limitations
- `DOWNLOAD_URL` is empty, so the default download buttons point to `#download` until a real link is set.
