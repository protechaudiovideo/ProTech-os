import { z } from 'zod';

// Keep Projects data out of the drawing. Resolve references only with both permissions.
export const equipmentLinkSchema = z.strictObject({
  itemId: z.string().min(1).max(255),
  unit: z.number().int().positive().max(2147483647),
  revision: z.string().regex(/^[a-f0-9]{32}$/),
  role: z.enum(['primary', 'accessory']),
  gangId: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional(),
});
export const equipmentSchema = z.array(equipmentLinkSchema).max(100);
export type EquipmentLinks = z.infer<typeof equipmentSchema>;
export type EquipmentLink = EquipmentLinks[number];
export interface EquipmentLine {
  itemId: string;
  projectId: string;
  project: string;
  name: string;
  brand: string | null;
  model: string | null;
  location: string | null;
  system: string | null;
  quantity: number;
  revision: string;
  reserved: number[];
}
export interface EquipmentLocation {
  planId: string;
  name: string;
  version: number;
  floor: string;
  deviceId: string;
  label: string;
  unit: number;
  gang?: number;
  warning?: string;
}
export function equipmentWarning(line: EquipmentLine | undefined, link: EquipmentLink) {
  if (!line) return 'Equipment removed or no longer on this job';
  if (line.revision !== link.revision) return 'Equipment details changed. Check the model and location.';
  if (link.unit > line.quantity) return 'Quantity reduced. Choose another unit.';
  if (line.reserved.includes(link.unit)) return 'Unit already on another current plan';
}
