import { pointInPolygon } from '@shared/layout/geometry';
import type { Floor, Pt, Room } from '@shared/layout/types';
import type { PlanLabel } from './planLabels';
import type { wallHints } from './wallHints';

export const walls = ['top', 'right', 'bottom', 'left'] as const;
export type Wall = typeof walls[number];
export type Bounds = Record<Wall, number>;
export type Area = Bounds & { name: string; id: string; points?: Pt[]; front?: Wall };
export type Position = { x: number; y: number };
export const center = (a: Bounds) => ({ x: (a.left + a.right) / 2, y: (a.top + a.bottom) / 2 });
export const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);
export const excludedRoom = (name: string) => /\b(bath(room)?|wc|powder|laundry|pantry|restroom|toilet|closet)\b/i.test(name);
export function outlined({ id, name, points }: Pick<Room, 'id' | 'name' | 'points'>): Area {
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return { id, name, points, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
}

export function contains(a: Area, x: number, y: number) {
  return x >= a.left && x <= a.right && y >= a.top && y <= a.bottom && (!a.points || pointInPolygon([x, y], a.points));
}

// Keep each detected wall independently. Open sides stop at the next room's
// midpoint. Avoid sizing a physical room from the user's symbol-size slider.
export function estimateAreas(floor: Floor, labels: PlanLabel[], probe: ReturnType<typeof wallHints>): Area[] {
  const span = Math.min(floor.widthPt, floor.heightPt);
  const reach = floor.ptsPerFt ? Math.min(10 * floor.ptsPerFt, span * 0.16) : span * 0.092;
  const places = labels.filter(l => l.name !== 'Fireplace').slice(0, 150);
  const fireplaces = labels.filter(l => l.name === 'Fireplace');
  return places.map((label, i) => {
    const { x, y, name } = label;
    const hints = probe(x, y);
    const blocked = excludedRoom(name);
    const pantry = /^pantry/i.test(name);
    function axis(horizontal: boolean): [number, number] {
      const c = horizontal ? x : y;
      const side = horizontal ? 'left' : 'top', end = horizontal ? 'right' : 'bottom';
      const fallback = reach * (pantry ? 0.28 : blocked ? 0.55 : 1);
      let low = hints[side], high = hints[end];
      // A closed span can be much larger than a fallback box, especially on
      // landscape sheets. Keep both detected edges when they bracket the label.
      const paired = low != null && high != null && low < c && high > c &&
        Math.max(c - low, high - c) <= 2.2 * Math.min(c - low, high - c);
      if (low == null || low >= c || (!paired && c - low > reach * 2.35)) low = c - fallback;
      if (high == null || high <= c || (!paired && high - c > reach * 2.35)) high = c + fallback;
      // A small pantry can interrupt only a short section of an otherwise long wall.
      // Exclude its own footprint instead of dividing the whole kitchen at its label.
      if (pantry) return [Math.max(low, c - fallback), Math.min(high, c + fallback)];
      for (const other of places) {
        if (/^pantry/i.test(other.name)) continue;
        if (other === label) continue;
        const diff = horizontal ? other.x - x : other.y - y;
        const across = Math.abs(horizontal ? other.y - y : other.x - x);
        if (across > Math.min(reach * 0.85, Math.abs(diff) * 0.65) || Math.abs(diff) < reach * 0.35) continue;
        // An actual partition between labels beats a guessed midpoint.
        if (diff < 0 && low <= c + diff) low = c + diff / 2;
        if (diff > 0 && high >= c + diff) high = c + diff / 2;
      }
      return [low, high];
    }
    const [left, right] = axis(true), [top, bottom] = axis(false);
    const area: Area = { id: 'label-' + i, name, left, right, top, bottom };
    if (/^(family( room)?|media room)$/i.test(name)) {
      const fireplace = fireplaces.filter(f => distance(f, label) < reach * 2.6)
        .sort((a, b) => distance(a, label) - distance(b, label))[0];
      area.front = fireplace ? nearestWall(area, fireplace) : walls.find(k => hints[k] === area[k]);
    }
    return area;
  });
}

export function nearestWall(a: Area, p: Position): Wall {
  const gaps = { top: Math.abs(p.y - a.top), bottom: Math.abs(p.y - a.bottom), left: Math.abs(p.x - a.left), right: Math.abs(p.x - a.right) };
  return [...walls].sort((u, v) => gaps[u] - gaps[v])[0]!;
}

// Favor interior transitions on opposite sides of the occupied footprint.
// This is a geometric first pass, not a prediction of radio coverage.
export function accessPoints(areas: Area[], fixed: Position[], floor: Floor, canPlace: (p: Position, a: Area) => boolean) {
  const circulation = /^(hallway|hall|stair hall|landing|foyer|entry hall|mudroom|garage)\b/i;
  const eligible = areas.filter(a => !excludedRoom(a.name) && !/\b(outdoor|patio|porch|deck|terrace|balcony|pool|storage|mechanical|utility)\b/i.test(a.name));
  const centers = eligible.map(center);
  if (!centers.length) return [];
  const xs = centers.map(p => p.x), ys = centers.map(p => p.y);
  const middle = { x: (Math.max(...xs) + Math.min(...xs)) / 2, y: (Math.max(...ys) + Math.min(...ys)) / 2 };
  const diameter = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  const minimum = floor.ptsPerFt ? 30 * floor.ptsPerFt : Math.min(floor.widthPt, floor.heightPt) * 0.2;
  const spread = centers.length >= 4 && diameter >= minimum * 1.25;
  const target = spread ? 2 : 1;
  const candidates: (Position & { area: Area; preference: number })[] = [];
  for (const a of eligible) {
    if (!circulation.test(a.name) && !(spread && /\b(office|study|family|living|great|den|kitchen|loft|primary)\b/i.test(a.name))) continue;
    const c = center(a);
    const preference = /^mudroom/i.test(a.name) ? 1 : /office/i.test(a.name) ? 0.88
      : /^garage/i.test(a.name) ? 0 : circulation.test(a.name) ? 0.76 : 0.46;
    // In a narrow transition space stay centered across the short dimension.
    const width = a.right - a.left, height = a.bottom - a.top;
    const dx = width < height / 2 ? 0 : width * (Math.sign(middle.x - c.x) || 1);
    const dy = height < width / 2 ? 0 : height * (Math.sign(middle.y - c.y) || 1);
    // A bath, closet or existing symbol may block the preferred corner. Step
    // toward the room center before trying the other side or another room.
    const offsets = spread ? [0.36, 0.28, 0.2, 0.14, 0, -0.2, -0.3] : [0, 0.2, -0.2, 0.3, -0.3];
    for (const f of offsets) {
      const p = { x: c.x + f * dx, y: c.y + f * dy };
      if (canPlace(p, a) && contains(a, p.x, p.y)) {
        candidates.push({ area: a, ...p, preference });
        break;
      }
    }
  }
  const chosen: typeof candidates = [];
  const placed = [...fixed];
  while (placed.length < target) {
    let best: typeof candidates[number] | undefined;
    let bestScore = -Infinity;
    for (const p of candidates) {
      if (placed.some(q => distance(p, q) < minimum)) continue;
      const separation = placed.length ? distance(p, placed[0]!) / diameter : 0;
      const opposite = placed.length && (p.x - middle.x) * (placed[0]!.x - middle.x) + (p.y - middle.y) * (placed[0]!.y - middle.y) < 0;
      const score = p.preference + separation * 0.65 + (opposite ? 1 : 0);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    if (!best) break;
    chosen.push(best);
    placed.push(best);
  }
  return chosen;
}
