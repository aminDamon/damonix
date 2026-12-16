import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {EASE} from '../easing';
import {MAX_TEXT_WIDTH_RATIO, TIMING} from '../config';
import {theme} from '../theme';
import {isRtlText, splitWords, wordRuns} from './words';

export type KineticPreset = 'word-rise' | 'word-pop' | 'word-blur' | 'highlight' | 'mask-reveal';

type KineticTextProps = {
  children: string;
  preset?: KineticPreset;
  size?: keyof typeof theme.size;
  weight?: keyof typeof theme.font.weights;
  color?: string;
  /** Marker colour of the 'highlight' preset. */
  accent?: string;
  dir?: 'rtl' | 'ltr' | 'auto';
  /** Frames to wait before the entrance starts. */
  delay?: number;
  /** Frames between two words. */
  stagger?: number;
};

/**
 * Kinetic headline. Words (never letters) enter one after another, so Persian letter joining stays intact;
 * 'mask-reveal' uncovers the whole phrase in reading direction. Same safety rules as SafeText: letter-spacing 0,
 * automatic RTL, at most 80% of the frame width.
 */
export const KineticText: React.FC<KineticTextProps> = ({
  children,
  preset = 'word-rise',
  size = 'title',
  weight = 'black',
  color = theme.colors.text,
  accent = theme.colors.primary,
  dir = 'auto',
  delay = 0,
  stagger = TIMING.stagger,
}) => {
  const frame = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const rtl = dir === 'auto' ? isRtlText(children) : dir === 'rtl';
  const fontSize = Math.round(Math.min(width, height) * theme.size[size]);

  const box: React.CSSProperties = {
    maxWidth: width * MAX_TEXT_WIDTH_RATIO,
    textAlign: 'center',
    fontFamily: theme.font.family,
    fontSize,
    fontWeight: theme.font.weights[weight],
    color,
    lineHeight: 1.5,
    letterSpacing: 0,
    overflowWrap: 'break-word',
  };

  if (preset === 'mask-reveal') {
    const p = interpolate(frame - delay, [0, TIMING.fadeIn * 2], [0, 1], {easing: EASE.cinematic, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
    const hidden = `${(1 - p) * 100}%`;
    return (
      <div dir={rtl ? 'rtl' : 'ltr'} style={{...box, clipPath: rtl ? `inset(0 0 0 ${hidden})` : `inset(0 ${hidden} 0 0)`}}>
        {children}
      </div>
    );
  }

  const words = splitWords(children);
  const renderWord = (i: number) => {
    const local = frame - delay - i * stagger;
    const p = interpolate(local, [0, TIMING.fadeIn], [0, 1], {easing: EASE.out, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
    const pop = interpolate(local, [0, TIMING.fadeIn], [0.6, 1], {easing: EASE.pop, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
    const style: React.CSSProperties = {display: 'inline-block', opacity: p};
    if (preset === 'word-rise') style.transform = `translateY(${(1 - p) * TIMING.slideDistance}px)`;
    if (preset === 'word-pop') style.transform = `scale(${pop})`;
    if (preset === 'word-blur') style.filter = `blur(${(1 - p) * 18}px)`;
    if (preset === 'highlight') {
      style.backgroundImage = `linear-gradient(${accent}, ${accent})`;
      style.backgroundRepeat = 'no-repeat';
      style.backgroundPosition = rtl ? 'right bottom' : 'left bottom';
      style.backgroundSize = `${p * 100}% 30%`;
      style.padding = '0 0.08em';
    }
    return (
      <div key={i} style={style}>
        {words[i]}
      </div>
    );
  };

  return (
    <div dir={rtl ? 'rtl' : 'ltr'} style={box}>
      {wordRuns(words, rtl).map((run, r) => (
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
  );
};
