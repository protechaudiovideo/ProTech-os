import { baseIconPt } from '@shared/layout/devices';
import { cableCaption, deviceBounds, deviceUnit, legendLayout, polylineMidpoint } from '@shared/layout/geometry';
import type { Floor, PlanDoc } from '@shared/layout/types';
import { openPdf } from './pdf';

// Keep only a small ink map per sheet. Use the displayed PDF orientation and
// a fixed resolution so zoom, phone size and export all use the same map.
const maps = new Map<string, Promise<ImageData>>();
export function pageInk(planId: string, floor: Floor) {
  const key = floor.fileId + ':' + floor.pageIndex;
  const cached = maps.get(key);
  if (cached) return cached;
  const task = (async () => {
    const page = await (await openPdf(planId, floor.fileId)).getPage(floor.pageIndex + 1);
    const viewport = page.getViewport({ scale: 1500 / Math.max(floor.widthPt, floor.heightPt) });
    const canvas = document.createElement('canvas');
    const w = canvas.width = 5 * Math.ceil(viewport.width / 5);
    const h = canvas.height = 5 * Math.ceil(viewport.height / 5);
    const ctx = canvas.getContext('2d')!;
    try {
      await page.render({ canvas, canvasContext: ctx, viewport, transform: [w / viewport.width, 0, 0, h / viewport.height, 0, 0] }).promise;
      const pixels = ctx.getImageData(0, 0, w, h).data;
      const mask = new ImageData(w / 5, h / 5);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) < 241)
          mask.data[4 * (Math.floor(y / 5) * mask.width + Math.floor(x / 5)) + 3] = 255;
      }
      return mask;
    } finally { canvas.width = canvas.height = 0; }
  })();
  if (maps.size >= 12) maps.delete(maps.keys().next().value!);
  maps.set(key, task);
  task.catch(() => maps.delete(key));
  return task;
}

export function positionLegend(doc: PlanDoc, floor: Floor, ink: ImageData | null): Floor {
  const { widthPt: W, heightPt: H } = floor;
  const unit = baseIconPt(W, 1);
  const box = legendLayout(doc, '', floor).box;
  const margin = Math.min(unit * 0.7, H * 0.04);
  const factor = Math.min(1, (H - 2 * margin) / box.h);
  const scale = floor.legend.scale * factor;
  const overflow = { ...floor, legend: { ...floor.legend, x: W + margin, y: margin, scale } };
  if (!ink) return overflow;
  const canvas = document.createElement('canvas');
  const w = canvas.width = ink.width, h = canvas.height = ink.height;
  const ctx = canvas.getContext('2d')!;
  ctx.putImageData(ink, 0, 0);
  ctx.scale(w / W, h / H);
  ctx.lineWidth = unit * 0.25;
  for (const shape of [...doc.rooms, ...doc.cables]) {
    if (shape.floorId !== floor.id || !shape.points.length) continue;
    ctx.beginPath();
    for (const [x, y] of shape.points) ctx.lineTo(x, y);
    if ('name' in shape) ctx.fill();
    else {
      const [x, y] = polylineMidpoint(shape.points);
      const half = cableCaption(shape, floor).length * unit * 0.18;
      ctx.fillRect(x - half, y - unit, half * 2, unit);
    }
    ctx.stroke();
  }
  for (const d of doc.devices) {
    if (d.floorId !== floor.id) continue;
    const { halfWidth, halfHeight } = deviceBounds(doc, W, d);
    const u = deviceUnit(doc, W, d);
    ctx.fillRect(d.x - halfWidth, d.y - halfHeight, 2 * halfWidth, 2 * halfHeight);
    if (d.label) {
      const half = d.label.length * u * 0.2;
      ctx.fillRect(d.x - half, d.y + halfHeight, half * 2, u);
    }
  }
  const pixels = ctx.getImageData(0, 0, w, h).data;
  canvas.width = canvas.height = 0;
  const pos = clearSpot(pixels, w, h, box.w * factor * w / W, box.h * factor * h / H, margin * w / W, margin * h / H);
  if (!pos) return overflow;
  const point = { x: pos.x * W / w, y: pos.y * H / h };
  return { ...floor, legend: { ...floor.legend, ...point, scale } };
}

// Prefix sums let every candidate check its entire padded rectangle in constant time.
function clearSpot(data: Uint8ClampedArray, w: number, h: number, bw: number, bh: number, mx: number, my: number) {
  const stride = w + 1;
  const sum = new Int32Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      if (data[(y*w+x)*4+3]) row++;
      sum[(y+1)*stride+x+1] = sum[y*stride+x+1] + row;
    }
  }
  let best, score = Infinity;
  const width = Math.ceil(bw + 2*mx), height = Math.ceil(bh + 2*my);
  for (let y = 0; y <= h-height; y++) for (let x = w-width; x >= 0; x--) {
    const a = y*stride+x, b = a+height*stride;
    if (sum[b+width] - sum[b] - sum[a+width] + sum[a]) continue;
    const distance = Math.min(x, w-width-x) + Math.min(y, h-height-y);
    if (distance < score) {
      score = distance;
      best = { x: x+mx, y: y+my };
      if (!score) return best;
    }
  }
  return best;
}
