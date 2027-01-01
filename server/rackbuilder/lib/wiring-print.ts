import { traceSocket } from '@shared/wiring-paths';
import { describe, signalRuns, streamLink } from '@shared/signal-wiring';
import { circuitSummary, circuitIssue } from '@shared/signal-circuit';
import { routeSummary, routeIssue } from '@shared/signal-routing';
import { inspectionLabels } from '@shared/signal-types';
import { rgb, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import { faceplateNote, loadSummary, socketName, socketRows, type WiringPlan } from '@shared/rack-wiring';

const printable = (s: string) => s.replace(/[ΩΩ]/g,'ohm').replace(/→/g,'to').replace(/[‐-―]/g, '-').replace(/≈/g, '~').replace(/[’‘]/g, "'").replace(/[^\x20-\x7e -ÿ]/g, '?');

// Keep long custom names intact. Prefer word boundaries, breaking a long word
// only when needed to fit the remaining lines in a fixed-size print label.
function wrap(text: string, width: number, size: number, font: PDFFont, maxLines = Infinity) {
  const lines: string[] = [];
  let rest = text;
  while (font.widthOfTextAtSize(rest, size) > width) {
    let n = 1;
    while (n < rest.length && font.widthOfTextAtSize(rest.slice(0, n + 1), size) <= width) n++;
    const word = rest.lastIndexOf(' ', n);
    const split = word >= Math.max(1, Math.ceil(rest.length / (maxLines - lines.length))) ? word : n;
    lines.push(rest.slice(0, split));
    rest = rest.slice(split).trimStart();
  }
  lines.push(rest);
  return lines;
}

export function wiringLabels(plan: WiringPlan, regular?: PDFFont) {
  const labels = plan.panels.flatMap(p => p.sockets.flatMap(s => {
    if (!s.sourceKey) return [];
    // Keep the port and U number at the start, where the label cannot clip them.
    const text = printable(s.label);
    const split = text.length > 34 ? Math.max(text.lastIndexOf(' ', 34), 22) : text.length;
    const custom = s.autoLabel != null;
    const lines = custom && regular
      ? wrap(text, 175, 7, regular, 5)
      : [text.slice(0, split), text.slice(split).trim()].filter(Boolean);
    return [{ title: socketName(p, s) + '  |  ' + p.name, lines, qr: false, ...(custom ? { custom } : {}) }];
  }));
  for (const p of plan.panels) if (p.faceplate) {
    labels.push({ title: 'ACC  |  ' + p.name, lines: [p.faceplate, 'Green PDU jack'], qr: false });
    if (p.layout === 'wb12') labels.push({ title: 'Accessory AC  |  ' + p.name, lines: [p.faceplate], qr: false });
  }
  for (const link of plan.signals?.links ?? []) {
    if (!link.description || link.issue || streamLink(plan.signals!,link)) continue;
    const text = printable(link.description.replace('→', 'to'));
    labels.push({title:printable(link.label || 'Signal cable'),lines:regular ? wrap(text,175,7,regular,5).slice(0,5) : [text],qr:false,custom:true});
  }
  return labels;
}

interface PageStyle {
  regular: PDFFont;
  bold: PDFFont;
  header: (page: PDFPage, title: string) => number;
  footer: (page: PDFPage) => void;
}

const dark = rgb(.12, .16, .22), muted = rgb(.36, .4, .46), white = rgb(1, 1, 1);
const stripe = rgb(.95, .96, .97), teal = rgb(.03, .38, .34), amber = rgb(.55, .31, .06);
function fit(s: string, width: number, size: number, font: PDFFont) {
  const text = printable(s);
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let n = Math.min(text.length, Math.ceil(width / size * 6));
  while (n && font.widthOfTextAtSize(text.slice(0, n) + '...', size) > width) n--;
  return text.slice(0, n) + '...';
}

export function drawWiring(pdf: PDFDocument, plan: WiringPlan, { header, footer, bold, regular }: PageStyle) {
  const left = 40, width = 532;
  let page: PDFPage, y = 0;
  const begin = (title: string) => {
    page = pdf.addPage([612, 792]);
    y = header(page, title);
    footer(page);
  };
  for (const p of plan.panels) {
    const power = p.kind === 'power';
    const start = (continued = false) => {
      begin((power ? 'Power' : 'Network') + ' wiring' + (continued ? ' (continued)' : ''));
      y -= 4;
      page.drawText(fit(p.name, width, 12, bold), { x: left, y, size: 12, font: bold, color: dark });
      y -= 16;
      const info = [p.layout === 'schematic' ? 'Number guide - verify physical layout' : p.face + ' view',
        printable(loadSummary(p)),
        p.sfp ? p.sfp + ' additional SFP uplinks reserved' : '', p.cameraOnly ? 'Recorder camera ports only' : ''].filter(Boolean);
      page.drawText(info.join('  |  '), { x: left, y, size: 9, font: regular, color: muted });
      if (p.faceplate) {
        y -= 14;
        page.drawText(fit(faceplateNote(p), width, 9, regular), { x: left, y, size: 9, font: regular, color: dark });
      }
      y -= 8;
    };
    start();
    const rows = socketRows(p);
    const pitch = Math.min(power ? 52 : 40, width / rows[0].length);
    for (const row of rows) {
      if (y < 85) start(true);
      row.forEach((s, i) => {
        const x = left + i * pitch;
        const bg = s.reserved ? amber : s.sourceKey ? teal : stripe;
        const fg = s.reserved || s.sourceKey ? white : muted;
        page.drawRectangle({ x, y: y - 24, width: pitch - 2, height: 22, color: bg });
        if (pitch > 24) {
          if (power) {
            page.drawRectangle({ x: x + 6, y: y - 14, width: 1.5, height: 6, color: fg });
            page.drawRectangle({ x: x + 14, y: y - 14, width: 1.5, height: 6, color: fg });
            page.drawCircle({ x: x + 10.75, y: y - 17, size: 1.5, color: fg });
          } else {
            page.drawRectangle({ x: x + 4, y: y - 18, width: 12, height: 9, color: fg });
            page.drawRectangle({ x: x + 7, y: y - 10, width: 6, height: 3, color: fg });
            for (let i = 0; i < 5; i++) page.drawRectangle({ x: x + 6 + i * 2, y: y - 18, width: 1, height: 4, color: bg });
          }
        }
        const size = Math.min(10, pitch * .46);
        page.drawText(String(s.number), { x: x + pitch - 5 - bold.widthOfTextAtSize(String(s.number), size), y: y - 16, size, font: bold, color: fg });
      });
      y -= 25;
    }
    y -= 8;
    for (const s of p.sockets) {
      const lines = s.autoLabel != null ? wrap(printable(s.label), 390, 9, regular) : [fit(s.label, 390, 9, regular)];
      if (s.sourceKey && (s.path || p.feed)) {
        const trace = traceSocket(plan,p,s);
        for (const path of [trace.steps.join(' > '),trace.powerSteps && 'Supply · '+trace.powerSteps.join(' > '),...trace.warnings]) {
          if (path) lines.push(...wrap(printable(path),390,9,regular));
        }
      }
      const height = 17 + (lines.length - 1) * 11;
      if (y < 45 + height) start(true);
      if (s.number % 2) page!.drawRectangle({ x: left, y: y - height, width, height, color: stripe });
      page!.drawText(socketName(p, s), { x: left + 6, y: y - 12, size: 9, font: bold, color: muted });
      lines.forEach((line, i) => page.drawText(line, { x: left + 76, y: y - 12 - i * 11, size: 9, font: regular, color: s.reserved ? amber : s.sourceKey ? dark : muted }));
      if (s.watts != null) page!.drawText(s.estimate && power ? 'Check load' : (s.estimate ? '~' : '') + s.watts + ' W', { x: left + 470, y: y - 12, size: 8, font: regular, color: s.estimate ? amber : muted });
      y -= height;
    }
  }
  const signals = plan.signals;
  if (signals && (signals.links.length || signals.routes?.length)) {
    begin('Signal wiring');
    const block = (heading:string, rows:string[], review?:boolean) => {
      if (y < 98) begin('Signal wiring (continued)');
      for (const line of wrap(printable(heading),width,10,bold)) {
        if (y < 65) begin('Signal wiring (continued)');
        page!.drawText(line,{ x:left,y:y-12,size:10,font:bold,color:review ? amber : teal });
        y -= 13;
      }
      y -= 2;
      for (const text of rows) for (const line of wrap(printable(text),width,10,regular)) {
        if (y < 65) begin('Signal wiring (continued)');
        page!.drawText(line,{ x:left,y:y-12,size:10,font:regular,color:dark });
        y -= 12;
      }
      y -= 10;
    };
    for (const link of signalRuns(signals).flat()) {
      const rows = [link.description || 'Check terminals'];
      const load = link.circuit && circuitIssue(signals,link);
      if (link.circuit) {
        rows.push(circuitSummary(signals,link));
        const unit=link.circuit.mode==='parallel'?' ohm':' W';
        for (const [i,d] of link.circuit.drops.entries()) rows.push(
          'Speaker '+(i+1)+' · '+describe(signals,d.terminal)+(d.value ? ' · '+d.value+unit : ''));
      }
      if (link.owner) rows.push('Edit in '+link.owner.name);
      if (link.inspection?.note) rows.push('Field note · '+link.inspection.note);
      const review = link.issue || load || link.inspection?.state==='review';
      const heading = [streamLink(signals,link) ? 'AV stream' : null,link.label || 'Signal',
        review ? 'Needs review' : inspectionLabels[link.inspection?.state??'planned'],link.issue].filter(Boolean).join(' | ');
      block(heading,rows,!!review);
    }
    for (const route of signals.routes ?? []) {
      const issue = routeIssue(signals,route);
      block('Video route',[routeSummary(signals,route),...(issue?[issue]:[])],!!issue);
    }
  }
  if (plan.warnings.length) {
    if (y < 105) begin('Wiring checks');
    y -= 22;
    page!.drawText('Review before installation', { x: left, y, size: 11, font: bold, color: amber });
    for (const warning of plan.warnings) {
      if (y < 65) begin('Wiring checks');
      y -= 15;
      page!.drawText(fit(warning, width, 9, regular), { x: left, y, size: 9, font: regular, color: dark });
    }
  }
}
