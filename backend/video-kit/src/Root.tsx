import React from 'react';
import {Composition} from 'remotion';
import {FPS, RESOLUTIONS, secondsToFrames} from './config';
import {TitleCard} from './components';

// Starter composition. Copy it, keep FPS/RESOLUTIONS, replace the scenes.
const Promo: React.FC = () => (
  <>
    <TitleCard from={0} durationInFrames={secondsToFrames(3)} title="دامون ایجنت" subtitle="تیم ایجنت‌ها برای پروژه شما" />
    <TitleCard from={secondsToFrames(3)} durationInFrames={secondsToFrames(3)} title="Damonix" subtitle="A team of agents for your project" />
  </>
);

export const Root: React.FC = () => (
  <Composition
    id="Promo"
    component={Promo}
    durationInFrames={secondsToFrames(6)}
    fps={FPS}
    width={RESOLUTIONS['16:9'].width}
    height={RESOLUTIONS['16:9'].height}
  />
);
