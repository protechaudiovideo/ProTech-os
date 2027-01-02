import { networkCable, panelCable, signalCable } from '@shared/wiring-cables';
import { networkPeer, networkName, networkNote, networkPartner, switchEnd } from '@shared/network-ports';
import { traceSocket } from '@shared/wiring-paths';
import { signalWireLabel, speakerWireName, wireName, wireTitle } from '@shared/wire-labels';
import { resolve, signalRuns, streamLink } from '@shared/signal-wiring';
import { circuitSummary, circuitIssue } from '@shared/signal-circuit';
import { routeSummary, routeIssue } from '@shared/signal-routing';
import { inspectionLabels, type SignalPlan, type Terminal } from '@shared/signal-types';
import { rgb, type PDFDocument, type PDFFont, type PDFPage, type PDFImage } from 'pdf-lib';
import { faceplateNote, loadSummary, socketName, socketRows, panelSockets, type WiringPanel, type WiringPlan, type WiringSocket } from '@shared/rack-wiring';

export const printable = (s: string) => s.replace(/[ΩΩ]/g,'ohm').replace(/→/g,'to').replace(/[‐-―]/g, '-').replace(/≈/g, '~').replace(/[’‘]/g, "'").replace(/[^\x20-\x7e -ÿ]/g, '?');

// Keep long custom names intact. Prefer word boundaries, breaking a long word
// only when needed to fit the remaining lines in a fixed-size print label.
export function wrap(text: string, width: number, size: number, font: PDFFont, maxLines = Infinity) {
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

const directConnections = (plan: WiringPlan) => plan.network?.links.filter(link =>
  !link.a.port.startsWith('socket-') && !link.b.port.startsWith('socket-')) ?? [];

function socketLabel(s: WiringSocket) {
  return s.autoLabel != null ? wireTitle(s.label) : wireName(s.label);
}

function signalEnd(plan: SignalPlan, terminal: Terminal) {
  const end = resolve(plan, terminal);
  if (!end) return 'Unavailable terminal';
  const { unit, port } = end;
  const speaker = port.direction === 'in' && (port.kind === 'speaker' || port.kind === 'distributed');
  return (speaker ? speakerWireName(unit) : wireTitle(unit.name)) + ' · ' + wireTitle(port.label);
}

export function wiringLabels(plan: WiringPlan, regular?: PDFFont) {
  const labels = plan.panels.flatMap(p => panelSockets(p).flatMap(s => {
    if (!s.sourceKey) return [];
    // Keep the port and U number at the start, where the label cannot clip them.
    const text = printable(socketLabel(s));
    const split = text.length > 34 ? Math.max(text.lastIndexOf(' ', 34), 22) : text.length;
    const custom = s.autoLabel != null;
    const lines = custom && regular
      ? wrap(text, 175, 7, regular, 5)
      : [text.slice(0, split), text.slice(split).trim()].filter(Boolean);
    const cable = panelCable(plan,p,s);
    if (cable.startsWith('Cat6') && lines.length<5) lines.push(cable);
    return [{ title: socketName(p, s) + '  |  ' + p.name, lines, qr: false, ...(custom ? { custom } : {}) }];
  }));
  for (const p of plan.panels) if (p.faceplate) {
    // With explicit endpoints the control lead gets a direct label below.
    if (!networkPeer(plan,{unit:p.sourceKey,port:'accessory-1'}))
      labels.push({ title: 'ACC  |  ' + p.name, lines: [p.faceplate, 'Green PDU jack'], qr: false });
    if (p.layout === 'wb12') labels.push({ title: 'Accessory AC  |  ' + p.name, lines: [p.faceplate], qr: false });
  }
  for (const {a,b} of directConnections(plan)) {
    const from = networkName(plan,a), to = networkName(plan,b);
    if (!from || !to) continue;
    const text = printable(wireTitle(from)+' to '+wireTitle(to));
    labels.push({title:networkCable(plan,a,b),lines:regular ? wrap(text,175,7,regular,5).slice(0,5) : [text],qr:false,custom:true});
  }
  for (const link of plan.signals?.links ?? []) {
    if (!link.description || link.issue || streamLink(plan.signals!,link)) continue;
    const signals = plan.signals!;
    const name = printable(signalWireLabel(signals,link));
    const target = resolve(signals,link.to);
    const ports = printable(signalEnd(signals,link.from)+' to '+(link.label || !target
      ? signalEnd(signals,link.to) : wireTitle(target.port.label)));
    const lines = regular ? [...wrap(name,175,7,regular,5), ...wrap(ports,175,7,regular)].slice(0,5) : [name,ports];
    labels.push({title:printable(signalCable(signals,link)),lines,qr:false,custom:true});
  }
  return labels;
}

export interface PageStyle {
  panels?: Map<WiringPanel, PDFImage>;
  regular: PDFFont;
  bold: PDFFont;
  header: (page: PDFPage, title: string) => number;
  footer: (page: PDFPage) => void;
}

const dark = rgb(.12, .16, .22), muted = rgb(.36, .4, .46), white = rgb(1, 1, 1);
const stripe = rgb(.95, .96, .97), teal = rgb(.03, .38, .34), amber = rgb(.55, .31, .06);
export function fit(s: string, width: number, size: number, font: PDFFont) {
  const text = printable(s);
  if (font.widthOfTextAtSize(text, size) <= width) return text;
  let n = Math.min(text.length, Math.ceil(width / size * 6));
  while (n && font.widthOfTextAtSize(text.slice(0, n) + '...', size) > width) n--;
  return text.slice(0, n) + '...';
}

export function drawWiring(pdf: PDFDocument, plan: WiringPlan, { header, footer, bold, regular, panels }: PageStyle) {
  const left = 40, width = 532;
  let page: PDFPage, y = 0;
  const begin = (title: string) => {
    page = pdf.addPage([612, 792]);
    y = header(page, title);
    footer(page);
  };
  for (const p of plan.panels) {
    const power = p.kind === 'power';
    const drawing = panels?.get(p);
    const start = (continued = false) => {
      begin((power ? 'Power' : 'Network') + ' wiring' + (continued ? ' (continued)' : ''));
      y -= 4;
      page.drawText(fit(p.name, width, 12, bold), { x: left, y, size: 12, font: bold, color: dark });
      y -= 16;
      const info = [!p.face || (!drawing && p.layout === 'schematic') ? 'Number guide - verify physical layout' : p.face + ' view',
        printable(loadSummary(p)),
        p.sfpSockets?.length ? p.sfpSockets.length + ' dedicated optical ports' : p.sfp ? p.sfp + ' additional SFP uplinks reserved' : '', p.cameraOnly ? 'Recorder camera ports only' : ''].filter(Boolean);
      for (const [i, text] of wrap(info.join('  |  '), width, 9, regular).entries()) {
        if (i) y -= 12;
        page.drawText(text, { x: left, y, size: 9, font: regular, color: muted });
      }
      if (p.faceplate) {
        y -= 14;
        page.drawText(fit(faceplateNote(p), width, 9, regular), { x: left, y, size: 9, font: regular, color: dark });
      }
      y -= 8;
    };
    start();
    if (drawing) {
      const height = width * drawing.height / drawing.width;
      y -= height;
      page!.drawImage(drawing, {x:left, y, width, height});
    }
    const rows = drawing ? [] : socketRows(p);
    const pitch = Math.min(power ? 52 : 40, width / (rows[0]?.length || 1));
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
    for (const s of panelSockets(p)) {
      const lines = wrap(printable(socketLabel(s)), 390, 9, regular);
      const poe = !power && !s.path?.injector && (s.poeRequired || (s.watts ?? 0)>0);
      const cable = [panelCable(plan,p,s),poe && 'PoE'].filter(Boolean).join(' · ');
      if (cable) {
        // Never split a cable type or steal space from a custom label.
        const combined = lines[lines.length-1]+'  |  '+cable;
        if (regular.widthOfTextAtSize(combined,9)<=390) lines[lines.length-1]=combined;
        else lines.push(cable);
      }
      const end = !power && switchEnd(p,s);
      const partner = end && networkPartner(plan,end);
      if (partner && !s.label.includes(partner)) lines.push(...wrap(printable('To '+wireTitle(partner)),390,9,regular));
      const note = s.note || (end && networkNote(plan,end));
      if (note) lines.push(...wrap(printable(note),390,9,regular));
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
  // Direct links (modem to router, WattBox to UPS, etc.) don't
  // pass through a switch. Show both physical endpoints once.
  const direct = directConnections(plan);
  if (direct?.length) {
    if (y<120) begin('Network wiring');
    y -= 19;
    page!.drawText('Direct connections', {x:left,y,size:11,font:bold,color:dark});
    y -= 6;
    for (const link of direct) {
      const from = networkName(plan,link.a);
      const to = networkName(plan,link.b);
      const heading = networkCable(plan,link.a,link.b)+'  |  '+(from ? wireTitle(from) : 'Verify terminal')+'  to  '+(to ? wireTitle(to) : 'Verify terminal');
      const lines = wrap(printable(heading),width,9,regular);
      if (link.note) lines.push(...wrap(printable(link.note),width,9,regular));
      if (y<52+lines.length*12) begin('Direct connections');
      for (const line of lines) {
        y -= 12;
        page!.drawText(line, {x:left,y,size:9,font:regular,color:from && to ? dark : amber});
      }
      y -= 5;
    }
  }
  if (plan.networkSkips?.length) {
    if (y<120) begin('Network wiring');
    y-=19;
    page!.drawText('Do not patch', {x:left,y,size:11,font:bold,color:amber});
    y-=5;
    for (const skip of plan.networkSkips) {
      for (const line of wrap(printable(skip.label+' - '+skip.reason),width,9,regular)) {
        if (y<60) begin('Do not patch');
        y-=12;
        page!.drawText(line,{x:left,y,size:9,font:regular,color:dark});
      }
      y-=5;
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
      // Preserve the last known terminal names for missing or changed equipment.
      const rows = [link.issue && link.description || signalEnd(signals,link.from)+' to '+signalEnd(signals,link.to)];
      const load = link.circuit && circuitIssue(signals,link);
      if (link.circuit) {
        rows.push(circuitSummary(signals,link));
        const unit=link.circuit.mode==='parallel'?' ohm':' W';
        for (const [i,d] of link.circuit.drops.entries()) rows.push(
          'Speaker '+(i+1)+' · '+signalEnd(signals,d.terminal)+(d.value ? ' · '+d.value+unit : ''));
      }
      if (link.owner) rows.push('Edit in '+link.owner.name);
      if (link.inspection?.note) rows.push('Field note · '+link.inspection.note);
      const review = link.issue || load || link.inspection?.state==='review';
      const cable = signalCable(signals,link);
      const heading = [cable,link.label && link.label!==cable ? wireTitle(link.label) : null,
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
      for (const text of wrap(printable(warning), width, 9, regular)) {
        if (y < 65) begin('Wiring checks');
        y -= 13;
        page!.drawText(text, { x: left, y, size: 9, font: regular, color: dark });
      }
    }
  }
}
