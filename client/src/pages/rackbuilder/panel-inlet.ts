import { araknisGrid, type AraknisLayout } from './RackPanelArt';

// Center and available touch area in the original 1000-unit wiring viewBox.
// Keep the extra hit space clear of outlet, RJ45, reset and rail controls.
export function panelInlet(diagram: AraknisLayout | 'wb6' | 'wb8' | 'wb12', compact: boolean, count: number):
  { x: number; y: number; w: number; h: number } | undefined {
  if (typeof diagram === 'string') {
    if (diagram !== 'wb' + count) return;
    switch (diagram) {
      // The WB-100 has a captive lead at the circular strain relief.
      case 'wb8': return { x: compact ? 903 : 890, y: compact ? 62 : 44, w: 96, h: 84 };
      case 'wb6': return { x: compact ? 81 : 89, y: compact ? 48 : 43, w: compact ? 62 : 84, h: 72 };
      case 'wb12': return { x: compact ? 910 : 900, y: compact ? 193 : 138, w: compact ? 78 : 100, h: 74 };
    }
  }
  // Front-port models show a logo here. Their AC inlet is on the opposite face.
  if (diagram.front || ![8, 16, 24].includes(count)) return;
  const { left, height } = araknisGrid(count, diagram, compact);
  return {
    x: (45 + left) / 2,
    y: height * .4,
    w: Math.min(120, left - 49),
    h: Math.min(96, height * .6),
  };
}
