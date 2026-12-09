/**
 * Delimited text (CSV/TSV) parsing and safe CSV writing. Pure TypeScript, shared by
 * the browser and server.
 *
 * Parsing rules:
 * - A leading UTF-8 BOM is removed; CRLF, CR and LF line endings are accepted.
 * - Quoted fields may contain delimiters, escaped quotes ("") and embedded newlines.
 * - A bare quote inside an unquoted field (e.g. 65" TV) is kept literally.
 * - Malformed quoting — an unterminated quoted field, or text after a closing quote —
 *   raises CsvError with the line number.
 */

export class CsvError extends Error {
  constructor(message: string, public line: number) {
    super(message);
  }
}

export interface DelimitedRecord {
  /** 1-based physical line on which this record starts. */
  line: number;
  cells: string[];
}

export type Delimiter = ',' | '\t' | ';';

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Picks comma or tab (or semicolon) by counting unquoted occurrences in the first line. */
export function detectDelimiter(text: string): Delimiter {
  const t = stripBom(text);
  let inQuotes = false;
  const counts: Record<Delimiter, number> = { ',': 0, '\t': 0, ';': 0 };
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === '\n' || ch === '\r')) break;
    else if (!inQuotes && (ch === ',' || ch === '\t' || ch === ';')) counts[ch]++;
  }
  if (counts['\t'] > 0 && counts['\t'] >= counts[',']) return '\t';
  if (counts[';'] > counts[','] && counts[';'] > 0) return ';';
  return ',';
}

export function parseDelimited(text: string, delimiter: Delimiter = detectDelimiter(text)): DelimitedRecord[] {
  const s = stripBom(text);
  const records: DelimitedRecord[] = [];
  let cells: string[] = [];
  let field = '';
  let line = 1;
  let recordLine = 1;
  let i = 0;
  let fieldQuoted = false;
  let afterQuote = false;
  const n = s.length;

  const endField = () => {
    cells.push(field);
    field = '';
    fieldQuoted = false;
    afterQuote = false;
  };
  const endRecord = () => {
    endField();
    records.push({ line: recordLine, cells });
    cells = [];
  };

  while (i < n) {
    const ch = s[i];
    if (fieldQuoted && !afterQuote) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        afterQuote = true;
        i++;
        continue;
      }
      if (ch === '\r') {
        field += '\n';
        line++;
        i += s[i + 1] === '\n' ? 2 : 1;
        continue;
      }
      if (ch === '\n') line++;
      field += ch;
      i++;
      continue;
    }
    if (ch === delimiter) {
      endField();
      i++;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      endRecord();
      i += ch === '\r' && s[i + 1] === '\n' ? 2 : 1;
      line++;
      recordLine = line;
      continue;
    }
    if (afterQuote) {
      throw new CsvError(`Line ${line}: unexpected text after a closing quote. Wrap the whole value in quotes and double any quotes inside it ("").`, line);
    }
    if (ch === '"' && field === '') {
      fieldQuoted = true;
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  if (fieldQuoted && !afterQuote) {
    throw new CsvError(`Line ${recordLine}: a quoted value starting on this line is never closed.`, recordLine);
  }
  if (field !== '' || cells.length > 0 || fieldQuoted) endRecord();
  return records;
}

/** True when every cell in the record is blank. */
export function isBlankRecord(cells: string[]): boolean {
  return cells.every((c) => c.trim() === '');
}

/**
 * Neutralizes spreadsheet formula injection: a text cell beginning with =, +, -, @,
 * tab or carriage return is prefixed with an apostrophe so spreadsheet apps treat it
 * as text.
 */
export function neutralizeFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

export type CsvCell = string | number | boolean | null | undefined;

function quoteCell(cell: CsvCell): string {
  if (cell === null || cell === undefined) return '';
  if (typeof cell === 'number') return Number.isFinite(cell) ? String(cell) : '';
  if (typeof cell === 'boolean') return cell ? 'true' : 'false';
  const v = neutralizeFormula(cell);
  return /[",\r\n]/.test(v) || v !== v.trim() ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Serializes rows to RFC 4180 CSV with CRLF line endings and formula neutralization for text cells. */
export function toCsv(rows: CsvCell[][]): string {
  return rows.map((r) => r.map(quoteCell).join(',')).join('\r\n') + '\r\n';
}
