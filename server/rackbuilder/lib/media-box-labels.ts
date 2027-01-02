import { PDFDocument, type PDFFont, StandardFonts, rgb } from 'pdf-lib';
import type { MediaBoxConnection } from '@shared/media-box';
import type { MediaBoxView } from '@shared/media-box-api';
import { qrMatrix } from './qr';

function fit(font: PDFFont, text: string, size: number, width: number) {
  // Standard PDF fonts use WinAnsi. A pasted product name must not break a whole print run.
  const clean = text.replace(/[‐-―]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ').replace(/[^\x20-\x7e -ÿ]/gu, '?');
  if (font.widthOfTextAtSize(clean, size) <= width) return clean;
  let lo = 0, hi = clean.length;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (font.widthOfTextAtSize(clean.slice(0, mid) + '...', size) <= width) lo = mid;
    else hi = mid;
  }
  return clean.slice(0, lo) + '...';
}

function labelRows({ doc, name }: MediaBoxView) {
  const rows = [{ title: 'Enclosure', lines: [name, doc.box.model || doc.box.name], qr: true }];
  doc.items.forEach((item, index) => {
    const unit = item.unit ? 'Unit ' + item.unit + '  ' : '';
    rows.push({ title: '#' + (index + 1) + '  ' + item.name, lines: [unit + (item.model || item.kind), name], qr: true });
  });
  function terminal(end: MediaBoxConnection['from']) {
    const i = doc.items.findIndex(item => item.id === end.itemId);
    const item = doc.items[i]!;
    const port = item.ports!.find(p => p.id === end.portId)!;
    return '#' + (i + 1) + '  ' + port.label + '  /  ' + item.name;
  }
  doc.connections.forEach((wire, index) => {
    const title = 'C' + (index + 1) + '  ' + (wire.label || wire.signal.toUpperCase());
    // Print a separate end label with the local port first for each termination.
    for (const [local, far] of [[wire.from, wire.to], [wire.to, wire.from]] as const)
      rows.push({ title, lines: ['Here   ' + terminal(local), 'Other  ' + terminal(far), name], qr: false });
  });
  return rows;
}

export async function renderMediaBoxLabels(view: MediaBoxView, baseUrl: string) {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const url = new URL('/rack-builder/media-boxes/' + view.id, baseUrl);
  url.searchParams.set('version', String(view.viewingVersion));
  // Embed a single reusable vector QR for the exact snapshot with a four-cell quiet zone.
  const matrix = qrMatrix(url.href), side = matrix.length + 8;
  const qr = (await PDFDocument.create()).addPage([side, side]);
  matrix.forEach((row, y) => row.forEach((black, x) => {
    if (black) qr.drawRectangle({ x: x + 4, y: side - 5 - y, width: 1, height: 1, color: rgb(0, 0, 0) });
  }));
  const code = await pdf.embedPage(qr);
  const state = (view.viewingVersion !== view.version ? 'History / ' : '') + (view.viewingLockedBy ? 'Locked' : 'Draft');
  const stamp = [state + ' v' + view.viewingVersion, view.job.number].filter(Boolean).join('  /  ');
  // US Letter, Avery 5160. Dimensions in points, top margin 1/2 inch.
  const labels = labelRows(view);
  const muted = rgb(.26, .30, .37);
  for (let start = 0; start < labels.length; start += 30) {
    const page = pdf.addPage([612, 792]);
    page.drawText('ProTech  /  Media box labels    Avery 5160  |  Print at actual size', { x: 21, y: 770, font: regular, size: 7, color: muted });
    page.drawText('Sheet ' + (start / 30 + 1) + ' of ' + Math.ceil(labels.length / 30), { x: 532, y: 770, font: regular, size: 7, color: muted });
    labels.slice(start, start + 30).forEach((label, i) => {
      const left = 13.5 + 198 * (i % 3), top = 756 - Math.floor(i / 3) * 72;
      if (label.qr) page.drawPage(code, { x: left + 4, y: top - 66, width: 60, height: 60 });
      const x = left + (label.qr ? 67 : 8), width = left + 182 - x;
      page.drawText(fit(bold, label.title, 9, width), { x, y: top - 16, font: bold, size: 9 });
      label.lines.forEach((line, index) => {
        page.drawText(fit(regular, line, 8, width), { x, y: top - 28 - index * 10, font: regular, size: 8 });
      });
      page.drawText(fit(bold, stamp, 7, width), { x, y: top - 60, font: bold, size: 7, color: muted });
    });
  }
  return pdf.save();
}
