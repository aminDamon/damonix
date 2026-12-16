import React from 'react';
import {AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig} from 'remotion';
import {EASE} from '../easing';

export type CameraPreset = 'zoom-in' | 'zoom-out' | 'pan-left' | 'pan-right' | 'pan-up' | 'pan-down' | 'ken-burns';
export type CameraEase = 'inOut' | 'cinematic' | 'out' | 'in';

type CameraMoveProps = {
  preset?: CameraPreset;
  /** Extra scale used by the move: 0.08 subtle, 0.15 standard, 0.3 dramatic. */
  intensity?: number;
  ease?: CameraEase;
  /** Defaults to the length of the enclosing Scene. */
  durationInFrames?: number;
  /** Zoom target in percent of the frame, e.g. [70, 30] to push into the top right. */
  focus?: [number, number];
  children: React.ReactNode;
};

/**
 * Virtual camera over its children (footage, screenshot, whole scene). The image always covers the frame: a pan only
 * travels inside the extra scale, so no edge is ever revealed.
 */
export const CameraMove: React.FC<CameraMoveProps> = ({preset = 'zoom-in', intensity = 0.15, ease = 'inOut', durationInFrames, focus = [50, 50], children}) => {
  const frame = useCurrentFrame();
  const config = useVideoConfig();
  const total = durationInFrames ?? config.durationInFrames;
  const p = interpolate(frame, [0, Math.max(1, total - 1)], [0, 1], {easing: EASE[ease], extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});

  const zoomed = 1 + intensity;
  // largest translation (percent of the frame) that keeps the scaled image covering it
  const reach = (intensity / 2) * 100;
  const travel = reach - p * 2 * reach; // +reach -> -reach
  let scale = zoomed;
  let x = 0;
  let y = 0;
  if (preset === 'zoom-in') scale = 1 + p * intensity;
  if (preset === 'zoom-out') scale = zoomed - p * intensity;
  if (preset === 'pan-left') x = -travel;
  if (preset === 'pan-right') x = travel;
  if (preset === 'pan-up') y = -travel;
  if (preset === 'pan-down') y = travel;
  if (preset === 'ken-burns') {
    scale = 1 + intensity * (0.35 + 0.65 * p);
    const room = ((scale - 1) / 2) * 100;
    x = room * (0.6 - 1.2 * p);
    y = room * (0.4 - 0.8 * p);
  }
  const isZoom = preset === 'zoom-in' || preset === 'zoom-out';

  return (
    <AbsoluteFill style={{overflow: 'hidden'}}>
      <AbsoluteFill style={{transform: `translate(${x}%, ${y}%) scale(${scale})`, transformOrigin: isZoom ? `${focus[0]}% ${focus[1]}%` : '50% 50%'}}>
        {children}
      </AbsoluteFill>
    </AbsoluteFill>
  );
};

type ParallaxLayerProps = {
  /** 0 = far background (does not move) ... 1 = closest layer (moves the full distance). */
  depth: number;
  direction?: 'horizontal' | 'vertical';
  /** Travel in px of the closest layer over the scene. Negative reverses. */
  distance?: number;
  /** Scale the layer up so its edges stay hidden (full-bleed layers). Turn off for floating elements. */
  cover?: boolean;
  durationInFrames?: number;
  children: React.ReactNode;
};

/** One depth layer: stack several, far to near, with rising depth to get a parallax shot. */
export const ParallaxLayer: React.FC<ParallaxLayerProps> = ({depth, direction = 'horizontal', distance = 120, cover = false, durationInFrames, children}) => {
  const frame = useCurrentFrame();
  const config = useVideoConfig();
  const total = durationInFrames ?? config.durationInFrames;
  const p = interpolate(frame, [0, Math.max(1, total - 1)], [0, 1], {easing: EASE.inOut, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
  const offset = (0.5 - p) * distance * depth;
  const side = direction === 'horizontal' ? config.width : config.height;
  const scale = cover ? 1 + Math.abs(distance * depth) / side : 1;
  const move = direction === 'horizontal' ? `translateX(${offset}px)` : `translateY(${offset}px)`;
  return <AbsoluteFill style={{transform: `${move} scale(${scale})`, justifyContent: 'center', alignItems: 'center'}}>{children}</AbsoluteFill>;
};
