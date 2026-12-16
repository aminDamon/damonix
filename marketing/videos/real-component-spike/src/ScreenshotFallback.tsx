import React from 'react';
import {AbsoluteFill, Img, interpolate, useCurrentFrame} from 'remotion';
// Kit components only (video-quality rules): shared Scene, Transition, easing, theme and timing.
import {Scene, Transition} from '../../../../backend/video-kit/src/components';
import {EASE} from '../../../../backend/video-kit/src/easing';
import {theme} from '../../../../backend/video-kit/src/theme';
import {secondsToFrames} from '../../../../backend/video-kit/src/config';
import {SHOTS, FallbackShot} from './fallback-shots';

export const SHOT_FRAMES = secondsToFrames(3);
export const FALLBACK_FRAMES = SHOT_FRAMES * SHOTS.length;

// Ken-Burns: slow eased zoom toward the shot's origin, in the Scene's local frame.
const KenBurns: React.FC<{shot: FallbackShot}> = ({shot}) => {
  const frame = useCurrentFrame();
  const zoom = interpolate(frame, [0, SHOT_FRAMES], [1, shot.zoomTo], {easing: EASE.inOut});
  return (
    <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', overflow: 'hidden'}}>
      <Img
        src={shot.src}
        style={{width: '100%', height: '100%', objectFit: 'contain', transform: `scale(${zoom})`, transformOrigin: shot.origin}}
      />
    </AbsoluteFill>
  );
};

/** Fallback composition: each manual screenshot is a kit Scene with Ken-Burns and the shared fade Transition. */
export const ScreenshotFallback: React.FC = () => (
  <AbsoluteFill style={{backgroundColor: theme.colors.background}}>
    {SHOTS.map((shot, i) => (
      <Scene key={i} from={i * SHOT_FRAMES} durationInFrames={SHOT_FRAMES} name={`fallback-shot-${i + 1}`}>
        <KenBurns shot={shot} />
        <Transition mode="in" color={theme.colors.background} />
        <Transition mode="out" color={theme.colors.background} sceneDuration={SHOT_FRAMES} />
      </Scene>
    ))}
  </AbsoluteFill>
);
