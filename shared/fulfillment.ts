import { z } from 'zod';

export const phases = [
  'initial',
  'prewire',
  'pre_drywall',
  'trim',
  'install',
  'programming',
  'commissioning',
  'service',
] as const;
export const phaseLabel = (phase: string) =>
  phase === 'pre_drywall' ? 'Pre-drywall' : phase.charAt(0).toUpperCase() + phase.slice(1);
export const states = [
  'reserved',
  'picked_up',
  'received',
  'usable',
  'staged',
  'loaded',
  'installed',
  'damaged',
  'returned',
  'restocked',
  'released',
] as const;
export type CustodyState = (typeof states)[number];
export const isActiveLot = (state: CustodyState) => !['damaged', 'returned', 'restocked', 'released'].includes(state);
export const isUsable = (state: CustodyState) => ['usable', 'staged', 'loaded', 'installed'].includes(state);

const id = z.string().trim().min(1).max(200);
const uuid = z.string().uuid();
const quantity = z.number().int().min(1).max(10000);
const days = z.number().int().min(0).max(730);
const date = z.iso.date();
const note = (limit = 240) =>
  z
    .string()
    .trim()
    .min(1)
    .max(limit)
    .refine(
      (value) =>
        !/[$€£]|https?:|\b(?:password|passcode|pin code|alarm code|access code|secret|token|api key|margin|profit|payroll|card number|cvv)\b|(?:\d[ -]*){13,19}\b/i.test(
          value,
        ),
      'Keep payment, login and private details out of warehouse notes.',
    );
const proof = note(500);
const serial = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.:/ -]*$/, 'Enter the serial number printed on the equipment.');
const courier = z.object({ eta: date, receiver: note(100), fallback: note() }).strict();
export type Courier = z.infer<typeof courier>;
const target = { requirementId: uuid, revision: uuid };
const lot = { custodyId: uuid, revision: uuid };
export const warehouseAction = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('plan'),
      itemId: id,
      room: note(180),
      phase: z.enum(phases),
      quantity,
      visitId: uuid.nullable().optional(),
      existing: z.strictObject(target).optional(),
      benchRequired: z.boolean(),
      leadDays: days,
      shippingDays: days,
      testDays: days,
      stagingDays: days,
      returnDays: days.min(1).nullable(),
      eta: date.nullable(),
      courier: courier.nullable(),
    })
    .strict(),
  z.object({ action: z.literal('archive'), ...target, proof }).strict(),
  z.object({ action: z.literal('reserve'), ...target, inventoryId: id, quantity }).strict(),
  z
    .object({
      action: z.literal('receive'),
      ...target,
      quantity,
      proof,
      holder: note(100),
      orderLineId: uuid.optional(),
      replacesId: uuid.optional(),
      serial: serial.optional(),
      keepBox: z.boolean(),
    })
    .strict(),
  z
    .object({
      action: z.literal('pickup'),
      ...target,
      quantity,
      proof,
      holder: note(100),
      orderLineId: uuid.optional(),
      replacesId: uuid.optional(),
      serial: serial.optional(),
      keepBox: z.boolean(),
    })
    .strict(),
  z.object({ action: z.literal('checkin'), ...lot, proof, holder: note(100) }).strict(),
  z.object({ action: z.literal('pull'), ...lot, holder: note(100), proof, serial: serial.optional() }).strict(),
  z.object({ action: z.literal('inspect'), ...lot, proof, keepBox: z.boolean(), serial: serial.optional() }).strict(),
  z.object({ action: z.literal('bench'), ...lot, proof, passed: z.boolean() }).strict(),
  z.object({ action: z.literal('stage'), ...lot, bin: note(100), holder: note(100) }).strict(),
  z.object({ action: z.literal('load'), ...lot, van: note(100), holder: note(100) }).strict(),
  z.object({ action: z.literal('install'), ...lot, proof }).strict(),
  z.object({ action: z.literal('split'), ...lot, quantity }).strict(),
  z.object({ action: z.literal('release'), ...lot, proof }).strict(),
  z.object({ action: z.literal('restock'), ...lot, inventoryId: id, proof }).strict(),
  z.object({ action: z.literal('damage'), ...lot, proof, holder: note(100) }).strict(),
  z.object({ action: z.literal('return'), ...lot, proof }).strict(),
  z.object({ action: z.literal('credit'), ...lot, proof }).strict(),
  z.object({ action: z.literal('cleanup'), ...lot, proof }).strict(),
  z.object({ action: z.literal('transfer'), ...lot, holder: note(100), proof }).strict(),
]);
export const warehouseInput = { eventId: uuid, change: warehouseAction };
export type WarehouseChange = z.infer<typeof warehouseAction>;
export type WarehouseAction = WarehouseChange['action'];
export type WarehouseEvent = { eventId: string; change: WarehouseChange };
export interface StockCheck {
  status: 'available' | 'partial' | 'unavailable' | 'no_match' | 'conflict';
  needed: number;
  available: number;
}
export interface WarehouseTask {
  inventoryOnly?: boolean;
  stockCheck?: StockCheck;
  projectId: string;
  jobId: string | null;
  project: string;
  room: string;
  item: string;
  itemId: string;
  action: string;
  due: string | null;
  href: string;
}
export interface StockOption {
  id: string;
  name: string;
  location: string;
  folder: string;
  available: number;
}
export interface CustodyLot {
  stockDeducted?: boolean;
  pullHold?: string;
  id: string;
  requirementId: string;
  state: CustodyState;
  quantity: number;
  serial: string | null;
  inventoryId: string | null;
  reference: string | null;
  orderLineId: string | null;
  replacesId: string | null;
  holder: string | null;
  bin: string | null;
  van: string | null;
  keepBox: boolean;
  cleanupDone: boolean;
  benchPassed: boolean | null;
  creditPending: boolean;
  revision: string;
}
export interface RoomRequirement {
  autoAssigned?: boolean;
  id: string;
  itemId: string;
  revision: string;
  room: string;
  phase: string;
  visitId: string | null;
  quantity: number;
  benchRequired: boolean;
  leadDays: number;
  shippingDays: number;
  testDays: number;
  stagingDays: number;
  returnDays: number | null;
  eta: string | null;
  courier: Courier | null;
  installDate: string | null;
  orderBy: string | null;
  returnRisk: boolean;
  lots: CustodyLot[];
  hold: string | null;
  remaining: number;
}
export interface WarehouseItem {
  /** Eligible to reserve only after the Inventory source was selected in Projects. */
  inventorySource?: boolean;
  checkVersion?: string;
  productCheck?: import('./product-checks').ProductCheck | null;
  inventoryOnly?: boolean;
  /** Preview only. Other lines on this list already counted these unreserved units. */
  countedElsewhere?: number;
  stockCheck?: StockCheck;
  itemId: string;
  item: string;
  room: string | null;
  model: string | null;
  quantity: number;
  unassigned: number;
  stock: StockOption[];
  rooms: RoomRequirement[];
  hold: string | null;
  orders: Array<{ id: string; number: number; pending: number; received: number }>;
  history: Array<{
    id: string;
    action: string;
    actor: string;
    at: string;
    proof: string | null;
    room: string;
    quantity: number;
    holder: string | null;
  }>;
}
export interface WarehouseBoard {
  canVerifyCheck?: boolean;
  canDismissCheck?: boolean;
  projects: Array<{ projectId: string; name: string; date: string | null }>;
  tasks: WarehouseTask[];
  visits: Array<{ visitId: string; phase: string; room: string; visitDate: string; itemIds: string[] }>;
  items: WarehouseItem[];
  project: string | null;
  projectId: string | null;
  canEdit: boolean;
  canCredit: boolean;
  canInstall: boolean;
  connected: boolean;
}
