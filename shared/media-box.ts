// Shared by floor plans, the enclosure editor, technician output and server checks.
// All lengths are inches. The origin is top left on the inside back panel.
// X goes right, Y goes down, Z goes towards the lid. Rotation is clockwise.
import { z } from 'zod';

const id = z.string().trim().min(1).max(160);
const text = z.string().max(500);
const inch = z.number().min(0).max(1000);
const length = inch.positive().optional();
const coord = z.number().min(-1000).max(1000);
const voltage = z.number().positive().max(1000).optional();
const point = z.strictObject({ x: coord, y: coord, z: coord });
const face = z.enum(['front', 'rear', 'left', 'right', 'top', 'bottom']);
export const MEDIA_BOX_SIGNALS = ['hdmi', 'power', 'network', 'speaker', 'usb', 'audio', 'video', 'control', 'fiber', 'coax', 'other'] as const;
export const MEDIA_BOX_KINDS = ['device', 'outlet', 'hardware', 'adapter', 'bracket', 'entry', 'other'] as const;
export const MEDIA_BOX_FACES = face.options;
const signal = z.enum(MEDIA_BOX_SIGNALS);
const clearance = z.partialRecord(face, inch);
const common = {
  id, name: z.string().trim().min(1).max(200), model: text.optional(), manufacturer: text.optional(),
  catalogId: id.optional(), projectItemId: id.optional(), location: text.optional(),
  width: length, height: length, depth: length, source: z.string().max(2048).optional(),
  notes: z.string().max(4000).optional(), mounting: text.optional(), fastening: text.optional(),
};
const assignment = { sourceKey: z.string().min(1).max(500).optional(), unit: z.number().int().positive().max(100000).optional() };
const cable = { signal, voltage, plugDepth: inch.optional(), bendRadius: inch.optional() };
export const mediaBoxPortSchema = z.strictObject({
  id, label: z.string().trim().min(1).max(160), ...cable, direction: z.enum(['in', 'out', 'both']).optional(),
  face: face.optional(), x: inch.optional(), y: inch.optional(), z: inch.optional(), required: z.boolean().optional(),
});
export const mediaBoxSpecSchema = z.strictObject({
  ...common, ...assignment, usableWidth: length, usableHeight: length, usableDepth: length,
  coverDepth: inch.optional(),
});
const unique = (rows: { id: string }[]) => new Set(rows.map(row => row.id)).size === rows.length;
export const mediaBoxPartSchema = z.strictObject({
  watts: z.number().min(0).max(1e6).optional(), weightLb: z.number().min(0).max(1e5).optional(),
  btu: z.number().min(0).max(1e7).optional(), outlets: z.number().int().min(0).max(500).optional(),
  ...common, quantity: z.number().positive().max(100000).optional(), kind: z.enum(MEDIA_BOX_KINDS), clearance: clearance.optional(),
  ports: z.array(mediaBoxPortSchema).max(100).refine(unique, 'Duplicate port ID').optional(),
});
export const mediaBoxItemSchema = mediaBoxPartSchema.extend({
  ...assignment, ...point.shape, rotation: z.literal([0, 90, 180, 270]),
  locked: z.boolean().optional(), partId: id.optional(),
});
const endpoint = z.strictObject({ itemId: id, portId: id });
export const mediaBoxConnectionSchema = z.strictObject({
  tested: z.boolean().optional(), notes: z.string().max(2000).optional(),
  id, from: endpoint, to: endpoint, ...cable, label: text.optional(), points: z.array(point).max(64).optional(),
});
export const mediaBoxDocSchema = z.strictObject({
  schema: z.literal(1), box: mediaBoxSpecSchema,
  items: z.array(mediaBoxItemSchema).max(100).refine(unique, 'Duplicate item ID'),
  connections: z.array(mediaBoxConnectionSchema).max(300).refine(unique, 'Duplicate connection ID'),
  notes: z.string().max(4000).optional(), finished: z.boolean().optional(),
}).superRefine((doc, ctx) => {
  for (const row of [doc.box, ...doc.items]) {
    if (row.projectItemId && row.sourceKey && row.projectItemId !== row.sourceKey)
      ctx.addIssue({ code: 'custom', message: 'Project item references disagree' });
  }
  const items = new Map(doc.items.map(i => [i.id, i]));
  doc.connections.forEach((wire, index) => {
    for (const end of ['from', 'to'] as const) {
      if (!items.get(wire[end].itemId)?.ports?.some(port => port.id === wire[end].portId))
        ctx.addIssue({ code: 'custom', message: 'Missing item or port', path: ['connections', index, end] });
    }
  });
});

export type MediaBoxDoc = z.infer<typeof mediaBoxDocSchema>;
export type MediaBoxSpec = z.infer<typeof mediaBoxSpecSchema>;
export type MediaBoxItem = z.infer<typeof mediaBoxItemSchema>;
export type MediaBoxPart = z.infer<typeof mediaBoxPartSchema>;
export type MediaBoxPort = z.infer<typeof mediaBoxPortSchema>;
export type MediaBoxConnection = z.infer<typeof mediaBoxConnectionSchema>;
export type MediaBoxSignal = z.infer<typeof signal>;
export type MediaBoxFace = z.infer<typeof face>;
export type MediaBoxPoint = z.infer<typeof point>;
export type MediaBoxClearance = z.infer<typeof clearance>;
export interface MediaBoxIssue {
  status: 'conflict' | 'unknown' | 'warning';
  message: string;
  itemId?: string;
  connectionId?: string;
}
export interface MediaBoxAssessment {
  status: 'fits' | 'conflict' | 'unknown';
  issues: MediaBoxIssue[];
}

export function emptyMediaBox(box: MediaBoxSpec = { id: 'custom', name: 'Custom enclosure' }): MediaBoxDoc {
  return { schema: 1, box: structuredClone(box), items: [], connections: [] };
}

export interface MediaBoxBounds extends MediaBoxPoint { width: number; height: number; depth: number }
const EPS = 1e-6;

/** Fallbacks are exclusively for drawing and draft placement. They never establish fit. */
export function usableBox(box: MediaBoxSpec) {
  return {
    width: box.usableWidth ?? box.width ?? 14, height: box.usableHeight ?? box.height ?? 20,
    depth: Math.max(0, (box.usableDepth ?? box.depth ?? 3.5) - (box.coverDepth ?? 0)),
  };
}

export function itemBounds(item: MediaBoxItem): MediaBoxBounds {
  const { x, y, z, width = 1, height = 1, depth = 1, rotation } = item;
  return rotation % 180 ? { x, y, z, width: height, height: width, depth } : { x, y, z, width, height, depth };
}

const sides = ['top', 'right', 'bottom', 'left'] as const;
export function rotatedFace(item: MediaBoxItem, side: MediaBoxFace): MediaBoxFace {
  if (side === 'front' || side === 'rear') return side;
  return sides[(sides.indexOf(side) + item.rotation / 90) % 4]!;
}

/** Port coordinates are local to the unrotated part and default to the center of the specified face. */
export function portPoint(item: MediaBoxItem, port: MediaBoxPort): MediaBoxPoint {
  const { width = 1, height = 1, depth = 1 } = item;
  const x = port.x ?? (port.face === 'left' ? 0 : port.face === 'right' ? width : width / 2);
  const y = port.y ?? (port.face === 'top' ? 0 : port.face === 'bottom' ? height : height / 2);
  const z = item.z + (port.z ?? (port.face === 'rear' ? 0 : port.face === 'front' ? depth : depth / 2));
  switch (item.rotation) {
    case 90: return { x: item.x + height - y, y: item.y + x, z };
    case 180: return { x: item.x + width - x, y: item.y + height - y, z };
    case 270: return { x: item.x + y, y: item.y + width - x, z };
    default: return { x: item.x + x, y: item.y + y, z };
  }
}

// Reserve the deeper of specified service space and installed connector + bend on each face.
// A port-specific value overrides the cable-wide default, including an explicit zero.
function margins(doc: MediaBoxDoc, item: MediaBoxItem) {
  const margins = { top: 0, right: 0, bottom: 0, left: 0, front: 0, rear: 0 };
  for (const side of MEDIA_BOX_FACES) margins[rotatedFace(item, side)] = item.clearance?.[side] ?? 0;
  for (const wire of doc.connections) for (const end of [wire.from, wire.to]) {
    if (end.itemId !== item.id) continue;
    const port = item.ports?.find(p => p.id === end.portId);
    if (!port?.face) continue;
    const side = rotatedFace(item, port.face);
    const space = (port.plugDepth ?? wire.plugDepth ?? 0) + (port.bendRadius ?? wire.bendRadius ?? 0);
    margins[side] = Math.max(margins[side], space);
  }
  return margins;
}

export function itemEnvelope(doc: MediaBoxDoc, item: MediaBoxItem): MediaBoxBounds {
  const b = itemBounds(item);
  const m = margins(doc, item);
  return { x: b.x - m.left, y: b.y - m.top, z: b.z - m.rear,
    width: b.width + m.left + m.right, height: b.height + m.top + m.bottom, depth: b.depth + m.front + m.rear };
}

// Minimum remaining depth across parts and cable waypoints, in inches. Negative
// values indicate interference. Never report clearance from placeholder sizes.
export function coverClearance(doc: MediaBoxDoc) {
  if (!doc.box.usableDepth || doc.box.coverDepth == null || !doc.items.length ||
      doc.items.some(part => !part.depth || part.ports?.some(p => p.required && !doc.connections.some(c =>
        [c.from, c.to].some(end => part.id === end.itemId && end.portId === p.id))))) return null;
  const size = usableBox(doc.box);
  let front = 0;
  for (const wire of doc.connections) {
    for (const end of [wire.from, wire.to]) {
      const item = doc.items.find(i => i.id === end.itemId);
      const port = item?.ports?.find(p => p.id === end.portId);
      if (!port?.face || (port.plugDepth ?? wire.plugDepth) == null || (port.bendRadius ?? wire.bendRadius) == null) return null;
    }
    for (const pt of wire.points ?? []) front = Math.max(front, pt.z);
  }
  for (const item of doc.items) {
    const b = itemEnvelope(doc, item);
    front = Math.max(front, b.z + b.depth);
  }
  return Number((size.depth - front).toFixed(4));
}

function overlap(a: MediaBoxBounds, b: MediaBoxBounds) {
  return a.x + a.width > b.x + EPS && b.x + b.width > a.x + EPS &&
    a.y + a.height > b.y + EPS && b.y + b.height > a.y + EPS &&
    a.z + a.depth > b.z + EPS && b.z + b.depth > a.z + EPS;
}

/** Preserve locked anchors and the user's selected layer. Pack the remaining items in descending footprint order.
 * Unplaceable parts stay visible in their original positions for manual correction. Never drop parts or wiring. */
export function arrangeMediaBox(doc: MediaBoxDoc): MediaBoxDoc {
  const bounds = usableBox(doc.box);
  const placed = doc.items.filter(i => i.locked).map(i => itemEnvelope(doc, i));
  const movable = doc.items.filter(i => !i.locked).map(item => ({ item, b: itemEnvelope(doc, item) }));
  movable.sort((a, b) => b.b.width * b.b.height - a.b.width * a.b.height);
  const updates = new Map<string, MediaBoxItem>();
  for (const { item, b } of movable) {
    const xs = [...new Set([0, ...placed.map(p => p.x + p.width)])].sort((a, b) => a - b);
    const ys = [...new Set([0, ...placed.map(p => p.y + p.height)])].sort((a, b) => a - b);
    const z = Math.max(0, b.z);
    let found = false;
    search: for (const rotation of [item.rotation, ((item.rotation + 90) % 360) as MediaBoxItem['rotation']]) {
      const next = { ...item, rotation };
      const envelope = itemEnvelope(doc, next);
      if (z + envelope.depth > bounds.depth + EPS) continue;
      for (const y of ys) {
        if (y + envelope.height > bounds.height + EPS) break;
        for (const x of xs) {
          if (x + envelope.width > bounds.width + EPS) break;
          const candidate = { ...envelope, x, y, z };
          if (placed.some(p => overlap(candidate, p))) continue;
          updates.set(item.id, { ...next, x: x + (item.x - envelope.x), y: y + (item.y - envelope.y), z: z + (item.z - envelope.z) });
          placed.push(candidate);
          found = true;
          break search;
        }
      }
    }
    if (!found) placed.push(b);
  }
  return { ...doc, items: doc.items.map(item => updates.get(item.id) ?? item) };
}

function measured(item: MediaBoxItem) {
  return item.width != null && item.height != null && item.depth != null;
}
function inches(value: number) {
  return Number(value.toFixed(3)) || '<0.001';
}

// Slab intersection for a user-defined three-dimensional cable path. Contact with
// a face alone is allowed. Never infer a physical route from a schematic line.
function crosses(a: MediaBoxPoint, b: MediaBoxPoint, bounds: MediaBoxBounds) {
  let low = 0, high = 1;
  for (const [axis, size] of [['x', 'width'], ['y', 'height'], ['z', 'depth']] as const) {
    const start = bounds[axis] + EPS, end = bounds[axis] + bounds[size] - EPS;
    const delta = b[axis] - a[axis];
    if (Math.abs(delta) < EPS) {
      if (a[axis] <= start || a[axis] >= end) return false;
    } else {
      const t1 = (start - a[axis]) / delta, t2 = (end - a[axis]) / delta;
      low = Math.max(low, Math.min(t1, t2));
      high = Math.min(high, Math.max(t1, t2));
      if (high <= low) return false;
    }
  }
  return true;
}

// A circular bend trims radius × tan(turn angle / 2) from each adjacent
// segment. Consecutive bends must fit on their shared run after allowing
// space for the plug at either end. Waypoints repeatable in all three views.
function tightBend(path: MediaBoxPoint[], wire: MediaBoxConnection, a: MediaBoxPort, b: MediaBoxPort) {
  const segments = [];
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1]!, q = path[i]!;
    const x = q.x - p.x, y = q.y - p.y, z = q.z - p.z;
    const length = Math.hypot(x, y, z);
    if (length > EPS) segments.push({ x: x / length, y: y / length, z: z / length, length });
  }
  if (!segments.length) return 'The route has no length.';
  const radius = wire.bendRadius ?? Math.max(a.bendRadius ?? 0, b.bendRadius ?? 0);
  let previous = a.plugDepth ?? wire.plugDepth ?? 0;
  for (const [n, here] of segments.entries()) {
    const next = segments[n + 1];
    let after = b.plugDepth ?? wire.plugDepth ?? 0;
    if (next) {
      const dot = Math.min(1, here.x * next.x + here.y * next.y + here.z * next.z);
      if (dot <= -1 + EPS) return 'The cable reverses at bend ' + (n + 1) + '. Allow a turn.';
      after = radius * Math.sqrt((1 - dot) / (1 + dot));
    }
    const short = previous + after - here.length;
    if (short > EPS) return 'Run ' + (n + 1) + ' needs ' + inches(short) + ' in more for plugs and bends.';
    previous = after;
  }
}

/** Geometry and documented connection checks only. Do not claim installation or code approval. */
export function assessMediaBox(doc: MediaBoxDoc): MediaBoxAssessment {
  const { box, items, connections } = doc;
  const issues: MediaBoxIssue[] = [];
  const size = usableBox(box);
  const knownBox = box.usableWidth && box.usableHeight && box.usableDepth;
  if (!knownBox) {
    const missing = [!box.usableWidth && 'width', !box.usableHeight && 'height', !box.usableDepth && 'depth'].filter(Boolean);
    issues.push({ status: 'unknown', message: 'Measure the usable interior ' + missing.join(', ') + '. Outer dimensions are for preview only.' });
  }
  if (!box.source?.trim()) issues.push({ status: 'warning', message: 'Record the enclosure measurement source.' });
  if (box.usableDepth && !size.depth) issues.push({ status: 'conflict', message: 'The cover occupies all available depth.' });
  if ((box.width && box.usableWidth && box.width < box.usableWidth) ||
      (box.height && box.usableHeight && box.height < box.usableHeight) ||
      (box.depth && box.usableDepth && box.depth < box.usableDepth))
    issues.push({ status: 'conflict', message: 'Usable space exceeds the enclosure dimensions. Check the measurements.' });
  if (!items.length) issues.push({ status: 'unknown', message: 'Place an item to check fit.' });
  const parts = new Map(items.map(i => [i.id, i]));
  const envelopes = items.map(item => itemEnvelope(doc, item));
  const connected = new Set<MediaBoxPort>();
  for (const wire of connections) {
    const from = parts.get(wire.from.itemId), to = parts.get(wire.to.itemId);
    const a = from?.ports?.find(p => p.id === wire.from.portId);
    const b = to?.ports?.find(p => p.id === wire.to.portId);
    const name = wire.label?.trim() || [from?.name, to?.name].join(' → ');
    const issue = (status: MediaBoxIssue['status'], message: string, itemId?: string) =>
      issues.push({ status, message: name + ' · ' + message, connectionId: wire.id, itemId });
    if (!from || !to || !a || !b) {
      issue('conflict', 'Reconnect the missing endpoint.');
      continue;
    }
    if (a.direction === 'in' || b.direction === 'out') issue('conflict', 'Connect an output to an input.');
    if (a.signal !== wire.signal || b.signal !== wire.signal) issue('conflict', 'The cable and port signals do not match.');
    const volts = new Set([a.voltage, b.voltage, wire.voltage].filter(v => v != null));
    if (volts.size > 1) issue('conflict', 'Voltage mismatch (' + [...volts].join(' / ') + ' V).');
    else if (wire.signal === 'power' && (!a.voltage || !b.voltage)) issue('warning', 'Confirm voltage at both ends.');
    for (const [port, part] of [[a, from], [b, to]] as const) {
      if (connected.has(port)) issue('conflict', part.name + ' ' + port.label + ' is already in use.', part.id);
      connected.add(port);
      const missing = [!port.face && 'connector face', (port.plugDepth ?? wire.plugDepth) == null && 'plug depth',
        (port.bendRadius ?? wire.bendRadius) == null && 'bend radius'].filter(Boolean);
      if (missing.length) issue('unknown', part.name + ' ' + port.label + ' needs ' + missing.join(', ') + '.', part.id);
      if ((part.width && (port.x ?? 0) > part.width) || (part.height && (port.y ?? 0) > part.height) ||
          (part.depth && (port.z ?? 0) > part.depth))
        issue('conflict', port.label + ' is outside ' + part.name + '.', part.id);
    }
    if (wire.points?.length) {
      if (wire.points.some(p => p.x < 0 || p.y < 0 || p.z < 0 || (box.usableWidth && p.x > size.width) ||
          (box.usableHeight && p.y > size.height) || (box.usableDepth && p.z > size.depth)))
        issue('conflict', 'A cable waypoint is outside the enclosure.');
      if (measured(from) && measured(to)) {
        const path = [portPoint(from, a), ...wire.points, portPoint(to, b)];
        const hit = items.find(i => measured(i) && path.some((p, n) => n > 0 && crosses(path[n - 1]!, p, itemBounds(i))));
        if (hit) issue('conflict', 'Cable passes through ' + hit.name + '.', hit.id);
        const bend = tightBend(path, wire, a, b);
        if (bend) issue('conflict', bend);
      }
    }
    else {
      const hit = measured(from) && measured(to) && items.find(i => i !== from && i !== to && measured(i)
        && crosses(portPoint(from, a), portPoint(to, b), itemBounds(i)));
      if (hit) issue('unknown', 'The direct cable path crosses ' + hit.name + '. Add route points around it.', hit.id);
      else issue('warning', 'Only connector space checked. Verify the cable path in the field.');
    }
    if (!wire.tested) issue('warning', 'Connection has not been tested.');
  }
  items.forEach((item, index) => {
    const issue = (status: MediaBoxIssue['status'], message: string) =>
      issues.push({ status, message: item.name + ' · ' + message, itemId: item.id });
    if (!measured(item)) {
      const missing = [!item.width && 'width', !item.height && 'height', !item.depth && 'depth'].filter(Boolean);
      issue('unknown', 'Measure ' + missing.join(', ') + '.');
    }
    if (!item.source?.trim()) issue('warning', 'Record the measurement source.');
    if (!item.mounting?.trim() || !item.fastening?.trim()) issue('warning', 'Confirm mounting and fasteners.');
    if (!item.clearance || !Object.keys(item.clearance).length) issue('warning', 'Verify ventilation and service space.');
    for (const p of item.ports ?? []) if (p.required && !connected.has(p))
      issue('unknown', 'Connect ' + p.label + ' to include plug and bend clearance.');
    const b = envelopes[index]!;
    const shell = itemBounds(item);
    const limits = [
      ['left wall', -b.x, -shell.x],
      ['top', -b.y, -shell.y],
      ['back panel', -b.z, -shell.z],
      ['right wall', box.usableWidth && (item.rotation % 180 ? item.height : item.width) && b.x + b.width - size.width, shell.x + shell.width - size.width],
      ['bottom', box.usableHeight && (item.rotation % 180 ? item.width : item.height) && b.y + b.height - size.height, shell.y + shell.height - size.height],
      ['cover', box.usableDepth && item.depth && b.z + b.depth - size.depth, shell.z + shell.depth - size.depth],
    ] as const;
    for (const [side, over, body] of limits) if (over != null && over > EPS)
      issue('conflict', (body > EPS ? 'Body' : 'Connector or service clearance') + ' exceeds the ' + side + ' by ' + inches(over) + ' in.');
    if (!measured(item)) return;
    for (let n = 0; n < index; n++) {
      const other = items[n]!;
      if (!measured(other) || !overlap(envelopes[n]!, b)) continue;
      const collision = overlap(shell, itemBounds(other));
      issue('conflict', (collision ? 'Overlaps ' : 'Connector or service space overlaps ') + other.name + '.');
    }
  });
  const status = issues.some(i => i.status === 'conflict') ? 'conflict' : issues.some(i => i.status === 'unknown') ? 'unknown' : 'fits';
  const priority = { conflict: 0, unknown: 1, warning: 2 };
  return { status, issues: issues.sort((a, b) => priority[a.status] - priority[b.status]) };
}
