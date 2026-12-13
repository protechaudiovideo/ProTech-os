// Ticket photos are made smaller in the browser, like Photos does (PKT-002): each photo's longest side at most
// 2000 px (sharp enough for the small print on a ticket) as a JPEG, plus a 400 px thumbnail, so one upload with the
// front and the back stays under the 4 MB request limit. The quality steps down if several photos would not fit.
import { frameHeader } from '@shared/photos';
import { TICKET_IMAGE_SIZES, TICKET_UPLOAD_BUDGET } from '@shared/parking-tickets';
import { scaled, toJpeg } from '../photos/prepare';

export interface PreparedTicketPhoto { full: Blob; thumb: Blob }

async function decode(file: Blob): Promise<{ src: CanvasImageSource; w: number; h: number; close: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const b = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { src: b, w: b.width, h: b.height, close: () => b.close() };
    } catch { /* try an <img> next */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { src: img, w: img.naturalWidth, h: img.naturalHeight, close: () => undefined };
  } catch {
    throw new Error('This photo cannot be read on this device. Take it again with the camera.');
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export async function prepareTicketPhotos(files: File[]): Promise<PreparedTicketPhoto[]> {
  const decoded = [];
  for (const f of files) decoded.push(await decode(f));
  let max: number = TICKET_IMAGE_SIZES.full;
  let quality = 0.85;
  try {
    for (;;) {
      const out: PreparedTicketPhoto[] = [];
      for (const d of decoded) {
        const c = scaled(d.src, d.w, d.h, max);
        const t = scaled(c, c.width, c.height, TICKET_IMAGE_SIZES.thumb);
        out.push({ full: await toJpeg(c, quality), thumb: await toJpeg(t, 0.75) });
      }
      const size = out.reduce((s, p) => s + p.full.size + p.thumb.size, 0);
      if (size + 8_000 <= TICKET_UPLOAD_BUDGET || max <= 1000) return out;
      if (quality > 0.65) quality -= 0.1; else { max = Math.round(max * 0.8); quality = 0.85; }
    }
  } finally {
    for (const d of decoded) d.close();
  }
}

export class UploadFailed extends Error {
  constructor(message: string, public retry: boolean) { super(message); }
}

/** One request with the details and every photo (framed like Photos), so a retry is all or nothing. */
export async function uploadTicket(meta: { clientId: string; vehicle: string | null; jobId: string | null }, photos: PreparedTicketPhoto[]) {
  const parts: Array<{ name: string; blob: Blob }> = [];
  photos.forEach((p, i) => { parts.push({ name: `image-${i}`, blob: p.full }, { name: `thumb-${i}`, blob: p.thumb }); });
  const body = new Blob([
    frameHeader({ ...meta, parts: parts.map((p) => ({ name: p.name, type: 'image/jpeg', size: p.blob.size })) }) as BlobPart,
    ...parts.map((p) => p.blob),
  ]);
  let res: Response;
  try {
    res = await fetch('/api/parking-tickets/upload', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/octet-stream' }, body });
  } catch {
    throw new UploadFailed('No connection. Your photos are still here: try again when you have signal.', true);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new UploadFailed((data && typeof data.error === 'string' && data.error) || `Upload failed (${res.status}).`, res.status >= 500 || res.status === 408 || res.status === 429);
  return data as { created: boolean; ticket: { id: string } };
}
