import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { LAYOUT_LIMITS } from '@shared/layout/doc';
import { polygonArea, roomOf } from '@shared/layout/geometry';
import type { Device, PlanDoc, Pt, Room } from '@shared/layout/types';
import { badRequest, conflict } from '../lib/http';

export function roomAssignments(devices: Device[], rooms: Room[]) {
  return devices.map(device => {
    const room = roomOf(device, rooms);
    return { deviceId: device.id, roomId: room?.id ?? null, roomName: room?.name ?? null };
  });
}

// Keep a homogeneous numeric items schema for MCP clients on different JSON Schema drafts.
const vertex = z.array(z.number().nonnegative()).length(2).transform(([x, y]): Pt => [x, y]);

export const roomOutline = z.strictObject({
  floorId: z.string().min(1).max(64).regex(/^[\w-]+$/),
  name: z.string().trim().min(1).max(120),
  points: z.array(vertex).min(3).max(LAYOUT_LIMITS.points),
});

function side(a: Pt, b: Pt, p: Pt) {
  return Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
}

function simplePolygon(points: Pt[]) {
  const n = points.length;
  if (!polygonArea(points) || new Set(points.map(p => p.join(','))).size !== n) return false;
  for (let i = 0; i < n; i++) {
    const a = points[i], b = points[(i + 1) % n];
    // Adjacent edges share a corner. Nonadjacent edges must never cross or touch.
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const c = points[j], d = points[(j + 1) % n];
      if (Math.max(a[0], b[0]) < Math.min(c[0], d[0]) || Math.max(c[0], d[0]) < Math.min(a[0], b[0]) ||
          Math.max(a[1], b[1]) < Math.min(c[1], d[1]) || Math.max(c[1], d[1]) < Math.min(a[1], b[1])) continue;
      if (side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0) return false;
    }
  }
  return true;
}

// Match the same perimeter starting at any vertex and traced in either direction.
function sameOutline(points: Pt[], other: Pt[]) {
  if (points.length !== other.length) return false;
  const start = other.findIndex(([x, y]) => x === points[0][0] && y === points[0][1]);
  return start >= 0 && [1, -1].some(step => points.every(([x, y], i) => {
    const p = other[(start + i * step + other.length) % other.length];
    return x === p[0] && y === p[1];
  }));
}

export function appendRoomOutlines(doc: PlanDoc, outlines: z.infer<typeof roomOutline>[]) {
  const createdIds: string[] = [];
  for (const { floorId, name, points } of outlines) {
    const floor = doc.floors.find(f => f.id === floorId);
    if (!floor || points.some(([x, y]) => x > floor.widthPt || y > floor.heightPt)) {
      throw badRequest('Each outline must be on a floor sheet in this plan.');
    }
    if (!simplePolygon(points)) throw badRequest('Trace the room perimeter once without crossing, touching or repeating corners.');
    const existing = doc.rooms.find(r => r.floorId === floorId && sameOutline(points, r.points));
    if (existing) {
      if (existing.name !== name) throw conflict('This outline already has a different name. Review the rooms before continuing.');
      continue;
    }
    if (doc.rooms.length >= LAYOUT_LIMITS.rooms) throw badRequest('This plan would exceed the room limit.');
    const id = randomUUID();
    doc.rooms.push({ id, floorId, name, points });
    createdIds.push(id);
  }
  return createdIds;
}
