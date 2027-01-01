// Technician and office copies include a schedule. The illustrated copy
// uses the same flat drawings as the mobile builder, without prices. Avery
// device and cable labels are appended only when requested.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib';
import { isFiller, placeableRu, type Check, type RackDoc, type Totals } from '@shared/rackbuilder-rules';
import type { JobInfo } from './job-link';
import type { LockInfo, Snapshot } from './racks';
import { drawWiring, wiringLabels } from './wiring-print';
import type { WiringPlan } from '@shared/rack-wiring';
import { qrMatrix } from './qr';

export type Copy = 'technician' | 'office' | 'illustrated';
export interface PrintInput {
  doc: RackDoc;
  wiring?: WiringPlan;
  specs: Snapshot[];
  totals: Totals;
  checks: Check[];
  job: JobInfo | null;
  clientName: string;
  locked: LockInfo | null;
  version: number;
  printedAt: Date;
  copy: Copy;
  /** Office copy only: sell price per device id (dollars). */
  prices?: Map<string, number | null>;
  /** Where the QR codes point (the job in ProTech OS). */
  qrUrl?: string;
  labels?: boolean;
}

// PDF standard fonts use WinAnsi; replace what they cannot draw instead of failing on a name.
const safe = (v: unknown) => String(v ?? '').replace(/[‐-―]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7e -ÿ]/g, '?');
const day = (d: Date) => d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
const sideTag = (p: { side?: string; face?: string }) => (p.face === 'rear' ? ' rear' : '') + (p.side ? ` ${p.side === 'left' ? 'L' : 'R'}` : '');
const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
const num = (n: number | null | undefined, unit = '') => (n == null ? '-' : `${Math.round(n * 10) / 10}${unit}`);

let logoBytes: Promise<Buffer | null> | undefined;
const logo = () => (logoBytes ??= readFile(path.join(process.cwd(), 'server/assets/rackbuilder/protech-logo.png')).catch(() => null));

const ink = rgb(0.11, 0.14, 0.18);
const muted = rgb(0.42, 0.45, 0.5);
const line = rgb(0.78, 0.8, 0.83);
const W = 612, H = 792, M = 40;

function fit(font: PDFFont, text: string, size: number, width: number) {
  const s = safe(text);
  if (font.widthOfTextAtSize(s, size) <= width) return s;
  let t = s;
  while (t.length > 1 && font.widthOfTextAtSize(`${t}...`, size) > width) t = t.slice(0, -1);
  return `${t}...`;
}

function categoryColor(category: string | null) {
  const c = (category ?? '').toLowerCase();
  if (/power|ups|pdu/.test(c)) return rgb(0.98, 0.86, 0.86);
  if (/amp/.test(c)) return rgb(0.99, 0.9, 0.8);
  if (/network|switch|router|patch/.test(c)) return rgb(0.85, 0.91, 0.99);
  if (/control/.test(c)) return rgb(0.84, 0.95, 0.91);
  if (/blank|vent|access/.test(c)) return rgb(0.93, 0.93, 0.94);
  return rgb(0.92, 0.9, 0.98);
}

function drawQr(page: PDFPage, text: string, x: number, y: number, size: number) {
  const m = qrMatrix(text);
  const cell = size / (m.length + 2);
  for (let r = 0; r < m.length; r++) for (let c = 0; c < m.length; c++) {
    if (m[r]![c]) page.drawRectangle({ x: x + (c + 1) * cell, y: y + size - (r + 2) * cell, width: cell, height: cell, color: rgb(0, 0, 0) });
  }
}

export async function renderRackPdf(input: PrintInput): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const { doc, job } = input;
  pdf.setTitle(safe(`${doc.rack.name} - ${job?.name ?? input.clientName}`));
  pdf.setAuthor('ProTech Audio & Video');
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const bytes = await logo();
  let logoImg: PDFImage | undefined;
  if (bytes) try { logoImg = await pdf.embedPng(bytes); } catch { /* no logo: the header still prints */ }
  const specs = new Map(input.specs.map((s) => [s.id, s]));
  const jobLine = job ? [job.name, job.number, job.customerName].filter(Boolean).join('  |  ') : input.clientName;
  const lockLine = input.locked
    ? `Locked for install${input.locked.byName ? ` by ${input.locked.byName}` : ''} on ${day(new Date(input.locked.at))}`
    : 'Not locked for install (draft)';

  const header = (page: PDFPage, title: string) => {
    let y = H - M;
    if (logoImg) {
      const h = 34, w = (logoImg.width / logoImg.height) * h;
      page.drawImage(logoImg, { x: M, y: y - h, width: w, height: h });
    }
    page.drawText(safe(title), { x: W - M - bold.widthOfTextAtSize(safe(title), 15), y: y - 14, size: 15, font: bold, color: ink });
    const sub = `${input.copy === 'office' ? 'Office copy' : input.copy === 'illustrated' ? 'Illustrated copy' : 'Technician copy'}  |  Printed ${day(input.printedAt)}`;
    page.drawText(safe(sub), { x: W - M - regular.widthOfTextAtSize(safe(sub), 8), y: y - 28, size: 8, font: regular, color: muted });
    y -= 50;
    page.drawText(fit(bold, doc.rack.name, 13, W - 2 * M), { x: M, y, size: 13, font: bold, color: ink });
    y -= 15;
    page.drawText(fit(regular, jobLine, 9.5, W - 2 * M), { x: M, y, size: 9.5, font: regular, color: ink });
    y -= 13;
    const facts = `${doc.rack.heightU}U ${doc.rack.type === 'wall' ? 'wall' : doc.rack.type === 'swing' ? 'swing-out' : 'floor'} rack  |  ${doc.rack.depthIn}" deep  |  Version ${input.version}  |  ${lockLine}`;
    page.drawText(fit(regular, facts, 8.5, W - 2 * M), { x: M, y, size: 8.5, font: regular, color: input.locked ? ink : rgb(0.62, 0.3, 0.05) });
    y -= 10;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: line });
    return y - 14;
  };
  const footer = (page: PDFPage) => page.drawText('ProTech Audio & Video', { x: M, y: 22, size: 7, font: regular, color: muted });

  // ---------- Page 1: front elevation ----------
  const t = input.totals;
  const load = (t.estimatedWattsCount ? '~' : '') + num(t.watts, ' W') + (t.unknown.watts ? ' known' : '');
  let y = 0;
  const style = {regular,bold,header,footer};
  const illustrated = input.copy === 'illustrated' && await import('./print-illustrated');
  const art = illustrated && (await import('./print-art')).printArt(pdf,bytes);
  if (illustrated && art) {
    await illustrated.drawElevations(pdf, input, art, style);
  } else for (const face of ['front', 'rear']) {
    if (face === 'rear' && !doc.devices.some(p => p.face === 'rear')) continue;
    const p1 = pdf.addPage([W, H]);
    y = header(p1, face === 'rear' ? 'Rack elevation - rear mounts' : 'Rack elevation - front');
    const bottomArea = 112;
    const unitH = Math.min(18, (y - bottomArea) / doc.rack.heightU);
    const rackW = 300, left = (W - rackW) / 2, base = y - unitH * doc.rack.heightU;
    p1.drawRectangle({ x: left - 14, y: base - 4, width: rackW + 28, height: unitH * doc.rack.heightU + 8, color: rgb(0.2, 0.22, 0.25) });
    for (let u = 1; u <= doc.rack.heightU; u++) {
      const ry = base + (u - 1) * unitH;
      p1.drawRectangle({ x: left, y: ry, width: rackW, height: unitH, color: rgb(0.97, 0.97, 0.98), borderColor: line, borderWidth: 0.3 });
      const label = String(u);
      const size = Math.min(7, unitH * 0.6);
      p1.drawText(label, { x: left - 12, y: ry + (unitH - size) / 2 + 1, size, font: regular, color: rgb(0.85, 0.86, 0.88) });
    }
    for (const p of doc.devices) {
      if ((p.face ?? 'front') !== face || doc.devices.some(item => item.shelfId === p.id)) continue;
      const s = specs.get(p.modelId);
      const ru = (s && !s.missing ? placeableRu(s) : null) ?? 1;
      const half = s?.width === 'half';
      const x = left + 1 + (half && p.side === 'right' ? rackW / 2 : 0);
      const w = (half ? rackW / 2 : rackW) - 2;
      const dy = base + (p.uBottom - 1) * unitH;
      const h = Math.max(1, ru * unitH - 1);
      p1.drawRectangle({ x, y: dy + 0.5, width: w, height: h, color: categoryColor(s?.category ?? null), borderColor: rgb(0.35, 0.38, 0.42), borderWidth: 0.6 });
      const size = Math.max(5, Math.min(8.5, h - 3));
      const text = `${s && !s.missing ? `${s.manufacturer ?? ''} ${s.model}`.trim() : p.name}`;
      p1.drawText(fit(regular, text, size, w - 34), { x: x + 4, y: dy + (h - size) / 2 + 1.5, size, font: regular, color: ink });
      const pos = ru > 1 ? `U${p.uBottom}-${p.uBottom + ru - 1}` : `U${p.uBottom}`;
      p1.drawText(pos, { x: x + w - 4 - regular.widthOfTextAtSize(pos, Math.min(size, 7)), y: dy + (h - size) / 2 + 1.5, size: Math.min(size, 7), font: regular, color: muted });
    }
    // Totals and the three checks under the rack.
    let ty = base - 26;
    const facts = [
      `Space: ${t.ruUsed}U used, ${t.ruFree}U free`,
      `Expansion: ${t.expansion.availableU == null ? 'check heights' : t.expansion.availableU + 'U'} (${t.expansion.requiredU}U min)`,
      `Power: ${load}`, `Heat: ${t.btu.toLocaleString('en-US')} BTU/h`,
      `Weight: ${num(t.weightLb, ' lb')}`, `PoE: ${num(t.poeUsedW, ' W')} of ${num(t.poeBudgetW, ' W')}`, `Outlets: ${t.outlets}`,
    ].join('   ');
    p1.drawText(fit(regular, facts, 8.5, W - 2 * M), { x: M, y: ty, size: 8.5, font: regular, color: ink });
    ty -= 14;
    for (const c of input.checks) {
      const status = c.ok ? 'OK' : `Check: ${c.problems.map((p) => p.message).join('; ')}`;
      p1.drawText(fit(bold, c.label, 8.5, 140), { x: M, y: ty, size: 8.5, font: bold, color: ink });
      p1.drawText(fit(regular, status, 8.5, W - 2 * M - 120), { x: M + 120, y: ty, size: 8.5, font: regular, color: c.ok ? rgb(0.1, 0.45, 0.25) : rgb(0.62, 0.3, 0.05) });
      ty -= 12;
    }
    if (t.unknown.watts || t.unknown.weight) {
      p1.drawText(`Missing operating power for ${t.unknown.watts}, weight for ${t.unknown.weight} device(s).`, { x: M, y: ty, size: 7.5, font: regular, color: muted });
    }
    footer(p1);
  }

  // ---------- Page 2: equipment schedule ----------
  const office = input.copy === 'office';
  const groups = new Map<string, { s?: Snapshot; name: string; positions: string[] }>();
  for (const p of [...doc.devices].sort((a, b) => b.uBottom - a.uBottom)) {
    const g = groups.get(p.modelId) ?? { s: specs.get(p.modelId), name: p.name, positions: [] };
    g.positions.push(`U${p.uBottom}${sideTag(p)}`);
    groups.set(p.modelId, g);
  }
  const cols = office
    ? [['Qty', 28], ['Device', 170], ['Category', 70], ['RU', 26], ['Where', 70], ['Watts', 40], ['lb', 34], ['Each', 46], ['Total', 48]] as const
    : [['Qty', 30], ['Device', 210], ['Category', 84], ['RU', 30], ['Where', 84], ['Watts', 46], ['lb', 48]] as const;
  let page = pdf.addPage([W, H]);
  y = header(page, 'Equipment schedule');
  const drawHead = () => {
    let x = M;
    for (const [label, w] of cols) { page.drawText(label, { x, y, size: 8.5, font: bold, color: muted }); x += w; }
    y -= 6;
    page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.5, color: line });
    y -= 13;
  };
  drawHead();
  let grand = 0;
  const rows = [...groups.values()];
  if (!rows.length) page.drawText('No equipment in this rack yet.', { x: M, y, size: 9, font: regular, color: muted });
  for (const g of rows) {
    if (y < 70) { footer(page); page = pdf.addPage([W, H]); y = header(page, 'Equipment schedule (continued)'); drawHead(); }
    const s = g.s && !g.s.missing ? g.s : undefined;
    const ru = s ? placeableRu(s) : null;
    const where = g.positions.join(', ');
    const each = office ? input.prices?.get(g.s?.id ?? '') ?? null : null;
    if (each != null) grand += each * g.positions.length;
    const cells = [
      String(g.positions.length), s ? `${s.manufacturer ?? ''} ${s.model}`.trim() : `${g.name} (not in the device list)`, s?.category ?? '-',
      ru == null ? '-' : String(ru), where, (s?.power?.basis === 'base' || s?.power?.basis === 'typical' ? '~' : '') + num(s?.watts), num(s?.weightLb),
      ...(office ? [each == null ? '-' : money(each), each == null ? '-' : money(each * g.positions.length)] : []),
    ];
    let x = M;
    cells.forEach((cell, i) => {
      const w = cols[i]![1];
      page.drawText(fit(i === 1 ? bold : regular, cell, 8.5, w - 6), { x, y, size: 8.5, font: i === 1 ? bold : regular, color: ink });
      x += w;
    });
    y -= 15;
  }
  y -= 6;
  page.drawLine({ start: { x: M, y: y + 10 }, end: { x: W - M, y: y + 10 }, thickness: 0.5, color: line });
  const sum = `${doc.devices.length} device(s)  |  ${t.ruUsed}U of ${t.heightU}U  |  ${load}  |  ${t.btu.toLocaleString('en-US')} BTU/h  |  ${num(t.weightLb, ' lb')}` +
    (office ? `  |  Equipment ${money(grand)}` : '');
  page.drawText(fit(bold, sum, 8.5, W - 2 * M), { x: M, y: y - 4, size: 8.5, font: bold, color: ink });
  footer(page);
  if (illustrated) illustrated.drawScheduleChecks(pdf, page, y - 25, input, style);

  if (input.wiring) {
    const panels = art ? await art.panels(input.wiring.panels) : undefined;
    drawWiring(pdf, input.wiring, { ...style, panels });
    if (illustrated && art && input.wiring.signals) {
      await illustrated.drawEquipment(pdf, input.wiring.signals, art, style);
    }
  }

  // Preserve the existing direct-call contract for legacy callers passing a
  // QR target. The illustrated report never appends labels by default.
  if (input.labels ?? (input.copy !== 'illustrated' && !!input.qrUrl)) {
    // ---------- Page 3+: Avery 5160-style labels ----------
    const labels: { title: string; lines: string[]; qr: boolean; custom?: boolean }[] = [];
    const rackShort = doc.rack.name;
    for (const p of [...doc.devices].sort((a, b) => b.uBottom - a.uBottom)) {
      const s = specs.get(p.modelId);
      if (s && !s.missing && isFiller(s)) continue;
      const ru = (s && !s.missing ? placeableRu(s) : null) ?? 1;
      const pos = `${ru > 1 ? `U${p.uBottom}-${p.uBottom + ru - 1}` : `U${p.uBottom}`}${sideTag(p)}`;
      const name = s && !s.missing ? `${s.manufacturer ?? ''} ${s.model}`.trim() : p.name;
      labels.push({ title: name, lines: [`${rackShort}  ${pos}`, job ? `${job.customerName ?? job.name}` : input.clientName], qr: true });
    }
    for (const p of [...doc.devices].sort((a, b) => b.uBottom - a.uBottom)) {
      const s = specs.get(p.modelId);
      if (s && !s.missing && isFiller(s)) continue;
      const name = s && !s.missing ? `${s.manufacturer ?? ''} ${s.model}`.trim() : p.name;
      labels.push({ title: `CABLE  ${rackShort} U${p.uBottom}${sideTag(p)}`, lines: [name], qr: false });
    }
    if (input.wiring) labels.push(...wiringLabels(input.wiring, regular));
    const perPage = 30, labelW = 189, labelH = 72, pitchX = 198, top = H - 36, leftEdge = 13.5;
    for (let start = 0; start < Math.max(labels.length, 1); start += perPage) {
      const lp = pdf.addPage([W, H]);
      lp.drawText(safe(`Labels: ${doc.rack.name} (Avery 5160 / 1" x 2-5/8")`), { x: leftEdge + 6, y: H - 22, size: 7, font: regular, color: muted });
      if (!labels.length) lp.drawText('No devices to label yet.', { x: leftEdge + 10, y: top - 30, size: 9, font: regular, color: muted });
      labels.slice(start, start + perPage).forEach((l, i) => {
        const col = i % 3, row = Math.floor(i / 3);
        const x = leftEdge + col * pitchX, ly = top - (row + 1) * labelH;
        lp.drawRectangle({ x, y: ly, width: labelW, height: labelH, borderColor: rgb(0.88, 0.89, 0.9), borderWidth: 0.3 });
        let tx = x + 8;
        if (l.qr && input.qrUrl) { drawQr(lp, input.qrUrl, x + 4, ly + 6, 60); tx = x + 68; }
        const tw = x + labelW - 6 - tx;
        lp.drawText(fit(bold, l.title, 9, tw), { x: tx, y: ly + labelH - 22, size: 9, font: bold, color: ink });
        const compact = l.custom && (l.lines.length > 3 || l.lines.some(t => regular.widthOfTextAtSize(safe(t), 8) > tw));
        const size = compact ? 7 : 8;
        l.lines.forEach((t2, k) => lp.drawText(fit(regular, t2, size, tw), {
          x: tx, y: ly + labelH - (compact ? 32 + k * 8 : 36 + k * 12), size, font: regular, color: ink,
        }));
      });
    }
  }
  const total = pdf.getPageCount();
  pdf.getPages().forEach((pg, i) => pg.drawText(`Page ${i + 1} of ${total}`, { x: W - M - 50, y: 22, size: 7, font: regular, color: muted }));
  return pdf.save();
}
