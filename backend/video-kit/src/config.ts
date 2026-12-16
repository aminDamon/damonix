// Fixed output format. Every composition uses these, never ad-hoc numbers.
export const FPS = 30;

export type Aspect = '16:9' | '9:16' | '1:1';

export const RESOLUTIONS: Record<Aspect, {width: number; height: number}> = {
  '16:9': {width: 1920, height: 1080},
  '9:16': {width: 1080, height: 1920},
  '1:1': {width: 1080, height: 1080},
};

export const secondsToFrames = (seconds: number): number => Math.round(seconds * FPS);

// Standard timings (in frames) shared by all components.
export const TIMING = {
  fadeIn: 15, // 0.5 s
  fadeOut: 12,
  transition: 15, // standard scene-to-scene transition
  slideDistance: 60, // px
  stagger: 4, // frames between two words of a kinetic headline
} as const;

// Text must never be wider than this share of the frame (safe margins on every aspect).
export const MAX_TEXT_WIDTH_RATIO = 0.8;
