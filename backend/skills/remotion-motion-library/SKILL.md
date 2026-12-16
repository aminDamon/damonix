---
name: remotion-motion-library
description: Use when building Remotion scenes in the Damonix video kit that need cinematic transitions, kinetic typography, camera moves (zoom, pan, Ken Burns, parallax) or real footage behind text.
---

# Damonix motion library

Ready presets in the video kit. Import them from the kit's components, never re-implement them in a project:

```tsx
// from marketing/videos/_kit/src/<name>/Scene01.tsx
import {Scene, SafeText, CinematicTransition, KineticText, CameraMove, ParallaxLayer, MediaLayer} from '../components';
```

If an import is missing, the installed kit is old: repeat the kit template sync (step B0) first.

## Choose per video (do this in the storyboard)

| Video mood | Transition preset | Headline preset | Camera |
|---|---|---|---|
| Calm, premium, documentary | `blur-dissolve` or `dip-black` | `mask-reveal` | `ken-burns` 0.08-0.12 |
| Product / SaaS demo | `wipe` | `word-rise` | `zoom-in` 0.12 with `focus` |
| Energetic reel, promo | `whip-pan` or `zoom-punch` | `word-pop` | `zoom-in` 0.15-0.2 |
| Warm story, event | `light-leak` | `word-blur` | `pan-left` / `pan-right` 0.12 |
| Key figure or claim | (the video's preset) | `highlight` | still or `zoom-in` 0.08 |

Consistency rules:
- ONE transition preset for the whole video (`check:quality` rejects a second one). `TitleCard` and `Transition` count as another type (fade): do not mix them with `CinematicTransition`.
- At most two headline presets per video, one camera move per scene.
- Never animate more than three things at once.

## CinematicTransition

Wraps the content of one `Scene`. Each scene is rendered separately and joined, so a transition is "this scene leaves, the next one arrives" with no overlap.

```tsx
<Scene from={0} durationInFrames={120}>
  <CinematicTransition preset="whip-pan" mode="out" direction="right">
    ...scene content...
  </CinematicTransition>
</Scene>
```

- `mode`: `out` on the first scene, `in` on the last scene, `both` (default) in between. This keeps the first and last frames from being empty.
- `direction`: use `right` for Persian videos, `left` for English.
- `durationInFrames`: default 15. If you change it, use the same value everywhere.

## KineticText

```tsx
<KineticText preset="word-rise" size="title" delay={8}>تیم ایجنت‌ها برای پروژه شما</KineticText>
```

Presets: `word-rise`, `word-pop`, `word-blur`, `highlight`, `mask-reveal`. Whole words only, RTL automatic, letter-spacing 0. Keep headlines to about 8 words; use `SafeText` for body text. Give the text time to be read: stagger x words + 15 frames of entrance, then at least 0.3 s per word on screen.

## CameraMove

```tsx
<CameraMove preset="zoom-in" intensity={0.15} focus={[70, 30]} ease="cinematic">
  <MediaLayer src="screenshot.png" type="photo" />
</CameraMove>
```

Presets: `zoom-in`, `zoom-out`, `pan-left`, `pan-right`, `pan-up`, `pan-down`, `ken-burns`. The move lasts the whole scene. Put text OUTSIDE the `CameraMove` so it stays steady. Screenshots above 0.2 intensity get soft: use a larger source.

## ParallaxLayer

Stack layers far to near with rising `depth`; full-bleed layers need `cover`.

```tsx
<ParallaxLayer depth={0.2} cover><MediaLayer src="pexels-1.jpg" type="photo" dim={0.4} /></ParallaxLayer>
<ParallaxLayer depth={0.55}>...card or screenshot...</ParallaxLayer>
<ParallaxLayer depth={1}><KineticText>Headline</KineticText></ParallaxLayer>
```

## MediaLayer (real footage and photos)

```tsx
<MediaLayer src="pexels-857251.mp4" dim={0.45} />
```

- `src` is a file name in `marketing/videos/<name>/assets/` (rendered with `--public-dir=../<name>/assets`).
- `fit="blur-contain"` when the media's orientation differs from the frame (never crop a screenshot blindly).
- A clip must be at least as long as its scene (`startAtSeconds` + scene length); otherwise choose another clip.
- Text over footage needs `dim` 0.35-0.55. Footage is muted; sound comes from your audio track.

## Easing

Only `EASE.*` from `../easing`: `out`, `in`, `inOut`, `cinematic` (long camera-like moves), `pop` (small overshoot). Every `interpolate()` needs an `easing` option.

## Before rendering

1. `npm run check:quality -- --src src/<name> --static-only`
2. `npx remotion still` at one frame inside a transition and one in the middle of each scene; look at them.
