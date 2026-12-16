import React from 'react';
import {interpolate, useCurrentFrame} from 'remotion';
// Kit Scene + Transition wrap every real component (check:quality rule embedded-scope).
import {Scene, Transition} from '../../../../backend/video-kit/src/components';
import {EASE} from '../../../../backend/video-kit/src/easing';
import {theme} from '../../../../backend/video-kit/src/theme';
// REAL Damonix renderer components, via the allowlisted src/embedded/ folder (no copy, no Electron/IPC).
import {AgentAvatar, AgentBadge, AGENTS} from './embedded';

const COLS = 7;
export const SPIKE_FRAMES = 90;

export const RealComponentSpike: React.FC = () => {
  const frame = useCurrentFrame();
  return (
    <Scene from={0} durationInFrames={SPIKE_FRAMES} name="real-components">
      <div style={{display: 'grid', gridTemplateColumns: `repeat(${COLS}, 150px)`, gap: 36}}>
        {AGENTS.map((a: {id: string; color: string}, i: number) => {
          const s = interpolate(frame - i * 3, [0, 20], [0, 1], {easing: EASE.out, extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
          return (
            <div
              key={a.id}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: 10,
                opacity: s,
                transform: `scale(${0.6 + 0.4 * s})`,
              }}
            >
              <AgentAvatar id={a.id} color={a.color} size={120} />
              <AgentBadge agent={a.id} trust={{up: i, down: 1}} />
            </div>
          );
        })}
      </div>
      <Transition mode="in" color={theme.colors.background} />
      <Transition mode="out" color={theme.colors.background} sceneDuration={SPIKE_FRAMES} />
    </Scene>
  );
};
