// Makes every copy of a photo in the browser (PHO-011): the original (longest side ≤ 2560 px, JPEG 0.85), a display
// copy (1600 px) and a thumbnail (400 px), so the server never resizes and one upload stays under 4 MB. The EXIF time
// and GPS are read first, because canvas copies carry no EXIF. iPhone HEIC photos: Safari decodes them (and usually
// hands the page a JPEG already); a browser that cannot decode one uploads the file as it is when it is small enough.
import { type Markup, PHOTO_QUALITY, PHOTO_SIZES, PHOTO_UPLOAD_BUDGET, VIDEO_MAX_BYTES } from '@shared/photos';
import { renderMarkup } from './markupRender';
import { readExif } from './exif';

export interface PreparedPhoto {
  original: Blob; display: Blob | null; thumbnail: Blob | null;
  width: number | null; height: number | null;
  takenAt: string | null; lat: number | null; lng: number | null;
  filename: string;
  annotated?: Blob;
}

type Source = ImageBitmap | HTMLImageElement;

async function decode(file: Blob): Promise<Source> {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* try an <img> next */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    // The decoded <img> keeps its pixels; the URL can go.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

const dims = (s: Source) => ('naturalWidth' in s ? { w: s.naturalWidth, h: s.naturalHeight } : { w: s.width, h: s.height });

/** Draws the source scaled so its longest side is at most `max` (halving steps for big reductions keep it sharp). */
export function scaled(src: CanvasImageSource, w: number, h: number, max: number): HTMLCanvasElement {
  let scale = Math.min(1, max / Math.max(w, h));
  let cur: CanvasImageSource = src;
  let cw = w; let ch = h;
  while (scale < 0.5) {
    const c = canvas(Math.round(cw / 2), Math.round(ch / 2));
    c.getContext('2d')!.drawImage(cur, 0, 0, c.width, c.height);
    cur = c; cw = c.width; ch = c.height;
    scale = Math.min(1, max / Math.max(cw, ch));
  }
  const out = canvas(Math.max(1, Math.round(cw * scale)), Math.max(1, Math.round(ch * scale)));
  out.getContext('2d')!.drawImage(cur, 0, 0, out.width, out.height);
  return out;
}

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return c;
}

export function toJpeg(c: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('This photo could not be saved.'))), 'image/jpeg', quality));
}

export interface CaptureDetails {
  caption: string;
  markup?: Markup;
  poster?: Blob;
  durationMs?: number;
}

export async function preparePhoto(file: File, capture?: CaptureDetails): Promise<PreparedPhoto> {
  const capturedAt = capture ? new Date(file.lastModified).toISOString() : null;
  if (capture?.poster) {
    if (file.size > VIDEO_MAX_BYTES) throw new Error('This recording exceeds the 64 MB limit.');
    const src = await decode(capture.poster);
    const { w, h } = dims(src);
    const thumbnail = await toJpeg(scaled(src, w, h, PHOTO_SIZES.thumb), 0.72);
    if ('close' in src) src.close();
    return { original: file, display: capture.poster, thumbnail, takenAt: capturedAt, lat: null, lng: null,
      filename: file.name, width: w, height: h };
  }
  const exif = /jpe?g$/i.test(file.type) || /\.jpe?g$/i.test(file.name) ? await readExif(file) : { takenAt: null, lat: null, lng: null };
  const base = { takenAt: capturedAt ?? exif.takenAt?.toISOString() ?? null, lat: exif.lat, lng: exif.lng, filename: file.name || 'photo.jpg' };
  let src: Source;
  try {
    src = await decode(file);
  } catch {
    // Cannot be read here (for example HEIC outside Safari): send it as it is if it fits, without smaller copies.
    if (!capture && file.size <= PHOTO_UPLOAD_BUDGET - 10_000 && /^image\//.test(file.type)) return { ...base, original: file, display: null, thumbnail: null, width: null, height: null };
    throw new Error('This photo’s format cannot be read on this device. Take it again with the camera, or share it as a JPEG.');
  }
  const { w, h } = dims(src);
  const display = scaled(src, w, h, PHOTO_SIZES.display);
  const thumb = scaled(display, display.width, display.height, PHOTO_SIZES.thumb);
  const [displayBlob, thumbBlob] = await Promise.all([toJpeg(display, 0.8), toJpeg(thumb, 0.78)]);
  // The original: 2560 px at 0.85; if all copies together would not fit in one request, step quality and size down.
  let max: number = PHOTO_SIZES.original;
  let quality = PHOTO_QUALITY;
  let original: Blob;
  let annotated: Blob | undefined;
  const render = capture?.markup ? document.createElement('canvas') : null;
  let oc: HTMLCanvasElement;
  for (;;) {
    oc = scaled(src, w, h, max);
    original = await toJpeg(oc, quality);
    // Each size retry starts with the untouched image, including for crop-only edits.
    if (render) {
      renderMarkup(render, oc, capture?.markup);
      annotated = await toJpeg(render, quality);
    }
    if (original.size + displayBlob.size + thumbBlob.size + (annotated?.size ?? 0) + 16_000 <= PHOTO_UPLOAD_BUDGET || max <= 900) break;
    if (quality > 0.7) quality -= 0.08; else { max = Math.round(max * 0.8); quality = PHOTO_QUALITY; }
  }
  if ('close' in src) src.close();
  return { ...base, original, annotated, display: displayBlob, thumbnail: thumbBlob, width: oc.width, height: oc.height };
}
