import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import type { Room } from '@shared/layout/types';
import { detectRooms } from './detectRooms';
import { parsePlanSheet } from './planLabels';
import { sheetFloorName } from './floorInfo';
import { sheetLines } from './sheetLines';
import { wallHints } from './wallHints';

type Sheet = { widthPt: number; heightPt: number; title?: string };
type ImportedRoom = Pick<Room, 'name' | 'points'>;

/** Read the same rotated page used by the canvas. Keep only geometry after this pass. */
async function importRooms(page: PDFPageProxy, sheet: Sheet, groups: Awaited<ReturnType<typeof sheetLines>>) {
  const reading = parsePlanSheet(page, { ...sheet, name: sheet.title ?? '' }, groups);
  if (reading.auxiliary) return [];
  let labels = reading.labels;
  const canvas = document.createElement('canvas');
  const longest = Math.max(sheet.widthPt, sheet.heightPt);
  const viewport = page.getViewport({ scale: (labels.length ? 1300 : 2400) / longest });
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas unavailable');
    await page.render({ canvas, canvasContext: ctx, viewport, background: 'white' }).promise;
    const { mask } = wallHints(canvas, sheet);
    if (!labels.length && mask?.ink.includes(1)) {
      const { readScannedLabels } = await import('./roomOcr');
      labels = await readScannedLabels(canvas, sheet);
    }
    const { rooms, uncertain } = detectRooms(sheet, labels, mask);
    const detected: ImportedRoom[] = rooms;
    for (const { name } of uncertain) detected.push({ name, points: [] });
    return detected;
  } catch {
    // Unreadable geometry must not prevent uploading the drawing or invent device membership.
    return detectRooms(sheet, labels).uncertain.map(({ name }) => ({ name, points: [] }));
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** Page sizes in points with rotation applied (what people see). */
export async function pageInfo(doc: PDFDocumentProxy, onPage: (n: number) => void) {
  const out: { rooms: Awaited<ReturnType<typeof importRooms>>; title?: string; widthPt: number; heightPt: number; rotation: 0 | 90 | 180 | 270 }[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    onPage(i);
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const rot = (((page.rotate || 0) % 360) + 360) % 360;
    // A scan or unreadable text layer must never block the upload.
    const groups = await sheetLines(page).catch(() => undefined);
    const title = groups && sheetFloorName([...groups.values()].flatMap(lines => lines.map(l => l.text)));
    const sheet = { title, widthPt: vp.width, heightPt: vp.height };
    const rooms = await importRooms(page, sheet, groups ?? new Map()).catch(() => []);
    out.push({ ...sheet, rooms, rotation: (rot === 90 || rot === 180 || rot === 270 ? rot : 0) });
    page.cleanup();
  }
  return out;
}
