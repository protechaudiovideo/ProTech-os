import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { CsvError, detectDelimiter, neutralizeFormula, parseDelimited, toCsv } from '@shared/proposals/csv';
import { guessMapping, parsePriceCell, parseTaxable, prepareSheet } from '@shared/proposals/priceSheet';
import { parsePriceSheet } from '../../../server/proposals/services/catalogImport';

const enc = (s: string) => new TextEncoder().encode(s);

describe('CSV/TSV parsing', () => {
  it('handles quoted commas, escaped quotes, embedded newlines, CRLF and BOM', () => {
    const text = '﻿Name,SKU,Description\r\n"Amp, black",AMP-1,"He said ""loud""\r\nsecond line"\r\nEra 100,E10,plain\r\n';
    const rows = parseDelimited(text);
    expect(rows).toHaveLength(3);
    expect(rows[0].cells).toEqual(['Name', 'SKU', 'Description']);
    expect(rows[1].cells).toEqual(['Amp, black', 'AMP-1', 'He said "loud"\nsecond line']);
    expect(rows[1].line).toBe(2);
    expect(rows[2].line).toBe(4);
    expect(rows[2].cells).toEqual(['Era 100', 'E10', 'plain']);
  });

  it('keeps a bare inch mark inside an unquoted field', () => {
    expect(parseDelimited('Name,SKU\n65" TV,QN65\n')[1].cells).toEqual(['65" TV', 'QN65']);
  });

  it('detects tabs and parses TSV', () => {
    const text = 'Name\tSKU\tPrice\nAmp\tAMP\t$1,234.00\n';
    expect(detectDelimiter(text)).toBe('\t');
    expect(parseDelimited(text)[1].cells).toEqual(['Amp', 'AMP', '$1,234.00']);
  });

  it('rejects malformed quoting with a line number', () => {
    expect(() => parseDelimited('Name,SKU\n"unterminated,AMP\n')).toThrowError(CsvError);
    try {
      parseDelimited('Name,SKU\nok,1\n"closed"junk,2\n');
      throw new Error('should fail');
    } catch (e) {
      expect(e).toBeInstanceOf(CsvError);
      expect((e as CsvError).line).toBe(3);
    }
  });

  it('writes CSV with quoting and formula neutralization', () => {
    const csv = toCsv([
      ['=SUM(A1)', '+1', '-2', '@cmd', '\tTab', 'safe, quoted', 'say "hi"', 12.5],
    ]);
    expect(csv).toBe(`'=SUM(A1),'+1,'-2,'@cmd,'\tTab,"safe, quoted","say ""hi""",12.5\r\n`);
    expect(neutralizeFormula('\rx')).toBe("'\rx");
    // round trip through the parser
    expect(parseDelimited(csv)[0].cells[5]).toBe('safe, quoted');
  });
});

describe('price sheet mapping and validation', () => {
  it('guesses mappings from common aliases', () => {
    const m = guessMapping(['Brand', 'Part Number', 'Product Name', 'MSRP', 'Dealer Cost', 'Distributor', 'Install Hours', 'Tax', 'Photo']);
    expect(m.manufacturer).toBe(0);
    expect(m.sku).toBe(1);
    expect(m.name).toBe(2);
    expect(m.priceCents).toBe(3);
    expect(m.costCents).toBe(4);
    expect(m.supplier).toBe(5);
    expect(m.laborHours).toBe(6);
    expect(m.taxable).toBe(7);
    expect(m.imageUrl).toBe(8);
    const m2 = guessMapping(['Mfr', 'MPN', 'Name', 'List Price', 'Net', 'Vendor']);
    expect([m2.manufacturer, m2.sku, m2.priceCents, m2.costCents, m2.supplier]).toEqual([0, 1, 3, 4, 5]);
    // A lone Model column becomes the SKU.
    expect(guessMapping(['Name', 'Model']).sku).toBe(1);
  });

  it('parses currency, taxability and rejects invalid values', () => {
    expect(parsePriceCell('$1,234.50')).toBe(123_450);
    expect(parsePriceCell('99')).toBe(9_900);
    expect(parsePriceCell('0')).toBe(0);
    expect(() => parsePriceCell('-5')).toThrow();
    expect(() => parsePriceCell('12.345')).toThrow();
    expect(() => parsePriceCell('abc')).toThrow();
    expect(() => parsePriceCell('$2,000,000')).toThrow();
    for (const v of ['false', 'No', '0', 'exempt', 'Tax-Exempt']) expect(parseTaxable(v)).toBe(false);
    for (const v of ['true', 'Yes', '1', 'taxable']) expect(parseTaxable(v)).toBe(true);
    expect(() => parseTaxable('maybe')).toThrow();
  });

  it('validates rows with original row numbers, duplicates, blanks and missing prices', () => {
    const headers = ['Name', 'SKU', 'Manufacturer', 'Price', 'Cost', 'Image', 'Taxable', 'Hours'];
    const rows = [
      ['Amp', 'AMP-1', 'Sonos', '$699.00', '450', 'https://example.com/a.png', 'yes', '1.5'],
      ['', '', '', '', '', '', '', ''],
      ['Amp dup', 'amp-1', 'SONOS', '1', '', '', '', ''],
      ['No price', 'NP-1', 'Acme', '', '', '', '', ''],
      ['Bad', 'BAD-1', 'Acme', '-3', '', 'javascript:alert(1)', 'perhaps', ''],
      ['', 'NONAME', 'Acme', '1', '', '', '', ''],
      ['Zero', 'Z-1', 'Acme', '0', '0', '', 'exempt', '0'],
    ];
    const prepared = prepareSheet(rows, [2, 3, 4, 5, 6, 7, 8], guessMapping(headers), { defaultCategory: 'Audio' });
    expect(prepared.missingRequiredMappings).toEqual([]);
    expect(prepared.stats.blankRowsSkipped).toBe(1);
    expect(prepared.stats.validRows).toBe(3);
    expect(prepared.stats.missingPrice).toBe(1);
    expect(prepared.rows.map((r) => r.rowNumber)).toEqual([2, 5, 8]);
    const errRows = [...new Set(prepared.errors.map((e) => e.rowNumber))];
    expect(errRows).toEqual([4, 6, 7]);
    expect(prepared.errors.find((e) => e.rowNumber === 4)?.message).toMatch(/Duplicate of row 2/);
    // blank cells are absent (preserve existing), explicit zero is a value
    expect(prepared.rows[1].fields).toEqual({ name: 'No price', sku: 'NP-1', manufacturer: 'Acme' });
    expect(prepared.rows[2].fields).toMatchObject({ priceCents: 0, costCents: 0, taxable: false, laborHours: 0 });
    expect(prepared.rows[0].defaults).toEqual({ category: 'Audio' });
  });

  it('reports missing required mappings', () => {
    const prepared = prepareSheet([['x']], [2], { name: 0 });
    expect(prepared.missingRequiredMappings).toEqual(['sku']);
    expect(prepared.rows).toHaveLength(0);
  });
});

describe('server file parsing', () => {
  it('parses CSV and TSV files with BOM', async () => {
    const r = await parsePriceSheet('sheet.csv', enc('﻿Name,SKU\r\nAmp,AMP\r\n\r\nEra,E10\r\n'));
    expect(r.format).toBe('csv');
    expect(r.headers).toEqual(['Name', 'SKU']);
    expect(r.rows).toEqual([
      ['Amp', 'AMP'],
      ['Era', 'E10'],
    ]);
    expect(r.rowNumbers).toEqual([2, 4]);
    const t = await parsePriceSheet('sheet.tsv', enc('Name\tSKU\nAmp\tAMP\n'));
    expect(t.format).toBe('tsv');
  });

  it('reports malformed CSV clearly', async () => {
    await expect(parsePriceSheet('bad.csv', enc('Name,SKU\n"open,1\n'))).rejects.toMatchObject({ status: 422 });
  });

  it('reads literal XLSX values from the first worksheet only', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Prices');
    ws.addRow(['Name', 'SKU', 'Price', 'Taxable']);
    ws.addRow(['Amp', 'AMP', 699, true]);
    ws.addRow(['Era 100', 'E10', '$249.00', 'no']);
    const other = wb.addWorksheet('Ignored');
    other.addRow(['Should', 'Not', 'Appear']);
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    const r = await parsePriceSheet('prices.xlsx', buf);
    expect(r.format).toBe('xlsx');
    expect(r.sheetName).toBe('Prices');
    expect(r.headers).toEqual(['Name', 'SKU', 'Price', 'Taxable']);
    expect(r.rows).toEqual([
      ['Amp', 'AMP', '699', 'true'],
      ['Era 100', 'E10', '$249.00', 'no'],
    ]);
  });

  it('rejects XLSX formula cells without evaluating them', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Prices');
    ws.addRow(['Name', 'SKU', 'Price']);
    ws.addRow(['Amp', 'AMP', 699]);
    ws.getCell('C3').value = { formula: 'C2*2', result: 1398 } as ExcelJS.CellFormulaValue;
    ws.getCell('A3').value = 'Twice';
    ws.getCell('B3').value = 'TW';
    const buf = new Uint8Array(await wb.xlsx.writeBuffer());
    await expect(parsePriceSheet('prices.xlsx', buf)).rejects.toMatchObject({ status: 422, message: expect.stringMatching(/formula.*C3/) });
  });

  it('rejects unsupported formats and oversize files', async () => {
    await expect(parsePriceSheet('macro.xlsm', enc('PK'))).rejects.toMatchObject({ status: 422 });
    await expect(parsePriceSheet('image.png', enc('abc'))).rejects.toMatchObject({ status: 422 });
    await expect(parsePriceSheet('big.csv', new Uint8Array(10 * 1024 * 1024 + 1))).rejects.toMatchObject({ status: 413 });
  });

  it('enforces the 10,000 row limit', async () => {
    const lines = ['Name,SKU', ...Array.from({ length: 10_001 }, (_, i) => `P${i},S${i}`)];
    await expect(parsePriceSheet('many.csv', enc(lines.join('\n')))).rejects.toMatchObject({ status: 422, message: expect.stringMatching(/limit is 10,000/) });
  });
});
