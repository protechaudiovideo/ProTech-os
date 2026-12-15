import type { CSSProperties } from 'react';
import './motion.css';

// Normalized samples of Motion 12.43's spring({ duration: 420, bounce: 0,
// keyframes: [0, 1] }) at i/52. CSS interpolates between samples on its own
// clock. No animation loop, animated blur or extra runtime in the shell.
const softSpring = typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)')
  ? 'linear(0, 0.01402, 0.04994, 0.10028, 0.15938, 0.22307, 0.28828, 0.35284, 0.41523, 0.47445, 0.52988, 0.58118, 0.62824, 0.67107, 0.7098, 0.74464, 0.77582, 0.80362, 0.8283, 0.85015, 0.86944, 0.88641, 0.90132, 0.91439, 0.92581, 0.93579, 0.94448, 0.95204, 0.95861, 0.96432, 0.96926, 0.97354, 0.97724, 0.98043, 0.98319, 0.98557, 0.98762, 0.98939, 0.99091, 0.99221, 0.99333, 0.99429, 0.99512, 0.99583, 0.99644, 0.99696, 0.9974, 0.99778, 0.99811, 0.99839, 0.99862, 0.99883, 1)'
  : 'cubic-bezier(.17, .72, .24, 1)';

export const iosMotion = {
  easeOut: softSpring,
  easeIn: 'cubic-bezier(.32, 0, .25, 1)',
  panel: { enter: 420, exit: 320 },
  centered: { enter: 360, exit: 240 },
  menu: { enter: 180, exit: 120 },
  results: { enter: 220, exit: 0 },
} as const;


// Install once before first render, including for overlays portaled into body.
export function installMotionTokens(root: HTMLElement) {
  root.style.setProperty('--pt-ease-out', iosMotion.easeOut);
  root.style.setProperty('--pt-ease-in', iosMotion.easeIn);
  for (const key of ['panel', 'centered', 'menu', 'results'] as const) {
    const { enter, exit } = iosMotion[key];
    root.style.setProperty(`--pt-${key}-enter`, `${enter}ms`);
    root.style.setProperty(`--pt-${key}-exit`, `${exit}ms`);
  }
}

export function motionStyle(preset: 'panel' | 'centered' | 'menu' | 'results'): CSSProperties {
  return {
    '--pt-enter': `var(--pt-${preset}-enter)`,
    '--pt-exit': `var(--pt-${preset}-exit)`,
  } as CSSProperties;
}
