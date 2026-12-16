import React from 'react';

// Inline SVG avatars (no emoji). 48x48 viewBox.
const GLYPHS = {
  aminDamon: (c) => (
    <>
      <path d="M12 32 L10 17 L18 24 L24 13 L30 24 L38 17 L36 32 Z" fill={c} />
      <rect x="12" y="34" width="24" height="3.5" rx="1.5" fill={c} />
      <circle cx="10" cy="16" r="2" fill={c} /><circle cx="24" cy="12" r="2" fill={c} /><circle cx="38" cy="16" r="2" fill={c} />
    </>
  ),
  flow: (c) => (
    <g stroke={c} strokeWidth="2.6" strokeLinecap="round" fill="none">
      <path d="M24 12 V22 M24 22 L14 33 M24 22 L34 33 M24 22 V34" />
      <circle cx="24" cy="11" r="3.6" fill={c} stroke="none" />
      <circle cx="14" cy="35" r="3.2" fill={c} stroke="none" />
      <circle cx="34" cy="35" r="3.2" fill={c} stroke="none" />
      <circle cx="24" cy="36" r="3.2" fill={c} stroke="none" />
    </g>
  ),
  coding: (c) => (
    <g stroke={c} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" fill="none">
      <path d="M17 15 L8 24 L17 33" />
      <path d="M31 15 L40 24 L31 33" />
      <path d="M27 12 L21 36" strokeWidth="2.6" />
    </g>
  ),
  docs: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round">
      <rect x="10" y="30" width="28" height="6" rx="1.5" fill={c} fillOpacity=".25" />
      <rect x="12" y="23" width="25" height="6" rx="1.5" fill={c} fillOpacity=".25" />
      <path d="M14 11 H33 a2 2 0 0 1 2 2 V21 H14 a2 2 0 0 1 -2 -2 V13 a2 2 0 0 1 2 -2 Z" fill={c} fillOpacity=".25" />
      <path d="M18 15 H29 M18 18 H25" />
    </g>
  ),
  analyze: (c) => (
    <g fill="none" stroke={c} strokeWidth="3" strokeLinecap="round">
      <circle cx="21" cy="21" r="10" fill={c} fillOpacity=".15" />
      <path d="M28.5 28.5 L38 38" strokeWidth="4" />
      <path d="M16 22 L20 18 L23 22 L26 17" strokeWidth="2" strokeLinejoin="round" />
    </g>
  ),
  testing: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 10 H29 M21 10 V20 L12 36 a3 3 0 0 0 2.6 4.5 H33.4 A3 3 0 0 0 36 36 L27 20 V10" fill={c} fillOpacity=".15" />
      <path d="M19 31 L23 35 L30 27" strokeWidth="3" />
    </g>
  ),
  security: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M24 8 L37 13 V23 C37 31 31 37 24 40 C17 37 11 31 11 23 V13 Z" fill={c} fillOpacity=".18" />
      <path d="M18 24 L22.5 28.5 L30.5 19" strokeWidth="3" />
    </g>
  ),
  seo: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 36 V30 M18 36 V24 M26 36 V28 M34 36 V18" strokeWidth="4" />
      <path d="M9 22 L19 14 L25 18 L38 9" />
      <path d="M32 9 H38 V15" />
    </g>
  ),
  marketing: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 20 V28 H16 L32 36 V12 L16 20 Z" fill={c} fillOpacity=".18" />
      <path d="M16 28 L18 38 H24 L22 31" />
      <path d="M38 19 C40 22 40 26 38 29" strokeWidth="2.4" />
    </g>
  ),
  blog: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 10 H30 L36 16 V38 H12 Z" fill={c} fillOpacity=".18" />
      <path d="M18 22 H30 M18 28 H26" strokeWidth="2.4" />
      <path d="M30 10 V16 H36" strokeWidth="2.2" />
      <path d="M22 36 L38 20 L41 23 L25 39 L21 40 Z" fill={c} fillOpacity=".35" strokeWidth="2.2" />
    </g>
  ),
  video: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="14" width="23" height="20" rx="3" fill={c} fillOpacity=".18" />
      <path d="M31 21 L40 15 V33 L31 27" />
      <path d="M17 20 L23 24 L17 28 Z" fill={c} fillOpacity=".5" strokeWidth="2" />
    </g>
  ),
  asking: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 12 H38 V30 H25 L17 38 V30 H10 Z" fill={c} fillOpacity=".18" />
      <path d="M18 21 H30 M18 26 H25" strokeWidth="2.4" />
    </g>
  ),
  idea: (c) => (
    <g fill="none" stroke={c} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M24 8 C16.5 8 12 13.5 12 19.5 C12 24 14.5 26.5 17 29.5 C18.2 31 18.5 32.5 18.5 34 H29.5 C29.5 32.5 29.8 31 31 29.5 C33.5 26.5 36 24 36 19.5 C36 13.5 31.5 8 24 8 Z" fill={c} fillOpacity=".18" />
      <path d="M19.5 38.5 H28.5 M21.5 42 H26.5" />
      <path d="M21 25 L24 20 L27 25" strokeWidth="2.2" />
    </g>
  ),
  // GitHub "Invertocat" mark (official 16x16 path, scaled to the 48 viewBox)
  github: (c) => (
    <g transform="translate(9 9) scale(1.875)" fill={c}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </g>
  ),
};

const BG = { github: '#1a1a1a', aminDamon: '#451a03', flow: '#172554', coding: '#0f2a5c', docs: '#431407', analyze: '#172554', testing: '#500724', security: '#431407', idea: '#422006', asking: '#451a03', seo: '#022c22', marketing: '#4a044e', blog: '#4c0519', video: '#431407' };

export default function AgentAvatar({ id, color, size = 56, reason }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden={reason ? undefined : 'true'} role={reason ? 'img' : undefined}>
      {reason && <title>{reason}</title>}
      <defs>
        <radialGradient id={`av-${id}`} cx="50%" cy="35%" r="75%">
          <stop offset="0" stopColor={BG[id]} stopOpacity="0.9" />
          <stop offset="1" stopColor="#080808" />
        </radialGradient>
      </defs>
      <circle cx="24" cy="24" r="23" fill={`url(#av-${id})`} stroke={color} strokeOpacity="0.55" strokeWidth="1.2" />
      {GLYPHS[id](color)}
    </svg>
  );
}
