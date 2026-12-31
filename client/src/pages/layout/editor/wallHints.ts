import type { WindowFrame } from './windowFrames';
import type { Floor } from '@shared/layout/types';

type Page = Pick<Floor, 'widthPt' | 'heightPt'>;
type Hints = { left?: number; top?: number; right?: number; bottom?: number };
export type PlanMask = { frames?: WindowFrame[]; ink: Uint8Array; grayscale?: Uint8Array; w: number; h: number };
type Probe = ((x: number, y: number) => Hints) & { mask?: PlanMask };
const noHints: Probe = () => ({});

/** Read the displayed PDF once. Keep only a small ink mask while probing room labels. */
export function wallHints(image: HTMLImageElement | HTMLCanvasElement, floor: Page): Probe {
  const width = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const height = 'naturalHeight' in image ? image.naturalHeight : image.height;
  if (!width || !height) return noHints;
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1300 / Math.max(width, height));
    const w = canvas.width = Math.max(1, Math.round(width * scale));
    const h = canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return noHints;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(image, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const ink = new Uint8Array(w * h), grayscale = new Uint8Array(w * h);
    for (let i = 0; i < ink.length; i++) {
      const j = i * 4;
      grayscale[i] = (data[j] + data[j + 1] + data[j + 2]) / 3;
      if (grayscale[i] < 220) ink[i] = 1;
    }
    return Object.assign(probeMask(ink, w, h, floor), { mask: { ink, grayscale, w, h } });
  } catch {
    // A failed image read must not prevent suggestions based on drawn rooms.
    return noHints;
  }
}

/** A bay wall on a sheet with large margins can be shorter than a counter.
 * Look for wall thickness or a second parallel face across the same run.
 * Sample inside the ends to tolerate corner joins and narrow window breaks. */
function hasWallDepth(ink: Uint8Array, origin: number, step: number, normal: number, length: number, depth: number) {
  for (let offset = 2; offset <= depth; offset++) {
    let hits = 0;
    for (let i = 1; i <= 8; i++) {
      const index = origin + Math.floor(i * length / 9) * step + offset * normal;
      if (ink[index]) hits++;
    }
    if (hits >= 7) return true;
  }
  return false;
}

/** Sheet frames run almost the full length of the page just inside its edges. */
function sheetFrame(ink: Uint8Array, origin: number, step: number, length: number) {
  let gaps = 0;
  for (let i = 0; i < length; i++) {
    if (!ink[origin + i * step] && ++gaps > length * 0.1) return false;
  }
  return true;
}

/** Find structural lines on both sides of an opening, even if the label faces the gap.
 * Ignore short strokes (text, desks and kitchen islands). Never join runs from different rows. */
function supported(ink: Uint8Array, center: number, step: number, start: number, end: number, span: number, normal: number, depth: number) {
  let leftEnd = -Infinity;
  // Any run at least one span long hits a sample. Skip blank paper cheaply.
  for (let sample = start + span - 1; sample <= end; sample += span) {
    if (!ink[center + sample * step]) continue;
    let from = sample, to = sample;
    while (from > start && ink[center + (from - 1) * step]) from--;
    while (to < end && ink[center + (to + 1) * step]) to++;
    const length = to - from + 1;
    // Along an open-plan boundary, a wall can end just short of the label.
    if (length >= 3 * span && from <= span * 0.4 && to >= -span * 0.4) return true;
    if (length >= 1.5 * span && from <= span * 0.15 && to >= -span * 0.15 &&
        hasWallDepth(ink, center + from * step, step, normal, length, depth)) return true;
    if (length >= span) {
      // Collinear segments flanking a door or a window.
      // Bridge a doorway across the probe, but don't join a distant wall to
      // a short edge directly under it (e.g. the edge of a kitchen island).
      const gapLimit = leftEnd <= 0 && from >= 0 ? 2.5 : 1.6;
      if (to > 0 && from - leftEnd <= gapLimit * span) return true;
      if (from < 0) leftEnd = to;
    }
    sample = to;
  }
  return false;
}

/** Long strokes are alignment hints, not proof of a closed room or an exterior wall. */
export function probeMask(ink: Uint8Array, w: number, h: number, floor: Page): Probe {
  const edge = Math.max(w, h);
  const span = Math.max(6, Math.round(edge * 0.035));
  const skip = Math.max(3, Math.round(edge * 0.006));
  const sx = floor.widthPt / w, sy = floor.heightPt / h;
  return (x, y) => {
    const px = Math.floor(x / sx), py = Math.floor(y / sy);
    if (!(px >= 0 && px < w && py >= 0 && py < h)) return {};
    const hints: Hints = {};
    function seek(side: keyof Hints, dx: number, dy: number) {
      const across = dx ? py : px;
      const length = dx ? h : w, step = dx ? w : 1;
      if (across < skip || across >= length - skip) return;
      const reach = Math.round(span * 3.5);
      const start = -Math.min(across, reach);
      const end = Math.min(length - 1 - across, reach);
      const axis = dx ? w : h, at = dx ? px : py;
      const limit = dx + dy > 0 ? axis - 1 - at : at;
      const depth = Math.max(2, Math.round(span * 0.16));
      // A fine one-line exterior wall may lack a second visible face.
      // Remember the outermost centered stroke only as a fallback. Stronger
      // structural evidence beyond it always wins over a counter or table.
      let thin: number | undefined;
      const half = Math.ceil(span * 0.8);
      for (let distance = skip; distance <= Math.min(limit, edge * 0.24); distance++) {
        const col = px + dx * distance, row = py + dy * distance;
        const index = row * w + col;
        const position = dx ? (col + 0.5) * sx : (row + 0.5) * sy;
        if (!supported(ink, index, step, start, end, span, dx + dy * w, Math.min(depth, limit - distance))) {
          if (distance <= span * 2 && start <= -half && end >= half && ink[index]) {
            let n = 1;
            while (n <= half && ink[index - n * step] && ink[index + n * step]) n++;
            if (n > half) thin = position;
          }
          continue;
        }
        if (limit - distance < axis * 0.02 && sheetFrame(ink, index - across * step, step, length)) continue;
        hints[side] = position;
        return;
      }
      if (thin !== undefined) hints[side] = thin;
    }
    seek('left', -1, 0);
    seek('right', 1, 0);
    seek('top', 0, -1);
    seek('bottom', 0, 1);
    return hints;
  };
}
