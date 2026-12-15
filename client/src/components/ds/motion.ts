import type { CSSProperties } from 'react';
import './motion.css';

// Opt-in while the four pilot interactions are being evaluated. Keep JS and
// CSS on the same clock without adding an animation runtime to the shell.
export const motionPilot = {
  easeOut: 'cubic-bezier(.2, .82, .24, 1)',
  easeIn: 'cubic-bezier(.4, 0, .8, .35)',
  panel: { enter: 220, exit: 170 },
  centered: { enter: 160, exit: 120 },
  results: { enter: 120, exit: 0 },
} as const;

export function motionStyle(preset: 'panel' | 'centered' | 'results'): CSSProperties {
  const { enter, exit } = motionPilot[preset];
  return {
    '--pt-enter': `${enter}ms`,
    '--pt-exit': `${exit}ms`,
    '--pt-ease-out': motionPilot.easeOut,
    '--pt-ease-in': motionPilot.easeIn,
  } as CSSProperties;
}
