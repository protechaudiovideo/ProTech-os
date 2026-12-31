import { LAYOUT_LIMITS } from '@shared/layout/doc';
import { pointInPolygon, polygonArea } from '@shared/layout/geometry';
import type { Floor, Pt, Room } from '@shared/layout/types';
import type { PlanLabel } from './planLabels';
import type { PlanMask } from './wallHints';

type Page = Pick<Floor, 'widthPt' | 'heightPt'>;
type Detected = { rooms: Pick<Room, 'name' | 'points'>[]; uncertain: PlanLabel[] };

// Retain long runs, not individual glyphs. Close a door or window only between
// aligned pieces of wall, never from a lone wall end to a nearby room stamp.
function walls({ ink, w, h }: PlanMask) {
  const grid = new Int32Array(w * h);
  const side = Math.max(w, h);
  const span = Math.max(6, Math.round(side * 0.015));
  const gap = Math.round(side * 0.06);
  function scan(start: number, step: number, length: number) {
    let end = -Infinity, previous = 0;
    for (let i = 0; i < length;) {
      if (!ink[start + i * step]) { i++; continue; }
      const from = i;
      while (i < length && ink[start + i * step]) i++;
      const run = i - from;
      if (run < span) continue;
      const bridge = from - end <= Math.min(gap, (previous + run) / 2);
      for (let j = bridge ? end : from; j < i; j++) grid[start + j * step] = -1;
      end = i;
      previous = run;
    }
  }
  for (let y = 0; y < h; y++) scan(y * w, 1, w);
  for (let x = 0; x < w; x++) scan(x, w, h);
  // Bay windows and clipped corners commonly use 45-degree walls.
  for (let x = 0; x < w; x++) {
    scan(x, w + 1, Math.min(w - x, h));
    scan(x, w - 1, Math.min(x + 1, h));
  }
  for (let y = 1; y < h; y++) {
    scan(y * w, w + 1, Math.min(w, h - y));
    scan(y * w + w - 1, w - 1, Math.min(w, h - y));
  }
  return grid;
}

// Walk the exterior of a connected region with the room on the right.
// Record only turns. A table or printed text floating inside leaves no hole.
function contour(grid: Int32Array, w: number, start: number) {
  const id = grid[start];
  const step = [1, w, -1, -w];
  const right = [0, -1, -1 - w, -w];
  const corners = new Set<number>();
  let vertex = start, dir = 0;
  corners.add(start);
  for (;;) {
    vertex += step[dir];
    if (vertex === start) break;
    const turn = (dir + 3) % 4;
    if (grid[vertex + right[turn]] === id) dir = turn;
    else if (grid[vertex + right[dir]] === id) continue;
    else dir = (dir + 1) % 4;
    // A pinched crossing or highly fragmented boundary isn't safely editable.
    if (corners.has(vertex) || corners.size >= 8 * LAYOUT_LIMITS.points) return;
    corners.add(vertex);
  }
  // Raster diagonals alternate single horizontal and vertical steps. Compress
  // those runs so an angled wall has two handles instead of hundreds.
  const path = Array.from(corners, (i): Pt => [i % w, Math.floor(i / w)]);
  const points: Pt[] = [];
  for (let i = 0; i < path.length; i++) {
    points.push(path[i]);
    if (points.length > LAYOUT_LIMITS.points) return;
    if (!path[i + 2]) continue;
    const dx = path[i + 2][0] - path[i][0], dy = path[i + 2][1] - path[i][1];
    if (Math.abs(dx) !== 1 || Math.abs(dy) !== 1) continue;
    let end = i + 2;
    while (path[end + 2] && path[end + 2][0] - path[end][0] === dx && path[end + 2][1] - path[end][1] === dy) end += 2;
    if (end - i >= 6) i = end - 1;
  }
  return points;
}

/** Persist only outlines supported by the PDF. In particular, two room names
 * in one open space do not define a wall halfway between them. */
export function detectRooms(floor: Page, labels: PlanLabel[], mask?: PlanMask): Detected {
  const sites = labels.filter(l => !/^(fireplace|open to (below|above))$/i.test(l.name));
  if (!sites.length || !mask) return { rooms: [], uncertain: sites };
  const { w, h } = mask;
  const sx = floor.widthPt / w, sy = floor.heightPt / h;
  const grid = walls(mask);
  const queue = new Int32Array(w * h);
  const regions = new Map<number, { start: number; size: number; exterior: boolean; labels: PlanLabel[] }>();
  const uncertain: PlanLabel[] = [];
  const rooms: Detected['rooms'] = [];

  // Flood only regions containing a room label. Each pixel enters the queue
  // at most once per sheet, regardless of how many labels share that region.
  for (const label of sites) {
    const x = Math.floor(label.x / sx), y = Math.floor(label.y / sy);
    let seed = y * w + x;
    if (!(x >= 0 && x < w && y >= 0 && y < h)) {
      uncertain.push(label);
      continue;
    }
    // A tall letter can survive line filtering. Start just beside its stem,
    // but require the original center to be inside the resulting polygon.
    const reach = Math.min(5, Math.ceil(Math.min((label.width ?? 0) / sx, (label.height ?? 0) / sy) / 4));
    for (let r = 1; r <= reach && grid[seed] === -1; r++) {
      if (x >= r && grid[seed - r] !== -1) seed -= r;
      else if (x + r < w && grid[seed + r] !== -1) seed += r;
      else if (y >= r && grid[seed - r * w] !== -1) seed -= r * w;
      else if (y + r < h && grid[seed + r * w] !== -1) seed += r * w;
    }
    if (grid[seed] === -1) {
      uncertain.push(label);
      continue;
    }
    const known = regions.get(grid[seed]);
    if (known) { known.labels.push(label); continue; }
    const id = regions.size + 1;
    let start = seed, size = 0, exterior = false;
    function visit(i: number) {
      if (grid[i] !== 0) return;
      grid[i] = id;
      queue[size++] = i;
    }
    visit(seed);
    for (let j = 0; j < size; j++) {
      const i = queue[j];
      if (i < start) start = i;
      if (i < w || i >= (h - 1) * w || i % w === 0 || i % w === w - 1) {
        exterior = true;
        continue;
      }
      visit(i - 1);
      visit(i + 1);
      visit(i - w);
      visit(i + w);
    }
    regions.set(id, { start, size, exterior, labels: [label] });
  }

  for (const region of regions.values()) {
    const { start, size, exterior, labels } = region;
    const label = labels[0];
    const outline = !exterior && labels.length === 1 && size >= Math.max(64, w * h * 0.0005)
      ? contour(grid, w, start) : undefined;
    if (outline) {
      const area = polygonArea(outline);
      const xs = outline.map(p => p[0]), ys = outline.map(p => p[1]);
      const width = Math.max(...xs) - Math.min(...xs), height = Math.max(...ys) - Math.min(...ys);
      // Exclude sheet frames, title-block strips and outlines wrapping another drawing.
      if (area < w * h * 0.82 && size > area * 0.65 &&
          width >= Math.max(6, (label.width ?? 0) / sx) && height >= Math.max(6, (label.height ?? 0) / sy) &&
          width < height * 12 && height < width * 12 &&
          pointInPolygon([label.x / sx, label.y / sy], outline)) {
        rooms.push({ name: label.name, points: outline.map(([x, y]) => [x * sx, y * sy]) });
        continue;
      }
    }
    uncertain.push(...labels);
  }
  return { rooms, uncertain };
}
