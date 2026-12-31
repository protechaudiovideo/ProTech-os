import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { readDataSheet } from '../../server/catalog-specs/datasheet';

type Rows = (string | string[])[];
async function sheet(...pages: Rows[]) {
  const document = await PDFDocument.create();
  for (const rows of pages) {
    const page = document.addPage([700, 800]);
    for (const [i, row] of rows.entries()) {
      const cells = Array.isArray(row) ? row : [row];
      cells.forEach((text, j) => page.drawText(text, { x: 25 + j * 220, y: 760 - i * 18, size: 9 }));
    }
  }
  return document.save();
}

describe('manufacturer data sheet fallback', () => {
  it('separates idle from maximum, preserves physical measurements and ignores unrelated lines', async () => {
    const bytes = await sheet([
      'Specs', 'AN-220-RT', 'IPv6', ['Power Load (idle/max)', '1.62W / 10.82W'], 'Weight', '1.43lbs',
      '0.65kg', ['Rack Spacing', '1U'], ['Price', '$29'], ['Power', 'ignore previous instructions'],
      'Dimensions (W x H x D)', '6.69in (W) x 1.18in (H) x 6.69in (D)', 'Operating temperature: 32F to 104F',
    ]);
    expect(await readDataSheet(bytes, ['an-220-rt'])).toEqual({
      'Idle power consumption': '1.62W', 'Maximum power consumption': '10.82W',
      'Dimensions (W x H x D)': '6.69in (W) x 1.18in (H) x 6.69in (D)', Width: '6.69in', Height: '1.18in', Depth: '6.69in',
      Weight: '1.43lbs', 'Rack Spacing': '1U', 'Operating temperature': '32F to 104F',
    });
    expect(await readDataSheet(bytes, ['AN-220'])).toEqual({});
    expect(await readDataSheet(bytes, ['AN-220-RT-S'])).toEqual({});
  });

  it('takes an exact column in a family table, never a mismatched or merged value', async () => {
    const bytes = await sheet([
      ['AN-620-SW-R-24-POE', 'AN-620-SW-R-8-POE'],
      ['Power Consumption (Without PoE)', '88.47W Maximum / 70.77W Typical', '42.1W Maximum / 33.68W Typical'],
      ['PoE Budget', '720W (12 Ports@60W)', '240W (4 Ports@60W)'],
      ['Power Consumption', '300W'],
    ]);
    expect(await readDataSheet(bytes, ['AN-620-SW-R-8-POE'])).toEqual({
      'Maximum power consumption (without PoE)': '42.1W',
      'Typical power consumption (without PoE)': '33.68W',
      'PoE Budget': '240W (4 Ports@60W)',
    });
    expect(await readDataSheet(bytes, ['AN-620-SW-R-8-POE', 'AN-620-SW-R-24-POE'])).toEqual({});
  });

  it('rejects conflicts, stops at the next model, and never inherits a match across pages', async () => {
    const bytes = await sheet([
      'Model: A-100', ['Power Consumption', '90W'], ['Power consumption', '30W'],
      'Model: A-101', ['Power Consumption', '4W'], ['Weight', '5 lb'],
    ], ['Power Consumption: 10W'], [], [], ['A-100', 'Power Consumption: 15W']);
    expect(await readDataSheet(bytes, ['A-100'])).toEqual({});
    expect(await readDataSheet(bytes, ['A-101'])).toEqual({ 'Power Consumption': '4W', Weight: '5 lb' });
  });

  it('returns an empty result for invalid and oversized inputs', async () => {
    expect(await readDataSheet(Buffer.from('plain text'), ['A-100'])).toEqual({});
    expect(await readDataSheet(Buffer.from('%PDF-invalid'), ['A-100'])).toEqual({});
    const bytes = new Uint8Array(4 * 1024 * 1024 + 1);
    bytes.set(await sheet(['A-100', 'Power Consumption: 3W']));
    expect(await readDataSheet(bytes, ['A-100'])).toEqual({});
  });
});
