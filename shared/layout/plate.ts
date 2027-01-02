import { z } from 'zod';

// Each gang keeps its identity when it moves. Equipment links are scoped to the
// marker plus this ID, so repeating a plate never reassigns a project's units.
export const gangNames = {
  gfci: 'GFI outlet (GFCI)', standard: 'Standard outlet',
  lutron_switch: 'Lutron switch', lutron_dimmer: 'Lutron dimmer', lutron_control: 'Lutron control',
  switch: 'Switch', dimmer: 'Dimmer', blank: 'Blank', custom: 'Custom device',
} as const;
export const faceNames = { decora: 'Decora', legacy: 'Legacy', other: 'Other' } as const;
const gangSchema = z.strictObject({
  id: z.string().regex(/^[\w-]{1,64}$/),
  kind: z.enum(Object.keys(gangNames) as [keyof typeof gangNames, ...(keyof typeof gangNames)[]]),
  face: z.enum(['decora', 'legacy', 'other']),
  style: z.string().max(50).optional(),
  color: z.string().max(40).optional(),
  amps: z.string().max(20).optional(),
  gauge: z.string().max(20).optional(),
  model: z.string().max(80).optional(),
  notes: z.string().max(320).optional(),
});
export const MAX_GANGS = 12;
export const plateSchema = z.strictObject({ gangs: z.array(gangSchema).min(1).max(MAX_GANGS) })
  .refine(plate => new Set(plate.gangs.map(g => g.id)).size === plate.gangs.length, 'Each gang needs its own ID.');
export type Gang = z.infer<typeof gangSchema>;
export type Plate = z.infer<typeof plateSchema>;

export function defaultPlate(): Plate {
  return { gangs: [{ id: 'g1', kind: 'gfci', face: 'decora' }] };
}

export function gangLabel(g: Gang) {
  return g.kind === 'blank' ? 'Blank' : [gangNames[g.kind], faceNames[g.face]].join(' · ');
}

export function gangDetails(g: Gang) {
  return [g.style, g.color, g.amps && g.amps + ' A', g.gauge && g.gauge + ' AWG', g.model].filter(Boolean).join(' · ');
}
