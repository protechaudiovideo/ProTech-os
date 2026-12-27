import type { CSSProperties } from 'react';
import './motion.css';

// Effective milliseconds from the approved Safari preview at Half speed.
// These are visual durations only. Input, navigation and data changes are immediate.
const timings = {
  press: { enter: 130, exit: 240 },
  focus: { enter: 220, exit: 180 },
  selection: { enter: 330, exit: 330 },
  choice: { enter: 200, exit: 200 },
  menu: { enter: 290, exit: 200 },
  panel: { enter: 490, exit: 390 },
  route: { enter: 300, exit: 230 },
  results: { enter: 240, exit: 0 },
  // Related roles. Keep centered confirmations distinct from sliding sheets.
  centered: { enter: 360, exit: 240 },
  check: { enter: 240, exit: 180 },
  disclosure: { enter: 320, exit: 260 },
  hover: { enter: 180, exit: 160 },
} as const;

const previewEase = 'cubic-bezier(.18, .76, .26, 1)';
export const iosMotion = {
  ...timings,
  easeOut: previewEase,
  easeIn: previewEase,
  // Keep the incoming page distinguishable through the middle of the reveal.
  routeEase: 'cubic-bezier(.32, 0, .24, 1)',
  routeOffset: 'var(--spacing, .25rem)',
  // The preview drawer uses 1 - (1 - t)^3 when released from rest.
  drawerEase: 'cubic-bezier(.333333, 1, .666667, 1)',
} as const;

// Install once before first render, including overlays portaled into body.
export function installMotionTokens(root: HTMLElement) {
  root.style.setProperty('--pt-ease-out', iosMotion.easeOut);
  root.style.setProperty('--pt-ease-in', iosMotion.easeIn);
  for (const [key, { enter, exit }] of Object.entries(timings)) {
    root.style.setProperty(`--pt-${key}-enter`, `${enter}ms`);
    root.style.setProperty(`--pt-${key}-exit`, `${exit}ms`);
  }
}

export function motionStyle(preset: keyof typeof timings): CSSProperties {
  return {
    '--pt-enter': `var(--pt-${preset}-enter)`,
    '--pt-exit': `var(--pt-${preset}-exit)`,
  } as CSSProperties;
}
