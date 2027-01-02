// A point-in-time copy of the same structured ledger served by Account Balances.
// Never total the document lists: one purchase can have both an order and an invoice.
import ExcelJS from 'exceljs';
import { inArray } from 'drizzle-orm';
import { SITE_IDS, SITE_NAMES, type SiteData } from '@shared/balances/types';
import { balanceSites } from '@shared/schema';
import type { Db } from '../db';
import { ledgerRows } from './mail-rows';
import { partnerSnapshot } from './partner-sync';

const money = '"$"#,##0.00;[Red]("$"#,##0.00);"$"0.00';
const day = 'mmm d, yyyy';
const stamp = 'mmm d, yyyy hh:mm';
const dollars = (cents?: number | null) => cents != null && Number.isSafeInteger(cents) ? cents / 100 : null;
function date(value?: string | null) {
  if (!value) return null;
  const when = new Date(value);
  return Number.isFinite(when.getTime()) ? when : null;
}

type Column = [label: string, width: number, format?: string];
const vendor: Column = ['Distributor', 29];
const amount: Column = ['Amount', 18, money];
const related: Column = ['Related documents', 36];
const status: Column = ['Status', 27];
const dated: Column = ['Date', 18, day];
const due: Column = ['Due date', 18, day];
const reference: Column = ['Document', 24];

function sheet(book: ExcelJS.Workbook, title: string, note: string, columns: Column[], color = '12685F') {
  const page = book.addWorksheet(title, {
    properties: { tabColor: { argb: 'FF' + color } },
    views: [{ state: 'frozen', xSplit: 1, ySplit: 3, showGridLines: false }],
    pageSetup: { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: '1:3' },
  });
  page.columns = columns.map(([, width]) => ({ width }));
  for (const [index, label] of [title, note].entries()) {
    const row = page.addRow([label]);
    page.mergeCells(row.number, 1, row.number, columns.length);
    row.height = index ? 29 : 32;
    const cell = row.getCell(1);
    cell.font = { name: 'Calibri', size: index ? 11 : 16, bold: !index, color: { argb: index ? 'FF294660' : 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: index ? 'FFE7F1F7' : 'FF162F49' } };
    cell.alignment = { vertical: 'middle', indent: 1, wrapText: true };
  }
  const header = page.addRow(columns.map(([label]) => label));
  header.height = 24;
  header.eachCell(cell => {
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + color } };
    cell.alignment = { vertical: 'middle', indent: 1, horizontal: 'left' };
  });
  return (values: ExcelJS.CellValue[]) => {
    const row = page.addRow(values);
    let lines = 1;
    columns.forEach(([, width, format], i) => {
      const cell = row.getCell(i + 1);
      if (format) cell.numFmt = format;
      if (typeof cell.value === 'string') lines = Math.max(lines, Math.ceil(cell.value.length / (width - 4)));
      cell.alignment = { vertical: 'middle', horizontal: format === money ? 'right' : 'left', indent: 1, wrapText: !format };
      cell.font = { name: 'Calibri', size: 11, bold: title === 'Balances' && i === 1, color: { argb: 'FF18354E' } };
      if (row.number % 2 === 0) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2F7FA' } };
    });
    row.height = Math.min(400, lines * 16 + 8);
  };
}

async function readLedger(db: Db) {
  const sites = await db.select({ id: balanceSites.id, data: balanceSites.data }).from(balanceSites)
    .where(inArray(balanceSites.id, [...SITE_IDS]));
  const out = [];
  for (const id of SITE_IDS) {
    const snapshot = await partnerSnapshot(db, id);
    // Pre-migration portal rows can still exist before the first successful email scan.
    const data = snapshot.lastSyncAt ? sites.find(s => s.id === id)?.data as SiteData | undefined : undefined;
    const rows = snapshot.lastSyncAt ? await ledgerRows(db, id) : [];
    out.push({ name: SITE_NAMES[id], snapshot, data, rows });
  }
  return out;
}

export async function mailWorkbook(db: Db): Promise<Buffer> {
  // A scan may finish during export. Read its metadata and documents in one snapshot,
  // then release the database connection before formatting or compressing the file.
  const sites = await db.transaction(readLedger, { isolationLevel: 'repeatable read', accessMode: 'read only' });
  const book = new ExcelJS.Workbook();
  book.creator = 'ProTech OS';
  book.title = 'Distributor email ledger';
  const balances = sheet(book, 'Balances',
    'Saved email estimates in USD. Blank amounts are unknown. Check Review before relying on a balance. Download again for changes.',
    [vendor, ['Net estimate', 20, money], ['Available credit', 22, money], ['Credit limit', 18, money], ['Basis', 20], ['As of', 18, day], ['Latest document', 22, day], ['Last sync (UTC)', 25, stamp], status], '205B95');
  const open = sheet(book, 'Open invoices',
    'Open items where known. Unallocated payments or credits can make the net estimate differ from these balances.',
    [vendor, ['Invoice', 24], ['Issued', 18, day], due, ['Invoice total', 20, money], ['Open amount', 20, money]]);
  const purchases = sheet(book, 'Purchases',
    'Orders and invoices can describe the same purchase. Only invoice balances affect the estimate. Amounts are document totals.',
    [vendor, dated, ['Type', 16], reference, amount, due, related, status]);
  const returns = sheet(book, 'RMAs and credits',
    'An RMA authorizes a return. Only a confirmed credit reduces the balance. Credit amounts are shown as positive values.',
    [vendor, dated, ['Type', 16], ['RMA', 22], reference, ['Credit', 18, money], related, status], '755694');
  const payments = sheet(book, 'Payments',
    'Payment evidence from email. Check Review for possible overlap or incomplete receipts. This sheet does not initiate payments.',
    [vendor, dated, reference, amount, related, status], '755694');
  const statements = sheet(book, 'Statements',
    'Each balance is a snapshot. The latest applicable statement replaces earlier totals.',
    [vendor, dated, reference, ['Balance', 18, money], status], '205B95');
  const review = sheet(book, 'Review',
    'Check the source document for missing details. A flagged message alone does not confirm a payment or a credit.',
    [vendor, dated, ['Source', 23], ['What to check', 82]], '965318');

  for (const { name, snapshot, data, rows } of sites) {
    const synced = date(snapshot.lastSyncAt);
    const stale = synced && Date.now() - synced.getTime() > 36 * 60 * 60 * 1000;
    const issues = synced ? [...snapshot.warnings] : [];
    if (snapshot.syncError) issues.unshift('The latest scan failed. Check the connection in Account Balances.');
    if (!synced) issues.push('Waiting for the first successful Gmail scan.');
    else if (stale) issues.push('The last successful Gmail scan was more than 36 hours ago.');
    if (synced && data?.balanceDueCents == null) issues.push('There is no reliable opening balance yet.');
    const state = snapshot.syncError ? 'Sync failed' : !synced ? 'Waiting for sync' : stale ? 'Stale' :
      issues.length || rows.some(row => row.kind === 'review' || row.status === 'Needs review') ? 'See Review' : 'Synced';
    balances([name, dollars(data?.balanceDueCents), dollars(data?.availableCreditCents), dollars(data?.creditLimitCents),
      !synced ? null : snapshot.statementDate ? 'Statement' : snapshot.openingBalanceDate ? 'Opening balance' : null,
      synced && date(snapshot.statementDate ?? snapshot.openingBalanceDate), synced && date(snapshot.latestDocumentDate), synced, state]);
    for (const issue of issues) review([name, synced, 'Account', issue]);
    if (synced && snapshot.portalCheck) {
      const check = snapshot.portalCheck;
      review([name, date(check.date), 'Reconciliation', check.count + ' invoices were closed by a portal comparison. No additional payment is implied.']);
    }
    for (const item of data?.invoices ?? []) {
      if (item.balanceCents != null && item.balanceCents > 0) {
        open([name, item.invoiceNumber, date(item.issueDate), date(item.dueDate), dollars(item.amountCents), dollars(item.balanceCents)]);
      }
    }
    for (const row of rows) {
      const when = date(row.date);
      const links = row.related.join(', ');
      const value = dollars(row.amountCents);
      if (row.kind === 'invoice' || row.kind === 'order') {
        purchases([name, when, row.kind === 'invoice' ? 'Invoice' : 'Order', row.reference, value, date(row.dueDate), links, row.status]);
      } else if (row.kind === 'credit' || row.kind === 'rma') {
        const rma = row.kind === 'rma';
        returns([name, when, rma ? 'RMA' : 'Credit', row.rmaNumber ?? (rma ? row.reference : null), row.reference, rma ? null : value, links, row.status]);
      } else if (row.kind === 'payment') {
        payments([name, when, row.reference, value, links, row.status]);
      } else if (row.kind === 'statement') {
        statements([name, when, row.reference, value, row.status]);
      }
      if (row.kind === 'review' || row.status === 'Needs review') review([name, when, row.reference, row.status]);
    }
  }
  for (const page of book.worksheets) {
    page.autoFilter = { from: { row: 3, column: 1 }, to: { row: page.rowCount, column: page.columnCount } };
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}
