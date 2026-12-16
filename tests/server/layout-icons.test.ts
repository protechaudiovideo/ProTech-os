import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PDFDocument, rgb } from 'pdf-lib';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { IconPreview } from '@/pages/layout/Prims';
import { DEVICES, shapeSize } from '@shared/layout/devices';
import { EXPORT_PRESETS, exportPlanPdf } from '@shared/layout/export';
import { deviceUnit, iconPrims } from '@shared/layout/geometry';
import { emptyDoc } from '@shared/layout/types';

it('draws each device code as complete vector lettering without a system font', () => {
  for (const def of DEVICES.filter(d => d.code)) {
    const letters = iconPrims(def).filter(p => p.k === 'path' && p.fill === def.color);
    expect(letters, def.type).toHaveLength(def.code.length);
    for (const letter of letters) expect(letter).toMatchObject({ d: expect.stringMatching(/^M/) });
  }
});

// Measure visible ink on white paper. Ignore light antialiasing at the edges.
const cell = 220;
function inkBounds(data: Uint8ClampedArray) {
  let left = cell, top = cell, right = -1, bottom = -1;
  for (let y = 0; y < cell; y++) {
    for (let x = 0; x < cell; x++) {
      const i = (y * cell + x) * 4;
      if (Math.min(data[i], data[i + 1], data[i + 2]) > 230) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  return [cell / 2 - left, right + 1 - cell / 2, cell / 2 - top, bottom + 1 - cell / 2];
}

it('every Layout symbol fits its preview and exports at its rotated selection bounds', async () => {
  const columns = 6, width = columns * cell, height = Math.ceil(DEVICES.length / columns) * cell;
  const src = await PDFDocument.create();
  src.addPage([width, height]).drawRectangle({ x: 0, y: 0, width, height, color: rgb(1, 1, 1) });
  const doc = emptyDoc();
  doc.floors.push({ id: 'main', fileId: 'paper', name: 'Main', pageIndex: 0, widthPt: width, heightPt: height,
    rotation: 0, legend: { visible: false, x: 0, y: 0, scale: 1 } });
  doc.devices = DEVICES.map(({ type }, i) => ({
    id: type, type, floorId: 'main', size: 2, rot: i % 2 ? 90 : 0,
    x: (i % columns + 0.5) * cell, y: (Math.floor(i / columns) + 0.5) * cell,
  }));
  const data = await exportPlanPdf(doc, 'Key', { ...EXPORT_PRESETS.client, floorIds: ['main'] }, () => src.save(), async () => { throw new Error('Hidden legend should skip the logo'); });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    // Use PDF.js's own Node canvas implementation to keep Path2D compatible.
    const factory = pdf.canvasFactory as { create(w: number, h: number): { canvas: HTMLCanvasElement } };
    const { canvas } = factory.create(width, height);
    await page.render({ canvas, viewport: page.getViewport({ scale: 1 }) }).promise;
    const sheet = canvas.getContext('2d')!;
    for (const [i, def] of DEVICES.entries()) {
      const svg = renderToStaticMarkup(createElement(IconPreview, { def, size: cell }));
      expect(svg).not.toMatch(/NaN|Infinity/);
      const ctx = createCanvas(cell, cell).getContext('2d');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, cell, cell);
      ctx.drawImage(await loadImage(Buffer.from(svg)), 0, 0);
      const preview = inkBounds(ctx.getImageData(0, 0, cell, cell).data);
      const d = doc.devices[i];
      const printed = inkBounds(sheet.getImageData(d.x - cell / 2, d.y - cell / 2, cell, cell).data);
      const [w, h] = shapeSize(def.shape, def.code);
      const unit = deviceUnit(doc, width, d);
      // Compare all four edges so an off-center path cannot pass on size alone.
      const edges = d.rot === 90 ? [h, h, w, w] : [w, w, h, h];
      for (const [edge, size] of edges.entries()) {
        expect(preview[edge], def.type).toBeGreaterThan(0);
        expect(preview[edge], def.type).toBeLessThan(cell / 2);
        // Allow for the outline stroke and pixel rounding.
        expect(Math.abs(printed[edge] / unit - size / 2), def.type).toBeLessThan(0.1);
      }
    }
  } finally {
    await task.destroy();
  }
});
