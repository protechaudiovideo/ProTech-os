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
      if (data[j] + data[j + 1] + data[j + 2] < 3 * 210) ink[i] = 1;
    }
    return probeMask(ink, w, h, floor);
  } catch {
    // A failed image read must not prevent suggestions based on drawn rooms.
    return noHints;
  }
}

/** Long strokes are alignment hints, not proof of a closed room or an exterior wall. */
export function probeMask(ink: Uint8Array, w: number, h: number, floor: Page): Probe {
  const edge = Math.max(w, h);
  const span = Math.max(6, Math.round(edge * 0.022));
  const skip = Math.max(3, Math.round(edge * 0.012));
  const sx = floor.widthPt / w, sy = floor.heightPt / h;
  return (x, y) => {
    const px = Math.floor(x / sx), py = Math.floor(y / sy);
    if (!(px >= 0 && px < w && py >= 0 && py < h)) return {};
    const hints: Hints = {};
    function seek(side: keyof Hints, dx: number, dy: number) {
      for (let distance = skip; distance <= edge / 4; distance++) {
        const col = px + dx * distance, row = py + dy * distance;
        if (col < 0 || col >= w || row < 0 || row >= h) return;
        // Check the perpendicular run on both sides, without wrapping across rows.
        if (dx ? row < span || row + span >= h : col < span || col + span >= w) return;
        const i = row * w + col, step = dx ? w : 1;
        if (!ink[i]) continue;
        let n = 1;
        while (n <= span && ink[i - n * step] && ink[i + n * step]) n++;
        if (n <= span) continue;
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
