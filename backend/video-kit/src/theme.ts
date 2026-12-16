import {loadFont} from '@remotion/google-fonts/Vazirmatn';

// Vazirmatn covers Persian/Arabic and Latin. loadFont() is idempotent and blocks rendering until ready.
const {fontFamily: vazirmatn} = loadFont('normal', {weights: ['400', '700', '900'], subsets: ['arabic', 'latin']});

export const theme = {
  colors: {
    background: '#0B1020',
    surface: '#151C33',
    primary: '#4F8CFF',
    accent: '#FFB454',
    text: '#F5F7FF',
    textMuted: '#A8B1CC',
  },
  font: {
    family: `${vazirmatn}, Tahoma, 'Segoe UI', sans-serif`,
    weights: {regular: 400, bold: 700, black: 900},
  },
  // font sizes as a share of the frame's shorter side (keeps 16:9 / 9:16 / 1:1 consistent)
  size: {title: 0.085, subtitle: 0.045, body: 0.035},
} as const;

export type Theme = typeof theme;
