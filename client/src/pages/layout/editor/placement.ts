// Residential draft only. Nothing here changes the drawing until the user accepts it.
import { baseIconPt } from '@shared/layout/devices';
import { deviceExtent, legendLayout } from '@shared/layout/geometry';
import type { Device, Floor, PlanDoc, Pt } from '@shared/layout/types';
import type { PlanLabel } from './planLabels';
import type { wallHints } from './wallHints';
import { footprint, detectLevel } from './floorInfo';
import { exteriorCameras, type CameraAim } from './exteriorCameras';
import { openingSuggestions } from './openings';
import { accessPoints, apTarget, basementRack, type FloorContext, center, contains, distance, estimateAreas, excludedRoom, nearestWall, outlined, walls, type Area, type Wall } from './roomLayout';

export type Pattern = 'pair' | 'grid' | 'wifi' | 'exterior' | 'media' | 'rack' | 'doorbell' | 'shade' | 'patio';
export type Zone = { name: string; points: Pt[]; pattern: Pattern };
type Mark = Pick<Device, 'x' | 'y' | 'type' | 'rot' | 'size' | 'stretchX' | 'stretchY'>;
export type Suggestion = { id: string; roomId?: string; name: string; source: string; marks: Mark[]; wall?: Wall };
type WallChoices = Partial<Record<string, Wall>>;

function roomPattern(a: Area): Pattern | undefined {
  const n = a.name.trim().toLowerCase().replace(/[-_]+/g, ' ').replace(/ #?\d+$/, '');
  if (/^(family( room)?|media room)$/.test(n)) return 'media';
  if (/^(kitchen dining|great room|open living|open plan)$/.test(n)) return 'grid';
  // An office label alone is a coverage candidate. Only assume audio when explicitly outlined.
  if (/^(home )?office$/.test(n)) return a.points ? 'pair' : undefined;
  if (/^(kitchen|dining( room)?|breakfast (room|area|nook)|living( room)?|den|lounge|sunroom|sitting room|(home )?gym|exercise room|fitness room|study|library|loft|game room|rec room|covered porch|screened porch|covered patio|(primary|master|owner'?s) (bedroom|suite))$/.test(n)) return 'pair';
}

const mark = (type: string, x: number, y: number, rot = 0): Mark => ({ type, x, y, rot, size: 1 });

// Measure depth from the selected TV wall. Rotate the entire set together.
function mediaSet(a: Area, wall: Wall, unit: number, tv?: Mark) {
  const horizontal = wall === 'top' || wall === 'bottom';
  const width = horizontal ? a.right - a.left : a.bottom - a.top;
  const depth = horizontal ? a.bottom - a.top : a.right - a.left;
  const rotation = walls.indexOf(wall) * 90;
  function at(type: string, across: number, inset: number) {
    const x = horizontal ? a.left + across : wall === 'left' ? a.left + inset : a.right - inset;
    const y = horizontal ? wall === 'top' ? a.top + inset : a.bottom - inset : a.top + across;
    return mark(type, x, y, type === 'ceiling_speaker' ? 0 : rotation);
  }
  const front = tv ?? at('tv', width / 2, unit * 0.8);
  const frontInset = Math.abs(a[wall] - (horizontal ? front.y : front.x));
  const bar = at('soundbar', horizontal ? front.x - a.left : front.y - a.top, frontInset + unit * 1.25);
  // In an open family room the back boundary may be a distant hallway.
  // Keep the seating zone tied to the viewing wall unless explicitly traced.
  const rearDepth = a.points || depth < width * 1.5 ? depth * 0.74 : width * 0.68;
  const rears = [0.19, 0.81].map(f => at('ceiling_speaker', width * f, rearDepth));
  return { front, bar, rears };
}

// The shade symbol is a thin strip, so its enclosing circle would block
// adjacent shades, speakers and equipment that fits just inside the wall.
function shadeCollision(shade: Mark, other: Mark, unit: number, otherRadius: number) {
  const angle = shade.rot * Math.PI / 180;
  const dx = other.x - shade.x, dy = other.y - shade.y;
  const along = Math.abs(dx * Math.cos(angle) + dy * Math.sin(angle));
  const across = Math.abs(dy * Math.cos(angle) - dx * Math.sin(angle));
  const parallel = other.type === 'shade' && (other.rot - shade.rot) % 180 === 0;
  const width = shade.size * (shade.stretchX ?? 1), height = shade.size * (shade.stretchY ?? 1);
  const otherWidth = other.size * (other.stretchX ?? 1), otherHeight = other.size * (other.stretchY ?? 1);
  // Previous drafts inset the shade on the room side of the glass. A
  // parallel strip covering the same opening is already accounted for.
  if (other.type === 'shade' && Math.abs(Math.sin((other.rot - shade.rot) * Math.PI / 180)) < 0.1 &&
      along < 1.25 * unit * Math.max(width, otherWidth) &&
      across < unit * (0.38 + 0.11 * otherHeight)) return true;
  const span = 1.25 * unit * (width + (parallel ? otherWidth : 0));
  return along < span + (parallel ? 0 : otherRadius) &&
    across < unit * (0.11 * height + 0.06) + (parallel ? unit * 0.11 * otherHeight : otherRadius);
}

export function suggest(...args: Parameters<typeof planDraft>): Suggestion[] {
  return planDraft(...args).groups;
}

export function planDraft(doc: PlanDoc, floor: Floor, labels: PlanLabel[], probe: ReturnType<typeof wallHints>, zones: Zone[], choices: WallChoices = {},
  context: FloorContext = { level: detectLevel(floor.name), homeSqft: doc.homeSqft },
  aim: CameraAim = 'outward') {
  const { level } = context;
  const unit = baseIconPt(floor.widthPt, doc.iconScale);
  const existing = doc.devices.filter(d => d.floorId === floor.id);
  const traced = doc.rooms.filter(r => r.floorId === floor.id && r.points.length >= 3).map(r => outlined({ ...r, id: 'room-' + r.id }));
  const rooms = traced.filter(a => !footprint(a.name));
  const marked = zones.map((z, i) => outlined({ ...z, id: 'zone-' + i }));
  const estimates = estimateAreas(floor, labels, probe);
  const blocked = [...rooms, ...estimates].filter(a => excludedRoom(a.name));
  const areas = [...rooms, ...estimates.filter(a => {
    const { x, y } = center(a);
    return !rooms.some(r => contains(r, x, y));
  })].filter(a => {
    const { x, y } = center(a);
    return !marked.some((z, i) => ['pair', 'grid', 'media'].includes(zones[i]!.pattern) && contains(z, x, y));
  });
  const result: Suggestion[] = [];
  const busy: Mark[] = [...existing];
  const legend = floor.legend.visible ? legendLayout({ ...doc, devices: [
    ...existing, ...['ap', 'ceiling_speaker', 'camera', 'tv', 'soundbar', 'doorbell', 'rack', 'shade', 'outdoor_speaker'].map(type => ({ id: type, floorId: floor.id, type, x: 0, y: 0, size: 1, rot: 0 })),
  ] }, '', floor).box : null;
  const radius = (m: Mark) => deviceExtent(doc, floor.widthPt, m);
  // Compare the circular footprint against the original PDF stamp, including
  // multi-line room names and the full width of abbreviated office names.
  function coversLabel(m: Mark) {
    const r = radius(m) + unit * 0.04;
    return labels.some(l => {
      const dx = Math.max(0, Math.abs(l.x - m.x) - (l.width ?? 0) / 2);
      const dy = Math.max(0, Math.abs(l.y - m.y) - (l.height ?? 0) / 2);
      return dx * dx + dy * dy < r * r;
    });
  }
  function clear(m: Mark, group: Mark[], area?: Area) {
    const r = radius(m);
    if (m.x < r || m.y < r || m.x + r > floor.widthPt || m.y + r > floor.heightPt) return false;
    if (legend && m.x + r > legend.x && m.y + r > legend.y && m.x - r < legend.x + legend.w && m.y - r < legend.y + legend.h) return false;
    const overlaps = (other: Mark) => {
      if (m.type === 'shade') return shadeCollision(m, other, unit, radius(other));
      if (other.type === 'shade') return shadeCollision(other, m, unit, r);
      // The screen and bar stack along their short axis, closer than their hit circles.
      if (m.type === 'soundbar' && other.type === 'tv' && other.rot % 180 === m.rot % 180) {
        const dx = Math.abs(m.x - other.x), dy = Math.abs(m.y - other.y);
        const upright = m.rot % 180 === 0;
        return (upright ? dx : dy) < unit * (0.9 + 0.68 * other.size) &&
          (upright ? dy : dx) < unit * (0.32 + 0.41 * other.size);
      }
      return distance(m, other) < r + radius(other) + unit * 0.2;
    };
    if (busy.some(overlaps) || group.some(overlaps)) return false;
    if (!area) return true;
    for (const [x, y] of [[m.x, m.y], [m.x - r, m.y], [m.x + r, m.y], [m.x, m.y - r], [m.x, m.y + r]]) {
      if (!contains(area, x, y) || blocked.some(b => contains(b, x, y))) return false;
    }
    return true;
  }

  function addCameras(id: string, points?: Pt[]) {
    const corners = exteriorCameras(floor, traced, labels, probe, unit, points, aim);
    for (const corner of corners) {
      const marks: Mark[] = [];
      for (const m of corner.marks) {
        if (busy.some(d => d.type === 'camera' && distance(d, m) < unit * 1.5)) continue;
        if (clear(m, marks)) marks.push(m);
      }
      if (!marks.length) continue;
      busy.push(...marks);
      result.push({ id: id + '/' + corner.name, name: corner.name, source: points ? 'Marked footprint' : 'Check eaves', marks });
    }
  }

  function add(a: Area, pattern: Pattern, source: string) {
    const { id, name } = a;
    const width = a.right - a.left, height = a.bottom - a.top;
    const { x, y } = center(a);
    const inRoom = (type: string) => busy.find(m => m.type === type && contains(a, m.x, m.y));
    const group: Mark[] = [];
    let wall: Wall | undefined;
    if (pattern === 'shade' || pattern === 'patio') {
      const [p, , q] = a.points!;
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (length < unit * 0.35) return;
      if (pattern === 'shade') {
        const rot = Math.atan2(q[1] - p[1], q[0] - p[0]) * 180 / Math.PI;
        const m = { ...mark('shade', x, y, rot), size: Math.min(10, length / (unit * 2.5)) };
        if (clear(m, [])) group.push(m);
      } else {
        const pair = [p, q].map(([x, y]) => mark('outdoor_speaker', x, y));
        if (clear(pair[0], []) && clear(pair[1], [pair[0]])) group.push(...pair);
      }
    } else if (pattern === 'rack' || pattern === 'doorbell') {
      const m = mark(pattern, x, y);
      if (clear(m, [])) group.push(m);
    } else if (pattern === 'exterior') {
      if (level === 'second') return addCameras(id, a.points);
      if (Math.min(width, height) < 4 * unit) return;
      for (const [sx, sy, rot] of [[-1, -1, 180], [1, -1, 270], [1, 1, 0], [-1, 1, 90]]) {
        const m = mark('camera', x + sx * (width / 2 + 0.63 * unit), y + sy * (height / 2 + 0.63 * unit), rot);
        if (!rooms.some(r => contains(r, m.x, m.y)) && clear(m, group)) group.push(m);
      }
    } else if (pattern === 'media') {
      const tv = inRoom('tv');
      const front = tv ? nearestWall(a, tv) : choices[id] ?? a.front ?? 'top';
      const set = mediaSet(a, front, unit, tv);
      // Never move a placed TV. Only complete missing parts of the setup.
      if (!tv && clear(set.front, [], a)) group.push(set.front);
      if ((tv || group.length) && !inRoom('soundbar') && clear(set.bar, group, a)) group.push(set.bar);
      if (!inRoom('ceiling_speaker') && set.rears.every(m => clear(m, group, a)) && distance(set.rears[0]!, set.rears[1]!) > 1.3 * unit) group.push(...set.rears);
      if (!tv) wall = front;
    } else if (pattern === 'wifi') {
      const m = mark('ap', x, y);
      if (!inRoom('ap') && clear(m, [], a)) group.push(m);
    } else {
      if (inRoom('ceiling_speaker')) return;
      const horizontal = /^breakfast/i.test(name) || width >= height;
      const grid = pattern === 'grid';
      const stamp = !a.points && !grid && labels.find(l => l.name === name && contains(a, l.x, l.y));
      const speakerRadius = radius(mark('ceiling_speaker', x, y));
      const kitchen = !a.points && /^kitchen$/i.test(name);
      const windows = kitchen ? busy.filter(m => m.type === 'shade') : [];
      const counter = floor.ptsPerFt ? 2 * floor.ptsPerFt : Math.min(width, height) * 0.13;
      const fits = (m: Mark, trial: Mark[]) => clear(m, trial, a) &&
        !windows.some(w => shadeCollision(w, m, unit, speakerRadius + counter));
      if (stamp && stamp.width && stamp.height) {
        let pair: Mark[] = [];
        // At an open doorway the inferred room stops halfway to the next
        // label. Straddle a near-center dining stamp before sliding the pair.
        if (horizontal && /^dining\b/i.test(name) && Math.abs(stamp.x - x) <= width * 0.1 && Math.abs(stamp.y - y) <= height * 0.1) {
          const half = Math.max(width * 0.33, stamp.width / 2 + speakerRadius + unit * 0.12);
          pair = [stamp.x - half, stamp.x + half].map(cx => mark('ceiling_speaker', cx, y));
        }
        // An off-center kitchen stamp often sits between the sink and
        // island. Keep the axis centered and trim the obstructed ends
        // independently instead of pushing the whole pair onto a counter.
        if (kitchen && !horizontal && Math.abs(stamp.x - x) <= width * 0.1) {
          const gap = speakerRadius + unit * 0.2;
          let start = y - height * 0.33, end = y + height * 0.33;
          if (stamp.y < y) start = Math.max(start, stamp.y + stamp.height / 2 + gap);
          else end = Math.min(end, stamp.y - stamp.height / 2 - gap);
          for (const b of blocked) {
            if (stamp.x < b.left - gap || stamp.x > b.right + gap) continue;
            if (b.bottom < y) start = Math.max(start, b.bottom + gap);
            if (b.top > y) end = Math.min(end, b.top - gap);
          }
          if (end - start >= height * 0.4) pair = [start, end].map(cy => mark('ceiling_speaker', stamp.x, cy));
        }
        if (pair.every((m, i) => !coversLabel(m) && fits(m, pair.slice(0, i)))) group.push(...pair);
      }
      // A corner pantry can obstruct one end. Slide the pair as a unit
      // across the room before reducing its separation. Leave traced layouts
      // centered, and prefer unobscured stamps when the room has space.
      const offsets = a.points || grid ? [[0, 0]] : [
        [0, 0], [-0.12, 0], [0.12, 0], [0, -0.09], [0, 0.09],
        [-0.12, -0.09], [0.12, -0.09], [-0.12, 0.09], [0.12, 0.09], [-0.2, 0], [0.2, 0],
      ];
      let fallback: Mark[] = [];
      search: for (const fraction of [0.33, 0.30, 0.27, 0.25]) {
        if (group.length) break;
        const dx = width * fraction, dy = height * fraction;
        const positions = grid ? [[-dx, -dy], [dx, -dy], [-dx, dy], [dx, dy]]
          : horizontal ? [[-dx, 0], [dx, 0]] : [[0, -dy], [0, dy]];
        for (const [across, along] of offsets) {
          const cx = x + width * (horizontal ? along : across);
          const cy = y + height * (horizontal ? across : along);
          const trial: Mark[] = [];
          for (const [i, j] of positions) {
            const m = mark('ceiling_speaker', cx + i, cy + j);
            if (!fits(m, trial)) break;
            trial.push(m);
          }
          if (trial.length !== positions.length) continue;
          if (!fallback.length) fallback = trial;
          if (!trial.some(coversLabel)) {
            group.push(...trial);
            break search;
          }
        }
      }
      if (!group.length) group.push(...fallback);
    }
    if (group.length) {
      busy.push(...group);
      result.push({ id, roomId: a.id, name, source, marks: group, wall });
    }
  }

  marked.forEach((a, i) => add(a, zones[i]!.pattern, 'Marked area'));
  if (level === 'second' && !zones.some(z => z.pattern === 'exterior')) addCameras('camera');
  const openings = level === 'first' || level === 'second'
    ? openingSuggestions(probe.mask, floor, areas, level, unit) : [];
  for (const g of openings) {
    if (!g.marks.length) continue;
    const type = g.marks[0].type;
    if (type === 'doorbell' && busy.some(d => d.type === 'doorbell')) continue;
    if (type === 'outdoor_speaker' && zones.some(z => z.pattern === 'patio')) continue;
    if (!g.marks.every((m, i) => clear(m, g.marks.slice(0, i)))) continue;
    busy.push(...g.marks);
    result.push(g);
  }
  if (level === 'basement' && !doc.devices.some(d => d.type === 'rack') && !busy.some(d => d.type === 'rack')) {
    const site = basementRack(areas, (p, a) => {
      const rack = mark('rack', p.x, p.y);
      return clear(rack, [], a) && !coversLabel(rack);
    });
    if (site) {
      const rack = mark('rack', site.x, site.y);
      busy.push(rack);
      result.push({ id: 'rack', roomId: site.area.id, name: site.area.name, source: 'Basement', marks: [rack] });
    }
  }
  for (const area of areas) {
    if (level === 'first' && /patio|porch/i.test(area.name)) continue;
    const pattern = roomPattern(area);
    if (pattern) add(area, pattern, area.points ? 'Room outline' : 'PDF estimate');
  }
  const fixed = busy.filter(m => m.type === 'ap');
  const wifi = accessPoints(areas, fixed, floor, (p, a) => {
    const ap = mark('ap', p.x, p.y);
    return clear(ap, [], a) && !coversLabel(ap);
  }, context, 2 * radius(mark('ap', 0, 0)) + unit * 0.2);
  for (const { area, x, y } of wifi) {
    result.push({ id: 'wifi-' + area.id + '-' + x + '-' + y, roomId: area.id, name: area.name, source: 'Wi-Fi estimate', marks: [mark('ap', x, y)] });
  }
  return { groups: result, target: apTarget(areas, floor, context) };
}
