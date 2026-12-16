import { pointInPolygon } from '@shared/layout/geometry';
import type { Floor, Pt } from '@shared/layout/types';
import { footprint } from './floorInfo';
import type { PlanLabel } from './planLabels';
import { center, contains, type Area } from './roomLayout';
import type { PlanMask, wallHints } from './wallHints';

export type CameraAim = 'outward' | 'along';
type Probe = ReturnType<typeof wallHints>;
type Side = { dx: number; dy: number; span: number };
type Camera = { type: 'camera'; x: number; y: number; rot: number; size: number };
type Corner = { name: string; marks: Camera[] };
const outdoor = /\b(deck|patio|porch|portico|terrace|balcony|outdoor|fireplace|pool)\b/i;

// Only consider the outside extremes of observed walls, never the edges of
// estimated room boxes. The ink check below can reject each corner separately.
function outerWalls(floor: Floor, rooms: Area[], labels: PlanLabel[], probe: Probe): Pt[] {
  const points = [
    ...labels.filter(l => !outdoor.test(l.name)),
    ...rooms.filter(r => r.points && !outdoor.test(r.name)).map(center),
  ].slice(0, 150);
  if (points.length < 2) return [];
  const hints = points.map(p => probe(p.x, p.y));
  const left = Math.min(...hints.map(h => h.left ?? Infinity));
  const right = Math.max(...hints.map(h => h.right ?? -Infinity));
  const top = Math.min(...hints.map(h => h.top ?? Infinity));
  const bottom = Math.max(...hints.map(h => h.bottom ?? -Infinity));
  const w = floor.widthPt, h = floor.heightPt;
  if (left < w * 0.03 || top < h * 0.03 || right > w * 0.97 || bottom > h * 0.97 ||
      right - left < w * 0.2 || bottom - top < h * 0.2 ||
      points.some(p => p.x <= left || p.x >= right || p.y <= top || p.y >= bottom)) return [];
  // A few stamps clustered in one corner of a title frame are not a footprint.
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  if (Math.max(...xs) - Math.min(...xs) < (right - left) * 0.25 ||
      Math.max(...ys) - Math.min(...ys) < (bottom - top) * 0.25) return [];
  return [[left, top], [right, top], [right, bottom], [left, bottom]];
}

// For an inferred corner, both walls must actually meet here. A line that
// continues through the intersection suggests a partition or an annotation.
function wallEndsHere(mask: PlanMask, floor: Floor, [x, y]: Pt, dx: number, dy: number, length: number) {
  const { w, h, ink } = mask;
  const sx = w / floor.widthPt, sy = h / floor.heightPt;
  const n = Math.ceil(length * (dx ? sx : sy));
  const tolerance = Math.max(1, Math.round(Math.max(w, h) * 0.005));
  function hits(offset: number) {
    const col = Math.floor(x * sx) + dx * offset;
    const row = Math.floor(y * sy) + dy * offset;
    for (let i = -tolerance; i <= tolerance; i++) {
      const u = col + i * dy, v = row + i * dx;
      if (u >= 0 && u < w && v >= 0 && v < h && ink[v * w + u]) return true;
    }
    return false;
  }
  if (!hits(0)) return false;
  let along = 0, beyond = 0;
  for (let i = 0; i < n; i++) {
    if (hits(i)) along++;
    if (i > tolerance * 2 && hits(-i)) beyond++;
  }
  return along >= n * 0.8 && beyond < n * 0.3;
}

// An L-shaped house can have two plausible joins near one missing corner.
// Walk both exterior edges and keep the closest supported join in this
// quadrant. Never cross the midpoint or snap to a gap in just one wall.
function supportedCorner(mask: PlanMask, floor: Floor, corner: Pt, sides: Side[], length: number, labels: PlanLabel[]) {
  const supported = (p: Pt) => sides.every(s => wallEndsHere(mask, floor, p, s.dx, s.dy, length));
  if (supported(corner)) return corner;
  const pixel = Math.min(floor.widthPt / mask.w, floor.heightPt / mask.h);
  const limit = Math.max(...sides.map(s => s.span)) / 2;
  for (let step = pixel; step < limit; step += pixel) {
    for (const s of sides) {
      if (step >= s.span / 2 || s.span - step < length) continue;
      const p: Pt = [corner[0] + s.dx * step, corner[1] + s.dy * step];
      if (!supported(p)) continue;
      // A labeled room on the supposed outside of the step contradicts it.
      const other = s === sides[0] ? sides[1] : sides[0];
      const occupied = labels.some(l => {
        if (outdoor.test(l.name)) return false;
        const x = l.x - p[0], y = l.y - p[1];
        return x * s.dx + y * s.dy < 0 && x * other.dx + y * other.dy < length;
      });
      if (!occupied) return p;
    }
  }
}

// The corner search tolerates a few pixels of wall thickness and can stop
// just short of a stepped facade. Fit the two sustained outer faces before
// placing a pair. Ignore ink immediately at the join (trim and old symbols).
function wallFaces({ w, h, ink }: PlanMask, floor: Floor, [x, y]: Pt, sides: Side[], length: number): Pt | undefined {
  const sx = w / floor.widthPt, sy = h / floor.heightPt;
  const tolerance = Math.max(1, Math.round(Math.max(w, h) * 0.005));
  const corner: Pt = [x, y];
  for (const side of sides) {
    const other = side === sides[0] ? sides[1] : sides[0];
    const end = Math.ceil(length * (side.dx ? sx : sy));
    const start = Math.floor(end / 3);
    let found = false;
    for (let offset = -tolerance; offset <= tolerance; offset++) {
      const col = Math.floor(x * sx) + offset * other.dx;
      const row = Math.floor(y * sy) + offset * other.dy;
      let hits = 0;
      for (let i = start; i < end; i++) {
        const u = col + i * side.dx, v = row + i * side.dy;
        if (u >= 0 && u < w && v >= 0 && v < h && ink[v * w + u]) hits++;
      }
      if (hits < (end - start) * 0.75) continue;
      if (other.dx) corner[0] = (col + (other.dx < 0 ? 1 : 0)) / sx;
      else corner[1] = (row + (other.dy < 0 ? 1 : 0)) / sy;
      found = true;
      break;
    }
    if (!found) return;
  }
  return corner;
}

/** Second-floor eaves. Marked or traced footprints take priority on irregular
 * homes. The caller checks existing devices and the legend before preview. */
export function exteriorCameras(floor: Floor, rooms: Area[], labels: PlanLabel[], probe: Probe,
  unit: number, marked?: Pt[], aim: CameraAim = 'outward'): Corner[] {
  const traced = rooms.filter(r => r.points && footprint(r.name));
  if (!marked && traced.length > 1) return [];
  const outline = marked ?? traced[0]?.points;
  const vertices = outline ?? (probe.mask ? outerWalls(floor, rooms, labels, probe) : []);
  const poly = vertices.filter(([x, y], i) => {
    const [u, v] = vertices[(i + 1) % vertices.length]!;
    return x !== u || y !== v;
  });
  if (poly.length < 3) return [];
  const length = Math.max(4 * unit, (floor.ptsPerFt ?? 0) * 8);
  const groups: Corner[] = [];
  for (let i = 0; i < poly.length; i++) {
    const [x, y] = poly[i]!;
    const sides = [-1, 1].map(step => {
      const [u, v] = poly[(i + step + poly.length) % poly.length]!;
      const span = Math.hypot(u - x, v - y);
      return { dx: (u - x) / span, dy: (v - y) / span, span };
    });
    if (sides.some(s => s.span < length)) continue;
    const [a, b] = sides;
    // Skip shallow jogs, acute bays and inside elbows in either winding order.
    if (Math.abs(a.dx * b.dx + a.dy * b.dy) > 0.2 ||
        !pointInPolygon([x + (a.dx + b.dx) * unit, y + (a.dy + b.dy) * unit], poly)) continue;
    const join = outline ? poly[i] : supportedCorner(probe.mask!, floor, poly[i]!, sides, length, labels);
    if (!join) continue;
    const faces = outline ? undefined : wallFaces(probe.mask!, floor, join, sides, length);
    const mount = faces ?? join;
    // Leave a sliver of space for either icon rotation. Keep the original
    // clearance for manually traced footprints and less certain wall faces.
    const clearance = faces ? 0.6 : 0.8;
    const marks: Camera[] = [];
    for (const side of sides) {
      const other = side === a ? b : a;
      // The opposite edge points into the building. Choose the perpendicular
      // on the other side, independent of tracing direction or sheet angle.
      const sign = Math.sign(side.dx * other.dy - side.dy * other.dx);
      const normal = { dx: side.dy * sign, dy: -side.dx * sign };
      const cx = mount[0] + unit * (0.7 * side.dx + clearance * normal.dx);
      const cy = mount[1] + unit * (0.7 * side.dy + clearance * normal.dy);
      const margin = 0.6 * unit;
      if (cx < margin || cy < margin || cx + margin > floor.widthPt || cy + margin > floor.heightPt) continue;
      if ((outline && pointInPolygon([cx, cy], poly)) || rooms.some(r => r.points && !footprint(r.name) && contains(r, cx, cy))) continue;
      // The shared SVG and PDF icon faces down at zero degrees.
      const facing = aim === 'along' ? side : normal;
      const rot = (Math.round(Math.atan2(-facing.dx, facing.dy) * 180 / Math.PI) + 360) % 360;
      marks.push({ type: 'camera', x: cx, y: cy, rot, size: 1 });
    }
    if (marks.length) groups.push({ name: 'Exterior corner ' + (i + 1), marks });
  }
  return groups;
}
