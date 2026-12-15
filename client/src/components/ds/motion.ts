import type { CSSProperties } from 'react';
import './motion.css';

// Opt-in while the four pilot interactions are being evaluated. Keep JS and
// CSS on the same clock without adding an animation runtime to the shell.
export const motionPilot = {
  easeOut: 'cubic-bezier(.24, .55, .3, 1)',
  easeIn: 'cubic-bezier(.4, 0, .8, .35)',
  panel: { enter: 220, exit: 170 },
  centered: { enter: 200, exit: 140 },
  results: { enter: 160, exit: 0 },
} as const;

// Normalized samples of Motion 12.43's spring({ duration: 420, bounce: 0,
// keyframes: [0, 1] }) at i/52. CSS interpolates between samples on its own
// clock. No animation loop, animated blur or extra runtime in the shell.
const softSpring = typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)')
  ? 'linear(0, 0.01402, 0.04994, 0.10028, 0.15938, 0.22307, 0.28828, 0.35284, 0.41523, 0.47445, 0.52988, 0.58118, 0.62824, 0.67107, 0.7098, 0.74464, 0.77582, 0.80362, 0.8283, 0.85015, 0.86944, 0.88641, 0.90132, 0.91439, 0.92581, 0.93579, 0.94448, 0.95204, 0.95861, 0.96432, 0.96926, 0.97354, 0.97724, 0.98043, 0.98319, 0.98557, 0.98762, 0.98939, 0.99091, 0.99221, 0.99333, 0.99429, 0.99512, 0.99583, 0.99644, 0.99696, 0.9974, 0.99778, 0.99811, 0.99839, 0.99862, 0.99883, 1)'
  : 'cubic-bezier(.17, .72, .24, 1)';

export const iosPilot = {
  easeOut: softSpring,
  easeIn: 'cubic-bezier(.32, 0, .25, 1)',
  panel: { enter: 420, exit: 320 },
  centered: { enter: 360, exit: 240 },
  results: { enter: 220, exit: 0 },
} as const;

// A sheet can live in a portal and the results may already be mounted when
// the comparison changes. Both inherit the same temporary root variables.
export function enableIosPilot(root: HTMLElement) {
  const variables = {
    '--pt-ios-curve': iosPilot.easeOut,
    '--pt-ios-dismiss': iosPilot.easeIn,
    '--pt-ios-panel-enter': `${iosPilot.panel.enter}ms`,
    '--pt-ios-panel-exit': `${iosPilot.panel.exit}ms`,
    '--pt-ios-centered-enter': `${iosPilot.centered.enter}ms`,
    '--pt-ios-centered-exit': `${iosPilot.centered.exit}ms`,
    '--pt-ios-results-enter': `${iosPilot.results.enter}ms`,
  };
  root.setAttribute('data-pilot-ios', '');
  for (const [name, value] of Object.entries(variables)) root.style.setProperty(name, value);
  return () => {
    root.removeAttribute('data-pilot-ios');
    for (const name of Object.keys(variables)) root.style.removeProperty(name);
  };
}

export function motionStyle(preset: 'panel' | 'centered' | 'results'): CSSProperties {
  const { enter, exit } = motionPilot[preset];
  return {
    '--pt-enter': `var(--pt-ios-${preset}-enter, ${enter}ms)`,
    '--pt-exit': `var(--pt-ios-${preset}-exit, ${exit}ms)`,
    '--pt-ease-out': `var(--pt-ios-curve, ${motionPilot.easeOut})`,
    '--pt-ease-in': `var(--pt-ios-dismiss, ${motionPilot.easeIn})`,
  } as CSSProperties;
}
