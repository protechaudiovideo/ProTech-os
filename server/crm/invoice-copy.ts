// A staff copy reconstructed from an invoice export. Use the recorded totals
// even if the export omitted detail (discounts, taxes and payments in particular).
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { z } from 'zod';

const cents = z.number().int().min(-99_999_999_999_999).max(99_999_999_999_999);
const decimal = z.string().trim().max(24).regex(/^-?(?:\d+(?:\.\d+)?|\.\d+)$/).nullable();
const lineSchema = z.strictObject({
  name: z.string().max(512),
  description: z.string().max(8_000),
  quantity: decimal,
  rate: decimal,
  amountCents: cents.nullable(),
});

export const invoiceCopySchema = z.strictObject({
  id: z.string().trim().min(1).max(128),
  number: z.string().trim().min(1).max(80),
  clientName: z.string().trim().min(1).max(300),
  date: z.iso.date(),
  dueDate: z.iso.date().nullable(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  totalCents: cents,
  balanceCents: cents,
  taxCents: cents.nullable(),
  lines: z.array(lineSchema).max(1_000).refine(lines => {
    let length = 0, breaks = 0;
    for (const { name, description } of lines) {
      length += name.length + description.length;
      if (length > 200_000) return false;
      breaks += ((name + description).match(/\r\n?|\n/g) ?? []).length;
      if (breaks > 4_000) return false;
    }
    return true;
  }, 'Invoice details exceed the PDF limit.'),
  asOf: z.iso.date(),
});
export type InvoiceCopy = z.infer<typeof invoiceCopySchema>;

const ink = rgb(0.09, 0.17, 0.26);
const blue = rgb(0.08, 0.32, 0.60);
const muted = rgb(0.29, 0.37, 0.46);
const pale = rgb(0.93, 0.96, 0.99);
const rule = rgb(0.84, 0.88, 0.92);
const left = 42, right = 570, bottom = 66;

// Keep explicit breaks, but wrap unbroken serial numbers and URLs as well.
// Cache glyph widths per export so measuring even a long serial is linear.
function wrap(measure: (char: string) => number, value: string, size: number, width: number) {
  const result: string[] = [];
  const clean = value.normalize('NFC').replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+|[\p{Cf}\u0000-\u0009\u000b-\u001f\u007f-\u009f]/gu, ' ');
  for (const paragraph of clean.split('\n')) {
    let current = '';
    let remaining = width;
    for (const word of paragraph.trim().split(/ +/)) {
      if (!word) continue;
      const wordWidth = Array.from(word).reduce((w, char) => w + measure(char) * size, 0);
      if (current) {
        if (wordWidth + measure(' ') * size <= remaining) {
          current += ' ' + word;
          remaining -= wordWidth + measure(' ') * size;
          continue;
        }
        result.push(current);
        current = '';
        remaining = width;
      }
      for (const char of word) {
        const glyph = measure(char) * size;
        if (current && glyph > remaining) {
          result.push(current);
          current = '';
          remaining = width;
        }
        current += char;
        remaining -= glyph;
      }
    }
    if (current) result.push(current);
  }
  return result;
}

export async function renderInvoiceCopy(input: InvoiceCopy): Promise<Buffer> {
  const invoice = invoiceCopySchema.parse(input);
  const pdf = await PDFDocument.create();
  pdf.setTitle('Invoice copy');
  pdf.setCreator('ProTech OS');
  pdf.registerFontkit(fontkit);
  const assets = join(process.cwd(), 'server/assets');
  const [font, bold, logo] = await Promise.all([
    readFile(join(assets, 'sign/DejaVuSans.ttf')).then(bytes => pdf.embedFont(bytes, { subset: true })),
    pdf.embedFont(StandardFonts.HelveticaBold),
    readFile(join(assets, 'rackbuilder/protech-logo.png')).then(bytes => pdf.embedPng(bytes)),
  ]);
  const currency = new Intl.NumberFormat('en-US', {
    style: 'currency', currency: invoice.currency, minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  const money = (amount: number) => currency.format(amount / 100);

  let page: PDFPage;
  let y: number;
  const text = (value: string, x: number, size = 10, color = ink, face = font) =>
    page.drawText(value, { x, y, font: face, size, color });
  function aligned(value: string, end: number, width: number, size = 10, color = ink) {
    const scaled = Math.min(size, width / font.widthOfTextAtSize(value, 1));
    text(value, end - font.widthOfTextAtSize(value, scaled), scaled, color);
  }
  function divider(at: number) {
    page.drawLine({ start: { x: left, y: at }, end: { x: right, y: at }, thickness: 0.6, color: rule });
  }
  const widths = new Map<string, number>();
  function measure(char: string) {
    if (!widths.has(char)) widths.set(char, font.widthOfTextAtSize(char, 1));
    return widths.get(char)!;
  }
  const number = wrap(measure, '#' + invoice.number, 11, 300);
  const startPage = (first = false) => {
    page = pdf.addPage([612, 792]);
    page.drawImage(logo, { x: left, y: 713, ...logo.scaleToFit(126, 44) });
    y = 737;
    text('Invoice copy', right - bold.widthOfTextAtSize('Invoice copy', 21), 21, ink, bold);
    y -= 20;
    for (const part of number) {
      aligned(part, right, 300, 11, blue);
      y -= 14;
    }
    y -= 8;
    if (first) {
      divider(y);
      y -= 24;
      text('BILL TO', left, 8, muted, bold);
      text('INVOICE DATE', 360, 8, muted, bold);
      text('DUE DATE', 477, 8, muted, bold);
      y -= 18;
      text(invoice.date, 360);
      text(invoice.dueDate ?? '—', 477);
      const client = wrap(measure, invoice.clientName, 12, 300);
      for (const part of client) {
        text(part, left, 12, blue);
        y -= 16;
      }
      y -= 12;
    }
    page.drawRectangle({ x: left, y: y - 26, width: right - left, height: 26, color: pale });
    y -= 17;
    text('Item / description', left + 8, 9, blue, bold);
    aligned('Qty', 361, 48, 9, blue);
    aligned('Rate', 451, 80, 9, blue);
    aligned('Amount (' + invoice.currency + ')', right - 8, 100, 9, blue);
    return y - 30;
  };

  y = startPage(true);
  if (!invoice.lines.length) {
    text('No line details in the QuickBooks export.', left + 8, 10, muted);
    y -= 26;
  }
  for (const [index, line] of invoice.lines.entries()) {
    const names = wrap(measure, line.name, 10, 249);
    const description = wrap(measure, line.description, 9, 249);
    const parts = [...names, ...description];
    if (!parts.length) parts.push('—');
    const totalsSpace = index === invoice.lines.length - 1 ? 98 : 0;
    // Keep ordinary rows together and split oversized descriptions across pages.
    if (index > 0 && y - Math.min(parts.length * 14 + 14 + totalsSpace, 530) < bottom) y = startPage();
    if (line.quantity !== null) aligned(line.quantity, 361, 52);
    if (line.rate !== null) aligned(line.rate, 451, 78);
    if (line.amountCents !== null) aligned(money(line.amountCents), right - 8, 99);
    for (const [i, part] of parts.entries()) {
      if (y < bottom) y = startPage();
      const isName = i < names.length;
      text(part, left + 8, isName ? 10 : 9, isName ? ink : muted);
      y -= 14;
    }
    divider(y + 2);
    y -= 14;
  }
  if (y - 84 < bottom) y = startPage();
  if (invoice.taxCents !== null) {
    text('Tax', 326, 10, muted);
    aligned(money(invoice.taxCents), right - 8, 143);
    y -= 21;
  }
  text('Invoice total', 326, 11, ink, bold);
  aligned(money(invoice.totalCents), right - 8, 143, 11);
  y -= 32;
  page!.drawRectangle({ x: 318, y: y - 11, width: right - 318, height: 32, color: pale });
  text('Balance', 326, 12, blue, bold);
  aligned(money(invoice.balanceCents), right - 8, 143, 12, blue);

  const pages = pdf.getPages();
  for (const [i, sheet] of pages.entries()) {
    page = sheet;
    divider(52);
    y = 34;
    text('Generated by ProTech OS from QuickBooks data as of ' + invoice.asOf, left, 8, muted);
    aligned('Page ' + (i + 1) + ' of ' + pages.length, right, 100, 8, muted);
  }
  return Buffer.from(await pdf.save());
}
