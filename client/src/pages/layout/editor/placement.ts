// Residential first pass. The evidence for each choice is in docs/layout-placement-rules.md.
// Nothing here mutates a drawing. Only an accepted preview becomes real devices.
import { baseIconPt } from '@shared/layout/devices';
import { deviceExtent, legendLayout, pointInPolygon } from '@shared/layout/geometry';
import type { Device, Floor, PlanDoc, Pt } from '@shared/layout/types';
import type { PlanLabel } from './planLabels';
import type { wallHints } from './wallHints';

export type Pattern = 'pair' | 'grid' | 'wifi' | 'exterior';
export type Zone = { name: string; points: Pt[]; pattern: Pattern };
type Mark = Pick<Device, 'x' | 'y' | 'type' | 'rot' | 'size'>;
export type Suggestion = { id: string; name: string; source: string; marks: Mark[] };
type Bounds = { left: number; right: number; top: number; bottom: number };

function roomPattern(name: string): Pattern | undefined {
  const n = name.trim().toLowerCase().replace(/[-_]+/g, ' ');
  if (/^(kitchen dining|great room|open living|open plan)$/.test(n)) return 'grid';
  if (/^(kitchen|dining( room)?|breakfast (room|nook)|living( room)?|family( room)?|den|lounge|sunroom|sitting room|(home )?(office|gym)|exercise room|fitness room|study|library|loft|game room|rec room|covered porch|screened porch|covered patio|(primary|master|owner'?s) (bedroom|suite|bath(room)?))$/.test(n)) return 'pair';
  if (/^(hallway|hall|stair hall|landing|foyer|entry hall|garage)$/.test(n)) return 'wifi';
}

function bounds(points: Pt[]): Bounds {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

export function suggest(doc: PlanDoc, floor: Floor, labels: PlanLabel[], probe: ReturnType<typeof wallHints>, zones: Zone[]): Suggestion[] {
  const unit = baseIconPt(floor.widthPt, doc.iconScale);
  const existing = doc.devices.filter(d => d.floorId === floor.id);
  const rooms = doc.rooms.filter(r => r.floorId === floor.id && r.points.length >= 3);
  const result: Suggestion[] = [];
  const busy: Mark[] = [...existing];
  // Reserve the final legend, even if adding the first device of a type creates another row.
  const legend = floor.legend.visible ? legendLayout({ ...doc, devices: [
    ...existing, ...['ap', 'ceiling_speaker', 'camera'].map(type => ({ id: type, floorId: floor.id, type, x: 0, y: 0, size: 1, rot: 0 })),
  ] }, '', floor).box : null;
  const radius = (m: Mark) => deviceExtent(doc, floor.widthPt, m);
  function clear(m: Mark, group: Mark[]) {
    const r = radius(m);
    if (m.x < r || m.y < r || m.x + r > floor.widthPt || m.y + r > floor.heightPt) return false;
    if (legend && m.x + r > legend.x && m.y + r > legend.y && m.x - r < legend.x + legend.w && m.y - r < legend.y + legend.h) return false;
    const overlaps = (other: Mark) => Math.hypot(m.x - other.x, m.y - other.y) < r + radius(other) + unit * 0.25;
    return !busy.some(overlaps) && !group.some(overlaps);
  }

  function add(id: string, name: string, source: string, pattern: Pattern, b: Bounds, points?: Pt[]) {
    const { left, right, top, bottom } = b;
    const width = right - left, height = bottom - top;
    const x = (left + right) / 2, y = (top + bottom) / 2;
    const inside = (px: number, py: number) => points ? pointInPolygon([px, py], points)
      : px >= left && px <= right && py >= top && py <= bottom;
    const group: Mark[] = [];
    if (pattern === 'exterior') {
      // Only the rectangle explicitly marked by the designer. Never infer the home from page margins.
      if (Math.min(width, height) < 4 * unit) return;
      for (const [sx, sy, rot] of [[-1, -1, 180], [1, -1, 270], [1, 1, 0], [-1, 1, 90]]) {
        const m = { type: 'camera', x: x + sx * (width / 2 + 0.63 * unit), y: y + sy * (height / 2 + 0.63 * unit), rot, size: 1 };
        if (!rooms.some(r => pointInPolygon([m.x, m.y], r.points)) && clear(m, group)) group.push(m);
      }
    } else {
      const type = pattern === 'wifi' ? 'ap' : 'ceiling_speaker';
      if (busy.some(m => m.type === type && inside(m.x, m.y))) return;
      if (pattern === 'wifi' && busy.some(m => m.type === 'ap' && Math.hypot(m.x - x, m.y - y) <
        (floor.ptsPerFt ? 30 * floor.ptsPerFt : 10 * unit))) return;
      const offsets: Pt[] = pattern === 'wifi' ? [[0, 0]]
        : pattern === 'grid' ? [[-1, -1], [1, -1], [-1, 1], [1, 1]]
        : width >= height ? [[-1, 0], [1, 0]] : [[0, -1], [0, 1]];
      for (const [i, j] of offsets) {
        const m = { type, x: x + i * width / 4, y: y + j * height / 4, rot: 0, size: 1 };
        const r = radius(m);
        if (!clear(m, group) || !inside(m.x, m.y) || !inside(m.x - r, m.y) || !inside(m.x + r, m.y) ||
          !inside(m.x, m.y - r) || !inside(m.x, m.y + r)) return; // Never leave half a pair.
        group.push(m);
      }
    }
    if (group.length) {
      busy.push(...group);
      result.push({ id, name, source, marks: group });
    }
  }

  zones.forEach((z, i) => add('zone-' + i, z.name, 'Marked area', z.pattern, bounds(z.points), z.points));
  for (const room of rooms) {
    const pattern = roomPattern(room.name);
    if (pattern) add('room-' + room.id, room.name, 'Room outline', pattern, bounds(room.points), room.points);
  }
  // Text location is a hint, never a verified boundary. Only trust paired lines near the label.
  labels.slice(0, 150).forEach(({ name, x, y }, i) => {
    const pattern = roomPattern(name);
    if (!pattern || rooms.some(r => pointInPolygon([x, y], r.points))) return;
    if (zones.some(z => z.pattern !== 'exterior' && pointInPolygon([x, y], z.points))) return;
    const hints = probe(x, y);
    const span = (a: number | undefined, b: number | undefined, center: number, fallback: number) =>
      a != null && b != null && a < center && center < b && b - a > 2 * unit && b - a < 15 * unit
        ? [a, b] : [center - fallback * unit, center + fallback * unit];
    const [left, right] = span(hints.left, hints.right, x, 3.2);
    const [top, bottom] = span(hints.top, hints.bottom, y, 2.5);
    add('label-' + i, name, 'PDF estimate', pattern, { left, right, top, bottom });
  });
  return result;
}
