---
name: caption-styling
description: Use when a video has narration or speech and needs synced, styled word-by-word captions (subtitles) - transcription with ElevenLabs speech-to-text or local Whisper, then the kit CaptionTrack.
---

# Styled word-by-word captions

Pipeline: final voice track -> word timings (`captions.json`) -> review the text -> `CaptionTrack` in each scene.

## 1. Fix the audio first

Transcribe the exact voice track the video will use (narration, or the clip's own sound), already trimmed. Any later cut moves every timestamp. Transcribe speech only, not the mix with music. Copy it into `marketing/videos/<name>/assets/`.

## 2. Transcribe

**ElevenLabs** (preferred when the `mcp__damon_media__transcribe_audio` tool exists and the user did not ask for offline work):

```
transcribe_audio { "file": "marketing/videos/<name>/assets/voice.mp3", "project": "<name>", "language": "fa" }
```

It uploads the file to ElevenLabs and uses the user's credits. Do not repeat a call that succeeded.

**Local Whisper** (no key, offline after the install). Run from `marketing/videos/_kit/` (kit ready, step B1):

```
node scripts/transcribe-whisper.js check
node scripts/transcribe-whisper.js run --input ../<name>/assets/voice.mp3 --out src/<name>/captions.json --language fa
```

If `check` fails, ASK FIRST with a WHY_QUESTION (it downloads whisper.cpp and the model into the kit: medium about 1.5 GB, small about 500 MB, large-v3 about 3 GB). Only after a yes: `node scripts/transcribe-whisper.js install --model medium` (long command timeout). For Persian use `medium` or `large-v3`; `small` makes many mistakes. Pass the same `--model` to `check`, `install` and `run`.

Both engines write:

```json
{"version": 1, "engine": "elevenlabs", "language": "fa", "words": [{"text": "سلام", "startMs": 120, "endMs": 480}]}
```

## 3. Review the text (always)

Read `captions.json`. If you know the script (you wrote the narration), correct misheard words, spelling, Persian half-spaces (ZWNJ) and brand names in `text`. Never change `startMs` / `endMs` unless a word is clearly mistimed; when merging two words, keep the first start and the last end. Tell the user if parts were unclear.

## 4. Render

```tsx
import {Scene, CaptionTrack} from '../components';
import captions from './captions.json';

// SCENE_START_MS = sum of the durations of all earlier scenes, on the audio's clock
<Scene from={0} durationInFrames={DURATION}>
  ...scene content...
  <CaptionTrack words={captions.words} variant="highlight" offsetMs={SCENE_START_MS} />
</Scene>
```

Scenes are rendered one by one, so each one MUST get its own `offsetMs` (frames of earlier scenes / 30 * 1000). The first scene uses 0. Put `CaptionTrack` after the other content, and outside any `CameraMove` or `CinematicTransition` so captions stay steady across cuts.

| Variant | Look | Good for |
|---|---|---|
| `highlight` | spoken word takes the accent colour | default, any video |
| `box` | accent pill behind the spoken word | reels, busy footage |
| `pop` | words appear one by one with a bounce | energetic short promos |
| `karaoke` | spoken words stay coloured | lyrics, slow narration |

Options: `maxWords` (default 3 vertical, 5 otherwise), `position` (`bottom` default, `center` for hook scenes), `accent`, `color`, `plate` (dark backing on bright footage), `dir`.

Rules:
- One variant and one accent for the whole video.
- No other text in the caption area; headlines go higher up in scenes that have captions.
- Persian: never write your own letter-by-letter caption animation; use this component.

## 5. Verify

Render stills at the middle of three words (frame = (ms - offsetMs) / 1000 * 30) and check: right word active, RTL order correct, mixed English words in reading order, nothing outside the safe area.
