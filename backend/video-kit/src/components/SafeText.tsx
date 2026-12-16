import React from 'react';
import {interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {EASE} from '../easing';
import {MAX_TEXT_WIDTH_RATIO, TIMING} from '../config';
import {theme} from '../theme';

type SafeTextProps = {
  children: string;
  /** Text direction. 'auto' picks rtl when the phrase contains Persian/Arabic letters. */
  dir?: 'rtl' | 'ltr' | 'auto';
  size?: keyof typeof theme.size;
  weight?: keyof typeof theme.font.weights;
  color?: string;
  /** Entrance animation of the WHOLE phrase. */
  animation?: 'fade' | 'slide-up' | 'slide-side';
  /** Frames to wait before the entrance starts. */
  delay?: number;
};

const RTL_CHARS = /[֐-ࣿיִ-﷿ﹰ-﻿]/;

/**
 * Persian-safe text. Rules enforced here (do not bypass with raw CSS):
 *  - the whole phrase animates as ONE element (fade / slide); never split into
 *    letters or words, never "typewriter" - that breaks Persian letter joining;
 *  - letter-spacing is always 0 (any spacing breaks the joined glyphs);
 *  - width never exceeds 80% of the frame (wraps instead of overflowing).
 */
export const SafeText: React.FC<SafeTextProps> = ({
  children,
  dir = 'auto',
  size = 'subtitle',
  weight = 'bold',
  color = theme.colors.text,
  animation = 'fade',
  delay = 0,
}) => {
  const frame = useCurrentFrame();
  const {width, height} = useVideoConfig();

  const progress = interpolate(frame - delay, [0, TIMING.fadeIn], [0, 1], {
    easing: EASE.out,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const isRtl = dir === 'auto' ? RTL_CHARS.test(children) : dir === 'rtl';
  const slide = (1 - progress) * TIMING.slideDistance;
  const transform =
    animation === 'slide-up'
      ? `translateY(${slide}px)`
      : animation === 'slide-side'
        ? `translateX(${isRtl ? -slide : slide}px)`
        : undefined;

  return (
    <div
      dir={isRtl ? 'rtl' : 'ltr'}
      style={{
        maxWidth: width * MAX_TEXT_WIDTH_RATIO,
        textAlign: 'center',
        fontFamily: theme.font.family,
        fontSize: Math.round(Math.min(width, height) * theme.size[size]),
        fontWeight: theme.font.weights[weight],
        color,
        lineHeight: 1.5, // Persian ascenders/diacritics need more than 1.2
        letterSpacing: 0,
        wordBreak: 'normal',
        overflowWrap: 'break-word',
        opacity: progress,
        transform,
      }}
    >
      {children}
    </div>
  );
};
