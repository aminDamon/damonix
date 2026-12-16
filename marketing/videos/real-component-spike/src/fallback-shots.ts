// Manual UI screenshots for the fallback path. Drop PNGs in ../public (crop out chat panels / private data),
// import them here and add one entry each; the composition length follows this list.
// vq-ignore: component (screenshot asset of this project, not code)
import ui1 from '../public/fallback-ui-1.png';

export type FallbackShot = {
  src: string;
  /** Ken-Burns: end zoom and the transform origin the zoom drifts toward. */
  zoomTo: number;
  origin: string;
};

export const SHOTS: FallbackShot[] = [{src: ui1, zoomTo: 1.12, origin: '30% 40%'}];
