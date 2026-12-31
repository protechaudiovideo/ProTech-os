import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { pointInPolygon, roomOf } from '@shared/layout/geometry';
import type { Floor, PlanDoc, Pt, Room } from '@shared/layout/types';
import { newId } from '../api';
import { openPdf } from './pdf';
import { detectRooms } from './detectRooms';
import { parsePlanSheet } from './planLabels';
import { sheetFloorName } from './floorInfo';
import { sheetLines } from './sheetLines';
import { wallHints } from './wallHints';

type Sheet = { widthPt: number; heightPt: number; title?: string };
type ImportedRoom = Pick<Room, 'name' | 'points'> & { stamp?: Pt };

function pendingRoom({ name, x, y }: { name: string; x: number; y: number }): ImportedRoom {
  return { name, points: [], stamp: [x, y] };
}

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
    detected.push(...uncertain.map(pendingRoom));
    return detected;
  } catch {
    // Unreadable geometry must not prevent uploading the drawing or invent device membership.
    return detectRooms(sheet, labels).uncertain.map(pendingRoom);
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function scanPage(page: PDFPageProxy, widthPt: number, heightPt: number) {
  const groups = await sheetLines(page).catch(() => undefined);
  const title = groups && sheetFloorName([...groups.values()].flatMap(lines => lines.map(l => l.text)));
  const rooms = await importRooms(page, { title, widthPt, heightPt }, groups ?? new Map());
  return { title, rooms };
}

// A user may have named or traced the room differently. Check its interior
// instead of comparing corners (adjacent rooms often share a wall).
function alreadyDrawn(room: ImportedRoom, outlines: Room[]) {
  if (!outlines.length) return false;
  const covered = (p: Pt) => outlines.some(r => pointInPolygon(p, r.points));
  if (room.stamp) return covered(room.stamp);
  const xs = room.points.map(p => p[0]), ys = room.points.map(p => p[1]);
  const x = Math.min(...xs), y = Math.min(...ys);
  const dx = (Math.max(...xs) - x) / 8, dy = (Math.max(...ys) - y) / 8;
  let inside = 0, overlap = 0;
  for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
    const p: Pt = [x + (i + 0.5) * dx, y + (j + 0.5) * dy];
    if (!pointInPolygon(p, room.points)) continue;
    inside++;
    if (covered(p)) overlap++;
  }
  return inside > 0 && overlap * 2 >= inside;
}

/** Scan only the pages still attached to this plan, in their displayed coordinates. */
export async function scanFloor(planId: string, floor: Floor, doc: PlanDoc): Promise<Room[]> {
  const pdf = await openPdf(planId, floor.fileId);
  const page = await pdf.getPage(floor.pageIndex + 1);
  try {
    const { width, height } = page.getViewport({ scale: 1 });
    if (Math.abs(width - floor.widthPt) > 1 || Math.abs(height - floor.heightPt) > 1) {
      throw new Error('The page dimensions have changed.');
    }
    const { rooms } = await scanPage(page, width, height);
    const existing = doc.rooms.filter(r => r.floorId === floor.id);
    const outlines = existing.filter(r => r.points.length >= 3);
    const pending = existing.filter(r => r.points.length < 3);
    const assigned = doc.devices.filter(d => d.floorId === floor.id && roomOf(d, outlines));
    const additions: Room[] = [];
    for (const room of rooms) {
      if (alreadyDrawn(room, outlines)) continue;
      const { name, points } = room;
      // Match pending stamps once each, after resolving the geometry of repeated names.
      const match = pending.findIndex(r => (r.printedName ?? r.name).trim().toLowerCase() === name.toLowerCase());
      if (match !== -1) { pending.splice(match, 1); continue; }
      // A newly inserted smaller polygon must never take over an existing assignment.
      const conflict = assigned.some(d => pointInPolygon([d.x, d.y], points));
      additions.push({ id: newId(), floorId: floor.id, name, printedName: name, points: conflict ? [] : points });
    }
    return additions;
  } finally {
    page.cleanup();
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
    const { title, rooms } = await scanPage(page, vp.width, vp.height).catch(() => ({ title: undefined, rooms: [] }));
    const sheet = { title, widthPt: vp.width, heightPt: vp.height };
    out.push({ ...sheet, rooms, rotation: (rot === 90 || rot === 180 || rot === 270 ? rot : 0) });
    page.cleanup();
  }
  return out;
}
