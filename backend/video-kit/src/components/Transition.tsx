import React from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame} from 'remotion';
import {EASE} from '../easing';
import {TIMING} from '../config';

type TransitionProps = {
  /** 'in' fades a scene in (use at its start); 'out' fades it out (use at its end). */
  mode: 'in' | 'out';
  /** Colour covered while fading (normally theme.colors.background). */
  color: string;
  durationInFrames?: number;
  /** Required for mode 'out': the scene length, so the fade lands on its last frame. */
  sceneDuration?: number;
};

/**
 * Standard scene transition: an overlay that fades out (mode 'in') or in
 * (mode 'out') over TIMING.transition frames with the shared easing.
 * Render it as the LAST child of a Scene so it sits on top.
 * The frame is local to the enclosing Sequence (the Scene).
 */
export const Transition: React.FC<TransitionProps> = ({mode, color, durationInFrames = TIMING.transition, sceneDuration}) => {
  const frame = useCurrentFrame();
  let opacity: number;
  if (mode === 'in') {
    opacity = interpolate(frame, [0, durationInFrames], [1, 0], {easing: EASE.out, extrapolateRight: 'clamp'});
  } else {
    const total = sceneDuration ?? durationInFrames;
    opacity = interpolate(frame, [total - durationInFrames, total], [0, 1], {
      easing: EASE.in,
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    });
  }
  return <AbsoluteFill style={{backgroundColor: color, opacity, pointerEvents: 'none'}} />;
};
