import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { modelLabel, resolvePresentation } from '@shared/proposals/presentation';
import { proposalTextBlocks } from '@shared/proposals/proposal-text';
import { policyLines, recurrence } from '@shared/proposals/service-plans';
// The proposal as a PDF for ProTech Sign (plan 5.9): built only from the allowlisted customer document (no costs,
// margins or internal ids), with an acceptance page whose signature, name and date boxes are where Sign's fields go.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { investmentSummary, proposalBreakdown, systemRows, type CustomerDocument, type CustomerDocumentItem } from '@shared/proposals/document';
import { formatBps, formatCents } from '@shared/proposals/money';

const W = 612;
const H = 792;
const M = 54;
const INK = rgb(0.09, 0.1, 0.11);
const MUTED = rgb(0.42, 0.45, 0.48);
const ACCENT = rgb(0.11, 0.36, 0.31);

/** Where Sign's fields sit on the last page (fractions of the page, from the top left). */
export const ACCEPTANCE_FIELDS = {
  signature: { x: 0.1, y: 0.42, width: 0.5, height: 0.09 },
  name: { x: 0.1, y: 0.56, width: 0.5, height: 0.035 },
  date: { x: 0.66, y: 0.56, width: 0.24, height: 0.035 },
} as const;

const WIN_ANSI_EXTRA = new Set([...'‘’“”–—•…€™']);
/** Standard PDF fonts only cover Latin-1 and a few symbols. */
function clean(s: string): string {
  return [...s.replace(/\r\n?/g, '\n').replace(/\t/g, ' ')].map((ch) => {
    const code = ch.codePointAt(0)!;
    return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) || ch === '\n' || WIN_ANSI_EXTRA.has(ch) ? ch : '?';
  }).join('');
}

class Writer {
  page!: PDFPage;
  y = 0;
  pages: PDFPage[] = [];
  constructor(private pdf: PDFDocument, readonly font: PDFFont, private bold: PDFFont, private readonly download = false) {
    this.newPage();
  }
  newPage() {
    this.page = this.pdf.addPage([W, H]);
    this.pages.push(this.page);
    this.y = H - M;
  }
  ensure(h: number) {
    if (this.y - h < M) this.newPage();
  }
  wrap(text: string, size: number, width: number, font = this.font): string[] {
    const out: string[] = [];
    // The standard PDF font has no double prime (common for screen diagonals).
    if (this.download) text = text.replace(/″/g, '"').replace(/′/g, "'").replace(/−/g, '-');
    for (const para of clean(text).split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const next = line ? `${line} ${word}` : word;
        if (font.widthOfTextAtSize(next, size) <= width) line = next;
        else {
          if (line) out.push(line);
          line = word;
          while (font.widthOfTextAtSize(line, size) > width && line.length > 1) {
            let cut = line.length - 1;
            while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > width) cut--;
            out.push(line.slice(0, cut));
            line = line.slice(cut);
          }
        }
      }
      out.push(line);
    }
    return out;
  }
  text(text: string, opts: { size?: number; bold?: boolean; color?: ReturnType<typeof rgb>; indent?: number; gap?: number } = {}) {
    const size = opts.size ?? 10;
    const font = opts.bold ? this.bold : this.font;
    const x = M + (opts.indent ?? 0);
    const lines = this.wrap(text, size, W - M - x, font);
    const leading = size + (this.download && size === 9 ? 3 : 4);
    // Keep short notes together and avoid a lone final line on the next page.
    if (this.download) this.ensure(Math.min(lines.length, 4) * leading);
    for (const [index, line] of lines.entries()) {
      this.ensure((this.download && index === lines.length - 2 ? 2 : 1) * leading);
      this.page.drawText(line, { x, y: this.y - size, size, font, color: opts.color ?? INK });
      this.y -= leading;
    }
    this.y -= opts.gap ?? 4;
  }
  prose(text: string, size = 10, rooms?: ReadonlySet<string>) {
    if (!this.download) return this.text(text, { size });
    // Follow the reader's room headings and preserve the exact authored list markers.
    for (const block of proposalTextBlocks(text, true, rooms)) {
      if (block.kind === 'list') {
        for (const item of block.items) this.text(item.marker + ' ' + item.text, { size, gap: 2 });
      } else if (block.kind === 'paragraph') {
        this.text(block.text, { size, gap: 3 });
      } else {
        this.ensure(65);
        this.text(block.text, { size, bold: true, gap: 1 });
      }
    }
  }
  row(left: string, right: string, opts: { size?: number; bold?: boolean; indent?: number } = {}) {
    const size = opts.size ?? 10;
    const font = opts.bold ? this.bold : this.font;
    const r = clean(right);
    const rw = font.widthOfTextAtSize(r, size);
    const x = M + (opts.indent ?? 0);
    const lines = this.wrap(left, size, W - M - x - rw - 16, font);
    lines.forEach((line, i) => {
      this.ensure(size + 4);
      this.page.drawText(line, { x, y: this.y - size, size, font, color: INK });
      if (i === 0 && r) this.page.drawText(r, { x: W - M - rw, y: this.y - size, size, font, color: INK });
      this.y -= size + 4;
    });
  }
  heading(text: string) {
    this.ensure(40);
    this.y -= 8;
    this.text(text, { size: 13, bold: true, color: this.download ? INK : ACCENT, gap: 2 });
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: W - M, y: this.y }, thickness: 0.5, color: rgb(0.85, 0.84, 0.8) });
    this.y -= 8;
  }
}

const money = (c: number) => formatCents(c);

export function proposalPdf(doc: CustomerDocument) {
  return renderProposal(doc);
}

/** A read-only customer copy without ProTech Sign's empty signature page. */
export function proposalDownloadPdf(doc: CustomerDocument, photos: ReadonlyMap<string, Uint8Array>) {
  return renderProposal(doc, { photos });
}

async function renderProposal(doc: CustomerDocument, download?: { photos: ReadonlyMap<string, Uint8Array> }) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const w = new Writer(pdf, font, bold, !!download);
  const p = doc.proposal;

  let logo: PDFImage | undefined;
  if (download) {
    const bytes = await readFile(join(process.cwd(), 'server/assets/rackbuilder/protech-logo.png')).catch(() => null);
    if (bytes) logo = await pdf.embedPng(bytes);
  }
  if (logo) {
    const size = logo.scaleToFit(104, 40);
    w.page.drawImage(logo, { x: M, y: w.y - size.height, ...size });
    w.y -= size.height + 6;
  } else {
    w.text(doc.preparedBy.name || 'ProTech Audio & Video', { size: 18, bold: true, color: ACCENT, gap: 2 });
  }
  const company = [doc.preparedBy.address, doc.preparedBy.phone, doc.preparedBy.email, doc.preparedBy.website].filter(Boolean).join(' · ');
  if (company) w.text(company, { size: 9, color: MUTED });
  w.y -= 10;
  w.text(p.title || p.projectName, { size: 16, bold: true, gap: 2 });
  const reference = download ? p.number : `${p.number} v${p.version}`;
  w.text(`Proposal ${p.number}${download ? '' : ', version ' + p.version}${p.expiresOn ? ` · valid through ${p.expiresOn}` : ''}`, { size: 10, color: MUTED });
  const client = doc.preparedFor;
  w.text(`Prepared for ${[client.name, client.contact && client.contact !== client.name ? client.contact : '', client.address].filter(Boolean).join(', ')}`, { size: 10 });
  if (p.revisionNote) w.text(`Revision: ${p.revisionNote}`, { size: 9, color: MUTED });

  if (doc.companyIntro) {
    w.heading('About ' + doc.preparedBy.name);
    w.prose(doc.companyIntro);
  }
  if (doc.summary) {
    w.heading('Summary');
    w.prose(doc.summary);
  }
  if (doc.scope) {
    w.heading(download ? 'Scope of Work' : 'Scope of work');
    const rooms = download ? new Set(doc.groups.flatMap(g => g.items.map(i => i.location.trim()))) : undefined;
    w.prose(doc.scope, 10, rooms);
  }

  const view = resolvePresentation(doc.presentation);
  const { groups } = proposalBreakdown(doc);
  // Render only the amounts in the publication. Never reconstruct a missing
  // price from a group total or fetch an asset from a customer document URL.
  const photos = new Map<string, PDFImage>();
  if (download && view.showImages) {
    for (const [url, bytes] of download.photos) photos.set(url, await pdf.embedJpg(bytes));
  }
  const itemRow = (item: CustomerDocumentItem, indent: number) => {
    const quantity = view.showQuantity && item.kind !== 'labor' ? `${item.quantity} × ` : '';
    const hours = view.showLaborHours && item.laborHours ? ` (${item.laborHours} hr)` : '';
    const model = modelLabel(item, doc.presentation);
    const detail = [model, view.showDescriptions && item.description].filter(Boolean).join(' · ');
    const amounts: string[] = [];
    if (item.unitPriceCents !== undefined && (item.quantity !== 1 || item.extendedCents === undefined))
      amounts.push(money(item.unitPriceCents) + (item.kind === 'labor' ? '/hr' : ' each'));
    if (item.extendedCents !== undefined) amounts.push(money(item.extendedCents));
    const image = photos.get(item.imageUrl);
    const imageSize = 25;
    w.ensure(image ? imageSize + 5 : detail ? 26 : 13);
    const start = w.y, page = w.page;
    if (image) {
      page.drawImage(image, { x: M + indent, y: start - imageSize - 2, width: imageSize, height: imageSize });
      indent += imageSize + 6;
    }
    w.row(quantity + item.name + hours, amounts.join(' · '), { indent, size: 9 });
    if (detail) w.text(detail, { indent, size: 8, color: MUTED, gap: 2 });
    if (image && w.page === page) w.y = Math.min(w.y, start - imageSize - 5);
  };
  if (groups.length || doc.services.length || doc.options.length) {
    // Room, system and the first two device rows need to fit below the heading.
    w.ensure(photos.size ? 136 : 90);
    w.heading('Equipment and services');
  }
  for (const g of groups) {
    w.ensure(view.groupBySystem ? 54 : 40);
    w.row(g.label, g.subtotalCents !== undefined ? money(g.subtotalCents) : '', { bold: true });
    for (const { label, items, amount } of systemRows(g, view.groupBySystem)) {
      if (label) {
        w.ensure(40);
        w.row(label, amount === undefined ? '' : money(amount), { bold: true, indent: 12, size: 9 });
      }
      for (const item of items) itemRow(item, label ? 24 : 12);
    }
    w.y -= 4;
  }
  if (doc.services.length) {
    w.ensure(40);
    w.row('Installation and services', '', { bold: true });
    for (const item of doc.services) itemRow(item, 12);
  }
  if (doc.options.length) {
    w.y -= 4;
    w.ensure(40);
    w.row('Options (not included in the total)', '', { bold: true });
    for (const item of doc.options) itemRow(item, 12);
  }

  w.ensure(65);
  w.heading('Project Summary');
  const t = doc.totals;
  for (const row of investmentSummary(doc)) {
    w.row(row.label, row.amountCents === null ? '' : money(row.amountCents));
    if (view.showDescriptions && row.description) w.text(row.description, { indent: 12, size: 8, color: MUTED, gap: 2 });
  }
  if (view.showDiscount && t.discountCents) {
    const percent = view.discountAsPercent && t.discountBps !== undefined ? ` (${formatBps(t.discountBps)})` : '';
    w.row('Discount' + percent, `-${money(t.discountCents)}`);
  }
  for (const a of t.adjustments) w.row(a.label, a.amountCents < 0 ? `-${money(-a.amountCents)}` : money(a.amountCents));
  w.ensure((view.showSubtotal ? 14 : 0) + (t.taxCents ? 14 : 0) + 16);
  if (view.showSubtotal) w.row('Subtotal', money(t.totalCents - t.taxCents));
  if (t.taxCents) w.row('Tax', money(t.taxCents));
  w.row('Total', money(t.totalCents), { bold: true, size: 12 });

  if (doc.paymentSchedule.length) {
    w.heading('Payment schedule');
    for (const m of doc.paymentSchedule) w.row(`${m.label} (${m.basisPoints / 100}%)${m.due ? ` · ${m.due}` : ''}`, money(m.amountCents));
  }
  if (doc.supportPlans.length) {
    if (download) w.ensure(100);
    w.heading('Service plans');
    for (const s of doc.supportPlans) {
      if (download) w.ensure(60);
      w.row(`${s.name}${s.selected ? s.clientChoice ? ' (chosen)' : ' (recommended)' : ''}`, `${money(s.monthlyCents)}/month${s.annualCents ? ` or ${money(s.annualCents)}/year` : ''}`, { bold: s.selected });
      if (s.description) w.text(s.description, { size: 9, color: MUTED, indent: 12 });
      if (s.terms) w.text(s.terms, {size:9, indent:12});
      for (const detail of policyLines(s.policy)) w.text(detail, {size:9, indent:12});
      if (s.selected && s.clientChoice) w.text(recurrence(s), {size:10, bold:true});
    }
    w.text('Service plans are billed separately and are not part of the total above.', { size: 8, color: MUTED });
  }
  for (const [title, body] of [['Payment terms', doc.paymentTerms], ['Assumptions', doc.assumptions], ['Exclusions', doc.exclusions], ['Service terms', doc.serviceTerms]] as const) {
    if (!body) continue;
    w.heading(title);
    w.prose(body, 9);
  }

  if (!download) appendAcceptance(w, doc);

  // Page numbers.
  w.pages.forEach((pg, i) => pg.drawText(`${reference} · page ${i + 1} of ${w.pages.length}`, { x: M, y: 28, size: 8, font, color: MUTED }));
  pdf.setTitle(`Proposal ${reference}`);
  pdf.setProducer('ProTech OS');
  const bytes = await pdf.save();
  return { bytes, pageCount: w.pages.length };
}

function appendAcceptance(w: Writer, doc: CustomerDocument) {
  const { proposal: p, preparedFor: client, totals: t } = doc;
  const font = w.font;
  // Acceptance page: Sign places its fields on these boxes.
  w.newPage();
  w.text('Acceptance', { size: 18, bold: true, color: ACCENT, gap: 8 });
  w.text(`By signing below, ${client.name || 'the client'} accepts proposal ${p.number} (version ${p.version}) for ${money(t.totalCents)}, with the payment schedule and terms in this proposal.`, { size: 11 });
  if (doc.paymentSchedule[0]) w.text(`The first payment, ${doc.paymentSchedule[0].label.toLowerCase()} of ${money(doc.paymentSchedule[0].amountCents)}, is due ${doc.paymentSchedule[0].due ? doc.paymentSchedule[0].due.toLowerCase() : 'on acceptance'}.`, { size: 11 });
  const page = w.page;
  const box = (f: { x: number; y: number; width: number; height: number }, label: string) => {
    const x = f.x * W;
    const yTop = H - f.y * H;
    const h = f.height * H;
    page.drawLine({ start: { x, y: yTop - h }, end: { x: x + f.width * W, y: yTop - h }, thickness: 0.8, color: INK });
    page.drawText(label, { x, y: yTop - h - 12, size: 8, font, color: MUTED });
  };
  box(ACCEPTANCE_FIELDS.signature, 'Signature');
  box(ACCEPTANCE_FIELDS.name, 'Name');
  box(ACCEPTANCE_FIELDS.date, 'Date');
}
