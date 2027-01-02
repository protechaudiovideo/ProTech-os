// Layout geometry, ported from the standalone app: icon primitives (the same shapes on screen and in the PDF),
// rooms (point in polygon, smallest room wins), the legend and title block, plus the scale helpers that finish
// LAY-06 (feet parsing, cable lengths).
import type { Device, Floor, PlanDoc, Pt, Room } from './types';
import { DEVICE_MAP, DEVICES, baseIconPt, shapeSize, ICON_STROKE, TEMPLATE_UNIT, type DeviceDef } from './devices';
import { markLetters } from './markLetters';

// ---------------------------------------------------------------- primitives
// Icons and the legend are described as primitives so the screen (SVG) and the exported PDF draw exactly the
// same thing. Coordinates: y grows downward.

export type Prim =
  | { k: 'path'; d: string; x: number; y: number; scale: number; fill: string; stroke?: string; sw?: number }
  | { k: 'circle'; cx: number; cy: number; r: number; stroke?: string; fill?: string; sw?: number }
  | { k: 'rect'; x: number; y: number; w: number; h: number; stroke?: string; fill?: string; sw?: number }
  | { k: 'poly'; pts: Pt[]; stroke?: string; fill?: string; sw?: number; open?: boolean }
  | { k: 'text'; x: number; y: number; text: string; size: number; color: string; anchor: 'start' | 'middle'; bold?: boolean; mono?: boolean;
      legendRow?: { type: string; x: number; y: number; w: number; h: number } };

/** Marks measured from the ProTech Illustrator template. One definition for SVG and PDF. */
export function iconPrims(def: DeviceDef): Prim[] {
  const { color: stroke, fill = '#ffffff', code } = def;
  const sw = ICON_STROKE;
  const [width, height] = shapeSize(def.shape, code);
  const w = width - sw, h = height - sw;
  const out: Prim[] = [];
  let em = 14.8708 / TEMPLATE_UNIT;
  let labelY = 0;
  switch (def.shape) {
    case 'outlet':
      return [
        { k: 'circle', cx: 0, cy: 0, r: w / 2, stroke, fill, sw },
        { k: 'rect', x: -0.19, y: -0.23, w: 0.1, h: 0.28, fill: stroke },
        { k: 'rect', x: 0.09, y: -0.23, w: 0.1, h: 0.28, fill: stroke },
        { k: 'circle', cx: 0, cy: 0.21, r: 0.08, fill: stroke },
      ];
    case 'media_box':
      return [
        { k: 'rect', x: -w / 2, y: -h / 2, w, h, stroke, fill, sw },
        { k: 'rect', x: -0.3, y: -0.44, w: 0.6, h: 0.44, stroke, fill, sw },
        { k: 'rect', x: -0.3, y: 0.16, w: 0.25, h: 0.28, fill: stroke },
        { k: 'circle', cx: 0.18, cy: 0.3, r: 0.12, stroke, fill, sw },
      ];
    case 'circle':
      out.push({ k: 'circle', cx: 0, cy: 0, r: w / 2, stroke, fill, sw });
      break;
    case 'box':
    case 'portrait':
    case 'wide':
    case 'soundbar':
      out.push({ k: 'rect', x: -w / 2, y: -h / 2, w, h, stroke, fill, sw });
      if (def.shape === 'portrait' && code.length > 1) em = 0.47;
      break;
    case 'bar':
      return [{ k: 'rect', x: -width / 2, y: -height / 2, w: width, h: height, fill: stroke }];
    case 'hex':
      out.push({ k: 'poly', pts: [[-w / 4, -h / 2], [w / 4, -h / 2], [w / 2, 0], [w / 4, h / 2], [-w / 4, h / 2], [-w / 2, 0]], stroke, fill, sw });
      break;
    case 'diamond':
      out.push({ k: 'poly', pts: [[0, -h / 2], [w / 2, 0], [0, h / 2], [-w / 2, 0]], stroke, fill, sw });
      break;
    case 'half':
      // Continuous curve in place of the faceted speaker grille.
      out.push({ k: 'path', d: `M0 ${h} C0 ${-h / 3} ${w} ${-h / 3} ${w} ${h} Z`, x: -w / 2, y: -h / 2, scale: 1, fill, stroke, sw });
      labelY = 0.09;
      em = 0.48;
      break;
    case 'camera': {
      // The template embeds a 256px bitmap. Rebuild its mounting plate, dome,
      // status lights and lens in vectors, omitting the transparent margins.
      const scale = width / 256;
      const part = (d: string, color: string): Prim => ({ k: 'path', d, x: -width / 2, y: -height / 2, scale, fill: color });
      return [
        part('M5 0 L251 0 C254 0 256 2 256 5 L256 50 L0 50 L0 5 C0 2 2 0 5 0 Z M22 64 L234 64 L234 96 C234 155 187 202 128 202 C69 202 22 155 22 96 Z', stroke),
        part('M177 25 L186 25 C195 25 195 39 186 39 L177 39 C168 39 168 25 177 25 Z M207 25 L216 25 C225 25 225 39 216 39 L207 39 C198 39 198 25 207 25 Z', fill),
        ...[46, 32, 15].map((r, i): Prim => ({ k: 'circle', cx: 0, cy: 24.5 * scale, r: r * scale, fill: i === 1 ? stroke : fill })),
      ];
    }
  }
  // The same cap height and spacing for single letters and abbreviations.
  for (const [i, letter] of [...code].entries()) {
    out.push({ k: 'path', d: markLetters[letter]!, fill: stroke, scale: em / 1000,
      x: (i - code.length / 2) * 0.6 * em, y: labelY + 0.328 * em });
  }
  return out;
}

export function deviceUnit(doc: Pick<PlanDoc, 'iconScale'>, pageWidthPt: number, d: Pick<Device, 'size'>) {
  return baseIconPt(pageWidthPt, doc.iconScale) * d.size;
}

type SymbolSize = Pick<Device, 'type' | 'size' | 'stretchX' | 'stretchY'>;

/** Printed dimensions before rotation, including strokes. These are never physical equipment sizes. */
export function deviceDimensions(d: SymbolSize, unit: number): Pt {
  const def = DEVICE_MAP[d.type];
  if (!def) return [10, 10];
  const [w, h] = shapeSize(def.shape, def.code);
  return [w * unit * (d.stretchX ?? 1), h * unit * (d.stretchY ?? 1)];
}

/** Half-size of the rotated frame along the sheet axes, in PDF points. */
export function deviceBounds(doc: Pick<PlanDoc, 'iconScale'>, pageWidthPt: number, d: SymbolSize & Pick<Device, 'rot'>) {
  const [w, h] = deviceDimensions(d, deviceUnit(doc, pageWidthPt, d));
  const angle = d.rot * Math.PI / 180;
  const cos = Math.abs(Math.cos(angle)), sin = Math.abs(Math.sin(angle));
  return { halfWidth: (w * cos + h * sin) / 2, halfHeight: (h * cos + w * sin) / 2 };
}

/** Circular placement clearance, in page points. */
export function deviceExtent(doc: Pick<PlanDoc, 'iconScale'>, pageWidthPt: number, d: SymbolSize): number {
  return Math.max(...deviceDimensions(d, deviceUnit(doc, pageWidthPt, d))) / 2;
}

// ---------------------------------------------------------------- rooms

export function pointInPolygon(p: Pt, poly: Pt[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polygonArea(poly: Pt[]) {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j]![0] + poly[i]![0]) * (poly[j]![1] - poly[i]![1]);
  return Math.abs(a / 2);
}

export function centroid(poly: Pt[]): Pt {
  let x = 0;
  let y = 0;
  for (const p of poly) {
    x += p[0];
    y += p[1];
  }
  return [x / poly.length, y / poly.length];
}

/** Smallest room containing the device (rooms can be nested, e.g. a closet inside a suite). LAY-32. */
export function roomOf(d: Pick<Device, 'x' | 'y' | 'floorId'>, rooms: Room[]): Room | null {
  let best: Room | null = null;
  let bestA = Infinity;
  for (const r of rooms) {
    if (r.floorId !== d.floorId || r.points.length < 3) continue;
    if (pointInPolygon([d.x, d.y], r.points)) {
      const a = polygonArea(r.points);
      if (a < bestA) {
        best = r;
        bestA = a;
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------- scale (LAY-06)

/** Reads a typed length in feet: 12, 12.5, 12', 12'6", 12 ft 6 in, 12-6. Null when it is not a length. */
export function parseFeet(s: string): number | null {
  const t = s.trim().replace(/[’′]/g, "'").replace(/[”″]/g, '"');
  const m = t.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet)?\s*(?:-?\s*(\d+(?:\.\d+)?)\s*(?:"|in|inches)?)?$/i);
  if (!m) return null;
  const ft = Number(m[1]) + (m[2] ? Number(m[2]) / 12 : 0);
  return Number.isFinite(ft) && ft > 0 ? ft : null;
}

/** Feet as people write them on plans: 42' or 12'6". */
export function formatFeet(ft: number): string {
  let whole = Math.floor(ft);
  let inches = Math.round((ft - whole) * 12);
  if (inches === 12) {
    whole += 1;
    inches = 0;
  }
  return inches ? `${whole}'${inches}"` : `${whole}'`;
}

export function polylineLength(points: Pt[]): number {
  let len = 0;
  for (let i = 1; i < points.length; i++) len += Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]);
  return len;
}

/** A cable run's length in feet, once its floor has a scale; null before. */
export function cableFeet(points: Pt[], floor: Pick<Floor, 'ptsPerFt'> | undefined): number | null {
  if (!floor?.ptsPerFt || floor.ptsPerFt <= 0 || points.length < 2) return null;
  return polylineLength(points) / floor.ptsPerFt;
}

/** The text shown with a cable: its label and, when the scale is set, its length. */
export function cableCaption(c: { label?: string; points: Pt[] }, floor: Pick<Floor, 'ptsPerFt'> | undefined): string {
  const ft = cableFeet(c.points, floor);
  return [c.label?.trim(), ft !== null ? formatFeet(ft) : null].filter(Boolean).join(' · ');
}

/** Where along a polyline its halfway point is, and the direction there (for a caption). */
export function polylineMidpoint(points: Pt[]): Pt {
  const total = polylineLength(points);
  let walked = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const seg = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (walked + seg >= total / 2 && seg > 0) {
      const t = (total / 2 - walked) / seg;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    walked += seg;
  }
  return points[0] ?? [0, 0];
}

// ---------------------------------------------------------------- legend (LAY-34)

export interface LegendRow { def: DeviceDef; count: number }

// The Illustrator key comes first. Extra symbols keep their palette order.
const templateOrder = ['ap', 'tv', 'ceiling_speaker', 'wall_speaker', 'wall_sub', 'touchscreen', 'doorbell', 'camera', 'data_jack'];
const legendOrder = [...templateOrder.map(type => DEVICE_MAP[type]!), ...DEVICES.filter(d => !templateOrder.includes(d.type))];

export function legendRows(doc: Pick<PlanDoc, 'devices'>, floorId: string): LegendRow[] {
  const counts = new Map<string, number>();
  for (const d of doc.devices) if (d.floorId === floorId) counts.set(d.type, (counts.get(d.type) || 0) + 1);
  return legendOrder.filter(d => counts.has(d.type)).map(def => ({ def, count: counts.get(def.type)! }));
}

export interface LegendLayout {
  box: { x: number; y: number; w: number; h: number };
  logo: { x: number; y: number; w: number; h: number };
  prims: Prim[];
  icons: { def: DeviceDef; cx: number; cy: number; unit: number }[];
}

/** Floorplan Icon Template uses 260 × 35 pt rows. Use its blank top row for the branded title block. */
export function legendLayout(
  doc: Pick<PlanDoc, 'devices' | 'address' | 'designer'>,
  planName: string,
  floor: { id: string; widthPt: number; legend: { x: number; y: number; scale: number } },
): LegendLayout {
  const { x, y, scale } = floor.legend;
  const pt = baseIconPt(floor.widthPt, 1) * scale / TEMPLATE_UNIT;
  const rows = legendRows(doc, floor.id);
  const w = 260 * pt, rowH = 35 * pt, h = (rows.length + 1) * rowH;
  const ink = '#231f20';
  const prims: Prim[] = [{ k: 'rect', x, y, w, h, stroke: ink, fill: '#ffffff', sw: pt }];
  const logoH = 70 * pt * 306 / 863;
  const logo = { x: x + 7 * pt, y: y + (rowH - logoH) / 2, w: 70 * pt, h: logoH };
  // Courier advances 0.6 em. Fit long project details without pushing the device rows down.
  const title = (doc.address.trim() || planName.trim() || 'Design plan').toUpperCase().replace(/\s+/g, ' ');
  const designer = doc.designer.trim().toUpperCase().replace(/\s+/g, ' ');
  function heading(text: string, cy: number, maxSize: number) {
    const label = text.length > 43 ? text.slice(0, 40) + '...' : text;
    prims.push({ k: 'text', x: x + 169 * pt, y: y + cy * pt, text: label, mono: true,
      size: Math.min(maxSize, 166 / (0.6 * label.length)) * pt, color: ink, anchor: 'middle' });
  }
  heading(title, designer ? 11.5 : 17.5, 13);
  if (designer) heading('CREATED BY: ' + designer, 25, 9.5);

  const icons: LegendLayout['icons'] = [];
  rows.forEach(({ def, count }, i) => {
    const ry = y + (i + 1) * rowH;
    const cy = ry + rowH / 2;
    prims.push({ k: 'poly', pts: [[x, ry], [x + w, ry]], stroke: ink, sw: 0.75 * pt, open: true });
    const [iw, ih] = shapeSize(def.shape, def.code);
    const unit = Math.min(TEMPLATE_UNIT, 46 / iw, 30 / ih) * pt;
    icons.push({ def, cx: x + 27 * pt, cy, unit });
    const text = '(' + count + ') ' + (def.type === 'tv' ? 'TV - DATA/AV JACK' : def.name.toUpperCase());
    prims.push({ k: 'text', x: x + 60.84 * pt, y: cy, text, mono: true,
      legendRow: { type: def.type, x: x + pt, y: ry + pt, w: w - 2 * pt, h: rowH - 2 * pt },
      size: Math.min(12.6, 192 / (0.6 * text.length)) * pt, color: ink, anchor: 'start' });
  });
  return { box: { x, y, w, h }, logo, prims, icons };
}

export function defaultLegendPos(widthPt: number) {
  const u = baseIconPt(widthPt, 1);
  return { x: widthPt - 11.3 * u, y: 0.8 * u, scale: 1, visible: true };
}

export function automaticLegend(floor: Floor) {
  const start = defaultLegendPos(floor.widthPt);
  return floor.legend.visible && Math.abs(start.x - floor.legend.x) < 0.001 && Math.abs(start.y - floor.legend.y) < 0.001;
}

/** An overflow strip leaves the source drawing at its original scale. */
export function legendSheetWidth(width: number, box?: { x: number; w: number }) {
  return box && box.x >= width ? width + box.w + 2 * (box.x - width) : width;
}
