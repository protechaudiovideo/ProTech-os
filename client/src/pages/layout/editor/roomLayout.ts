import { pointInPolygon } from '@shared/layout/geometry';
import type { Floor, Pt, Room } from '@shared/layout/types';
import type { PlanLabel } from './planLabels';
import type { wallHints } from './wallHints';

export const walls = ['top', 'right', 'bottom', 'left'] as const;
export type Wall = typeof walls[number];
export type Bounds = Record<Wall, number>;
export type Area = Bounds & { name: string; id: string; points?: Pt[]; front?: Wall; enclosed?: boolean };
export type Position = { x: number; y: number };
export const center = (a: Bounds) => ({ x: (a.left + a.right) / 2, y: (a.top + a.bottom) / 2 });
export const distance = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);
export const excludedRoom = (name: string) => /\b(bath(room)?|wc|powder|laundry|pantry|restroom|toilet|closet|open to below)\b/i.test(name);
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
    // Only measured boundaries count toward partition density, never fallback
    // boxes, adjacent label midpoints or the size of the PDF sheet.
    area.enclosed = walls.filter(k => hints[k] === area[k]).length >= 3;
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

export type FloorContext = { level: 'unknown' | 'first' | 'second' | 'basement' | 'other'; homeSqft?: number };
type CanPlace = (point: Position, area: Area) => boolean;
type Site = Position & { area: Area };
const exterior = /\b(outdoor|patio|porch|deck|terrace|balcony|pool|exterior|outside|courtyard|portico)\b/i;
const circulation = /^(hallway|hall|stair hall|landing|foyer|entry hall|mudroom|garage)\b/i;
const occupied = /\b(office|study|family|living|great|den|kitchen|loft|primary)\b/i;

function wifiRooms(areas: Area[], floor: Floor) {
  // An estimated room spilling off the sheet can be a marginal note.
  return areas.filter(a => a.left >= 0 && a.top >= 0 && a.right <= floor.widthPt && a.bottom <= floor.heightPt &&
    !excludedRoom(a.name) && !exterior.test(a.name) &&
    !/\b(storage|mechanical|utility|equipment|stairs|void|open to below|shaft)\b/i.test(a.name));
}

function footprint(areas: Area[], floor: Floor) {
  const centers = areas.map(center);
  const xs = centers.map(p => p.x), ys = centers.map(p => p.y);
  const left = Math.min(...xs), right = Math.max(...xs), top = Math.min(...ys), bottom = Math.max(...ys);
  const minimum = floor.ptsPerFt ? 30 * floor.ptsPerFt : Math.min(floor.widthPt, floor.heightPt) * 0.2;
  return { middle: center({ left, right, top, bottom }), diameter: Math.hypot(right - left, bottom - top), minimum };
}

// Count targets are draft recommendations. A cramped floor or an unsupported
// sheet may have fewer valid positions than the target.
export function apTarget(areas: Area[], floor: Floor, context?: FloorContext): number {
  const rooms = wifiRooms(areas, floor);
  if (context?.level === 'basement') {
    // Four distinct enclosed spaces suggest substantial partitioning. Do not
    // count duplicate labels within one open area as extra walls.
    const enclosed: Area[] = [];
    for (const a of rooms) {
      if (!a.points && !a.enclosed) continue;
      const p = center(a);
      if (!enclosed.some(b => contains(b, p.x, p.y))) enclosed.push(a);
      if (enclosed.length >= 4) return 2;
    }
    return 1;
  }
  if (context && context.level !== 'unknown') {
    return Number.isFinite(context.homeSqft) && (context.homeSqft ?? 0) > 8000 ? 3 : 2;
  }
  // Unknown level: preserve the original circulation and spread heuristic.
  if (!rooms.length) return 0;
  const { diameter, minimum } = footprint(rooms, floor);
  return rooms.length >= 4 && diameter >= minimum * 1.25 ? 2 : 1;
}

function wifiSites(a: Area, middle: Position, spread: boolean, largeOutline: boolean) {
  const c = center(a);
  const width = a.right - a.left, height = a.bottom - a.top;
  if (largeOutline) {
    // On a single calibrated open floor, start at opposite ends. Keep a
    // middle site for a third AP even when the centered stamp covers it.
    const horizontal = width >= height;
    const offsets = [[-0.35, 0], [0.35, 0], [0, 0], [0, 0.18], [0, -0.18],
      [-0.3, -0.3], [0.3, 0.3], [0.3, -0.3], [-0.3, 0.3]];
    return offsets.map(([along, across]) => ({
      x: c.x + width * (horizontal ? along : across),
      y: c.y + height * (horizontal ? across : along),
    }));
  }
  // Favor interior transitions. Step toward the center if a bath, closet
  // or existing symbol blocks the preferred corner.
  const dx = width < height / 2 ? 0 : width * (Math.sign(middle.x - c.x) || 1);
  const dy = height < width / 2 ? 0 : height * (Math.sign(middle.y - c.y) || 1);
  const offsets = spread ? [0.36, 0.28, 0.2, 0.14, 0, -0.2, -0.3] : [0, 0.2, -0.2, 0.3, -0.3];
  return offsets.map(f => ({ x: c.x + f * dx, y: c.y + f * dy }));
}

// Geometric spread is a starting point for review, not an RF coverage model.
export function accessPoints(areas: Area[], fixed: Position[], floor: Floor, canPlace: CanPlace, context?: FloorContext, clearance = 0): Site[] {
  const target = apTarget(areas, floor, context);
  const eligible = wifiRooms(areas, floor);
  if (!eligible.length || fixed.length >= target) return [];
  const known = context && context.level !== 'unknown';
  const { middle, diameter, minimum: spacing } = footprint(eligible, floor);
  const minimum = Math.max(spacing, clearance);
  const spread = target > 1;
  const candidates = eligible.flatMap(a => {
    if (!known && !circulation.test(a.name) && !(spread && occupied.test(a.name))) return [];
    const preference = /^mudroom/i.test(a.name) ? 1 : /office/i.test(a.name) ? 0.88
      : /^garage/i.test(a.name) ? 0 : circulation.test(a.name) ? 0.76 : 0.46;
    const repeat = !!(known && spread && a.points && floor.ptsPerFt &&
      Math.max(a.right - a.left, a.bottom - a.top) * 0.7 >= minimum);
    return [{ area: a, preference, repeat, sites: wifiSites(a, middle, spread, repeat) }];
  });
  const chosen: Site[] = [];
  const placed = [...fixed];
  while (placed.length < target) {
    let best: Site | undefined;
    let bestScore = -Infinity;
    for (const { area, preference, repeat, sites } of candidates) {
      const used = placed.some(p => contains(area, p.x, p.y));
      if (used && !repeat) continue;
      const p = sites.find(q => contains(area, q.x, q.y) &&
        (!known || !placed.some(other => distance(q, other) < minimum)) && canPlace(q, area));
      if (!p || placed.some(other => distance(p, other) < minimum)) continue;
      const separation = placed.length ? Math.min(...placed.map(q => distance(p, q))) / Math.max(diameter, minimum) : 0;
      const opposite = placed.length === 1 && (p.x - middle.x) * (placed[0].x - middle.x) + (p.y - middle.y) * (placed[0].y - middle.y) < 0;
      // On a compact plan, starting in the center hall can put *both*
      // wings inside the 30 ft exclusion distance. Prefer a wing first.
      const wing = known && spread && !placed.length && diameter <= 2 * minimum
        ? Math.min(1, distance(center(area), middle) / minimum) * 0.65 : 0;
      const score = preference + wing + separation * 0.65 + (opposite ? 1 : 0) - (used ? 1 : 0);
      if (score > bestScore) { bestScore = score; best = { area, ...p }; }
    }
    if (!best) break;
    chosen.push(best);
    placed.push(best);
  }
  return chosen;
}

// Caller verifies basement level and absence of an existing rack. Favor a
// dedicated service room, then a basement wall, never an arbitrary living area.
export function basementRack(areas: Area[], canPlace: CanPlace): Site | undefined {
  const priorities = [/\b(equipment|av|network|server)\b/i, /\b(utility|mechanical)\b/i, /\bstorage\b/i, /\bbasement\b/i];
  const wet = areas.filter(a => excludedRoom(a.name));
  for (const pattern of priorities) {
    for (const area of areas) {
      if (!pattern.test(area.name) || exterior.test(area.name) || excludedRoom(area.name)) continue;
      const c = center(area);
      const width = area.right - area.left, height = area.bottom - area.top;
      for (const [u, v] of [[-0.32, 0], [0.32, 0], [0, -0.32], [0, 0.32], [-0.2, -0.2], [0.2, 0.2]]) {
        const p = { x: c.x + u * width, y: c.y + v * height };
        if (!contains(area, p.x, p.y)) continue;
        if (wet.some(b => {
          const gap = Math.min(b.right - b.left, b.bottom - b.top) * 0.15;
          return p.x >= b.left - gap && p.x <= b.right + gap && p.y >= b.top - gap && p.y <= b.bottom + gap;
        })) continue;
        if (canPlace(p, area)) return { area, ...p };
      }
    }
  }
}
