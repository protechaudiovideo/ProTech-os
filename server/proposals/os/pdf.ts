import { investmentRows } from '@shared/proposals/project-fees';
import { policyLines, recurrence } from '@shared/proposals/service-plans';
// The proposal as a PDF for ProTech Sign (plan 5.9): built only from the allowlisted customer document (no costs,
// margins or internal ids), with an acceptance page whose signature, name and date boxes are where Sign's fields go.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { CustomerDocument } from '@shared/proposals/document';
import { formatCents } from '@shared/proposals/money';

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
  constructor(private pdf: PDFDocument, private font: PDFFont, private bold: PDFFont) {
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
    for (const line of this.wrap(text, size, W - M - x, font)) {
      this.ensure(size + 4);
      this.page.drawText(line, { x, y: this.y - size, size, font, color: opts.color ?? INK });
      this.y -= size + 4;
    }
    this.y -= opts.gap ?? 4;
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
    this.text(text, { size: 13, bold: true, color: ACCENT, gap: 2 });
    this.page.drawLine({ start: { x: M, y: this.y }, end: { x: W - M, y: this.y }, thickness: 0.5, color: rgb(0.85, 0.84, 0.8) });
    this.y -= 8;
  }
}

const money = (c: number) => formatCents(c);

export async function proposalPdf(doc: CustomerDocument): Promise<{ bytes: Uint8Array; pageCount: number }> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const w = new Writer(pdf, font, bold);
  const p = doc.proposal;

  w.text(doc.preparedBy.name || 'ProTech Audio & Video', { size: 18, bold: true, color: ACCENT, gap: 2 });
  const company = [doc.preparedBy.address, doc.preparedBy.phone, doc.preparedBy.email, doc.preparedBy.website].filter(Boolean).join(' · ');
  if (company) w.text(company, { size: 9, color: MUTED });
  w.y -= 10;
  w.text(p.title || p.projectName, { size: 16, bold: true, gap: 2 });
  w.text(`Proposal ${p.number}, version ${p.version}${p.expiresOn ? ` · valid through ${p.expiresOn}` : ''}`, { size: 10, color: MUTED });
  const client = doc.preparedFor;
  w.text(`Prepared for ${[client.name, client.contact && client.contact !== client.name ? client.contact : '', client.address].filter(Boolean).join(', ')}`, { size: 10 });
  if (p.revisionNote) w.text(`Revision: ${p.revisionNote}`, { size: 9, color: MUTED });

  if (doc.companyIntro) {
    w.heading('About ' + doc.preparedBy.name);
    w.text(doc.companyIntro);
  }
  if (doc.summary) {
    w.heading('Summary');
    w.text(doc.summary);
  }
  if (doc.scope) {
    w.heading('Scope of work');
    w.text(doc.scope);
  }

  w.heading('Equipment and services');
  for (const g of doc.groups) {
    w.row(g.label, g.subtotalCents !== undefined ? money(g.subtotalCents) : '', { bold: true });
    for (const i of g.items) {
      w.row(`${i.quantity} × ${i.name}`, i.extendedCents !== undefined ? money(i.extendedCents) : '', { indent: 12, size: 9 });
    }
    w.y -= 4;
  }
  if (doc.services.length) {
    w.row('Installation and services', '', { bold: true });
    for (const s of doc.services) w.row(`${s.name}${s.laborHours !== undefined ? ` (${s.laborHours} hr)` : ''}`, s.extendedCents !== undefined ? money(s.extendedCents) : '', { indent: 12, size: 9 });
  }
  if (doc.options.length) {
    w.y -= 4;
    w.row('Options (not included in the total)', '', { bold: true });
    for (const o of doc.options) w.row(o.name, o.extendedCents !== undefined ? money(o.extendedCents) : '', { indent: 12, size: 9 });
  }

  w.heading('Investment');
  const t = doc.totals;
  for (const fee of investmentRows(t)) w.row(fee.label, money(fee.amountCents));
  w.row('Subtotal', money(t.subtotalCents));
  if (t.discountCents) w.row('Discount', `-${money(t.discountCents)}`);
  for (const a of t.adjustments) w.row(a.label, a.amountCents < 0 ? `-${money(-a.amountCents)}` : money(a.amountCents));
  if (t.taxCents) w.row('Tax', money(t.taxCents));
  w.row('Total', money(t.totalCents), { bold: true, size: 12 });

  if (doc.paymentSchedule.length) {
    w.heading('Payment schedule');
    for (const m of doc.paymentSchedule) w.row(`${m.label} (${m.basisPoints / 100}%)${m.due ? ` · ${m.due}` : ''}`, money(m.amountCents));
  }
  if (doc.supportPlans.length) {
    w.heading('Service plans');
    for (const s of doc.supportPlans) {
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
    w.text(body, { size: 9 });
  }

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

  // Page numbers.
  w.pages.forEach((pg, i) => pg.drawText(`${p.number} v${p.version} · page ${i + 1} of ${w.pages.length}`, { x: M, y: 28, size: 8, font, color: MUTED }));
  pdf.setTitle(`Proposal ${p.number} v${p.version}`);
  pdf.setProducer('ProTech OS');
  const bytes = await pdf.save();
  return { bytes, pageCount: w.pages.length };
}
