// Layout: the one check of a saved plan document (server on every save; the client trusts what it built).
// Limits are generous for a house plan set but keep a bad save from storing something enormous.
import { z } from 'zod';
import { plateSchema } from './plate';
import { equipmentSchema } from './equipment';
import { DEVICE_MAP } from './devices';
import { isAccessPoint } from './wireLabels';
import type { PlanDoc } from './types';

const id = z.string().min(1).max(64).regex(/^[\w-]+$/);
const num = z.number().refine(Number.isFinite, 'must be a number');
const pt = z.tuple([num, num]);
const text = (max: number) => z.string().max(max);

export const LAYOUT_LIMITS = { floors: 60, devices: 6000, rooms: 1500, cables: 1500, points: 400 } as const;

export const floorSchema = z.object({
  id,
  name: text(120),
  fileId: z.string().uuid(),
  pageIndex: z.number().int().min(0).max(2000),
  widthPt: num.refine((v) => v > 0 && v <= 20000, 'page width out of range'),
  heightPt: num.refine((v) => v > 0 && v <= 20000, 'page height out of range'),
  rotation: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
  ptsPerFt: num.refine((v) => v > 0, 'scale must be above 0').optional(),
  legend: z.object({ x: num, y: num, scale: num.refine((v) => v > 0 && v <= 10), visible: z.boolean() }),
});

export const wireLabelSchema = z.string().regex(
  /^[A-Z0-9]{1,16}-[A-Z][A-Z0-9]{0,15}$/, 'Use a wire code like HT-TV or BSMT-SMCO',
);
// Keep prior AP and smoke detector assignments readable without allowing
// the legacy formats on new wire assignments.
const storedWireLabel = wireLabelSchema
  .or(z.string().max(80).regex(/^AP - \S+(?: \S+)*$/))
  .or(z.string().regex(/^[A-Z0-9]{1,16}-S\/CO(?:[1-9]\d{0,3})?$/));

export const deviceSchema = z.object({
  id,
  floorId: id,
  type: z.string().refine((t) => !!DEVICE_MAP[t], 'unknown device type'),
  x: num,
  y: num,
  rot: num,
  size: num.refine((v) => v > 0 && v <= 10, 'size out of range'),
  stretchX: z.number().min(0.1).max(10).optional(),
  stretchY: z.number().min(0.1).max(10).optional(),
  equipment: equipmentSchema.optional(),
  photoIds: z.array(z.string().uuid()).max(12).refine(ids => new Set(ids).size === ids.length, 'Each photo can appear once per marker.').optional(),
  plate: plateSchema.optional(),
  mediaBoxId: z.string().uuid().optional(),
  mediaBoxVersion: z.number().int().positive().optional(),
  label: text(80).optional(),
  wireLabel: storedWireLabel.optional(),
  note: text(2000).optional(),
  status: z.enum(['planned', 'done']).optional(),
  flagged: z.boolean().optional(),
}).superRefine((d, ctx) => {
  if ((d.type === 'outlet') !== !!d.plate)
    ctx.addIssue({ code: 'custom', path: ['plate'], message: 'An outlet needs a wall plate. Other icons cannot have a plate.' });
  if (!!d.mediaBoxId !== !!d.mediaBoxVersion || (d.mediaBoxId && d.type !== 'media_box'))
    ctx.addIssue({ code: 'custom', path: ['mediaBoxId'], message: 'Link a specific version to a wall box marker.' });
  if (d.equipment?.some(link => link.gangId && !d.plate?.gangs.some(g => g.id === link.gangId)))
    ctx.addIssue({ code: 'custom', path: ['equipment'], message: 'Remove equipment links before removing a gang.' });
});

export const roomSchema = z.object({ id, floorId: id, name: text(120), printedName: text(120).optional(), points: z.array(pt).max(LAYOUT_LIMITS.points) });
export const cableSchema = z.object({
  id, floorId: id, points: z.array(pt).max(LAYOUT_LIMITS.points), color: z.string().regex(/^#[0-9a-fA-F]{3,8}$/), label: text(120).optional(),
});

export const planDocSchema = z.object({
  schema: z.literal(1),
  address: text(200),
  designer: text(120),
  iconScale: num.refine((v) => v > 0 && v <= 10, 'icon size out of range'),
  homeSqft: z.number().int().positive().max(9_999_999).optional(),
  floors: z.array(floorSchema).max(LAYOUT_LIMITS.floors),
  devices: z.array(deviceSchema).max(LAYOUT_LIMITS.devices),
  rooms: z.array(roomSchema).max(LAYOUT_LIMITS.rooms),
  cables: z.array(cableSchema).max(LAYOUT_LIMITS.cables),
}).superRefine((doc, ctx) => {
  const floors = new Set<string>();
  for (const f of doc.floors) {
    if (floors.has(f.id)) ctx.addIssue({ code: 'custom', message: `Two floors share the id ${f.id}`, path: ['floors'] });
    floors.add(f.id);
  }
  const codes = new Set<string>();
  for (const [index, device] of doc.devices.entries()) {
    if (!device.wireLabel) continue;
    if (device.wireLabel.startsWith('AP - ') && (!isAccessPoint(device.type) || device.label !== device.wireLabel)) {
      ctx.addIssue({ code: 'custom', message: 'AP names must match in both views and belong to an access point', path: ['devices', index, 'wireLabel'] });
    }
    const code = device.wireLabel.toUpperCase();
    if (codes.has(code)) ctx.addIssue({ code: 'custom', message: 'Wire codes must be unique', path: ['devices', index, 'wireLabel'] });
    codes.add(code);
  }
  for (const key of ['devices', 'rooms', 'cables'] as const) {
    const seen = new Set<string>();
    for (const item of doc[key]) {
      if (!floors.has(item.floorId)) ctx.addIssue({ code: 'custom', message: `A ${key.slice(0, -1)} is on a floor that is not in the plan`, path: [key] });
      if (seen.has(item.id)) ctx.addIssue({ code: 'custom', message: `Two ${key} share the id ${item.id}`, path: [key] });
      seen.add(item.id);
    }
  }
});

export function parsePlanDoc(v: unknown): PlanDoc {
  return planDocSchema.parse(v) as PlanDoc;
}
