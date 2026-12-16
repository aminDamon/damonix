import React from 'react';
import {AbsoluteFill, Sequence, useVideoConfig} from 'remotion';
import {theme} from '../theme';

type SceneProps = {
  /** Start frame inside the parent timeline. */
  from: number;
  durationInFrames: number;
  background?: string;
  name?: string;
  children: React.ReactNode;
};

/**
 * A timed scene on the themed background. Resolution and fps come from the
 * composition (see config.ts) - never set width/height/fps on a Scene.
 */
export const Scene: React.FC<SceneProps> = ({from, durationInFrames, background, name, children}) => {
  useVideoConfig(); // fails fast when used outside a composition
  return (
    <Sequence from={from} durationInFrames={durationInFrames} name={name} layout="none">
      <AbsoluteFill
        style={{
          backgroundColor: background ?? theme.colors.background,
          justifyContent: 'center',
          alignItems: 'center',
          color: theme.colors.text,
          fontFamily: theme.font.family,
        }}
      >
        {children}
      </AbsoluteFill>
    </Sequence>
  );
};
