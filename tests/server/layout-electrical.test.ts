import { expect, it } from 'vitest';
import { PDFDocument, rgb } from 'pdf-lib';
import { deviceSchema } from '@shared/layout/doc';
import { defaultPlate, MAX_GANGS, plateSchema, type Plate } from '@shared/layout/plate';
import { emptyDoc, type Device } from '@shared/layout/types';
import { electricalNumbers } from '@shared/layout/electricalSchedule';
import { exportPlanPdf, EXPORT_PRESETS } from '@shared/layout/export';

const plate: Plate = { gangs: [
  { ...defaultPlate().gangs[0], color: 'White', amps: '20', gauge: '12', style: 'Matte' },
  { id: 'b', kind: 'lutron_dimmer', face: 'decora', model: 'Fixture dimmer', notes: 'Private installer instructions' },
  { id: 'c', kind: 'blank', face: 'decora' },
] };
const marker: Device = { type: 'outlet', plate, id: 'one', floorId: 'main', x: 390, y: 200, rot: 90, size: 1.5 };

it('starts with a Decora GFI and round-trips ordered legacy and Lutron configurations without inventing ratings', () => {
  expect(defaultPlate().gangs).toEqual([{ id: 'g1', kind: 'gfci', face: 'decora' }]);
  expect(deviceSchema.parse(marker)).toEqual(marker);
  for (const [kind, face] of [['standard', 'legacy'], ['lutron_switch', 'decora'], ['custom', 'other']]) {
    const input = { gangs: [{ id: 'x', kind, face }] };
    expect(plateSchema.parse(input)).toEqual(input);
  }
  expect(deviceSchema.safeParse({ ...marker, plate: undefined }).success).toBe(false);
  expect(deviceSchema.safeParse({ ...marker, type: 'tv' }).success).toBe(false);
});

it('rejects ambiguous or dangling slots and invalid plates', () => {
  const first = plate.gangs[0];
  for (const gangs of [[], [first, first], [{ ...first, kind: 'invalid' }], [{ ...first, notes: 'a'.repeat(321) }],
    Array.from({ length: MAX_GANGS+1 }, (_,i) => ({ ...first, id: String(i) }))]) {
    expect(plateSchema.safeParse({ gangs }).success).toBe(false);
  }
  const link = { itemId: 'item', revision: 'a'.repeat(32), role: 'primary', unit: 1, gangId: 'b' };
  expect(deviceSchema.safeParse({ ...marker, equipment: [link] }).success).toBe(true);
  expect(deviceSchema.safeParse({ ...marker, equipment: [{ ...link, gangId: 'gone' }] }).success).toBe(false);
});

async function exportText(tech: boolean, filtered = false, count = 1) {
  const source = await PDFDocument.create();
  source.addPage([800,600]).drawRectangle({ width: 800, height: 600, color: rgb(1, 1, 1) });
  const doc = emptyDoc();
  doc.floors.push({ id: 'main', fileId: 'base', name: 'First Floor', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 0, y: 0, scale: 1, visible: false } });
  doc.devices.push({ ...marker, floorId: 'upper', id: 'skip' });
  for (let i = 0; i < count; i++) doc.devices.push({ ...marker, id: 'p'+i, x: 50+i*20 });
  expect(electricalNumbers(doc, ['main']).get('p0')).toEqual('E2');
  const data = await exportPlanPdf(doc, 'Fixture', { ...EXPORT_PRESETS[tech ? 'tech' : 'client'],
    floorIds: ['main'], hiddenTypes: filtered ? ['outlet'] : [], labels: !tech }, () => source.save(),
  async () => { throw new Error('No logo should be needed'); });
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const text: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      text.push((await page.getTextContent()).items.map(t => 'str' in t ? t.str : '').join(' ').replace(/\s+/g, ' '));
    }
    return text;
  } finally { await task.destroy(); }
}

it('matches printed references to tech-only schedules and paginates without losing positions', async () => {
  const [plan, ...schedule] = await exportText(true, false, 26);
  expect(plan).toContain('E2');
  expect(schedule.length).toBeGreaterThan(1);
  expect(schedule[0]).toMatch(/E2 .*GFI outlet.*20 A.*12 AWG.*Lutron dimmer.*Fixture dimmer.*Blank/);
  expect(schedule.join(' ').match(/Private installer instructions/g)).toHaveLength(26);
  expect(schedule.at(-1)).toContain('E27');
  for (const copy of [await exportText(false), await exportText(true, true)]) {
    expect(copy).toHaveLength(1);
    expect(copy[0]).not.toMatch(/E2|Private installer instructions|Fixture dimmer/);
  }
});

it('links only visible technician media box icons to their saved revisions', async () => {
  const source = await PDFDocument.create();
  source.addPage([800, 600]).drawText('Plan');
  const doc = emptyDoc();
  doc.floors.push({ id: 'main', fileId: 'base', name: 'Main', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 0, y: 0, scale: 1, visible: false } });
  doc.devices.push({ type: 'media_box', id: 'b', floorId: 'main', x: 382, y: 200, rot: 90,
    size: 2, mediaBoxId: 'selected-box', mediaBoxVersion: 8 });
  for (const preset of ['tech', 'client', 'filtered']) {
    const data = await exportPlanPdf(doc, 'Fixture', { ...EXPORT_PRESETS[preset === 'client' ? 'client' : 'tech'],
      floorIds: ['main'], hiddenTypes: preset === 'filtered' ? ['media_box'] : [], appOrigin: 'https://os.example.test' },
    () => source.save(), () => Promise.reject());
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const task = getDocument({ data, verbosity: 0 });
    try {
      const page = await (await task.promise).getPage(1);
      expect((await page.getAnnotations()).map(a => a.url)).toEqual(preset === 'tech'
        ? ['https://os.example.test/rack-builder/media-boxes/selected-box?version=8'] : []);
    } finally { await task.destroy(); }
  }
});
