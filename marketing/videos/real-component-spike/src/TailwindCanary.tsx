import React from 'react';
import './video.css';

// Canary for Tailwind in Remotion: a full-frame `bg-accent` (rgb(var(--accent-rgb))) tile on the left and a `dark:` tile on the right.
// scripts/check-tailwind-canary.js renders one still and checks the pixel colours programmatically.
// If Tailwind is not applied the frame is transparent/black and the check fails.
export const CANARY_COLORS = {accent: [245, 158, 11], darkVariant: [26, 26, 26]} as const;

export const TailwindCanary: React.FC = () => (
  <div className="dark flex h-full w-full">
    <div className="h-full w-1/2 bg-accent" />
    <div className="h-full w-1/2 bg-white dark:bg-surface-2" />
  </div>
);
