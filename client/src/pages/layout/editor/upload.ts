// Plan PDF uploads (LAY-02, LAY-03): read the PDF in the browser (pages and sizes, so every page becomes a floor),
// ask the server how to send it, then send it through the server (up to 4 MB) or straight to private Blob with the
// one-file token the server handed out, and tell the server it has arrived.
import { del, post } from '@/lib/api';
import { defaultLegendPos } from '@shared/layout/geometry';
import { LAYOUT_LIMITS } from '@shared/layout/doc';
import type { Floor, LayoutUploadPlan, PlanFileInfo, PlanDoc, Room } from '@shared/layout/types';
import { API, newId } from '../api';
import { explicitFloorName, floorNames } from './floorInfo';
import { pageInfo } from './importRooms';
import { openPdfFromBytes, primeBytes } from './pdf';

function sendThroughServer(url: string, file: File, onProgress: (fraction: number) => void) {
  return new Promise<PlanFileInfo>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let body: { error?: string } & Partial<PlanFileInfo> = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* keep the status */ }
      if (xhr.status >= 200 && xhr.status < 300) return resolve(body as PlanFileInfo);
      reject(new Error(body.error ?? `Upload failed (${xhr.status}).`));
    };
    xhr.onerror = () => reject(new Error('The connection dropped. Please try again.'));
    xhr.send(file);
  });
}

/** Uploads one plan PDF to a plan and returns its file record plus one floor per page. */
export async function uploadPlanPdf(planId: string, file: File, onStatus: (s: string) => void, existing: PlanDoc, active: () => boolean) {
  if (file.type && file.type !== 'application/pdf' && !/\.pdf$/i.test(file.name)) throw new Error(`${file.name} is not a PDF.`);
  onStatus(`Reading ${file.name}…`);
  const bytes = await file.arrayBuffer();
  let pages: Awaited<ReturnType<typeof pageInfo>>;
  try {
    const doc = await openPdfFromBytes(bytes);
    try {
      if (doc.numPages + existing.floors.length > LAYOUT_LIMITS.floors) {
        throw new RangeError(`A plan can have up to ${LAYOUT_LIMITS.floors} floors.`);
      }
      pages = await pageInfo(doc, n => {
        if (!active()) throw new Error('Plan closed');
        onStatus(`Reading rooms on page ${n} of ${doc.numPages}…`);
      });
    } finally {
      await doc.loadingTask.destroy().catch(() => undefined);
    }
  } catch (error) {
    if (error instanceof RangeError) throw error;
    throw new Error(`${file.name} could not be read as a PDF.`);
  }
  if (!active()) throw new Error('Plan closed');
  const mb = (bytes.byteLength / 1048576).toFixed(1);
  onStatus(`Uploading ${file.name} (${mb} MB)…`);
  const plan = await post<LayoutUploadPlan>(`${API}/plans/${planId}/files`, { name: file.name, size: file.size, contentType: 'application/pdf', pageCount: pages.length });
  let info: PlanFileInfo;
  try {
    if (plan.mode === 'direct') {
      const { put } = await import('@vercel/blob/client');
      await put(plan.pathname, file, {
        access: 'private', token: plan.clientToken, contentType: 'application/pdf', multipart: file.size > 64 * 1024 * 1024,
        onUploadProgress: (e) => onStatus(`Uploading ${file.name}: ${Math.round(e.percentage)}%`),
      });
      info = await post<PlanFileInfo>(plan.completeUrl);
    } else {
      info = await sendThroughServer(plan.url, file, (f) => onStatus(`Uploading ${file.name}: ${Math.round(f * 100)}%`));
    }
  } catch (err) {
    await del(`${API}/plans/${planId}/files/${plan.id}`).catch(() => undefined);
    throw err;
  }
  primeBytes(info.id, bytes);
  // A filename can describe one sheet, never an entire multi-page set.
  const fallback = pages.length === 1 ? explicitFloorName(file.name.replace(/\.pdf$/i, '')) : undefined;
  const names = floorNames(pages.map(pg => pg.title ?? fallback), existing.floors);
  const floors: Floor[] = pages.map((pg, i) => ({
    id: newId(),
    name: names[i]!,
    fileId: info.id,
    pageIndex: i,
    widthPt: pg.widthPt,
    heightPt: pg.heightPt,
    rotation: pg.rotation,
    legend: defaultLegendPos(pg.widthPt),
  }));
  const rooms: Room[] = [];
  for (const floor of floors) {
    for (const { name, points } of pages[floor.pageIndex].rooms) {
      if (rooms.length + existing.rooms.length >= LAYOUT_LIMITS.rooms) break;
      rooms.push({ id: newId(), floorId: floor.id, name, printedName: name, points });
    }
  }
  return { file: info, floors, rooms };
}
