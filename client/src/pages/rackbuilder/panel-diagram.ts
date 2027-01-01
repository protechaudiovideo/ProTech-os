import type { WiringPanel } from '@shared/rack-wiring';
import type { AraknisLayout } from './RackPanelArt';

// Older saved plans have only a schematic layout. Match the model and the
// complete copper port count before drawing a physical panel over the plan.
export function araknisPanel(panel: WiringPanel): AraknisLayout | undefined {
  if (panel.kind !== 'network' || panel.cameraOnly) return;
  const model = panel.name.match(/\bAN-(110|210|220|620)-SW-([FR])-(8|16|24)\b/i);
  if (!model || +model[3] !== panel.sockets.length || panel.sockets.some((s, i) => s.number !== i + 1)) return;
  return { front: model[2].toUpperCase() === 'F', multiGig: model[1] === '620', sfp: panel.sfp ?? (model[1] === '110' ? 0 : 2) };
}
