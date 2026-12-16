import {Easing} from 'remotion';

// One easing vocabulary for the whole kit. Do not inline Easing.* elsewhere.
export const EASE = {
  // entrances: fast start, soft landing
  out: Easing.bezier(0.16, 1, 0.3, 1),
  // exits: soft start, fast finish
  in: Easing.bezier(0.7, 0, 0.84, 0),
  // movements between two resting positions
  inOut: Easing.bezier(0.65, 0, 0.35, 1),
  // camera moves and cinematic transitions: long soft start, long soft landing
  cinematic: Easing.bezier(0.83, 0, 0.17, 1),
  // pop-in with a small overshoot (words, badges)
  pop: Easing.bezier(0.34, 1.56, 0.64, 1),
  linear: Easing.linear,
} as const;
