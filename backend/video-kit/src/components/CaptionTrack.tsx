import React, {useMemo} from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {EASE} from '../easing';
import {MAX_TEXT_WIDTH_RATIO} from '../config';
import {theme} from '../theme';
import {activeIndex, CaptionWord, pageAt, paginate} from './captionPages';
import {isRtlText, wordRuns} from './words';

export type CaptionVariant = 'highlight' | 'box' | 'pop' | 'karaoke';

type CaptionTrackProps = {
  /** The "words" array of captions.json. */
  words: CaptionWord[];
  variant?: CaptionVariant;
  /** Where this scene starts on the audio's own clock (sum of the previous scenes), in milliseconds. */
  offsetMs?: number;
  /** Words shown at once. Default: 3 on vertical frames, 5 otherwise. */
  maxWords?: number;
  position?: 'bottom' | 'center';
  accent?: string;
  color?: string;
  /** Dark plate behind the line, for busy footage. */
  plate?: boolean;
  dir?: 'rtl' | 'ltr' | 'auto';
};

/**
 * Word-by-word styled captions synced to the audio. Whole words only (Persian letters stay joined), automatic RTL,
 * safe margins that clear the platform UI at the bottom of vertical videos.
 */
export const CaptionTrack: React.FC<CaptionTrackProps> = ({
  words,
  variant = 'highlight',
  offsetMs = 0,
  maxWords,
  position = 'bottom',
  accent = theme.colors.accent,
  color = theme.colors.text,
  plate = false,
  dir = 'auto',
}) => {
  const frame = useCurrentFrame();
  const {fps, width, height} = useVideoConfig();
  const vertical = height > width;
  const limit = maxWords ?? (vertical ? 3 : 5);
  const pages = useMemo(() => paginate(words, {maxWords: limit}), [words, limit]);

  const ms = offsetMs + (frame / fps) * 1000;
  const page = pageAt(pages, ms);
  if (!page) return null;

  const active = activeIndex(page, ms);
  const texts = page.words.map((w) => w.text);
  const rtl = dir === 'auto' ? isRtlText(texts.join(' ')) : dir === 'rtl';
  const framesSince = (startMs: number) => ((ms - startMs) / 1000) * fps;
  const enter = interpolate(framesSince(page.startMs), [0, 6], [0, 1], {easing: EASE.out, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});

  const renderWord = (i: number) => {
    const isActive = i === active;
    const spoken = i <= active;
    const style: React.CSSProperties = {display: 'inline-block', padding: '0 0.12em', borderRadius: '0.2em', color};
    if (variant === 'highlight' && isActive) style.color = accent;
    if (variant === 'karaoke') {
      style.color = spoken ? accent : color;
      style.opacity = spoken ? 1 : 0.65;
    }
    if (variant === 'box' && isActive) {
      style.backgroundColor = accent;
      style.color = theme.colors.background;
      style.textShadow = 'none';
    }
    if (variant === 'pop') {
      const scale = interpolate(framesSince(page.words[i].startMs), [0, 8], [0.7, 1], {easing: EASE.pop, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
      style.opacity = spoken ? 1 : 0;
      style.transform = `scale(${scale})`;
      if (isActive) style.color = accent;
    }
    return (
      <div key={i} style={style}>
        {texts[i]}
      </div>
    );
  };

  return (
    <AbsoluteFill
      style={{
        justifyContent: position === 'center' ? 'center' : 'flex-end',
        alignItems: 'center',
        paddingBottom: position === 'center' ? 0 : height * (vertical ? 0.2 : 0.08),
        pointerEvents: 'none',
      }}
    >
      <div
        dir={rtl ? 'rtl' : 'ltr'}
        style={{
          maxWidth: width * MAX_TEXT_WIDTH_RATIO,
          textAlign: 'center',
          fontFamily: theme.font.family,
          fontSize: Math.round(Math.min(width, height) * (vertical ? 0.07 : 0.058)),
          fontWeight: theme.font.weights.black,
          lineHeight: 1.6,
          letterSpacing: 0,
          textShadow: '0 2px 4px rgba(0,0,0,0.9), 0 0 18px rgba(0,0,0,0.7)',
          backgroundColor: plate ? 'rgba(0,0,0,0.55)' : undefined,
          padding: plate ? '0.15em 0.5em' : 0,
          borderRadius: 16,
          opacity: enter,
          transform: `translateY(${(1 - enter) * 18}px)`,
        }}
      >
        {wordRuns(texts, rtl).map((run, r) => (
          <React.Fragment key={run.indexes[0]}>
            {r > 0 ? ' ' : null}
            {run.ltr ? (
              <div dir="ltr" style={{display: 'inline-block'}}>
                {run.indexes.map((i, k) => (
                  <React.Fragment key={i}>
                    {k > 0 ? ' ' : null}
                    {renderWord(i)}
                  </React.Fragment>
                ))}
              </div>
            ) : (
              renderWord(run.indexes[0])
            )}
          </React.Fragment>
        ))}
      </div>
    </AbsoluteFill>
  );
};
