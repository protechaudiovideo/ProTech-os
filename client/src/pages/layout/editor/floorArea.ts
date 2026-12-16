import { pointInPolygon, polygonArea } from '@shared/layout/geometry';
import type { Floor, Pt, Room } from '@shared/layout/types';
import { footprint } from './floorInfo';
import type { PlanLabel } from './planLabels';
import type { PlanMask } from './wallHints';

type Measurement = { areaPt2: number; source: 'outline' | 'estimate' };
export const excludedFromArea = (name: string) =>
  /\b(garage|carport|porch|portico|stoop|patio|deck|terrace|balcony|courtyard|outdoor|pool|void|open[ -](?:to[ -])?below|otb)\b/i.test(name);

// Trace short interruptions only between supported collinear runs. Keep the
// original ink for angled bay walls, and never paint into the shared plan mask.
function barriers({ w, h, ink }: PlanMask) {
  const walls = new Int32Array(ink.length);
  const side = Math.max(w, h);
  const span = Math.max(4, Math.round(side * 0.012));
  const gap = Math.round(side * 0.045);
  const mx = Math.ceil(w * 0.025), my = Math.ceil(h * 0.025);
  function scan(start: number, step: number, length: number) {
    let last = -Infinity;
    for (let i = 0; i < length;) {
      if (!ink[start + i * step]) { i++; continue; }
      const begin = i;
      while (i < length && ink[start + i * step]) walls[start + i++ * step] = -1;
      if (i - begin < span) continue;
      if (begin - last <= gap) for (let j = last; j < begin; j++) walls[start + j * step] = -1;
      last = i;
    }
  }
  for (let y = my; y < h - my; y++) scan(y * w + mx, 1, w - 2 * mx);
  for (let x = mx; x < w - mx; x++) scan(my * w + x, w, h - 2 * my);
  return walls;
}

// Components are 4-connected. Exterior whitespace is one connected frame,
// so wrapping to an adjacent row at its very edge cannot join indoor cells.
function components(grid: Int32Array, w: number, queue: Int32Array) {
  const sizes: number[] = [0];
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] !== 0) continue;
    const id = sizes.length;
    let end = 1;
    queue[0] = i;
    grid[i] = id;
    for (let j = 0; j < end; j++) {
      const p = queue[j]!;
      if (grid[p - 1] === 0) { grid[p - 1] = id; queue[end++] = p - 1; }
      if (grid[p + 1] === 0) { grid[p + 1] = id; queue[end++] = p + 1; }
      if (grid[p - w] === 0) { grid[p - w] = id; queue[end++] = p - w; }
      if (grid[p + w] === 0) { grid[p + w] = id; queue[end++] = p + w; }
    }
    sizes.push(end);
  }
  return sizes;
}

// Horizontal scan intervals let traced holes overlap or extend beyond an
// outside wall. Count each piece only once, clipped to the traced home.
function intervals(poly: Pt[], y: number) {
  const xs: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const [x, v] = poly[i]!, [x2, v2] = poly[(i + 1) % poly.length]!;
    if ((v > y) !== (v2 > y)) xs.push(x + (x2 - x) * (y - v) / (v2 - v));
  }
  xs.sort((a, b) => a - b);
  const spans: Pt[] = [];
  for (let j = 1; j < xs.length; j += 2) spans.push([xs[j - 1]!, xs[j]!]);
  return spans;
}

function tracedArea(outline: Pt[], holes: Pt[][]) {
  let area = polygonArea(outline);
  if (!holes.length) return area;
  const ys = [...new Set([outline, ...holes].flatMap(poly => poly.map(p => p[1])))].sort((a, b) => a - b);
  for (let i = 1; i < ys.length; i++) {
    const dy = ys[i]! - ys[i - 1]!, y = ys[i]! - dy / 2;
    const cuts = holes.flatMap(poly => intervals(poly, y)).sort((a, b) => a[0] - b[0]);
    for (const [left, right] of intervals(outline, y)) {
      let start = left;
      for (const [a, b] of cuts) {
        area -= dy * Math.max(0, Math.min(b, right) - Math.max(a, start));
        start = Math.max(start, b);
      }
    }
  }
  return area;
}

function raster(floor: Floor, labels: PlanLabel[], mask: PlanMask, holes: Pt[][], outline?: Pt[]) {
  const { w, h } = mask;
  if (w < 40 || h < 40 || mask.ink.length !== w * h) return;
  const sx = floor.widthPt / w, sy = floor.heightPt / h;
  // Classify individual enclosed pockets first, then group adjacent rooms
  // and their partitions by filling everything except the outdoor flood.
  const cells = barriers(mask);
  const queue = new Int32Array(cells.length);
  const sizes = components(cells, w, queue);
  const mass = new Int32Array(cells.length);
  for (let i = 0; i < cells.length; i++) if (cells[i] === 1) mass[i] = -1;
  const bodies = components(mass, w, queue);
  // A text stamp can sit directly on ink, in the counter of a letter or
  // inside an island. Vote from the surrounding whitespace instead.
  function pocket(label: PlanLabel) {
    const x = Math.floor(label.x / sx), y = Math.floor(label.y / sy);
    const r = Math.max(3, Math.round(Math.max(w, h) * 0.015));
    const counts = new Map<number, number>();
    let best = 0, votes = 0;
    for (let v = Math.max(0, y - r); v <= Math.min(h - 1, y + r); v++) {
      for (let u = Math.max(0, x - r); u <= Math.min(w - 1, x + r); u++) {
        const i = v * w + u, id = cells[i]!;
        if (id < 1 || sizes[id]! < r * r) continue;
        const count = (counts.get(id) ?? 0) + 1;
        counts.set(id, count);
        if (count > votes) { best = i; votes = count; }
      }
    }
    return { body: mass[best]!, cell: cells[best]! };
  }
  const sites = labels.filter(l => l.name !== 'Fireplace').map(l => ({ ...pocket(l), label: l, skip: excludedFromArea(l.name) }));
  const indoor = sites.filter(p => !p.skip);
  // The footprint must enclose the occupied stamps together, not a collection
  // of scattered windows or an entire page border surrounding the drawing.
  const votes = new Map<number, number>();
  for (const p of indoor) if (p.body > 0) votes.set(p.body, (votes.get(p.body) ?? 0) + 1);
  const [body, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [];
  if (!outline && (!body || count < 2 || count < indoor.length * 0.85 ||
      bodies[body]! < w * h * 0.02 || bodies[body]! > w * h * 0.72)) return;
  if (!outline) {
    // A broad unlabelled field surrounding labelled pockets often indicates
    // a site or detail border, even when the frame is inset from the page.
    const claimed = new Set(sites.map(p => p.cell));
    for (let i = 0; i < cells.length; i++) {
      const id = cells[i]!;
      if (mass[i] === body && id > 1 && sizes[id]! > bodies[body]! * 0.35 && !claimed.has(id)) return;
    }
  }
  const cut = new Set<number>();
  for (const p of sites) {
    if (!p.skip || p.body < 1) continue;
    if (outline ? !pointInPolygon([p.label.x, p.label.y], outline) : p.body !== body) continue;
    if (indoor.some(other => other.cell === p.cell)) return;
    cut.add(p.cell);
  }
  // Include the partition thickness and small gaps occupied by letters in
  // the excluded pocket. Do not extend into an adjacent room.
  const removed = new Uint8Array(cells.length);
  if (cut.size) {
    let end = 0;
    for (let i = 0; i < cells.length; i++) {
      if (cut.has(cells[i]!)) { removed[i] = 1; queue[end++] = i; }
    }
    let start = 0;
    const pad = Math.max(1, Math.round(Math.max(w, h) * 0.004));
    for (let step = 0; step < pad; step++) {
      const until = end;
      for (; start < until; start++) {
        const i = queue[start]!;
        for (const j of [i - 1, i + 1, i - w, i + w]) {
          if (!removed[j] && (cells[j] === -1 || sizes[cells[j]!]! < pad * pad * 5)) {
            removed[j] = 1;
            queue[end++] = j;
          }
        }
      }
    }
  }
  // Painted cutouts already deducted from an explicit trace must not be
  // deducted twice. On a raster-only footprint, erase them here.
  for (const poly of holes) {
    for (let row = 0; row < h; row++) {
      for (const [a, b] of intervals(poly, (row + 0.5) * sy)) {
        const left = Math.max(0, Math.round(a / sx)), right = Math.min(w, Math.round(b / sx));
        if (right > left) removed.fill(outline ? 0 : 1, row * w + left, row * w + right);
      }
    }
  }
  let pixels = 0;
  if (outline) {
    for (let row = 0; row < h; row++) {
      for (const [a, b] of intervals(outline, (row + 0.5) * sy)) {
        for (let x = Math.round(a / sx); x < Math.round(b / sx); x++) pixels += removed[row * w + x]!;
      }
    }
  } else {
    for (let i = 0; i < cells.length; i++) if (mass[i] === body && !removed[i]) pixels++;
  }
  return pixels * sx * sy;
}

/** Area in PDF points squared. The caller applies the sheet's own scale. */
export function measureFloor(floor: Floor, rooms: Room[], labels: PlanLabel[], mask?: PlanMask): Measurement | undefined {
  const drawn = rooms.filter(r => r.floorId === floor.id && r.points.length >= 3);
  const outlines = drawn.filter(r => footprint(r.name));
  if (outlines.length > 1) return;
  const outline = outlines[0]?.points;
  if (outline?.some(([x, y]) => x < 0 || x > floor.widthPt || y < 0 || y > floor.heightPt)) return;
  const holes = drawn.filter(r => excludedFromArea(r.name)).map(r => r.points);
  // Avoid quadratic scanline work on pathological CAD exports. Large
  // schedules with hundreds of labels are unlikely to describe one floor.
  if (holes.reduce((n, p) => n + p.length, 0) > 2000 || (!outline && labels.length > 250)) return;
  const stamps = labels.filter(l => !holes.some(poly => pointInPolygon([l.x, l.y], poly)));
  const needsRaster = !outline || stamps.some(l => excludedFromArea(l.name) && pointInPolygon([l.x, l.y], outline));
  const estimate = mask && needsRaster && stamps.length <= 250 ? raster(floor, stamps, mask, holes, outline) : undefined;
  const areaPt2 = outline ? tracedArea(outline, holes) - (estimate ?? 0) : estimate;
  if (areaPt2 && areaPt2 > 0 && areaPt2 <= floor.widthPt * floor.heightPt) {
    return { areaPt2, source: outline && !estimate ? 'outline' : 'estimate' };
  }
}
