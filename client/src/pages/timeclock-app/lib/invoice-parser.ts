export type InvoiceRow = { date: string; minutes: number; start?: string; end?: string; project?: string };
export type ParsedInvoice = { rows: InvoiceRow[]; warnings: string[] };

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const datePattern = /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4}|(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4})\b/gi;
const pad = (n: number) => String(n).padStart(2, "0");
const clock = (minutes: number) => pad(Math.floor(minutes / 60)) + ":" + pad(minutes % 60);

function workDate(raw: string) {
  let [year, month, day] = raw.split(/[-/]/).map(Number);
  if (Number.isNaN(year)) {
    const [name, d, y] = raw.replace(",", "").split(/\s+/);
    year = Number(y);
    month = months.indexOf(name.slice(0, 3).toLowerCase()) + 1;
    day = Number(d);
  } else if (year < 100) {
    [month, day, year] = [year, month, day];
  }
  const date = [year, pad(month), pad(day)].join("-");
  // Validate the calendar day without converting it to the browser's time zone.
  if (year < 1000 || month < 1 || month > 12 || day < 1 || day > 31
      || new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10) !== date) return;
  return { date, ambiguous: /^\d{1,2}[-/]/.test(raw) && day <= 12 && day !== month };
}

function duration(value: string) {
  const hm = /^(\d{1,2}):([0-5]\d)$/.exec(value);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const hours = /^(\d{1,2}(?:\.\d+)?|\.\d+)\s*(?:h(?:rs?|ours?)?\b\s*(?:([0-5]?\d)\s*m(?:in(?:ute)?s?)?)?)?$/i.exec(value);
  if (!hours || (hours[2] && hours[1].includes("."))) return;
  return Math.round(Number(hours[1]) * 60) + Number(hours[2] || 0);
}

function time(value: string) {
  const match = /^(\d{1,2})(?::([0-5]\d))?\s*([ap]m)?$/i.exec(value.replaceAll(".", "").trim());
  if (!match || (!match[2] && !match[3])) return;
  const hour = Number(match[1]);
  if (match[3] ? hour < 1 || hour > 12 : hour > 23) return;
  return (match[3] ? hour % 12 + (/pm/i.test(match[3]) ? 12 : 0) : hour) * 60 + Number(match[2] || 0);
}

type Fields = { hours?: string; start?: string; end?: string; project?: string };
const range = /\b(\d{1,2}(?::\d\d)?\s*(?:[ap]\.?m\.?)?)\s*(?:[-–—]|to)\s*(\d{1,2}(?::\d\d)?\s*(?:[ap]\.?m\.?)?)(?![\d:])/i;

function freeFields(rest: string): Fields | undefined {
  const times = rest.match(range);
  const clean = (s: string) => s.trim().replace(/^[,;|:]\s*|\s*[,;|]$/g, "").trim();
  let text = clean(times ? rest.replace(times[0], " ") : rest);
  const fields: Fields = times ? { start: times[1].trim(), end: times[2].trim() } : {};
  if (times && /[ap]/i.test(fields.start!) !== /[ap]/i.test(fields.end!)) return;
  if (!text) return fields;
  text = text.replace(/^hours?\s*:\s*/i, "");
  if (duration(text) != null) return { ...fields, hours: text };
  // A bare number next to a project, rate or amount isn't necessarily hours.
  const hours = text.match(/(?:^|[\s,;|])(\d{1,2}(?:\.\d+)?\s*h(?:rs?|ours?)?\b(?:\s*\d{1,2}\s*m(?:in(?:ute)?s?)?\b)?|\d{1,2}:\d\d)(?=$|[\s,;|])/i);
  if (hours) {
    fields.hours = hours[1];
    text = clean(text.replace(hours[0], " "));
  }
  if (text && /[\d$€£]|\b(?:hours?|hrs?|min(?:utes?)?|break|lunch)\b/i.test(text)) return;
  if (text) fields.project = text;
  return fields;
}

function header(cells: string[]) {
  const names = cells.map(s => s.toLowerCase().replace(/[._-]/g, " ").replace(/\s+/g, " ").trim());
  const date = names.findIndex(s => /^(?:(?:work|service|job|entry) )?date(?: \(mm\/dd\/yyyy\))?$/.test(s));
  const hoursLabel = /^(?:(?:total|billable|daily|worked) )?(?:hours?|hrs?|duration)(?: worked)?$/;
  const hours = names.findIndex(s => hoursLabel.test(s));
  const start = names.findIndex(s => /^(?:start(?: time)?|(?:clock |time )?in)$/.test(s));
  const end = names.findIndex(s => /^(?:end(?: time)?|(?:clock |time )?out|stop)$/.test(s));
  const project = names.findIndex(s => /^(?:project|job|site)(?: name)?$/.test(s));
  if (date < 0 || names.length < 2) return;
  // Once a table is labeled, never reinterpret an amount, rate or quantity
  // as a duration just because there's one number next to a date.
  const unsupported = (hours < 0 && (start < 0 || end < 0)) || names.filter(s => hoursLabel.test(s)).length > 1;
  return { date, hours, start, end, project, unsupported, width: names.length };
}

function parseRows(records: string[][]): ParsedInvoice {
  const rows: InvoiceRow[] = [];
  const warnings: string[] = [];
  let columns: ReturnType<typeof header>;
  let ambiguous = false;
  let skipped = 0;
  function skip(index: number, reason: string) {
    if (++skipped <= 10) warnings.push(`Row ${index + 1} skipped. ${reason}`);
  }

  records.forEach((record, index) => {
    const cells = record.map(s => s.trim());
    const line = cells.join(" ").trim();
    if (!line) return;
    const labels = header(cells);
    if (labels) { columns = labels; return; }
    if (/\b(?:(?:sub|grand\s*)?totals?|balance due|amount due|invoice date|due date|period ending)\b/i.test(line)) return;
    if (/^(?:work )?date\s+(?:hours?|hrs?|duration)$/i.test(line)) { columns = undefined; return; }
    const dates = line.match(datePattern) ?? [];
    if (!dates.length && !columns && !/\d[/-]\d|\b(?:hrs?|hours?)\b/i.test(line)) return;
    const day = dates.length === 1 && workDate(dates[0]);
    if (!day || (columns && cells[columns.date] !== dates[0])) {
      return skip(index, "Use one valid work date with a four-digit year.");
    }
    if (columns && (columns.unsupported || columns.width !== cells.length)) {
      return skip(index, "Check the column labels and number of cells. Use one Hours column or Start and End.");
    }
    const fields = columns ? {
      hours: cells[columns.hours], start: cells[columns.start], end: cells[columns.end], project: cells[columns.project],
    } : freeFields(line.replace(dates[0], "").replace(/^(?:mon|tue|wed|thu|fri|sat|sun)\w*\b\s*,?/i, ""));
    if (!fields) return skip(index, "Could not identify daily hours. Use separate Date and Hours columns.");
    const { start, end, project, hours } = fields;
    const row: InvoiceRow = { date: day.date, minutes: 0 };
    if (project) row.project = project;
    if (start || end) {
      const from = time(start ?? "");
      const to = time(end ?? "");
      if (from == null || to == null || from >= to) return skip(index, "Use a complete time range within one day.");
      row.start = clock(from);
      row.end = clock(to);
      row.minutes = to - from;
    }
    if (hours) {
      const minutes = duration(hours);
      if (minutes == null || minutes < 1 || minutes > 1440) return skip(index, "Use daily hours such as 8.5 or 8:30.");
      if (row.minutes && minutes !== row.minutes) return skip(index, "Hours disagree with the start and end times.");
      row.minutes = minutes;
    }
    if (!row.minutes) return skip(index, "No daily hours or start and end times found.");
    ambiguous ||= day.ambiguous;
    rows.push(row);
  });
  if (skipped > 10) warnings.push(`${skipped - 10} more rows skipped.`);
  if (ambiguous) warnings.unshift("Numeric dates use U.S. month/day/year order. Check the dates before importing.");
  if (!rows.length) warnings.unshift("No daily entries found. Use a Date and Hours column, one entry per row.");
  return { rows, warnings };
}

// Read quoted CSV cells, including escaped quotes, commas and embedded newlines.
function records(text: string, separator: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i];
    if (ch === '"' && (quoted || !value.trim())) {
      if (quoted && text[i + 1] === '"') { value += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && (ch === separator || ch === "\n" || ch === undefined)) {
      row.push(value);
      value = "";
      if (ch !== separator) { rows.push(row); row = []; }
      if (rows.length > 10000 || row.length > 256) throw new Error("Use a smaller invoice with fewer rows or columns.");
    } else value += ch;
  }
  if (quoted) throw new Error("Check for an unclosed quote in the invoice.");
  return rows;
}

export function parseInvoiceText(text: string): ParsedInvoice {
  const clean = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replaceAll("\u00a0", " ");
  const separator = clean.includes("\t") ? "\t" : clean.includes(";") ? ";" : ",";
  return parseRows(records(clean, separator));
}

async function readPdf(file: File): Promise<ParsedInvoice> {
  const [pdf, worker] = await Promise.all([import("pdfjs-dist"), import("pdfjs-dist/build/pdf.worker.min.mjs?url")]);
  pdf.GlobalWorkerOptions.workerSrc = worker.default;
  const task = pdf.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const records: string[][] = [];
  let blank = 0;
  try {
    const doc = await task.promise;
    if (doc.numPages > 100) throw new Error("Choose a PDF with 100 pages or fewer.");
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
      const { items } = await page.getTextContent();
      // Tables often store each column separately. Rebuild rows by baseline,
      // keeping large horizontal gaps as column separators.
      const words = items.flatMap(item => "str" in item && item.str.trim() ? [{
        text: item.str.trim(), x: item.transform[4], y: item.transform[5], width: item.width, height: item.height,
      }] : []).sort((a, b) => b.y - a.y);
      if (!words.length) blank++;
      for (let i = 0; i < words.length;) {
        const first = words[i];
        const line = [words[i++]];
        while (i < words.length && first.y - words[i].y < Math.max(2, first.height * 0.35)) line.push(words[i++]);
        line.sort((a, b) => a.x - b.x);
        const cells: string[] = [];
        line.forEach((word, n) => {
          const prev = line[n - 1];
          const gap = prev ? word.x - prev.x - prev.width : 0;
          if (!prev || gap > Math.max(6, word.height)) cells.push(word.text);
          else cells[cells.length - 1] += (gap > 1 ? " " : "") + word.text;
        });
        records.push(cells);
      }
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  const result = parseRows(records);
  if (blank) result.warnings.unshift("Some PDF pages have no readable text. Use a text PDF or spreadsheet for scanned pages.");
  return result;
}

async function readSheet(file: File): Promise<ParsedInvoice> {
  const { default: Excel } = await import("exceljs");
  const book = new Excel.Workbook();
  await book.xlsx.load(await file.arrayBuffer());
  const sheet = book.worksheets[0];
  if (!sheet || sheet.rowCount > 10000 || sheet.columnCount > 256) throw new Error("Choose a smaller worksheet with daily entries.");
  const records: string[][] = [];
  sheet.eachRow((row, number) => {
    const values: string[] = [];
    row.eachCell((cell, column) => {
      // Use the cached result only. Do not execute formulas or follow links.
      const value = cell.formula ? cell.result : cell.value;
      if (value instanceof Date) {
        values[column - 1] = value.getUTCFullYear() < 1905 ? value.toISOString().slice(11, 16) : value.toISOString().slice(0, 10);
      } else values[column - 1] = typeof value === "object" ? cell.text : String(value ?? "");
    });
    values.length = sheet.columnCount;
    records[number - 1] = Array.from(values, value => value ?? "");
  });
  const result = parseRows(records);
  if (book.worksheets.length > 1) result.warnings.unshift("Only the first worksheet was read.");
  return result;
}

/** All file contents stay in the browser. Only reviewed rows should be saved. */
export async function parseInvoice(file: File): Promise<ParsedInvoice> {
  if (file.size > 10 * 1024 * 1024) throw new Error("Choose an invoice up to 10 MB.");
  if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") return readPdf(file);
  if (/\.xlsx$/i.test(file.name)) return readSheet(file);
  if (/\.(?:csv|txt|tsv)$/i.test(file.name) || /^text\/(?:csv|plain|tab-separated-values)$/.test(file.type)) {
    return parseInvoiceText(await file.text());
  }
  throw new Error("Choose a text PDF, XLSX, CSV, TSV or TXT file.");
}
