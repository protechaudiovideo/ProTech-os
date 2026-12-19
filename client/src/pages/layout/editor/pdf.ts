// pdf.js helpers for Layout: load each plan PDF once (through /api/layout, which checks access), read page sizes
// for new floors, and render a page to an image for the editor.
import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { fileUrl } from '../api';
import { sheetLines } from './sheetLines';
import { sheetFloorName } from './floorInfo';
import { windowFrames, type Segment } from './windowFrames';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const docs = new Map<string, Promise<PDFDocumentProxy>>();
const bytesCache = new Map<string, Promise<ArrayBuffer>>();

export function getPdfBytes(planId: string, fileId: string): Promise<ArrayBuffer> {
  if (!bytesCache.has(fileId)) {
    const p = fetch(fileUrl(planId, fileId), { credentials: 'same-origin' }).then((r) => {
      if (!r.ok) throw new Error(`Could not load the plan PDF (${r.status})`);
      return r.arrayBuffer();
    });
    p.catch(() => bytesCache.delete(fileId));
    bytesCache.set(fileId, p);
  }
  return bytesCache.get(fileId)!;
}

/** Just-uploaded bytes, so the new floors show without downloading them again. */
export function primeBytes(fileId: string, bytes: ArrayBuffer) {
  bytesCache.set(fileId, Promise.resolve(bytes.slice(0)));
}

export function openPdf(planId: string, fileId: string): Promise<PDFDocumentProxy> {
  if (!docs.has(fileId)) {
    const p = getPdfBytes(planId, fileId).then((bytes) => pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise);
    p.catch(() => docs.delete(fileId));
    docs.set(fileId, p);
  }
  return docs.get(fileId)!;
}

export function openPdfFromBytes(bytes: ArrayBuffer) {
  return pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise;
}

/** Page sizes in points with rotation applied (what people see). */
export async function pageInfo(doc: PDFDocumentProxy) {
  const out: { title?: string; widthPt: number; heightPt: number; rotation: 0 | 90 | 180 | 270 }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const rot = (((page.rotate || 0) % 360) + 360) % 360;
    // A scan or unreadable text layer must never block the upload.
    const groups = await sheetLines(page).catch(() => undefined);
    const title = groups && sheetFloorName([...groups.values()].flatMap(lines => lines.map(l => l.text)));
    out.push({ title, widthPt: vp.width, heightPt: vp.height, rotation: (rot === 90 || rot === 180 || rot === 270 ? rot : 0) });
  }
  return out;
}

/**
 * How wide to render a page, in pixels. Big enough to read when zoomed, small enough for an iPhone: Safari refuses
 * canvases over about 16.7 million pixels and runs out of memory well before that on 36"×24" sheets.
 */
export function renderWidth(widthPt: number, heightPt: number) {
  const phone = typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
  const want = Math.min(phone ? 3000 : 4500, Math.max(2200, widthPt * 2.2));
  const maxPixels = phone ? 6_000_000 : 14_000_000;
  const aspect = heightPt / widthPt;
  return Math.floor(Math.min(want, Math.sqrt(maxPixels / aspect)));
}

/** Render a page to an object URL at the given pixel width. */
export async function renderPage(planId: string, fileId: string, pageIndex: number, pixelWidth: number): Promise<string> {
  const doc = await openPdf(planId, fileId);
  const page = await doc.getPage(pageIndex + 1);
  const vp1 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: pixelWidth / vp1.width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(vp.width);
  canvas.height = Math.round(vp.height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
  const blob: Blob = await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not draw the plan'))), 'image/png'));
  canvas.width = 0;
  canvas.height = 0;
  return URL.createObjectURL(blob);
}

// Read only individual straight strokes. Other PDF encodings and scans
// retain the bitmap detector. Never treat annotations as building lines.
export async function readWindowFrames(planId: string, fileId: string, pageIndex: number) {
  const page = await (await openPdf(planId, fileId)).getPage(pageIndex + 1);
  const { fnArray, argsArray } = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
  const { OPS, Util } = pdfjs;
  let matrix = page.getViewport({ scale: 1 }).transform;
  const stack: number[][] = [];
  const lines: Segment[] = [];
  for (let i = 0; i < fnArray.length; i++) {
    const op = fnArray[i], args = argsArray[i];
    if (op === OPS.save || op === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (op === OPS.paintFormXObjectBegin && args[0]) matrix = Util.transform(matrix, args[0]);
    } else if (op === OPS.restore || op === OPS.paintFormXObjectEnd) {
      matrix = stack.pop() ?? matrix;
    } else if (op === OPS.transform) {
      matrix = Util.transform(matrix, args);
    } else if (op === OPS.constructPath && args[0] === OPS.stroke) {
      // PDF.js DrawOPS for a single moveTo (0), lineTo (1) path.
      const path = args[1]?.[0];
      if (path?.length !== 6 || path[0] !== 0 || path[3] !== 1) continue;
      const points: Segment = [path[1], path[2], path[4], path[5]];
      Util.applyTransform(points, matrix);
      Util.applyTransform(points, matrix, 2);
      lines.push(points);
      if (lines.length > 50000) return [];
    }
  }
  return windowFrames(lines);
}
