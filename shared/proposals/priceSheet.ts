/**
 * Price-sheet import: header auto-mapping, row normalization and validation.
 * Pure TypeScript shared by the browser preview and the server's re-validation.
 *
 * Semantics
 * - Prices are USD. "$1,234.50" → 123450 cents. Negative/invalid/out-of-range amounts are row errors.
 * - A blank cell (or an unmapped column) means "no value supplied": updates keep the existing value.
 *   An explicit 0 is a value. Each output row carries only the fields actually supplied.
 * - Default category/supplier are applied to NEW products only (server-side), never over existing data.
 * - Rows are reported by their original spreadsheet row number.
 */
import { catalogIdentity, partKey } from './catalogIdentity';
import { LIMITS } from './constants';
import { hasMaxDecimals, parseUsdToCents, HOURS_PLACES } from './money';
import { isSafeHttpsUrl, isSafeImageUrl } from './schemas';

export const IMPORT_FIELDS = [
  'name',
  'sku',
  'manufacturer',
  'model',
  'category',
  'priceCents',
  'costCents',
  'laborHours',
  'description',
  'imageUrl',
  'sourceUrl',
  'supplier',
  'supplierSku',
  'taxable',
  'unit',
  'id',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export const IMPORT_FIELD_LABELS: Record<ImportField, string> = {
  name: 'Product name',
  sku: 'SKU / model number',
  manufacturer: 'Manufacturer',
  model: 'Model (display)',
  category: 'Category',
  priceCents: 'Selling price (USD)',
  costCents: 'Cost (USD)',
  laborHours: 'Install hours per unit',
  description: 'Customer description',
  imageUrl: 'Image URL',
  sourceUrl: 'Product page URL',
  supplier: 'Supplier / distributor',
  supplierSku: 'Supplier SKU',
  taxable: 'Taxable',
  unit: 'Unit',
  id: 'Fieldline product ID',
};

export const REQUIRED_FIELDS: readonly ImportField[] = ['name', 'sku'];

/** Normalized header aliases (lowercase, letters/digits only). Order matters: earlier fields claim columns first. */
const ALIASES: [ImportField, string[]][] = [
  ['id', ['fieldlineid', 'fieldlineproductid']],
  ['sku', ['sku', 'partnumber', 'partno', 'partnum', 'part', 'pn', 'mpn', 'manufacturerpartnumber', 'mfrpartnumber', 'mfgpartnumber', 'itemnumber', 'itemno', 'catalognumber', 'modelnumber', 'modelno', 'skumodel']],
  ['supplierSku', ['suppliersku', 'supplierpartnumber', 'supplierpart', 'vendorsku', 'vendorpartnumber', 'vendorpart', 'distributorsku', 'distributorpartnumber', 'distsku', 'distpartnumber']],
  ['name', ['name', 'productname', 'product', 'itemname', 'item', 'title', 'shortdescription', 'productdescription']],
  ['manufacturer', ['manufacturer', 'brand', 'mfr', 'mfg', 'make', 'manufacturername', 'brandname']],
  ['model', ['model', 'modelname', 'series']],
  ['category', ['category', 'productcategory', 'type', 'producttype', 'class', 'group', 'productgroup']],
  ['priceCents', ['price', 'sellprice', 'sellingprice', 'sell', 'retail', 'retailprice', 'msrp', 'listprice', 'list', 'resale', 'resaleprice', 'map', 'unitprice', 'customerprice']],
  ['costCents', ['cost', 'unitcost', 'dealer', 'dealerprice', 'dealercost', 'net', 'netprice', 'netcost', 'wholesale', 'wholesaleprice', 'buyprice', 'ourcost', 'purchaseprice']],
  ['laborHours', ['laborhours', 'labourhours', 'installhours', 'installationhours', 'hours', 'labor', 'labour', 'installtime', 'hoursperunit']],
  ['description', ['description', 'desc', 'customerdescription', 'longdescription', 'details', 'productdetails', 'marketingdescription']],
  ['imageUrl', ['imageurl', 'image', 'photo', 'photourl', 'picture', 'img', 'thumbnail', 'imagelink', 'productimage']],
  ['sourceUrl', ['sourceurl', 'url', 'producturl', 'productpage', 'link', 'officialurl', 'webpage']],
  ['supplier', ['supplier', 'distributor', 'vendor', 'dist', 'suppliername', 'distributorname', 'vendorname']],
  ['taxable', ['taxable', 'tax', 'taxstatus', 'istaxable', 'taxexempt']],
  ['unit', ['unit', 'uom', 'unitofmeasure']],
];

export function normalizeHeader(h: string): string {
  return h.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]/g, '');
}

export type ColumnMapping = Partial<Record<ImportField, number | null>>;

/** Guesses a column for each field. Each column is used at most once. */
export function guessMapping(headers: string[]): ColumnMapping {
  const norm = headers.map(normalizeHeader);
  const used = new Set<number>();
  const mapping: ColumnMapping = {};
  for (const [field, aliases] of ALIASES) {
    let found: number | null = null;
    for (const alias of aliases) {
      const idx = norm.findIndex((h, i) => !used.has(i) && h === alias);
      if (idx >= 0) {
        found = idx;
        break;
      }
    }
    if (found !== null) {
      used.add(found);
      mapping[field] = found;
    } else mapping[field] = null;
  }
  // A lone "Model" column (no SKU/part column) is the SKU.
  if (mapping.sku == null && mapping.model != null) {
    mapping.sku = mapping.model;
    mapping.model = null;
  }
  return mapping;
}

export interface ImportOptions {
  defaultCategory?: string;
  defaultSupplier?: string;
}

/** One validated row, carrying only supplied fields. */
export interface ImportPreview {
  rowNumber: number;
  skip?: string;
  match?: { id: string; updatedAt: string; name: string; costCents: number; priceCents: number; pricingStatus: string };
  costCents?: number;
  priceCents?: number;
  pricingStatus?: string;
}

export interface ImportRow {
  preview?: ImportPreview;
  rowNumber: number;
  fields: Partial<{
    id: string;
    name: string;
    sku: string;
    manufacturer: string;
    model: string;
    category: string;
    priceCents: number;
    costCents: number;
    laborHours: number;
    description: string;
    imageUrl: string;
    sourceUrl: string;
    supplier: string;
    supplierSku: string;
    taxable: boolean;
    unit: string;
  }>;
  /** Applied by the server only when the row creates a new product. */
  defaults: { category?: string; supplier?: string };
}

export interface RowError {
  rowNumber: number;
  field?: ImportField;
  message: string;
}

export interface PreparedSheet {
  rows: ImportRow[];
  errors: RowError[];
  stats: { totalRows: number; validRows: number; errorRows: number; missingPrice: number; blankRowsSkipped: number };
  missingRequiredMappings: ImportField[];
}

const TEXT_LIMITS: Partial<Record<ImportField, number>> = {
  id: LIMITS.idMax,
  name: LIMITS.name,
  sku: LIMITS.sku,
  manufacturer: LIMITS.name,
  model: LIMITS.sku,
  category: LIMITS.group,
  description: LIMITS.description,
  supplier: LIMITS.name,
  supplierSku: LIMITS.sku,
  unit: 40,
};

const FALSE_WORDS = new Set(['false', 'no', 'n', '0', 'exempt', 'taxexempt', 'nontaxable', 'notaxable', 'nontax']);
const TRUE_WORDS = new Set(['true', 'yes', 'y', '1', 'taxable', 'tax']);

export function parseTaxable(raw: string): boolean {
  const v = raw.trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (FALSE_WORDS.has(v)) return false;
  if (TRUE_WORDS.has(v)) return true;
  throw new RangeError(`"${raw}" is not a recognized taxable value (use yes/no, true/false, 1/0 or exempt)`);
}

export function parsePriceCell(raw: string): number {
  const cents = parseUsdToCents(raw);
  if (cents === null) throw new RangeError('blank');
  if (cents > LIMITS.unitCentsMax) throw new RangeError(`"${raw}" exceeds the $1,000,000 per-unit limit`);
  return cents;
}

export function parseHoursCell(raw: string): number {
  const v = raw.trim().replace(/\s*(hrs?|hours?)$/i, '');
  if (!/^\d+(\.\d+)?$/.test(v)) throw new RangeError(`"${raw}" is not a valid number of hours`);
  const n = Number(v);
  if (n > LIMITS.hoursMax) throw new RangeError(`"${raw}" exceeds ${LIMITS.hoursMax} hours per unit`);
  if (!hasMaxDecimals(n, HOURS_PLACES)) throw new RangeError(`"${raw}" has more than ${HOURS_PLACES} decimal places`);
  return n;
}

/**
 * Validates mapped rows. `rowNumbers[i]` is the original spreadsheet row number of `rows[i]`.
 */
export function prepareSheet(
  rows: string[][],
  rowNumbers: number[],
  mapping: ColumnMapping,
  options: ImportOptions = {},
): PreparedSheet {
  const missingRequiredMappings = REQUIRED_FIELDS.filter((f) => mapping[f] == null);
  const out: ImportRow[] = [];
  const errors: RowError[] = [];
  const seen = new Map<string, number>();
  let blankRowsSkipped = 0;
  let missingPrice = 0;
  let errorRowCount = 0;
  const defaults: ImportRow['defaults'] = {};
  if (options.defaultCategory?.trim()) defaults.category = options.defaultCategory.trim().slice(0, LIMITS.group);
  if (options.defaultSupplier?.trim()) defaults.supplier = options.defaultSupplier.trim().slice(0, LIMITS.name);

  rows.forEach((cells, i) => {
    const rowNumber = rowNumbers[i] ?? i + 2;
    if (cells.every((c) => (c ?? '').trim() === '')) {
      blankRowsSkipped++;
      return;
    }
    if (missingRequiredMappings.length) return;
    const rowErrors: RowError[] = [];
    const fields: ImportRow['fields'] = {};
    const cell = (f: ImportField): string | null => {
      const idx = mapping[f];
      if (idx == null) return null;
      const v = (cells[idx] ?? '').trim();
      return v === '' ? null : v;
    };
    for (const f of IMPORT_FIELDS) {
      const raw = cell(f);
      if (raw === null) continue;
      try {
        switch (f) {
          case 'priceCents':
          case 'costCents':
            fields[f] = parsePriceCell(raw);
            break;
          case 'laborHours':
            fields.laborHours = parseHoursCell(raw);
            break;
          case 'taxable':
            fields.taxable = parseTaxable(raw);
            break;
          case 'imageUrl':
            if (!isSafeImageUrl(raw)) throw new RangeError('must be an HTTPS image or stored catalog photo');
            if (raw.startsWith('/')) break; // An export may reference an existing private image. Never attach it by path.
            fields.imageUrl = raw;
            break;
          case 'sourceUrl':
            if (!isSafeHttpsUrl(raw)) throw new RangeError('must be an HTTPS URL');
            fields.sourceUrl = raw;
            break;
          default: {
            const max = TEXT_LIMITS[f] ?? 180;
            if (raw.length > max) throw new RangeError(`is longer than ${max} characters`);
            if (f === 'id' && !/^[A-Za-z0-9_\-:.]+$/.test(raw)) throw new RangeError('is not a valid Fieldline ID');
            (fields as Record<string, unknown>)[f] = raw;
          }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        rowErrors.push({ rowNumber, field: f, message: `${IMPORT_FIELD_LABELS[f]}: ${msg}` });
      }
    }
    if (!fields.name) rowErrors.push({ rowNumber, field: 'name', message: 'Product name is required.' });
    if (!fields.sku) rowErrors.push({ rowNumber, field: 'sku', message: 'SKU / model number is required.' });
    if (fields.sku) {
      const match = catalogIdentity(fields.manufacturer, fields.sku);
      if (match.retired) rowErrors.push({ rowNumber, field: 'sku', message: `Merged listing. Use ${match.manufacturer} · ${match.sku} instead.` });
      if (match.manufacturer) fields.manufacturer = match.manufacturer;
      const key = fields.id ? 'id:' + fields.id : partKey(match.manufacturer, match.sku);
      const first = seen.get(key);
      if (first !== undefined) {
        rowErrors.push({ rowNumber, field: 'sku', message: `Duplicate of row ${first} (same manufacturer and SKU).` });
      } else if (!rowErrors.length) seen.set(key, rowNumber);
    }
    if (rowErrors.length) {
      errorRowCount++;
      errors.push(...rowErrors);
      return;
    }
    if (fields.priceCents === undefined) missingPrice++;
    out.push({ rowNumber, fields, defaults: { ...defaults } });
  });

  return {
    rows: out,
    errors,
    stats: {
      totalRows: rows.length - blankRowsSkipped,
      validRows: out.length,
      errorRows: errorRowCount,
      missingPrice,
      blankRowsSkipped,
    },
    missingRequiredMappings,
  };
}

/** Header row for the blank downloadable template. */
export const TEMPLATE_HEADERS = [
  'Name',
  'SKU',
  'Manufacturer',
  'Model',
  'Category',
  'Price',
  'Cost',
  'Install Hours',
  'Taxable',
  'Description',
  'Image URL',
  'Product URL',
  'Supplier',
  'Supplier SKU',
  'Unit',
];

/** Batches rows for upload (baseline 100 per request). */
export function chunk<T>(items: T[], size: number = LIMITS.catalogBatch): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
