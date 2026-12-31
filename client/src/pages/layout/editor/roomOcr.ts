// Loaded only for drawings without usable room text. PDF pixels and OCR stay in the browser.
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import workerPath from 'tesseract.js/dist/worker.min.js?url';
import corePath from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url';
import english from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url&inline';
import type { Floor } from '@shared/layout/types';
import { roomName, type PlanLabel } from './planLabels';

type Size = Pick<Floor, 'widthPt' | 'heightPt'>;
let engine: Promise<Worker> | undefined;
let idle: number | undefined;
let queue = Promise.resolve();

async function start() {
  // Vite embeds a compressed model as a data URL. Tesseract appends a filename
  // to langPath, so put that suffix in the fragment, outside the model bytes.
  const worker = await createWorker('eng', OEM.LSTM_ONLY, {
    langPath: english + '#',
    workerPath, corePath, workerBlobURL: false, cacheMethod: 'none',
    errorHandler: () => {}, // Recognition failures reject the job and are handled below.
  });
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  return worker;
}

function release() {
  void engine?.then(worker => worker.terminate()).catch(() => {});
  engine = undefined;
}

// Large enclosing boxes can make OCR treat an entire room as a table or illustration.
// Whiten long, uninterrupted strokes on a scratch bitmap, preserving the wall mask.
function textImage(canvas: HTMLCanvasElement) {
  const copy = document.createElement('canvas');
  const w = copy.width = canvas.width;
  const h = copy.height = canvas.height;
  const ctx = copy.getContext('2d')!;
  ctx.drawImage(canvas, 0, 0);
  const pixels = ctx.getImageData(0, 0, w, h);
  const rgb = pixels.data;
  const minimum = Math.max(55, Math.round(Math.min(w, h) / 20));
  const ink = new Uint8Array(w * h);
  for (let i = 0; i < ink.length; i++) ink[i] = rgb[i * 4 + 1] < 165 ? 1 : 0;
  function clearLines(count: number, step: number, length: number, stride: number) {
    for (let i = 0; i < count; i++) {
      let start = 0;
      for (let j = 0; j <= length; j++) {
        if (j < length && ink[i * step + j * stride]) continue;
        if (j - start >= minimum) {
          for (let k = start; k < j; k++) {
            const pos = (i * step + k * stride) * 4;
            rgb[pos] = rgb[pos + 1] = rgb[pos + 2] = 255;
          }
        }
        start = j + 1;
      }
    }
  }
  clearLines(h, w, w, 1);
  clearLines(w, 1, h, w);
  ctx.putImageData(pixels, 0, 0);
  return copy;
}

async function scan(canvas: HTMLCanvasElement, floor: Size): Promise<PlanLabel[]> {
  clearTimeout(idle);
  const scaleX = floor.widthPt / canvas.width;
  const scaleY = floor.heightPt / canvas.height;
  let timer: number | undefined;
  try {
    engine ??= start();
    const job = engine.then(worker => worker.recognize(textImage(canvas), {}, { blocks: true }));
    const { data } = await Promise.race([job, new Promise<never>((_, reject) => {
      timer = window.setTimeout(() => reject(new Error('Room scan timed out')), 20_000);
    })]);
    const labels: PlanLabel[] = [];
    for (const block of data.blocks ?? []) {
      for (const paragraph of block.paragraphs) {
        for (const line of paragraph.lines) {
          const name = roomName(line.text);
          if (!name || line.confidence < 60) continue;
          const { x0, x1, y0, y1 } = line.bbox;
          labels.push({ name, x: (x0 + x1) * scaleX / 2, y: (y0 + y1) * scaleY / 2,
            width: (x1 - x0) * scaleX, height: (y1 - y0) * scaleY });
        }
      }
    }
    idle = window.setTimeout(release, 15_000);
    return labels;
  } catch {
    // A worker or memory limit must never prevent the original page from importing.
    release();
    return [];
  } finally {
    clearTimeout(timer);
  }
}

// Keep a single worker warm for multi-page imports, even across overlapping file selections.
export function readScannedLabels(canvas: HTMLCanvasElement, floor: Size) {
  const job = queue.then(() => scan(canvas, floor));
  queue = job.then(() => {});
  return job;
}
