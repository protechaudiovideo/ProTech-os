import ExcelJS from 'exceljs';
import { z } from 'zod';
import { LIMITS, PRICING_STATUSES } from '@shared/proposals/constants';
import { CsvError, detectDelimiter, isBlankRecord, parseDelimited, toCsv, type CsvCell } from '@shared/proposals/csv';
import { centsToInput } from '@shared/proposals/money';
import { TEMPLATE_HEADERS, type ImportPreview as Preview } from '@shared/proposals/priceSheet';
import { httpsUrlSchema, idSchema, imageUrlSchema, laborHoursSchema, type Product, type ProductInput } from '@shared/proposals/schemas';
import type { AppContext, Principal } from '../context';
import { tx } from '../db';
import { AppError, fromZod, invalid, notFound, tooLarge } from '../http/errors';
import { newId } from '../ids';
import { catalogIdentity, normalizePart, partKey } from '@shared/proposals/catalogIdentity';
import { CLIENT_SUPPLIED, PER_QUOTE } from '@shared/proposals/catalogPricing';
import { isExcluded } from './catalogExclusions';
import { pricedInput, quoteLabor, upsertProduct } from './catalog';
import { mapProduct, type ProductRow } from './repo';

// ---------------------------------------------------------------------------
// Batch upsert (POST /api/catalog)
// ---------------------------------------------------------------------------

const cents = z.int().min(0).max(LIMITS.unitCentsMax);
/** Each entry carries only the fields actually supplied; presence is the update mask. */
export const catalogEntrySchema = z
  .object({
    id: idSchema.optional(),
    expectedUpdatedAt: z.string().max(64).optional(),
    name: z.string().trim().min(1).max(LIMITS.name).optional(),
    sku: z.string().trim().min(1, 'SKU is required').max(LIMITS.sku),
    manufacturer: z.string().trim().max(LIMITS.name).optional(),
    model: z.string().trim().max(LIMITS.sku).optional(),
    category: z.string().trim().max(LIMITS.group).optional(),
    priceCents: cents.optional(),
    costCents: cents.optional(),
    laborHours: laborHoursSchema.optional(),
    taxable: z.boolean().optional(),
    description: z.string().max(LIMITS.description).optional(),
    imageUrl: imageUrlSchema.optional(),
    sourceUrl: httpsUrlSchema.optional(),
    supplier: z.string().trim().max(LIMITS.name).optional(),
    supplierSku: z.string().trim().max(LIMITS.sku).optional(),
    unit: z.string().trim().max(40).optional(),
    pricingStatus: z.enum(PRICING_STATUSES).optional(),
    /** Applied only when this entry creates a new product. */
    defaults: z.object({ category: z.string().trim().max(LIMITS.group).optional(), supplier: z.string().trim().max(LIMITS.name).optional() }).optional(),
    /** Original spreadsheet row number, used in error messages. */
    rowNumber: z.int().min(1).max(1_000_000).optional(),
  })
  .strict();
export type CatalogEntry = z.infer<typeof catalogEntrySchema>;

export const catalogBatchSchema = z.object({
  products: z.array(catalogEntrySchema).min(1, 'Send at least one product').max(LIMITS.catalogBatch, `At most ${LIMITS.catalogBatch} products per request`),
  importName: z.string().trim().min(1).max(180).optional(),
  importId: idSchema.optional(),
  /** When false, prices are stored but not treated as approved selling prices. Default true. */
  pricesReviewed: z.boolean().optional(),
  updatePrices: z.boolean().optional(),
  preview: z.boolean().optional(),
  /** Marks the import run complete after this batch. */
  final: z.boolean().optional(),
  /** Total data rows in the sheet (history metadata). */
  totalRows: z.int().min(0).max(LIMITS.priceSheetRows).optional(),
});

const PRODUCT_FIELDS = ['name', 'sku', 'manufacturer', 'model', 'category', 'priceCents', 'costCents', 'laborHours', 'taxable', 'description', 'imageUrl', 'sourceUrl', 'supplier', 'supplierSku', 'unit', 'pricingStatus'] as const;

export interface BatchResult {
  added: number;
  updated: number;
  products: Product[];
  skipped?: number;
  preview?: Preview[];
  importId: string | null;
}

/** Preview and apply share the same decision. Only reviewed prices can replace catalog fields. */
export function planImportRow(entry: CatalogEntry, candidates: ProductRow[], updatePrices: boolean, pricesReviewed: boolean): Preview {
  const result: Preview = { rowNumber: entry.rowNumber ?? 0 };
  const skip = (reason: string) => ({ ...result, skip: reason });
  const identity = catalogIdentity(entry.manufacturer, entry.sku);
  if (identity.retired) return skip(`Merged into ${identity.manufacturer} · ${identity.sku}`);
  const matches = candidates.filter(r => entry.id ? r.id === entry.id : entry.manufacturer
    ? partKey(r.manufacturer, r.sku) === partKey(entry.manufacturer, entry.sku)
    : normalizePart(r.sku) === normalizePart(entry.sku));
  if (entry.id && !matches.length) throw notFound('Product');
  if (matches.length > 1) throw invalid(`SKU "${entry.sku}" matches several products. Add the manufacturer.`);
  if (!matches.length) {
    if (isExcluded(entry.manufacturer, entry.sku)) return skip('Removed from the catalog');
    if (entry.expectedUpdatedAt) throw invalid('Product removed. Preview the sheet again.');
    return result;
  }
  const p = mapProduct(matches[0]);
  if (entry.expectedUpdatedAt && entry.expectedUpdatedAt !== p.updatedAt) throw invalid('Product changed. Preview the sheet again.');
  if (normalizePart(p.sku) !== normalizePart(entry.sku) ||
      (entry.manufacturer && partKey(entry.manufacturer, entry.sku) !== partKey(p.manufacturer, p.sku))) return skip('Product ID and part do not agree');
  result.match = { id: p.id, updatedAt: p.updatedAt, name: p.name, costCents: p.costCents, priceCents: p.priceCents, pricingStatus: p.pricingStatus };
  if (!updatePrices || !pricesReviewed) return skip('Existing listing protected');
  if (p.supplier === CLIENT_SUPPLIED || p.unit === PER_QUOTE) return skip('Special pricing protected');
  if (entry.priceCents === undefined && entry.costCents === undefined) return skip('No price or cost supplied');
  const next = pricedInput({ ...p, costCents: entry.costCents ?? p.costCents, priceCents: entry.priceCents ?? p.priceCents,
    pricingStatus: entry.priceCents ? 'verified' : p.pricingStatus });
  if (next.priceCents === 0 || next.pricingStatus === 'needs_price' && p.pricingStatus !== 'needs_price') return skip('Check price and cost in the catalog');
  if (next.priceCents === p.priceCents && next.costCents === p.costCents && next.pricingStatus === p.pricingStatus) return skip('Unchanged');
  return { ...result, costCents: next.costCents, priceCents: next.priceCents, pricingStatus: next.pricingStatus };
}

export async function importBatch(ctx: AppContext, p: Principal, body: unknown): Promise<BatchResult> {
  const parsed = catalogBatchSchema.safeParse(body);
  if (!parsed.success) throw fromZod(parsed.error, 'The catalog batch is invalid.');
  const { products, importName, importId, pricesReviewed = true, updatePrices = false, preview = false, final, totalRows } = parsed.data;
  const now = ctx.clock.now().toISOString();
  try {
    return tx(ctx.db, async () => {
      const candidates = await ctx.db.prepare(
        'SELECT * FROM products WHERE tenant_id = ? AND (sku_norm = ANY(?) OR id = ANY(?))',
      ).all<ProductRow>(p.tenantId, products.map(r => normalizePart(r.sku)), products.map(r => r.id).filter(Boolean));
      const plans = products.map((entry, i) => {
        try { return planImportRow(entry, candidates, updatePrices, pricesReviewed); }
        catch (e) {
          if (e instanceof AppError) {
            const where = entry.rowNumber ? `Row ${entry.rowNumber}` : `Item ${i + 1}`;
            if (preview) return { rowNumber: entry.rowNumber ?? 0, skip: e.message } as Preview;
            throw new AppError(e.status, e.code, `${where}: ${e.message}`, e.extra);
          }
          throw e;
        }
      });
      if (preview) return { added: 0, updated: 0, products: [], importId: null, preview: plans };
      let runId: string | null = null;
      if (importId) {
        const run = await ctx.db.prepare('SELECT id FROM catalog_imports WHERE tenant_id = ? AND id = ?').get(p.tenantId, importId);
        if (!run) throw notFound('Import run');
        runId = importId;
      } else if (importName) {
        runId = newId('imp');
        await ctx.db
          .prepare("INSERT INTO catalog_imports (id, tenant_id, name, status, added, updated, batches, row_count, created_at, updated_at) VALUES (?,?,?,'running',0,0,0,?,?,?)")
          .run(runId, p.tenantId, importName, totalRows ?? 0, now, now);
      }
      let added = 0;
      let updated = 0;
      const out: Product[] = [];
      const seen = new Set<string>();
      for (const [i, entry] of products.entries()) {
        const where = entry.rowNumber ? `Row ${entry.rowNumber}` : `Item ${i + 1}`;
        try {
          const plan = plans[i];
          if (plan.skip) {
            const prior = candidates.find(r => r.id === plan.match?.id);
            if (prior) out.push(mapProduct(prior));
            continue;
          }
          const existing = plan.match;
          const isNew = !existing;
          const key = existing?.id ?? partKey(entry.manufacturer, entry.sku);
          if (seen.has(key)) throw invalid('Duplicate listing. Preview the sheet again.');
          seen.add(key);
          const raw: Record<string, unknown> = {};
          const present = new Set<string>();
          if (existing) {
            if (!entry.expectedUpdatedAt || entry.id !== existing.id) throw invalid('Preview the sheet before updating prices.');
            raw.id = existing.id;
            raw.sku = entry.sku;
            for (const f of ['priceCents', 'costCents', 'pricingStatus'] as const) {
              raw[f] = plan[f];
              present.add(f);
            }
          } else {
            for (const f of PRODUCT_FIELDS) {
              if (entry[f] !== undefined) {
                raw[f] = entry[f];
                present.add(f);
              }
            }
          }
          if (isNew && entry.defaults) {
            for (const [k, v] of Object.entries(entry.defaults)) {
              if (v && !present.has(k)) {
                raw[k] = v;
                present.add(k);
              }
            }
          }
          if (!pricesReviewed) {
            // Unreviewed prices never approve a product: new rows need a price review,
            // existing rows keep whatever approval status they already had.
            raw.pricingStatus = 'needs_price';
            present.add('pricingStatus');
          }
          if (isNew && !present.has('name')) throw invalid('A product name is required for new products.');
          const { product, added: wasAdded } = await upsertProduct(ctx.db, p.tenantId, raw as Partial<ProductInput> & { sku: string }, present, now, isNew);
          if (wasAdded) added++;
          else updated++;
          out.push(product);
        } catch (e) {
          if (e instanceof AppError) {
            throw new AppError(e.status, e.code, `${where}: ${e.message}`, { ...e.extra, issues: e.extra.issues?.map((iss) => ({ ...iss, path: `${where}${iss.path ? `.${iss.path}` : ''}` })) });
          }
          throw e;
        }
      }
      if (runId) {
        await ctx.db
          .prepare(
            `UPDATE catalog_imports SET added = added + ?, updated = updated + ?, batches = batches + 1, status = ?, updated_at = ?,
               row_count = CASE WHEN ? > 0 THEN ? ELSE row_count END WHERE tenant_id = ? AND id = ?`,
          )
          .run(added, updated, final ? 'completed' : 'running', now, totalRows ?? 0, totalRows ?? 0, p.tenantId, runId);
      }
      if (final && runId) {
        const run = await ctx.db.prepare('SELECT name, added, updated FROM catalog_imports WHERE id = ?').get(runId) as { name: string; added: number; updated: number };
        await ctx.db
          .prepare("INSERT INTO activity (tenant_id, at, kind, text, ref_type, ref_id) VALUES (?,?,'catalog.import',?,'catalog','')")
          .run(p.tenantId, now, `Imported price sheet ${run.name}: ${run.added} added, ${run.updated} updated`);
        await ctx.db
          .prepare('DELETE FROM activity WHERE tenant_id = ? AND id NOT IN (SELECT id FROM activity WHERE tenant_id = ? ORDER BY id DESC LIMIT ?)')
          .run(p.tenantId, p.tenantId, LIMITS.activity);
      }
      return { added, updated, skipped: products.length - added - updated, products: out, importId: runId };
    });
  } catch (e) {
    // The failed batch rolled back entirely. Record that the run is partial so history shows it.
    if (!preview && importId) {
      await ctx.db.prepare("UPDATE catalog_imports SET status = 'partial', updated_at = ? WHERE tenant_id = ? AND id = ?").run(now, p.tenantId, importId);
    }
    throw e;
  }
}

export interface ImportRun {
  id: string;
  name: string;
  status: 'running' | 'completed' | 'partial';
  added: number;
  updated: number;
  batches: number;
  rowCount: number;
  createdAt: string;
  updatedAt: string;
}

export async function listImports(ctx: AppContext, tenantId: string, limit = 50): Promise<ImportRun[]> {
  return (
    await ctx.db.prepare('SELECT * FROM catalog_imports WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?').all(tenantId, limit) as {
      id: string;
      name: string;
      status: ImportRun['status'];
      added: number;
      updated: number;
      batches: number;
      row_count: number;
      created_at: string;
      updated_at: string;
    }[]
  ).map((r) => ({ id: r.id, name: r.name, status: r.status, added: r.added, updated: r.updated, batches: r.batches, rowCount: r.row_count, createdAt: r.created_at, updatedAt: r.updated_at }));
}

// ---------------------------------------------------------------------------
// Price-sheet file parsing (POST /api/catalog/parse)
// ---------------------------------------------------------------------------

export interface ParsedSheet {
  format: 'csv' | 'tsv' | 'xlsx';
  sheetName?: string;
  headers: string[];
  rows: string[][];
  /** Original spreadsheet row number for each entry in rows. */
  rowNumbers: number[];
  rowCount: number;
  headerRow: number;
}

function isZip(bytes: Uint8Array) {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

function finishTable(records: { line: number; cells: string[] }[], format: ParsedSheet['format'], sheetName?: string): ParsedSheet {
  const headerIdx = records.findIndex((r) => !isBlankRecord(r.cells));
  if (headerIdx < 0) throw invalid('The file has no header row or data.');
  const header = records[headerIdx];
  const headers = header.cells.map((h) => h.trim());
  while (headers.length && headers[headers.length - 1] === '') headers.pop();
  if (!headers.length) throw invalid('The header row is empty.');
  const dataRecords = records.slice(headerIdx + 1).filter((r) => !isBlankRecord(r.cells));
  if (dataRecords.length > LIMITS.priceSheetRows) {
    throw invalid(`The sheet has ${dataRecords.length.toLocaleString()} product rows; the limit is ${LIMITS.priceSheetRows.toLocaleString()}. Split it into smaller files.`);
  }
  if (dataRecords.length === 0) throw invalid('The sheet has a header row but no product rows.');
  return {
    format,
    sheetName,
    headers,
    rows: dataRecords.map((r) => r.cells.slice(0, Math.max(headers.length, r.cells.length)).map((c) => c ?? '')),
    rowNumbers: dataRecords.map((r) => r.line),
    rowCount: dataRecords.length,
    headerRow: header.line,
  };
}

export function parseDelimitedFile(text: string, filename: string): ParsedSheet {
  const lower = filename.toLowerCase();
  const delimiter = lower.endsWith('.tsv') || lower.endsWith('.tab') ? '\t' : detectDelimiter(text);
  try {
    const records = parseDelimited(text, delimiter);
    return finishTable(records, delimiter === '\t' ? 'tsv' : 'csv');
  } catch (e) {
    if (e instanceof CsvError) throw invalid(e.message, [{ path: `line ${e.line}`, message: e.message }]);
    throw e;
  }
}

function cellText(cell: ExcelJS.Cell): string {
  const v = cell.value as unknown;
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? String(v) : '';
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map((t) => t.text).join('');
    if (typeof o.text === 'string') return o.text;
    if (typeof o.text === 'object' && o.text && Array.isArray((o.text as { richText?: unknown[] }).richText)) {
      return ((o.text as { richText: { text: string }[] }).richText).map((t) => t.text).join('');
    }
  }
  return String(v);
}

export async function parseXlsx(bytes: Uint8Array): Promise<ParsedSheet> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) as unknown as ArrayBuffer);
  } catch {
    throw invalid('The XLSX file could not be read. Save it again as .xlsx (or export CSV) and retry.');
  }
  const ws = wb.worksheets[0];
  if (!ws) throw invalid('The workbook has no worksheets.');
  if (ws.rowCount > LIMITS.priceSheetRows + 50) {
    throw invalid(`The first worksheet has ${ws.rowCount.toLocaleString()} rows; the limit is ${LIMITS.priceSheetRows.toLocaleString()} product rows.`);
  }
  const records: { line: number; cells: string[] }[] = [];
  const formulaCells: string[] = [];
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      const v = cell.value as unknown;
      const isFormula =
        cell.type === ExcelJS.ValueType.Formula ||
        (typeof v === 'object' && v !== null && ('formula' in (v as object) || 'sharedFormula' in (v as object)));
      if (isFormula) {
        formulaCells.push(cell.address);
        return;
      }
      if (cell.type === ExcelJS.ValueType.Error) {
        formulaCells.push(cell.address);
        return;
      }
      cells[col - 1] = cellText(cell);
    });
    for (let i = 0; i < cells.length; i++) if (cells[i] === undefined) cells[i] = '';
    records.push({ line: rowNumber, cells });
  });
  if (formulaCells.length) {
    const list = formulaCells.slice(0, 8).join(', ');
    throw invalid(
      `The worksheet contains formula or error cells (${list}${formulaCells.length > 8 ? `, and ${formulaCells.length - 8} more` : ''}). Fieldline never evaluates spreadsheet formulas — copy the sheet and paste values only, then upload again.`,
    );
  }
  return finishTable(records, 'xlsx', ws.name);
}

export async function parsePriceSheet(filename: string, bytes: Uint8Array): Promise<ParsedSheet> {
  if (bytes.byteLength > LIMITS.priceSheetBytes) throw tooLarge('Price sheets must be 10 MB or smaller.');
  if (bytes.byteLength === 0) throw invalid('The file is empty.');
  const lower = filename.toLowerCase();
  if (lower.endsWith('.xlsm') || lower.endsWith('.xls') || lower.endsWith('.xlsb') || lower.endsWith('.ods')) {
    throw invalid('Upload a .xlsx workbook (macros are never run) or a CSV/TSV file. .xls, .xlsm, .xlsb and .ods are not supported.');
  }
  if (lower.endsWith('.xlsx') || isZip(bytes)) {
    if (!isZip(bytes)) throw invalid('This .xlsx file is not a valid workbook.');
    return parseXlsx(bytes);
  }
  if (!/\.(csv|tsv|txt|tab)$/.test(lower)) throw invalid('Supported formats are CSV, TSV and XLSX.');
  const text = new TextDecoder('utf-8').decode(bytes);
  if (text.includes('\u0000')) throw invalid('This file looks binary, not CSV/TSV text.');
  return parseDelimitedFile(text, filename);
}

// ---------------------------------------------------------------------------
// Export (every page) + template
// ---------------------------------------------------------------------------

export const QUOTE_LABOR_HEADERS = ['Quote Hours Per Unit', 'Quote Install Minutes', 'Quote Programming Minutes'];

export function quoteLaborCells(p: Product): string[] {
  const { laborHoursPerUnit, deviceLabor } = quoteLabor(p);
  return [String(laborHoursPerUnit), String(deviceLabor?.installMinutes ?? ''), String(deviceLabor?.programmingMinutes ?? '')];
}

export const EXPORT_HEADERS = [
  'Fieldline ID',
  'Name',
  'SKU',
  'Manufacturer',
  'Model',
  'Category',
  'Price',
  'Cost',
  'Install Hours',
  'Taxable',
  'Pricing Status',
  'Unit',
  'Supplier',
  'Supplier SKU',
  'Description',
  'Image URL',
  'Product URL',
  'Updated At',
  ...QUOTE_LABOR_HEADERS,
];

export async function exportCatalogCsv(ctx: AppContext, tenantId: string): Promise<{ csv: string; count: number }> {
  const rows: CsvCell[][] = [EXPORT_HEADERS];
  const stmt = ctx.db.prepare('SELECT * FROM products WHERE tenant_id = ? AND is_active ORDER BY lower(manufacturer), lower(name), id LIMIT ? OFFSET ?');
  const pageSize = 1000;
  let count = 0;
  for (let offset = 0; ; offset += pageSize) {
    const page = ((await stmt.all(tenantId, pageSize, offset)) as ProductRow[]).map(mapProduct);
    for (const p of page) {
      rows.push([
        p.id,
        p.name,
        p.sku,
        p.manufacturer,
        p.model,
        p.category,
        centsToInput(p.priceCents),
        centsToInput(p.costCents),
        String(p.laborHours),
        p.taxable ? 'yes' : 'no',
        p.pricingStatus,
        p.unit,
        p.supplier,
        p.supplierSku,
        p.description,
        p.imageUrl,
        p.sourceUrl,
        p.updatedAt,
        ...quoteLaborCells(p),
      ]);
    }
    count += page.length;
    if (page.length < pageSize) break;
  }
  return { csv: '﻿' + toCsv(rows), count };
}

export function templateCsv(): string {
  return '﻿' + toCsv([TEMPLATE_HEADERS]);
}
