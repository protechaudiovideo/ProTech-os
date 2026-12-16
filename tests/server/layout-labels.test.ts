import { degrees, PDFDocument, StandardFonts, type PDFPage } from 'pdf-lib';
import { expect, it, vi } from 'vitest';
import { openPdf } from '@/pages/layout/editor/pdf';
import { readPlanSheet } from '@/pages/layout/editor/planLabels';

// Real PDF.js text extraction, no worker URL or network dependency.
vi.mock('@/pages/layout/editor/pdf', () => ({ openPdf: vi.fn() }));

async function reading(draw: (sheet: PDFPage) => void, rotation: 0 | 90 = 0) {
  const source = await PDFDocument.create();
  source.addPage().drawText('BEDROOM');
  const sheet = source.addPage([800, 600]);
  sheet.setFont(await source.embedFont(StandardFonts.Courier));
  sheet.setRotation(degrees(rotation));
  draw(sheet);
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: await source.save(), verbosity: 0 });
  try {
    const pdf = await task.promise;
    vi.mocked(openPdf).mockResolvedValueOnce(pdf);
    const viewport = (await pdf.getPage(2)).getViewport({ scale: 1 });
    return await readPlanSheet('p', {
      fileId: 'file', pageIndex: 1, id: 'f', name: 'Floor', rotation,
      widthPt: viewport.width, heightPt: viewport.height, legend: { x: 0, y: 0, scale: 1, visible: false },
    });
  } finally {
    await task.destroy();
  }
}

async function labels(...args: Parameters<typeof reading>) {
  return (await reading(...args)).labels;
}

it('reads a stacked architectural scale next to the floor title and keeps open-to-below stamps', async () => {
  const result = await reading(sheet => {
    sheet.drawText('SECOND FLOOR PLAN', { x: 50, y: 85, size: 12 });
    sheet.drawText('SCALE:', { x: 50, y: 50, size: 10 });
    sheet.drawText('1', { x: 104, y: 56, size: 6 });
    sheet.drawText('4', { x: 104, y: 48, size: 6 });
    sheet.drawText(`" = 1'-0"`, { x: 110, y: 51, size: 10 });
    sheet.drawText('Open to Below', { x: 358, y: 300, size: 10 });
  });
  expect(result.scale).toBe(18);
  expect(result.labels.map(l => l.name)).toContain('Open to Below');
});

it('joins fragments and centers the label in the cropped, rotated editor viewport', async () => {
  const found = await labels(sheet => {
    sheet.setCropBox(50, 20, 680, 560);
    sheet.drawText('ROOM', { x: 142, y: 200, size: 10 });
    sheet.drawText('LIVING', { x: 100, y: 200, size: 10 });
  }, 90);
  expect(found).toEqual([{ name: 'Living Room', x: 183.5, y: 83, width: expect.closeTo(10), height: 66 }]);
});

it('joins stacked stamps, keeps numbered rooms distinct and rejects schedules, dimensions and notes', async () => {
  const found = await labels(sheet => {
    sheet.drawText('PRIMARY\nBEDROOM', { x: 200, y: 450, size: 10, lineHeight: 13 });
    sheet.drawText('BEDROOM #2', { x: 240, y: 350, size: 10 });
    sheet.drawText('BEDROOM #3', { x: 330, y: 350, size: 10 });
    sheet.drawText('Kitchen\nDining Room\nFoyer', { x: 630, y: 300, size: 10, lineHeight: 14 });
    sheet.drawText('SEE OFFICE PLAN', { x: 170, y: 140, size: 9 });
    sheet.drawText('12\' x 14\'', { x: 200, y: 120, size: 9 });
  });
  expect(found.map(l => l.name).sort()).toEqual(['Bedroom 2', 'Bedroom 3', 'Primary Bedroom']);
});

it('rotates the text center with the baseline and ignores overprinted duplicate labels', async () => {
  const found = await labels(sheet => {
    for (const x of [300, 300.1]) sheet.drawText('OFFICE', { x, y: 100, size: 10, rotate: degrees(90) });
  });
  expect(found).toHaveLength(1);
  expect(found[0].name).toBe('Office');
  expect(Math.abs(found[0].x - 296.5)).toBeLessThan(0.2);
  expect(found[0].y).toBeCloseTo(482);
});

it('does not borrow labels from another page when the current sheet has no text', async () => {
  expect(await labels(() => {})).toEqual([]);
});

it('ignores the smaller duplicate name along a dimension line', async () => {
  const found = await labels(sheet => {
    sheet.drawText('KITCHEN', { x: 40, y: 130, size: 7 });
    sheet.drawText('KITCHEN', { x: 280, y: 200, size: 10 });
  });
  expect(found).toEqual([{ name: 'Kitchen', x: 301, y: 396.5, width: 42, height: 10 }]);
});

it('keeps the full office stamp center without retaining names and joins stacked area labels', async () => {
  const found = await labels(sheet => {
    sheet.drawText('Alex’s Office', { x: 500, y: 400, size: 10 });
    sheet.drawText("Sam's Office", { x: 40, y: 200, size: 10 });
    sheet.drawText('Breakfast', { x: 240, y: 350, size: 10 });
    sheet.drawText('Area', { x: 255, y: 338, size: 10 });
    sheet.drawText('Mud\nRoom', { x: 180, y: 130, size: 10, lineHeight: 12 });
    sheet.drawText("SEE SAM'S OFFICE", { x: 40, y: 460, size: 10 });
    sheet.drawText('SEE FIREPLACE DETAIL', { x: 40, y: 510, size: 10 });
  });
  expect(found.filter(l => l.name === 'Office')).toEqual([
    { name: 'Office', x: 539, y: 196.5, width: 78, height: 10 }, { name: 'Office', x: 76, y: 396.5, width: 72, height: 10 },
  ]);
  expect(found).toContainEqual({ name: 'Breakfast Room', x: 267, y: 252.5, width: 54, height: 22 });
  expect(found.map(l => l.name).sort()).toEqual(['Breakfast Room', 'Mudroom', 'Office', 'Office']);
});

it('retains bathroom and service spaces for exclusion and the fireplace as an orientation cue', async () => {
  const found = await labels(sheet => {
    ['Bath', 'Bathroom #2', 'Primary Bath', 'Powder Rm.', 'W.C.', 'Laundry Room', 'Butler’s Pantry', 'F/P']
      .forEach((text, i) => sheet.drawText(text, { x: 200, y: 530 - 60 * i, size: 10 }));
  });
  expect(found.map(l => l.name)).toEqual(['Bath', 'Bath 2', 'Primary Bath', 'Powder Room', 'WC', 'Laundry', 'Pantry', 'Fireplace']);
});

it('normalizes master suite, front entry, patio and utility labels for floor-specific equipment', async () => {
  const found = await labels(sheet => {
    ['Master Bedroom', 'Mstr. Bath', 'Rear Patio', 'Portico', 'Mech. Rm.', 'Equip. Rm.']
      .forEach((text, i) => sheet.drawText(text, { x: 130, y: 510 - 65 * i, size: 10 }));
  });
  expect(found.map(l => l.name)).toEqual(['Primary Bedroom', 'Primary Bath', 'Rear Patio', 'Portico', 'Mechanical Room', 'Equipment Room']);
});
