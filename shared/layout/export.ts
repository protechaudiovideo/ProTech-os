// Layout PDF export (LAY-40, LAY-41, LAY-04), ported from the standalone app. Each floor's original page is
// embedded as vector at its own size (rotated pages upright), then the same primitives the editor draws go on top.
// Runs in the browser (the editor) and in Node (tests): it only needs pdf-lib and a way to read each plan PDF.
import {
  PDFDocument, PDFString, StandardFonts, LineJoinStyle, closePath, concatTransformationMatrix, degrees, fillAndStroke, lineTo, moveTo, popGraphicsState,
  pushGraphicsState, rgb, setDashPattern, setFillingColor, setLineJoin, setLineWidth, setStrokingColor, stroke, type PDFFont, type PDFImage, type PDFPage,
} from 'pdf-lib';
import { DEVICE_MAP, baseIconPt } from './devices';
import { cableCaption, deviceBounds, deviceUnit, iconPrims, legendLayout, legendSheetWidth, polylineMidpoint, type Prim } from './geometry';
import { appendElectricalSchedule, electricalNumbers } from './electricalSchedule';
import { fitRoomName, roomBoxes } from './roomLabel';
import type { PlanDoc } from './types';

export interface ExportOptions {
  floorIds: string[];
  draft?: boolean;
  previous?: boolean;
  tech?: boolean;
  appOrigin?: string;
  rooms: boolean;
  roomNames: boolean;
  cables: boolean;
  labels: boolean;
  legend: boolean;
  /** Omit these marker types from this download only. The key still counts the entire floor. */
  hiddenTypes?: readonly string[];
}

/** Client: icons, legend and title block. Tech: adds rooms, room names, cables and labels. */
export const EXPORT_PRESETS: Record<'client' | 'tech', Omit<ExportOptions, 'floorIds' | 'hiddenTypes'>> = {
  client: { rooms: false, roomNames: false, cables: false, labels: false, legend: true },
  tech: { tech: true, rooms: true, roomNames: true, cables: true, labels: true, legend: true },
};

type M = [number, number, number, number, number, number];

function hex(c: string | undefined) {
  if (!c || c === 'none' || c === 'transparent') return null;
  const m = c.replace('#', '');
  const n = parseInt(m.length === 3 ? m.split('').map((x) => x + x).join('') : m.slice(0, 6), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

/** Standard fonts only carry WinAnsi; anything else (emoji, some quotes) is replaced so the export never fails. */
function printable(font: PDFFont, text: string) {
  let out = '';
  for (const ch of text) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      out += '?';
    }
  }
  return out;
}

/** Draw y-down primitives under matrix m. */
function drawPrims(page: PDFPage, defaultFont: PDFFont, prims: Prim[], m: M, monoFont?: PDFFont, boldMono?: PDFFont) {
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...m));
  for (const p of prims) {
    const strokeC = 'stroke' in p ? hex(p.stroke) : null;
    const fillC = 'fill' in p ? hex(p.fill) : null;
    const sw = 'sw' in p ? (p.sw ?? 0.05) : 0.05;
    switch (p.k) {
      case 'path':
        // drawSvgPath flips y internally. Cancel that flip in our y-down space.
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, -1, p.x, p.y), setLineJoin(LineJoinStyle.Round));
        page.drawSvgPath(p.d, { x: 0, y: 0, scale: p.scale, color: fillC!, borderColor: strokeC ?? undefined, borderWidth: strokeC ? sw : 0 });
        page.pushOperators(popGraphicsState());
        break;
      case 'circle':
        page.drawEllipse({ x: p.cx, y: p.cy, xScale: p.r, yScale: p.r, color: fillC ?? undefined, borderColor: strokeC ?? undefined, borderWidth: strokeC ? sw : 0 });
        break;
      case 'rect':
        page.drawRectangle({ x: p.x, y: p.y, width: p.w, height: p.h, color: fillC ?? undefined, borderColor: strokeC ?? undefined, borderWidth: strokeC ? sw : 0 });
        break;
      case 'poly': {
        if (!p.pts.length) break;
        const ops = [pushGraphicsState(), setLineWidth(sw), setLineJoin(LineJoinStyle.Round)];
        if (strokeC) ops.push(setStrokingColor(strokeC));
        if (fillC && !p.open) ops.push(setFillingColor(fillC));
        ops.push(moveTo(p.pts[0]![0], p.pts[0]![1]));
        for (const q of p.pts.slice(1)) ops.push(lineTo(q[0], q[1]));
        if (!p.open) ops.push(closePath());
        ops.push(fillC && !p.open ? fillAndStroke() : stroke());
        ops.push(popGraphicsState());
        page.pushOperators(...ops);
        break;
      }
      case 'text': {
        const font = p.mono && p.bold && boldMono ? boldMono : p.mono && monoFont ? monoFont : defaultFont;
        const text = printable(font, p.text);
        const w = font.widthOfTextAtSize(text, p.size);
        // local flip so text reads upright in the y-down space
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(1, 0, 0, -1, p.x, p.y));
        page.drawText(text, { x: p.anchor === 'middle' ? -w / 2 : 0, y: -p.size * (p.mono ? 0.285 : 0.35), size: p.size, font, color: hex(p.color) ?? rgb(0, 0, 0) });
        page.pushOperators(popGraphicsState());
        break;
      }
    }
  }
  page.pushOperators(popGraphicsState());
}

function mul(a: M, b: M): M {
  // a ∘ b (apply b first, then a)
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

// Preserve every row's original geometry, symbol and count, including for a floor
// with no visible markers. The second line also distinguishes hidden rows in grayscale.
function filteredKey(prims: Prim[], hidden: Set<string>): Prim[] {
  return prims.flatMap<Prim>(p => {
    if (p.k !== 'text' || !p.legendRow || !hidden.has(p.legendRow.type)) return [p];
    const { x, y, w, h } = p.legendRow;
    const label = { ...p, color: '#ba1616', bold: true };
    return [
      { k: 'rect', x, y, w, h, fill: '#fee2e2' },
      { ...label, y: p.y - p.size * 0.635 },
      { ...label, y: p.y + p.size * 0.615, text: 'Hidden' },
    ];
  });
}

export async function exportPlanPdf(
  doc: PlanDoc,
  planName: string,
  opts: ExportOptions,
  readFile: (fileId: string) => Promise<ArrayBuffer | Uint8Array>,
  readLogo: () => Promise<ArrayBuffer | Uint8Array>,
): Promise<Uint8Array> {
  const out = await PDFDocument.create();
  out.setTitle(`${doc.address || planName} - Design Plan`);
  out.setAuthor(doc.designer || 'ProTech Audio & Video');
  out.setCreator('ProTech OS Layout');
  const font = await out.embedFont(StandardFonts.Helvetica);
  const hidden = new Set(opts.hiddenTypes);
  const numbers = opts.tech && !hidden.has('outlet') ? electricalNumbers(doc, opts.floorIds) : new Map<string, string>();
  const boldMono = hidden.size ? out.embedStandardFont(StandardFonts.CourierBold) : undefined;
  let monoFont: PDFFont | undefined;
  let logo: PDFImage | undefined;
  const srcCache = new Map<string, PDFDocument>();

  for (const floor of doc.floors.filter((f) => opts.floorIds.includes(f.id))) {
    if (!srcCache.has(floor.fileId)) srcCache.set(floor.fileId, await PDFDocument.load(await readFile(floor.fileId), { ignoreEncryption: true }));
    const src = srcCache.get(floor.fileId)!;
    const srcPage = src.getPage(floor.pageIndex);
    const crop = srcPage.getCropBox();
    const emb = await out.embedPage(srcPage, { left: crop.x, bottom: crop.y, right: crop.x + crop.width, top: crop.y + crop.height });
    const W = floor.widthPt;
    const H = floor.heightPt;
    const key = opts.legend && floor.legend.visible ? legendLayout(doc, planName, floor) : null;
    const sheetWidth = legendSheetWidth(W, key?.box);
    const page = out.addPage([sheetWidth, H]);
    const w0 = crop.width;
    const h0 = crop.height;
    const rot = ((floor.rotation % 360) + 360) % 360;
    if (rot === 0) page.drawPage(emb, { x: 0, y: 0, width: w0, height: h0 });
    else if (rot === 90) page.drawPage(emb, { x: 0, y: w0, width: w0, height: h0, rotate: degrees(-90) });
    else if (rot === 180) page.drawPage(emb, { x: w0, y: h0, width: w0, height: h0, rotate: degrees(180) });
    else page.drawPage(emb, { x: h0, y: 0, width: w0, height: h0, rotate: degrees(90) });

    const flip: M = [1, 0, 0, -1, 0, H]; // y-down page space -> PDF space
    const unitPt = baseIconPt(W, 1);
    const rooms = doc.rooms.filter((x) => x.floorId === floor.id && x.points.length >= 3);

    if (opts.rooms) {
      for (const r of rooms) {
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...flip), setDashPattern([unitPt * 0.3, unitPt * 0.2], 0));
        drawPrims(page, font, [{ k: 'poly', pts: r.points, stroke: '#2563c9', sw: unitPt * 0.06 }], [1, 0, 0, 1, 0, 0]);
        page.pushOperators(popGraphicsState());
      }
    }
    if (opts.roomNames) {
      for (const r of rooms) {
        if (r.printedName === r.name) continue;
        const size = unitPt * 0.45;
        const label = fitRoomName(roomBoxes(r.points), r.name, size, line => font.widthOfTextAtSize(printable(font, line), size));
        if (!label) continue;
        const { x, y, lines, leading } = label;
        drawPrims(page, font, lines.map((text, i) => ({
          k: 'text', x, y: y + (i - (lines.length - 1) / 2) * leading, text, size, color: '#2563c9', anchor: 'middle',
        })), flip);
      }
    }
    if (opts.cables) {
      for (const c of doc.cables.filter((x) => x.floorId === floor.id && x.points.length >= 2)) {
        page.pushOperators(pushGraphicsState(), concatTransformationMatrix(...flip), setDashPattern([unitPt * 0.4, unitPt * 0.2], 0));
        drawPrims(page, font, [{ k: 'poly', pts: c.points, stroke: c.color, sw: unitPt * 0.08, open: true }], [1, 0, 0, 1, 0, 0]);
        page.pushOperators(popGraphicsState());
        // The cable's label and length (once the floor has a scale) at its halfway point.
        const caption = opts.labels ? cableCaption(c, floor) : '';
        if (caption) {
          const mid = polylineMidpoint(c.points);
          drawPrims(page, font, [{ k: 'text', x: mid[0], y: mid[1] - unitPt * 0.35, text: caption, size: unitPt * 0.36, color: c.color, anchor: 'middle' }], flip);
        }
      }
    }
    let omitted = 0;
    for (const d of doc.devices.filter((x) => x.floorId === floor.id)) {
      if (hidden.has(d.type)) {
        omitted++;
        continue;
      }
      const def = DEVICE_MAP[d.type];
      if (!def) continue;
      const u = deviceUnit(doc, W, d);
      const a = (d.rot * Math.PI) / 180;
      const ux = u * (d.stretchX ?? 1), uy = u * (d.stretchY ?? 1);
      const local: M = [Math.cos(a) * ux, Math.sin(a) * ux, -Math.sin(a) * uy, Math.cos(a) * uy, d.x, d.y];
      drawPrims(page, font, iconPrims(def), mul(flip, local));
      const preview = opts.tech && d.type === 'media_box' && d.mediaBoxId && d.mediaBoxVersion;
      if (preview && opts.appOrigin && /^https?:\/\//i.test(opts.appOrigin)) {
        const bounds = deviceBounds(doc, W, d);
        const target = new URL('/rack-builder/media-boxes/' + encodeURIComponent(d.mediaBoxId!), opts.appOrigin);
        target.searchParams.set('version', String(d.mediaBoxVersion));
        // The authenticated exact revision stays pinned even if the box changes.
        page.node.addAnnot(out.context.register(out.context.obj({
          Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0],
          Rect: [d.x - bounds.halfWidth, H - d.y - bounds.halfHeight, d.x + bounds.halfWidth, H - d.y + bounds.halfHeight],
          A: { Type: 'Action', S: 'URI', URI: PDFString.of(target.href) },
        })));
      }
      const label = [numbers.get(d.id), opts.labels ? d.label : '', preview && 'Box v' + d.mediaBoxVersion].filter(Boolean).join(' ');
      if (label) {
        drawPrims(page, font, [{ k: 'text', x: d.x, y: d.y + deviceBounds(doc, W, d).halfHeight + u * 0.35, text: label, size: u * 0.4, color: '#334155', anchor: 'middle' }], flip);
      }
    }
    let completeKey = false;
    if (key) {
      const lg = key;
      monoFont ??= out.embedStandardFont(StandardFonts.Courier);
      if (!logo) {
        try {
          logo = await out.embedPng(await readLogo());
        } catch (cause) {
          throw new Error('Could not load the ProTech logo. Retry or export without the legend.', { cause });
        }
      }
      const { box } = lg;
      completeKey = box.x >= 0 && box.y >= 0 && box.x + box.w <= sheetWidth && box.y + box.h <= H;
      drawPrims(page, font, omitted ? filteredKey(lg.prims, hidden) : lg.prims, flip, monoFont, boldMono);
      const { x, y, w, h } = lg.logo;
      page.drawImage(logo, { x, y: H - y - h, width: w, height: h });
      for (const ic of lg.icons) drawPrims(page, font, iconPrims(ic.def), mul(flip, [ic.unit, 0, 0, ic.unit, ic.cx, ic.cy]));
    }
    // A clipped or disabled key cannot reliably signal a partial installation drawing.
    if (omitted && !completeKey && boldMono) {
      const text = `FILTERED - ${omitted} DEVICE${omitted === 1 ? '' : 'S'} HIDDEN`;
      const size = Math.min(unitPt * 0.75, H / 12);
      const width = boldMono.widthOfTextAtSize(text, size);
      const x = (W - width) / 2;
      page.drawRectangle({ x: x - size, y: size / 2, width: width + 2 * size, height: size * 1.8, color: rgb(1, 0.89, 0.89) });
      page.drawText(text, { x, y: size * 1.1, size, font: boldMono, color: rgb(0.73, 0.08, 0.08) });
    }
  }
  appendElectricalSchedule(out, doc, numbers, planName);
  // Extend the sheet above the drawing. Do not cover walls or the legend.
  if (opts.draft || opts.previous) {
    const stamp = opts.draft ? 'DRAFT  /  NOT FOR INSTALLATION' : 'PREVIOUS VERSION  /  NOT FOR INSTALLATION';
    const face = out.embedStandardFont(StandardFonts.HelveticaBold);
    for (const page of out.getPages()) {
      const { width, height } = page.getSize();
      const size = Math.min(22, width / 32);
      page.setHeight(height + size * 2);
      page.drawText(stamp, { x: size * 0.7, y: height + size * 0.55, font: face, size, color: rgb(0.68, 0.19, 0.02) });
    }
  }
  return out.save();
}

/** "12 Oak Street - Design Plan.pdf" / "... - Tech Plan.pdf" */
export function exportFileName(doc: Pick<PlanDoc, 'address'>, planName: string, preset: 'client' | 'tech', filtered = false) {
  const base = (doc.address || planName).replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Plan';
  return `${base} - ${preset === 'client' ? 'Design Plan' : 'Tech Plan'}${filtered ? ' - Filtered' : ''}.pdf`;
}
