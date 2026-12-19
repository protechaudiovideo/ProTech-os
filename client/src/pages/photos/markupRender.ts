import type { Markup, MarkupCrop, MarkupRotation } from '@shared/photos';
import { drawShapes } from './markupShapes';

export interface Frame { rotate: MarkupRotation; crop: MarkupCrop }
export const FULL: MarkupCrop = { x: 0, y: 0, w: 1, h: 1 };

export function markupFrame(markup?: Markup | null): Frame {
  return { rotate: markup?.rotate ?? 0, crop: markup?.crop ?? FULL };
}

type Source = HTMLImageElement | HTMLCanvasElement;
function dimensions(img: Source) {
  return 'naturalWidth' in img ? [img.naturalWidth, img.naturalHeight] : [img.width, img.height];
}

/** The frame's size in pixels for a photo of w × h. */
export function frameSize(w: number, h: number, f: Frame) {
  const [rw, rh] = f.rotate % 180 ? [h, w] : [w, h];
  return { rw, rh, fw: Math.max(1, Math.round(rw * f.crop.w)), fh: Math.max(1, Math.round(rh * f.crop.h)) };
}

/** Draws the original, turned and cropped to the frame, filling a canvas of cw × ch. */
export function drawFrame(ctx: CanvasRenderingContext2D, img: Source, f: Frame, cw: number, ch: number) {
  const [W, H] = dimensions(img);
  const { rw, rh } = frameSize(W, H, f);
  ctx.save();
  ctx.scale(cw / (rw * f.crop.w), ch / (rh * f.crop.h));
  ctx.translate(-f.crop.x * rw, -f.crop.y * rh);
  if (f.rotate === 90) { ctx.translate(rw, 0); ctx.rotate(Math.PI / 2); }
  else if (f.rotate === 180) { ctx.translate(rw, rh); ctx.rotate(Math.PI); }
  else if (f.rotate === 270) { ctx.translate(0, rh); ctx.rotate(-Math.PI / 2); }
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

/** Render the same framed copy for review, camera upload and edits to a saved photo. */
export function renderMarkup(out: HTMLCanvasElement, img: Source, markup?: Markup) {
  const [w, h] = dimensions(img);
  const frame = markupFrame(markup);
  const { fw, fh } = frameSize(w, h, frame);
  out.width = fw;
  out.height = fh;
  const ctx = out.getContext('2d')!;
  drawFrame(ctx, img, frame, fw, fh);
  if (markup) drawShapes(ctx, markup.shapes, fw, fh);
}
