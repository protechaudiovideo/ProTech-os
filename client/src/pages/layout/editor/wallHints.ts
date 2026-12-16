import type { Floor } from '@shared/layout/types';

type Page = Pick<Floor, 'widthPt' | 'heightPt'>;
type Hints = { left?: number; top?: number; right?: number; bottom?: number };
type Probe = (x: number, y: number) => Hints;
const noHints: Probe = () => ({});

/** Read the displayed PDF once. Keep only a small ink mask while probing room labels. */
export function wallHints(image: HTMLImageElement, floor: Page): Probe {
  if (!image.naturalWidth || !image.naturalHeight) return noHints;
  try {
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 1300 / Math.max(image.naturalWidth, image.naturalHeight));
    const w = canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    const h = canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return noHints;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(image, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const ink = new Uint8Array(w * h);
    for (let i = 0; i < ink.length; i++) {
      const j = i * 4;
      if (data[j] + data[j + 1] + data[j + 2] < 3 * 220) ink[i] = 1;
    }
    return probeMask(ink, w, h, floor);
  } catch {
    // A failed image read must not prevent suggestions based on drawn rooms.
    return noHints;
  }
}

/** Find structural lines on both sides of an opening, even if the label faces the gap.
 * Ignore short strokes (text, desks and kitchen islands). Never combine two rows. */
function supported(ink: Uint8Array, center: number, step: number, start: number, end: number, span: number) {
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
  const skip = Math.max(3, Math.round(edge * 0.012));
  const sx = floor.widthPt / w, sy = floor.heightPt / h;
  return (x, y) => {
    const px = Math.floor(x / sx), py = Math.floor(y / sy);
    if (!(px >= 0 && px < w && py >= 0 && py < h)) return {};
    const hints: Hints = {};
    function seek(side: keyof Hints, dx: number, dy: number) {
      const across = dx ? py : px;
      if (across < skip || across >= (dx ? h : w) - skip) return;
      const reach = Math.round(span * 3.5);
      const start = -Math.min(across, reach);
      const end = Math.min((dx ? h : w) - 1 - across, reach);
      for (let distance = skip; distance <= edge * 0.24; distance++) {
        const col = px + dx * distance, row = py + dy * distance;
        if (col < 0 || col >= w || row < 0 || row >= h) return;
        if (!supported(ink, row * w + col, dx ? w : 1, start, end, span)) continue;
        hints[side] = dx ? (col + 0.5) * sx : (row + 0.5) * sy;
        return;
      }
    }
    seek('left', -1, 0);
    seek('right', 1, 0);
    seek('top', 0, -1);
    seek('bottom', 0, 1);
    return hints;
  };
}
