import React from 'react';
import {Composition} from 'remotion';
import {FPS, RESOLUTIONS} from '../../../../backend/video-kit/src/config';
import {RealComponentSpike, SPIKE_FRAMES} from './Spike';
import {ScreenshotFallback, FALLBACK_FRAMES} from './ScreenshotFallback';
import {TailwindCanary} from './TailwindCanary';

export const Root: React.FC = () => (
  <>
    <Composition id="RealComponentSpike" component={RealComponentSpike} durationInFrames={SPIKE_FRAMES} fps={FPS} width={RESOLUTIONS['16:9'].width} height={RESOLUTIONS['16:9'].height} />
    {/* Used when fallback-criteria.js says SCREENSHOT_FALLBACK (exact rules live in that file). */}
    <Composition id="ScreenshotFallback" component={ScreenshotFallback} durationInFrames={FALLBACK_FRAMES} fps={FPS} width={RESOLUTIONS['16:9'].width} height={RESOLUTIONS['16:9'].height} />
    {/* Tailwind canary (scripts/check-tailwind-canary.js renders one still and checks pixel colours). */}
    <Composition id="TailwindCanary" component={TailwindCanary} durationInFrames={30} fps={FPS} width={RESOLUTIONS['16:9'].width} height={RESOLUTIONS['16:9'].height} />
  </>
);
