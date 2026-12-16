import React from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {EASE} from '../easing';
import {TIMING} from '../config';
import {theme} from '../theme';

export type CinematicPreset = 'dip-black' | 'wipe' | 'whip-pan' | 'zoom-punch' | 'blur-dissolve' | 'light-leak';

type CinematicTransitionProps = {
  preset: CinematicPreset;
  /** Which edge(s) of the scene animate. Use 'out' on the first scene and 'in' on the last one. */
  mode?: 'in' | 'out' | 'both';
  durationInFrames?: number;
  /** Defaults to the length of the enclosing Scene. */
  sceneDuration?: number;
  /** Colour behind moving content and of the wipe panel. */
  color?: string;
  /** Travel direction of 'wipe' and 'whip-pan' (use 'right' for Persian videos). */
  direction?: 'left' | 'right';
  children: React.ReactNode;
};

/**
 * Cinematic scene edges. Wraps the content of ONE Scene, so it works with the one-scene-one-render pipeline (no
 * overlapping clips needed): the scene leaves with the preset and the next one arrives with the same preset.
 * One preset per video (check:quality enforces it).
 */
export const CinematicTransition: React.FC<CinematicTransitionProps> = ({
  preset,
  mode = 'both',
  durationInFrames = TIMING.transition,
  sceneDuration,
  color = theme.colors.background,
  direction = 'left',
  children,
}) => {
  const frame = useCurrentFrame();
  const config = useVideoConfig();
  const total = sceneDuration ?? config.durationInFrames;
  const last = total - 1;

  // 0 = untouched scene, 1 = fully gone
  const entering = mode === 'out' ? 0 : interpolate(frame, [0, durationInFrames], [1, 0], {easing: EASE.cinematic, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const leaving = mode === 'in' ? 0 : interpolate(frame, [last - durationInFrames, last], [0, 1], {easing: EASE.cinematic, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const out = leaving > entering;
  const amount = out ? leaving : entering;
  const sign = direction === 'left' ? 1 : -1;

  const content: React.CSSProperties = {justifyContent: 'center', alignItems: 'center'};
  let overlay: React.ReactNode = null;

  if (preset === 'dip-black') {
    overlay = <AbsoluteFill style={{backgroundColor: '#000', opacity: amount}} />;
  } else if (preset === 'wipe') {
    // entering: the panel slides off ahead; leaving: it follows in from behind
    const offset = (1 - amount) * 101 * sign * (out ? 1 : -1);
    overlay = amount > 0 ? <AbsoluteFill style={{backgroundColor: color, transform: `translateX(${offset}%)`}} /> : null;
  } else if (preset === 'whip-pan') {
    content.transform = `translateX(${amount * 100 * sign * (out ? -1 : 1)}%)`;
    content.filter = amount > 0 ? `blur(${amount * 36}px)` : undefined;
  } else if (preset === 'zoom-punch') {
    content.transform = `scale(${1 + amount * (out ? 0.35 : 0.25)})`;
    content.opacity = 1 - amount;
  } else if (preset === 'blur-dissolve') {
    content.filter = amount > 0 ? `blur(${amount * 28}px)` : undefined;
    content.opacity = 1 - amount;
  } else {
    // light-leak: a warm bloom washes over the cut
    content.filter = amount > 0 ? `brightness(${1 + amount * 0.8})` : undefined;
    overlay = (
      <AbsoluteFill
        style={{
          background: `radial-gradient(circle at ${out ? 20 + amount * 40 : 80 - amount * 40}% 35%, #FFF3D6 0%, ${theme.colors.accent} 45%, transparent 100%)`,
          opacity: amount,
        }}
      />
    );
  }

  return (
    <AbsoluteFill style={{backgroundColor: color, overflow: 'hidden'}}>
      <AbsoluteFill style={content}>{children}</AbsoluteFill>
      {overlay}
    </AbsoluteFill>
  );
};
