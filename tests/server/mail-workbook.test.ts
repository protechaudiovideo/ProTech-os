import ExcelJS from 'exceljs';
import { beforeEach, expect, it, vi } from 'vitest';
import { balanceSites } from '@shared/schema';
import { getDb } from '../../server/db';
import { mailWorkbook } from '../../server/balances/mail-workbook';
import { ledgerRows } from '../../server/balances/mail-rows';
import { partnerSnapshot } from '../../server/balances/partner-sync';

vi.mock('../../server/balances/mail-rows', () => ({ ledgerRows: vi.fn() }));
vi.mock('../../server/balances/partner-sync', () => ({ partnerSnapshot: vi.fn() }));

const db = getDb();
const snapshot = {
  lastSyncAt: new Date().toISOString(), warnings: [], syncError: null,
  latestDocumentDate: '2026-12-18', lastPaymentDate: null, statementDate: '2026-12-01',
  invoiceCount: 1, paymentCount: 0,
};
const base = {
  date: '2026-12-18', dueDate: null, related: [], rmaNumber: null, amountCents: 12345,
};
async function exported() {
  const book = new ExcelJS.Workbook();
  const bytes = await mailWorkbook(db);
  await book.xlsx.load(Uint8Array.from(bytes).buffer);
  return book;
}

beforeEach(async () => {
  vi.resetAllMocks();
  await db.delete(balanceSites);
});

it('keeps balances separate from document totals and exports filterable typed rows without private fields', async () => {
  await db.insert(balanceSites).values([
    {
      id: 'snapav',
      data: {
        balanceDueCents: 10000, availableCreditCents: 990000, creditLimitCents: 1000000,
        invoices: [
          { invoiceNumber: 'INV-1', reference: 'PRIVATE PO', issueDate: base.date, dueDate: '2027-01-17', amountCents: 12345, balanceCents: 12345 },
          { invoiceNumber: 'CLOSED', amountCents: 4200, balanceCents: 0 },
        ],
        paymentMethods: [{ rawValue: 'PRIVATE CARD' }],
      },
    },
    { id: 'snapone', data: { balanceDueCents: 0, invoices: [] } },
    { id: 'origin', data: { balanceDueCents: -2500, invoices: [] } },
  ]);
  vi.mocked(partnerSnapshot).mockImplementation(async (_, id) => id === 'origin'
    ? { ...snapshot, statementDate: null, openingBalanceDate: '2026-12-17' } : snapshot);
  vi.mocked(ledgerRows).mockImplementation(async (_, id) => id !== 'snapav' ? [] : [
    { ...base, kind: 'order', reference: 'SO-1', status: 'Invoiced', related: ['INV-1'] },
    { ...base, kind: 'invoice', reference: 'INV-1', status: 'Issued', dueDate: '2027-01-17' },
    { ...base, kind: 'rma', reference: 'RA-9', status: 'Credit issued', rmaNumber: 'RA-9', amountCents: null },
    { ...base, kind: 'credit', reference: 'CM-1', status: 'Issued', rmaNumber: 'RA-9', amountCents: 2345 },
    { ...base, kind: 'payment', reference: 'Payment receipt', status: 'Receipt', amountCents: 4200 },
    { ...base, kind: 'statement', reference: 'Statement', status: 'Statement balance', amountCents: 0 },
    { ...base, kind: 'review', reference: 'Review email', status: 'Needs review', amountCents: null },
  ]);
  const book = await exported();
  const summary = book.getWorksheet('Balances')!;
  expect(summary.getColumn('B').values.slice(4)).toEqual([100, 0, -25]);
  expect(summary.getCell('E6').value).toBe('Opening balance');
  expect(summary.getCell('F6').value).toEqual(new Date('2026-12-17'));
  expect(summary.getCell('I4').value).toBe('See Review');
  expect(book.getWorksheet('Open invoices')!.rowCount).toBe(4);
  expect(book.getWorksheet('Open invoices')!.getCell('F4').value).toBe(123.45);
  const purchases = book.getWorksheet('Purchases')!;
  expect(purchases.autoFilter).toBe('A3:H5');
  expect(purchases.getCell('G4').value).toBe('INV-1');
  expect(purchases.getCell('F5').value).toEqual(new Date('2027-01-17'));
  const credits = book.getWorksheet('RMAs and credits')!;
  expect(credits.getCell('F4').value).toBeNull();
  expect(credits.getCell('F5').value).toBe(23.45);
  expect(credits.getCell('D5').value).toBe('RA-9');
  expect(book.getWorksheet('Payments')!.getCell('D4').value).toBe(42);
  expect(book.getWorksheet('Statements')!.getCell('D4').value).toBe(0);
  expect(book.getWorksheet('Review')!.getCell('D4').value).toBe('Needs review');
  expect(JSON.stringify(book.worksheets.map(s => s.getSheetValues()))).not.toMatch(/PRIVATE|CLOSED/);
});

it('hides portal values until a successful Gmail scan and labels retained data after a failure', async () => {
  await db.insert(balanceSites).values([
    { id: 'snapav', data: { balanceDueCents: 12300, invoices: [{ invoiceNumber: 'OLD', balanceCents: 12300 }] } },
    { id: 'origin', data: { balanceDueCents: 9900, invoices: [] } },
  ]);
  vi.mocked(partnerSnapshot).mockImplementation(async (_, id) =>
    ({ ...snapshot, lastSyncAt: id === 'origin' ? snapshot.lastSyncAt : null, syncError: 'PRIVATE diagnostics' }));
  vi.mocked(ledgerRows).mockResolvedValue([]);
  const book = await exported();
  expect(ledgerRows).toHaveBeenCalledTimes(1);
  const balances = book.getWorksheet('Balances')!;
  expect(balances.getCell('B4').value).toBeNull();
  expect(balances.getCell('E4').value).toBeNull();
  expect(balances.getCell('B6').value).toBe(99);
  expect(balances.getCell('I6').value).toBe('Sync failed');
  expect(JSON.stringify(book.worksheets.map(s => s.getSheetValues()))).not.toMatch(/PRIVATE|OLD/);
});
