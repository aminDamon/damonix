import React from 'react';
import {AbsoluteFill} from 'remotion';
import {Scene} from './Scene';
import {SafeText} from './SafeText';
import {Transition} from './Transition';
import {TIMING} from '../config';
import {theme} from '../theme';

type TitleCardProps = {
  from: number;
  durationInFrames: number;
  title: string;
  subtitle?: string;
  dir?: 'rtl' | 'ltr' | 'auto';
};

/** Branded title scene: title, accent bar, optional subtitle, standard in/out transitions. */
export const TitleCard: React.FC<TitleCardProps> = ({from, durationInFrames, title, subtitle, dir}) => (
  <Scene from={from} durationInFrames={durationInFrames} name={`Title: ${title}`}>
    <AbsoluteFill style={{justifyContent: 'center', alignItems: 'center', gap: 32, flexDirection: 'column'}}>
      <SafeText size="title" weight="black" animation="slide-up" dir={dir}>
        {title}
      </SafeText>
      <div style={{width: 160, height: 8, borderRadius: 4, backgroundColor: theme.colors.accent}} />
      {subtitle ? (
        <SafeText size="subtitle" weight="regular" color={theme.colors.textMuted} delay={TIMING.fadeIn} dir={dir}>
          {subtitle}
        </SafeText>
      ) : null}
    </AbsoluteFill>
    <Transition mode="in" color={theme.colors.background} />
    <Transition mode="out" color={theme.colors.background} sceneDuration={durationInFrames} />
  </Scene>
);
