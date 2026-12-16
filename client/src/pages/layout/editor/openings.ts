import type { Floor } from '@shared/layout/types';
import type { Suggestion } from './placement';
import type { PlanMask } from './wallHints';
import { center, contains, distance, type Area, type FloorContext, type Position, walls } from './roomLayout';

type Opening = { from: number; to: number; offset: number; door: boolean; hinge: number; measured?: boolean };
type Profile = { start: number; end: number; values: number[]; weight: number; mid: number; rails: number };
const outside = /\b(stoop|patio|porch|deck|terrace|portico|balcony|outdoor|pool)\b/i;
const front = /^(front (porch|entry|stoop)|portico|stoop)\b/i;
const rear = /^(?:(?:rear|back|covered|screened) )?(?:patio|deck|terrace)\b|^(?:back|rear) porch\b/i;
const entry = /^(foyer|vestibule|entry|front entry|entrance)\b/i;
const primary = /^(?:primary|master|owner['’]?s) (?:bedroom|bath(?:room)?|suite)\b/i;

// A profile is a thin slice across the wall. Runs of similar slices form
// wall segments, glass panels and gaps. Keep faint anti-aliased lines in a
// reduced PDF render even when the binary wall mask makes glass look solid.
function similar(a: number[], b: number[]) {
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 25) return false;
  return true;
}

function runs(start: number, end: number, inner: number, outer: number, sample: (u: number, v: number) => number) {
  const result: Profile[] = [];
  for (let u = start; u <= end; u++) {
    const values: number[] = [];
    let weight = 0, moment = 0, rails = 0;
    for (let v = -inner; v <= outer; v++) {
      const dark = sample(u, v);
      if (dark > 35 && (values.at(-1) ?? 0) <= 35) rails++;
      weight += dark;
      moment += v * dark;
      values.push(dark);
    }
    const last = result.at(-1);
    if (last && similar(values, last.values)) last.end = u;
    else result.push({ start: u, end: u, values, weight, mid: moment / (weight || 1), rails });
  }
  return result;
}

const length = (p: Profile) => p.end - p.start + 1;

// The leaf of a hinged door leaves a sloped trace between two jambs.
// Follow a continuous stroke away from the wall to distinguish it from
// a perpendicular wall intersection or lettering over the line.
function swing(profiles: Profile[], wall: number, width: number) {
  let run = 0, previous = 0, start = 0;
  for (const p of profiles) {
    const depth = wall - p.mid;
    if (p.weight < 60 || length(p) > 2 || Math.abs(depth - previous) > 2.5 || depth <= previous) run = 0;
    if (!run) start = depth;
    previous = depth;
    if (++run >= 6 && start >= -1 && start < 4 && depth - start > Math.max(4, width * 0.16)) return true;
  }
  return false;
}

// At sheet scale, three parallel glazing lines may bleed together into
// one band. Look for an ink peak between the faces, distinct from the
// wall fill. The entire window can be darker than the wall in this case.
function centerRail(p: Profile, wall: Profile) {
  return p.values.some((v, i, a) => {
    if (i < 2 || i >= a.length - 2) return false;
    const contrast = v - wall.values[i];
    // Allow a softer peak when the stroke contrasts strongly with wall fill.
    const peak = v - Math.max(a[i - 1], a[i + 1]);
    return contrast > 20 && peak > (contrast > 60 ? 4 : 12) &&
      a.slice(0, i - 1).some(x => x >= 25) && a.slice(i + 2).some(x => x >= 25);
  });
}

// Match two aligned wall stubs with a consistent panel or clear gap
// between them. A long straight wall alone says nothing about windows.
function openings(profiles: Profile[], min: number, max: number, framedOnly = false) {
  const found: Opening[] = [];
  const stub = framedOnly ? 4 : Math.max(4, Math.round(min / 2));
  for (let i = 0; i < profiles.length; i++) {
    const a = profiles[i];
    if (length(a) < 4 || a.weight < 110) continue;
    for (let j = i + 2; j < profiles.length; j++) {
      const b = profiles[j], width = b.start - a.end - 1;
      if (width > max) break;
      if (width < min || length(b) < 4 || b.weight < 110 || Math.abs(a.mid - b.mid) > 1.2) continue;
      const matched = length(a) >= stub && length(b) >= stub && similar(a.values, b.values);
      // Narrow sidelights can frame a door whose two wall stubs don't
      // match exactly. Require a hinge trace for these exceptions.
      if (!matched && (b.weight < a.weight * 0.7 || a.weight < b.weight * 0.7)) continue;
      const inside = profiles.slice(i + 1, j);
      // A dark pane alone must never count as its own jamb.
      const framed = length(inside[0]) < stub && length(inside.at(-1)!) < stub;
      // The wall-only pass can use shorter returns, but must see two
      // posts and a center rail through most of the opening.
      if (framedOnly) {
        if (!matched || !framed || inside[0].weight < a.weight * 1.1 || inside.at(-1)!.weight < b.weight * 1.1) continue;
        const panes = inside.filter(p => length(p) >= 4);
        if (panes.reduce((n, p) => n + length(p), 0) >= width * 0.55 &&
            panes.every(p => Math.abs(p.mid - a.mid) < 0.8 && centerRail(p, a))) {
          found.push({ from: a.end, to: b.start, offset: Math.round(a.mid), door: false, hinge: 0 });
          i = j - 1;
          break;
        }
        continue;
      }
      const left = swing(inside, a.mid, width);
      if (left || swing([...inside].reverse(), a.mid, width)) {
        found.push({ from: a.end, to: b.start, offset: Math.round(a.mid), door: true, hinge: left ? -1 : 1 });
        i = j - 1;
        break;
      }
      if (!matched) continue;
      const panels = inside.filter(p => length(p) >= Math.max(4, width * 0.13));
      if (!panels.length || panels.some(p => similar(p.values, a.values)) ||
          panels.reduce((n, p) => n + length(p), 0) < width * 0.55) break;
      const first = panels[0], last = panels.at(-1)!;
      const gap = panels.every(p => p.weight < a.weight * 0.35);
      const slider = panels.length === 2 && Math.abs(first.mid - last.mid) >= 0.65 &&
        panels.every(p => p.weight > 70 && p.weight < a.weight * 0.85);
      const posts = framed && inside[0].weight > a.weight * 1.06 && inside.at(-1)!.weight > a.weight * 1.06;
      // When the apparent stubs are two short matching windows, the
      // intervening wall can look like a lighter panel. Require actual
      // glazing lines for long spans and reject a continuation of the
      // same wall beyond both framed openings.
      const light = (p: Profile) => p.weight > a.weight * 0.6 && p.weight < a.weight * 0.92;
      const broad = width > length(a) + length(b) && width > max / 2;
      const returns = (index: number, step: number) => {
        const jamb = profiles[index + step], wall = profiles[index + 2 * step];
        return wall && length(jamb) < stub && jamb.weight > a.weight && length(wall) >= 4 &&
          panels.every(p => similar(p.values, wall.values));
      };
      const solid = posts && returns(i, -1) && returns(j, 1);
      const glazing = !solid && panels.every(p => Math.abs(p.mid - a.mid) <= 1.1) &&
        (panels.every(p => p.rails > a.rails && p.rails >= (broad ? 3 : 2)) ||
          (posts && (panels.every(p => centerRail(p, a)) ||
            (!broad && a.rails === 1 && light(first) && light(last)))));
      if (gap || slider || glazing) {
        found.push({ from: a.end, to: b.start, offset: Math.round(a.mid), door: gap || slider, hinge: 0 });
        i = j - 1;
      }
      break;
    }
  }
  if (framedOnly) return found;
  // At a corner the wall return can be too short to identify a stub.
  // Recover an individually framed window with a clear center rail,
  // leaving a wider multilight opening intact if already matched.
  for (let i = 1; i < profiles.length - 1; i++) {
    const pane = profiles[i];
    if (pane.rails < 3 || length(pane) < min || length(pane) > max) continue;
    const jamb = (p: Profile) => length(p) < stub && p.weight > pane.weight * 1.1 && Math.abs(p.mid - pane.mid) < 1.5;
    if (!jamb(profiles[i - 1]) || !jamb(profiles[i + 1])) continue;
    if (found.some(f => pane.start < f.to && pane.end > f.from)) continue;
    found.push({ from: pane.start - 1, to: pane.end + 1, offset: Math.round(pane.mid), door: false, hinge: 0 });
  }
  return found.sort((a, b) => a.from - b.from);
}

// The inside face of a projecting wall or deep recess can stop the
// room probe short of the glazing. Only accept an offset face when it
// has matching framed panes separated by a solid stretch of wall.
function flankingWindows(runs: Profile[], min: number, shift: number): Opening[] {
  const spans = runs.filter(p => length(p) >= Math.max(4, min / 2));
  // Allow additional runs from adjoining walls or blank margins.
  for (let i = 0; i + 4 < spans.length; i++) {
    const [a, left, middle, right, b] = spans.slice(i, i + 5);
    if (a.weight < 150 || !similar(a.values, b.values) || !similar(left.values, right.values) ||
        length(left) < min || length(right) < min || Math.abs(length(left) - length(right)) > min / 2 ||
        length(middle) < Math.max(length(left), length(right)) || middle.weight < Math.min(a.weight, b.weight) * 0.94) continue;
    const framed = (p: Profile, wall: Profile) => {
      const at = runs.indexOf(p);
      const light = p.weight < wall.weight * 0.94 && p.weight > wall.weight * 0.6;
      return Math.abs(p.mid - wall.mid) < 0.8 && (light || (similar(middle.values, wall.values) && centerRail(p, wall))) &&
        runs[at - 1].weight > wall.weight * 1.06 && runs[at + 1].weight > wall.weight * 1.06;
    };
    if (!framed(left, a) || !framed(right, b)) continue;
    return [left, right].map(p => ({ from: p.start - 1, to: p.end + 1, offset: shift + Math.round(p.mid), door: false, hinge: 0 }));
  }
  return [];
}

export function openingSuggestions(mask: PlanMask | undefined, floor: Floor, areas: Area[], level: FloorContext['level'], unit: number): Suggestion[] {
  if (!mask || (level !== 'first' && level !== 'second')) return [];
  const { ink, w, h, grayscale } = mask;
  const edge = Math.max(w, h);
  const sx = floor.widthPt / w, sy = floor.heightPt / h;
  const result: Suggestion[] = [];
  const outdoor = areas.filter(a => outside.test(a.name));
  const indoor = areas.filter(a => !outside.test(a.name));
  const seen: Position[] = [];
  let doorbell: Suggestion | undefined;
  let entranceScore = 0;
  const patios = new Map<string, Suggestion>();
  for (const room of indoor) {
    if (level === 'second' && !primary.test(room.name)) continue;
    for (const wall of walls) {
      const horizontal = wall === 'top' || wall === 'bottom';
      const sign = wall === 'left' || wall === 'top' ? -1 : 1;
      const across = horizontal ? sx : sy, normal = horizontal ? sy : sx;
      const axis = Math.round(room[wall] / normal);
      // Read a narrow strip around the inside face to avoid furniture.
      // At the entry allow more depth to see the swing of a recessed door.
      const recessed = entry.test(room.name);
      const inner = recessed ? Math.max(8, Math.round(edge * 0.011)) : 2;
      const outer = recessed ? inner : Math.max(5, Math.round(edge * 0.0055));
      if (axis < outer || axis + outer >= (horizontal ? h : w)) continue;
      const start = Math.max(0, Math.round((horizontal ? room.left : room.top) / across));
      const end = Math.min((horizontal ? w : h) - 1, Math.round((horizontal ? room.right : room.bottom) / across));
      const sample = (u: number, v: number) => {
        const row = axis + sign * v;
        const index = horizontal ? row * w + u : u * w + row;
        return grayscale ? 255 - grayscale[index] : ink[index] * 255;
      };
      const pt = (u: number, v: number) => {
        const n = (axis + sign * v) * normal;
        return horizontal ? { x: u * across, y: n } : { x: n, y: u * across };
      };
      const ft = floor.ptsPerFt ? floor.ptsPerFt / across : edge * 0.007;
      const pad = Math.ceil(ft * 4);
      const profiles = runs(Math.max(0, start - pad), Math.min((horizontal ? w : h) - 1, end + pad), inner, outer, sample);
      let windowNumber = 0;
      const min = Math.max(7, ft * 1.4);
      let candidates = openings(profiles, min, 14 * ft);
      const single = candidates.length === 1 ? candidates[0] : undefined;
      const spansCenter = single && !single.door && single.from < (start + end) / 2 && single.to > (start + end) / 2;
      if (!candidates.length || spansCenter) {
        const available = (sign < 0 ? axis : (horizontal ? h : w) - 1 - axis) - outer;
        const limit = level === 'first' ? 0 : Math.min(Math.ceil(ft * 2), edge * 0.02, available);
        for (let shift = 0; shift <= limit; shift++) {
          const band = runs(start, end, inner, outer, (u, v) => sample(u, v + shift));
          const pair = flankingWindows(band, min, shift);
          if (!pair.length) continue;
          candidates = pair;
          break;
        }
      }
      if (grayscale && !recessed && start < end) {
        // Fixtures against a wall can split its trace. Ignore room-side
        // strokes and limit the first pixel to the run tolerance. Keep
        // doors and windows already confirmed on the complete trace.
        const core = runs(start, end, 0, outer, (u, v) => v === 0 ? Math.min(25, sample(u, v)) : sample(u, v));
        for (const pane of openings(core, min, 14 * ft, true)) {
          if (!candidates.some(c => pane.from < c.to && pane.to > c.from)) candidates.push(pane);
        }
        candidates.sort((a, b) => a.from - b.from);
      }
      // Prefer measured frames on this wall. Keep bitmap detections
      // elsewhere for scans and sheets with a mix of drawing styles.
      const measured: Opening[] = [];
      for (const frame of mask.frames ?? []) {
        if (frame.horizontal !== horizontal || Math.abs(frame.axis - room[wall]) > frame.depth + normal ||
            frame.to - frame.from < min * across || frame.to - frame.from > 14 * ft * across) continue;
        const from = frame.from / across, to = frame.to / across;
        // An estimated first-floor boundary can stop at a partition
        // short of an adjacent window on the very same exterior wall.
        const reach = level === 'first' && !room.points ? ft * 6 : 0;
        if ((from + to) / 2 < start - reach || (from + to) / 2 > end + reach) continue;
        measured.push({ from, to, offset: sign * (frame.axis / normal - axis), door: false, hinge: 0, measured: true });
      }
      if (measured.length) {
        candidates = candidates.filter(c => !measured.some(m => m.from < c.to && m.to > c.from));
        candidates.push(...measured);
        candidates.sort((a, b) => a.from - b.from);
      }
      for (const { from, to, offset, door, hinge, measured: exact } of candidates) {
        const mid = (from + to) / 2;
        // Measured points use page coordinates. Samples in a bitmap
        // refer to pixel centers, half a pixel from each cell boundary.
        const p = exact || door ? pt(mid, offset) : pt(mid + 0.5, offset + sign * 0.5);
        const inward = pt(mid, Math.min(-1, offset - 2 * ft)), outward = pt(mid, offset + 2 * ft);
        const adjacent = exact && !room.points && level === 'first' && measured.some(m =>
          Math.abs(m.offset - offset) < 1 && (m.from + m.to) / 2 >= start && (m.from + m.to) / 2 <= end);
        if ((!adjacent && !contains(room, inward.x, inward.y)) ||
            indoor.some(a => a !== room && contains(a, outward.x, outward.y))) continue;
        if (seen.some(q => distance(p, q) < ft * across)) continue;
        const key = 'opening-' + Math.round(p.x) + '-' + Math.round(p.y);
        if (!door) {
          // Raster limits are the two wall pixels just outside the opening.
          const size = (to - from - (exact ? 0 : 1)) * across / (2.5 * unit);
          if (size < 0.2 || size > 10) continue;
          result.push({ id: key, roomId: room.id, name: room.name, source: `${wall[0].toUpperCase() + wall.slice(1)} window ${++windowNumber}`,
            marks: [{ type: 'shade', ...p, rot: horizontal ? 0 : 90, size }] });
          seen.push(p);
          continue;
        }
        if (level !== 'first') continue;
        const exterior = outdoor.filter(a => {
          const c = center(a);
          const along = Math.abs(horizontal ? c.x - p.x : c.y - p.y);
          const away = sign * (horizontal ? c.y - p.y : c.x - p.x);
          return along < 12 * ft * across && away > 0 && away < 22 * ft * normal;
        }).sort((a, b) => distance(center(a), p) - distance(center(b), p))[0];
        const out = offset + 0.8 * unit / normal;
        const side = unit * 0.8 / across;
        if (exterior && rear.test(exterior.name) && !patios.has(exterior.id)) {
          patios.set(exterior.id, { id: key, roomId: exterior.id, name: exterior.name + ' doors', source: 'Exterior',
            marks: [from - side, to + side].map(u => ({ type: 'outdoor_speaker', ...pt(u, out), size: 1, rot: 0 })) });
        } else if (recessed || (hinge && exterior && front.test(exterior.name))) {
          // A front porch corroborating the entrance beats an inferred
          // exterior swing in a foyer without any exterior text.
          const score = exterior ? (front.test(exterior.name) ? (recessed ? 3 : 2) : 0)
            : (hinge && !outdoor.some(a => front.test(a.name)) ? 1 : 0);
          if (score <= entranceScore) continue;
          entranceScore = score;
          doorbell = { id: key, name: 'Front entry', source: 'Estimated',
            marks: [{ type: 'doorbell', ...pt(hinge === 1 ? from - side : to + side, out), size: 1, rot: 0 }] };
        }
      }
    }
  }
  if (doorbell) result.push(doorbell);
  return result.concat([...patios.values()]);
}
