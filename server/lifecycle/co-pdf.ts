// Change-order PDF (LIF-046). Field quotes share a single fixed price, including equipment
// and installation. Existing itemized change orders retain their line detail.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage } from 'pdf-lib';
import { billedTechnicians } from '@shared/field-change';
import { CO_KIND_LABELS, CO_STATUS_LABELS, lineAmountCents } from '@shared/lifecycle';
import type { ChangeOrder, ChangeOrderItem } from '@shared/schema';

const W = 612, H = 792, M = 48;
const ink = rgb(0.1, 0.1, 0.12), muted = rgb(0.45, 0.45, 0.5), rule = rgb(0.85, 0.85, 0.88);
const safe = (v: unknown) => String(v ?? '').replace(/[‐-―]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/×/g, 'x').replace(/[^\x20-\x7e\xa0-\xff]/g, '?');
const money = (c: number) => `${c < 0 ? '-' : ''}$${(Math.abs(c) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The same explicit client-safe fields for the public page and the signed PDF. */
export function fixedScope(co: ChangeOrder, items: ChangeOrderItem[]) {
  if (!co.field) return null;
  return {
    additional: co.field.kind === 'extension',
    description: co.field.description,
    schedule: co.field.schedule,
    equipment: items.filter((item) => item.kind === 'equipment').map((item) => ({
      name: item.description, quantity: Number(item.quantity),
    })),
  };
}

function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
  const out: string[] = [];
  for (const para of safe(text).split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/)) {
      if (font.widthOfTextAtSize(word, size) > width) {
        if (line) out.push(line);
        line = '';
        for (const ch of word) {
          if (font.widthOfTextAtSize(line + ch, size) > width) { out.push(line); line = ''; }
          line += ch;
        }
        continue;
      }
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width && line) { out.push(line); line = word; } else line = next;
    }
    out.push(line);
  }
  return out;
}

let logoBytes: Promise<Buffer | null> | undefined;
const logo = () => (logoBytes ??= readFile(path.join(process.cwd(), 'server/assets/rackbuilder/protech-logo.png')).catch(() => null));

export async function renderChangeOrderPdf(input: {
  co: ChangeOrder; items: ChangeOrderItem[]; rateCents: number; totalCents: number;
  electronicSignature?: boolean;
  job: { name: string; number: string | null; customerName: string | null; address: string | null };
}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(safe(`Change order ${input.co.seq} - ${input.job.name}`));
  pdf.setAuthor('ProTech Audio & Video');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let logoImg: PDFImage | undefined;
  const bytes = await logo();
  if (bytes) try { logoImg = await pdf.embedPng(bytes); } catch { /* the header still prints */ }

  let page = pdf.addPage([W, H]);
  let y = H - M;
  if (logoImg) {
    const h = 34, w = (logoImg.width / logoImg.height) * h;
    page.drawImage(logoImg, { x: M, y: y - h, width: w, height: h });
  }
  const title = `Change order ${input.co.seq}`;
  page.drawText(title, { x: W - M - bold.widthOfTextAtSize(title, 16), y: y - 14, size: 16, font: bold, color: ink });
  const status = `${CO_STATUS_LABELS[input.co.status] ?? input.co.status}  |  ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/New_York' })}`;
  page.drawText(safe(status), { x: W - M - regular.widthOfTextAtSize(safe(status), 8.5), y: y - 30, size: 8.5, font: regular, color: muted });
  y -= 60;
  for (const [text, font, size] of [
    [input.job.customerName ?? '', bold, 12], [input.job.name, regular, 10.5], [input.job.address ?? '', regular, 9.5],
  ] as Array<[string, PDFFont, number]>) {
    if (!text) continue;
    page.drawText(safe(text), { x: M, y, size, font, color: ink });
    y -= size + 5;
  }
  y -= 6;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: rule });
  y -= 18;

  const colAmount = W - M;
  const head = () => {
    page.drawText('Description', { x: M, y, size: 8.5, font: bold, color: muted });
    page.drawText('Amount', { x: colAmount - bold.widthOfTextAtSize('Amount', 8.5), y, size: 8.5, font: bold, color: muted });
    y -= 14;
  };
  const scope = fixedScope(input.co, input.items);
  if (scope) {
    const paragraph = (text: string, font: PDFFont, size: number) => {
      for (const part of text.split(/\r?\n/)) {
        for (const line of wrap(font, part, size, W - 2 * M)) {
          if (y < 90) { page = pdf.addPage([W, H]); y = H - M; }
          page.drawText(line, { x: M, y, size, font, color: ink });
          y -= size + 5;
        }
      }
      y -= 5;
    };
    paragraph('What changes', bold, 11);
    if (scope.additional) paragraph('This price covers only the additional work. The previously approved change stays in effect.', regular, 10.5);
    paragraph(scope.description, regular, 10.5);
    if (scope.equipment.length) {
      paragraph('Equipment included', bold, 11);
      for (const item of scope.equipment) paragraph(`${item.quantity} x ${item.name}`, regular, 10.5);
    }
    paragraph('Schedule', bold, 11);
    paragraph(scope.schedule, regular, 10.5);
  } else head();
  for (const i of scope ? [] : input.items.filter((x) => x.kind !== 'note')) {
    const amount = lineAmountCents(i, input.rateCents, input.co.laborUnit);
    const capped = input.co.laborUnit === 'capped_technician_hour';
    const count = capped && i.technicians ? billedTechnicians(i.technicians) : i.technicians;
    const detail = i.kind === 'labor'
      ? input.co.laborUnit === 'elapsed_crew_hour'
        ? `${i.hours} crew h at ${money(input.rateCents)} per crew hour`
        : `${count} technician${count === 1 ? '' : 's'} x ${i.hours} h at ${money(input.rateCents)}/h per technician${capped ? ' (maximum 2 billed)' : ''}`
      : i.kind === 'credit'
        ? `Credit. Promised by ${i.promisedBy ?? ''}${i.promisedOn ? ` on ${i.promisedOn}` : ''}: ${i.promiseNote ?? ''}`
        : `${CO_KIND_LABELS[i.kind] ?? i.kind}${i.quantity !== 1 ? `, ${i.quantity} x ${i.unitPriceCents == null ? '' : money(i.unitPriceCents)}` : ''}`;
    const lines = [...wrap(bold, i.description, 10, W - 2 * M - 90).map((t) => ({ t, f: bold, s: 10 })), ...wrap(regular, detail, 8.5, W - 2 * M - 90).map((t) => ({ t, f: regular, s: 8.5 }))];
    if (y - lines.length * 13 < 90) { page = pdf.addPage([W, H]); y = H - M; head(); }
    const amountText = amount == null ? 'To price' : money(amount);
    page.drawText(amountText, { x: colAmount - regular.widthOfTextAtSize(amountText, 10), y, size: 10, font: regular, color: ink });
    for (const l of lines) { page.drawText(l.t, { x: M, y, size: l.s, font: l.f, color: l.f === bold ? ink : muted }); y -= l.s + 4; }
    y -= 6;
    page.drawLine({ start: { x: M, y: y + 4 }, end: { x: W - M, y: y + 4 }, thickness: 0.3, color: rule });
    y -= 6;
  }
  y -= 6;
  const total = `${scope ? 'Fixed price' : 'Total'}  ${money(input.totalCents)}`;
  page.drawText(total, { x: colAmount - bold.widthOfTextAtSize(total, 12), y, size: 12, font: bold, color: ink });
  y -= 40;
  if (y > 110 && !input.electronicSignature) {
    page.drawText('Approved by the client:', { x: M, y, size: 9, font: regular, color: muted });
    page.drawLine({ start: { x: M + 110, y: y - 2 }, end: { x: M + 330, y: y - 2 }, thickness: 0.6, color: ink });
    page.drawText('Date:', { x: M + 350, y, size: 9, font: regular, color: muted });
    page.drawLine({ start: { x: M + 378, y: y - 2 }, end: { x: W - M, y: y - 2 }, thickness: 0.6, color: ink });
  }
  pdf.getPages().forEach((pg) => pg.drawText('ProTech Audio & Video', { x: M, y: 24, size: 7, font: regular, color: muted }));
  return pdf.save();
}
