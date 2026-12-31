import { readFile } from 'node:fs/promises';
import { PDFDocument, rgb } from 'pdf-lib';
import { expect, it } from 'vitest';
import { EXPORT_PRESETS, exportPlanPdf } from '@shared/layout/export';
import { emptyDoc } from '@shared/layout/types';

async function sheets(hiddenTypes?: string[], legend = true) {
  const source = await PDFDocument.create();
  source.addPage([800, 600]).drawRectangle({ width: 800, height: 600, color: rgb(1, 1, 1) });
  const doc = emptyDoc();
  for (const id of ['main', 'upper']) {
    doc.floors.push({ id, name: id, fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600, rotation: 0,
      legend: { x: 15, y: 15, scale: 2, visible: true } });
  }
  doc.rooms.push(
    { id: 'r1', floorId: 'main', name: 'Already printed', printedName: 'Already printed', points: [[610, 300], [750, 300], [680, 440]] },
    { id: 'r2', floorId: 'main', name: 'New name', printedName: 'Old name', points: [[610, 10], [750, 10], [680, 250]] },
  );
  doc.devices.push(
    { floorId: 'main', type: 'tv', label: 'TV Office', id: 'one', x: 300, y: 300, size: 2, rot: 0 },
    { floorId: 'main', type: 'tv', label: 'TV Hall', id: 'two', x: 500, y: 300, size: 2, rot: 0 },
    { floorId: 'main', type: 'ap', label: 'AP Main', id: 'wifi', x: 400, y: 440, size: 2, rot: 0 },
    { floorId: 'upper', type: 'ap', label: 'AP Upper', id: 'up', x: 400, y: 440, size: 2, rot: 0 },
  );
  const data = await exportPlanPdf(doc, 'Test', { ...EXPORT_PRESETS.tech, floorIds: ['main', 'upper'], hiddenTypes, legend },
    () => source.save(), () => readFile('client/public/brand/protech-logo-trim.png'));
  expect(doc.devices).toHaveLength(4);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const factory = pdf.canvasFactory as { create(w: number, h: number): { canvas: HTMLCanvasElement } };
    const { canvas } = factory.create(800, 600);
    await page.render({ canvas, viewport: page.getViewport({ scale: 1 }) }).promise;
    const ctx = canvas.getContext('2d')!;
    const ink = ctx.getImageData(270, 270, 60, 60).data.some(v => v < 240);
    const key = ctx.getImageData(95, 16, 160, 120).data;
    const redRow = key.some((r, i) => i % 4 === 0 && r > 248 && key[i + 1] === 226 && key[i + 2] === 226);
    const text = async (n: number) => (await (await pdf.getPage(n)).getTextContent()).items.map(x => 'str' in x ? x.str : '').join(' ').replace(/\s+/g, ' ');
    return { ink, redRow, main: await text(1), upper: await text(2) };
  } finally {
    await task.destroy();
  }
}

it('omits filtered icons and labels but prints the original counts and a red Hidden row', async () => {
  const full = await sheets();
  expect(full.ink).toBe(true);
  expect(full.main).not.toContain('Already printed');
  expect(full.main).toContain('New name');
  expect(full.redRow).toBe(false);
  expect(full.main).toContain('TV Office');
  expect(full.main).not.toContain('Hidden');
  const filtered = await sheets(['tv']);
  expect(filtered.ink).toBe(false);
  expect(filtered.redRow).toBe(true);
  expect(filtered.main).not.toMatch(/TV Office|TV Hall/);
  expect(filtered.main).toContain('AP Main');
  expect(filtered.main).toContain('(2) TV');
  expect(filtered.main).toContain('Hidden');
  expect(filtered.upper).toEqual(full.upper);
});

it('warns on every affected sheet without a key even if all devices are filtered out', async () => {
  const filtered = await sheets(['tv', 'ap'], false);
  expect(filtered.main).toContain('FILTERED - 3 DEVICES HIDDEN');
  expect(filtered.upper).toContain('FILTERED - 1 DEVICE HIDDEN');
  expect(filtered.upper).not.toContain('AP Upper');
});
