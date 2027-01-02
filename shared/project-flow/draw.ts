// Positions are logical SVG units. Physical panel coordinates are deliberately not inferred.
import type { Cable, Device, WiringPlan, DrawingOptions } from './model';

import { xml, trimText, inks, roleName, shortName, portText, symbol } from './symbol';

type Node = {
  d: Device;
  x: number;
  y: number;
  w: number;
  h: number;
  rank: number;
  left: Cable[];
  right: Cable[];
};
const paper = '#F7F9FC',
  ink = '#152F48',
  gray = '#51687D',
  border = '#C7D4E0';
const style = 'font-family="Arial, Helvetica, sans-serif"';
const mono = 'font-family="Menlo, Consolas, monospace"';
const text = (x: number, y: number, s: string, size = 14, c = ink, weight = 500, attrs = '') =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${c}" font-weight="${weight}" ${attrs}>${xml(s)}</text>`;
const rect = (x: number, y: number, w: number, h: number, r: number, fill: string, stroke = 'none', sw = 1) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
const begin = (kind: 'device' | 'cable', id: string, label: string, attrs = '') =>
  `<g role="button" tabindex="0" data-${kind}="${xml(id)}" aria-label="${xml(label)}" ${attrs} style="cursor:pointer"><title>${xml(label)}</title>`;
const svg = (body: string, w: number, h: number, x = 0, y = 0) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="${x} ${y} ${w} ${h}" role="group" aria-label="Wiring schematic" ${style} style="display:block;max-width:100%;height:auto;user-select:none"><style>g[data-cable]:focus-visible,g[data-device]:focus-visible{outline:2px solid #1667bc;outline-offset:2px}</style>${rect(x, y, w, h, 8, paper)}${body}</svg>`;
const isOpen = (c: Cable) => c.state === 'open' || !c.from.port || !c.to.port;
const linkText = (c: Cable) =>
  [c.id, c.type, c.from.port || 'Open', c.to.port || 'Open', ...c.paths, c.status, c.locked ? 'locked' : '']
    .filter(Boolean)
    .join(' · ');
const swatch = (c: Cable) => (isOpen(c) ? '#A85B06' : inks[c.layer]);
// The December 30 project drawing. Keep logical coordinates independent
// of the host page and scale the same selectable branches for touch.
function layout(devices: Device[], cables: Cable[], compact: boolean) {
  const nodes = new Map<string, Node>();
  for (const d of devices) nodes.set(d.id, { d, x: 0, y: 0, w: compact ? 182 : 256, h: 92, rank: 0, left: [], right: [] });
  for (const c of cables) {
    nodes.get(c.from.device)?.right.push(c);
    nodes.get(c.to.device)?.left.push(c);
  }
  // Longest dependency rank for DAGs. Break a loop deterministically for routing only.
  const seen = new Set<string>(),
    todo = new Set<string>();
  function rank(n: Node): number {
    if (seen.has(n.d.id)) return n.rank;
    todo.add(n.d.id);
    let v = 0;
    for (const c of n.left) {
      const from = nodes.get(c.from.device);
      if (from && !todo.has(from.d.id)) v = Math.max(v, rank(from) + 1);
    }
    n.rank = v;
    seen.add(n.d.id);
    todo.delete(n.d.id);
    return v;
  }
  for (const n of nodes.values()) rank(n);
  const cols: Node[][] = [];
  const bodyTop = 52,
    space = 20,
    step = compact ? 316 : 445;
  let height = 100;
  for (const n of nodes.values()) {
    (cols[n.rank] ??= []).push(n);
    n.h = Math.max(92, 56 + Math.max(n.left.length, n.right.length) * 36);
  }
  for (const col of cols)
    if (col?.length)
      height = Math.max(
        height,
        col.reduce((sum, n) => sum + n.h + space, -space),
      );
  const roles = ['display', 'speaker', 'sub', 'access-point', 'control', 'source', 'other'];
  const priority = (n: Node) => roles.indexOf(n.d.role);
  const row = (n: Node) => Math.min(...n.left.map((c) => nodes.get(c.from.device)?.y ?? 0));
  const titles: { name: string; x: number }[] = [];
  for (const [i, col] of cols.entries()) {
    if (!col?.length) continue;
    if (i > 0) col.sort((a, b) => row(a) - row(b) || priority(a) - priority(b));
    const gap = Math.min(
      64,
      space +
        Math.max(
          0,
          ((height - col.reduce((sum, n) => sum + n.h + space, -space)) / Math.max(col.length, 1)) * 0.36,
        ),
    );
    // A 48-port switch should be visible alongside its first drop.
    let y = bodyTop + Math.min(84,(height - col.reduce((sum, n) => sum + n.h + gap, -gap)) / 2);
    const x = 24 + titles.length * step;
    for (const n of col) {
      n.x = x;
      n.y = Math.round(y);
      y += n.h + gap;
    }
    titles.push({
      x,
      name: cols.length === 1 ? 'Equipment' : i === 0 ? 'Sources'
        : i === cols.length - 1 ? 'Destinations' : 'Processing',
    });
  }
  for (const n of nodes.values()) {
    n.right.sort((a, b) => (nodes.get(a.to.device)?.y ?? 0) - (nodes.get(b.to.device)?.y ?? 0));
    n.left.sort((a, b) => (nodes.get(a.from.device)?.y ?? 0) - (nodes.get(b.from.device)?.y ?? 0));
  }
  return { nodes, titles, height: height + bodyTop + 22, width: 48 + (compact ? 182 : 256) + (titles.length - 1) * step };
}
function jackY(n: Node, c: Cable, source: boolean) {
  const list = source ? n.right : n.left;
  return n.y + 52 + (n.h - 52) / 2 + (list.indexOf(c) - (list.length - 1) / 2) * 36;
}
function device(n: Node, o: DrawingOptions) {
  const { x, y, d, w, h } = n,
    active = o.selected === d.id;
  const mark = active ? '#145AB0' : border;
  const main = d.role === 'receiver' || d.role === 'switch';
  const sides = [n.left, n.right];
  const textWidth = w / (sides.every((s) => s.length > 0) ? 2 : 1);
  const role = d.room || d.rack || roleName(d);
  const inset = o.mobile ? 39 : 63;
  const title = trimText(shortName(d),o.mobile ? 21 : 23);
  const fit = title.length > (o.mobile ? 15 : 20) ? 'textLength="'+(w-inset-9)+'" lengthAdjust="spacingAndGlyphs"' : '';
  const top = main ? '#183953' : '#FFFFFF',
    foreground = main ? '#FFFFFF' : ink;
  let body = begin(
    'device',
    d.id,
    [d.name, d.model, d.room, d.note, ...sides.flat().map(linkText)].filter(Boolean).join(' · '),
    `data-x="${x}" data-y="${y}" data-w="${w}" data-h="${h}"`,
  );
  body += rect(x, y, w, h, 10, '#fff', mark, active ? 3 : 1.4);
  body += `<path d="M${x + 1} ${y + 52}v-41q0-10 10-10h${w - 22}q10 0 10 10v41Z" fill="${top}"/>`;
  body += symbol(d, x + (o.mobile ? 5 : 9), y + (o.mobile ? 12 : 6), o.mobile ? 33 : 48, main ? '#EAF7FF' : '#284861', top);
  body +=
    text(
      x + inset,
      y + 20,
      trimText(role, o.mobile ? 19 : 27),
      13,
      main ? '#BDDBF2' : gray,
      500,
    ) +
    text(
      x + inset,
      y + 40,
      title,
      15,
      foreground,
      700, fit,
    );
  body += `<path d="M${x + 1} ${y + 52}h${w - 2}" stroke="${border}"/>`;
  if (!n.left.length && !n.right.length)
    body += text(
      x + 14,
      y + 77,
      'No run assigned',
      14,
      gray,
    );
  for (const [i, list] of sides.entries())
    for (const c of list) {
      const cy = jackY(n, c, i === 1),
        cx = i ? x + w : x,
        port = i ? c.from.port : c.to.port;
      const name = portText(port),
        max = Math.floor((textWidth - 18) / 6.6);
      body += `<g data-wire="${xml(c.id)}">` + rect(i ? cx-textWidth : cx,cy-16,textWidth,32,0,'transparent');
      body += text(
        cx + (i ? -12 : 12),
        cy + 5,
        trimText(name, max),
        13,
        port ? ink : '#A85B06',
        500,
        `text-anchor="${i ? 'end' : 'start'}"`,
      );
      body += `<circle cx="${cx}" cy="${cy}" r="5" stroke="${swatch(c)}" stroke-width="2.4" fill="${port ? swatch(c) : '#fff'}"/></g>`;
    }
  return body + '</g>';
}
function wire(c: Cable, a: Node, b: Node, selected: boolean, branch: number, top: number) {
  const x = a.x + a.w,
    end = b.x,
    y = jackY(a, c, true),
    y2 = jackY(b, c, false);
  const span = end - x,
    sign = y2 < y ? -1 : 1,
    r = Math.min(10, Math.abs(y2 - y) / 2);
  const fan = a.right.length >= b.left.length;
  const index = fan ? a.right.indexOf(c) : b.left.indexOf(c),
    count = fan ? a.right.length : b.left.length;
  const lane = 25 + Math.min(a.w < 200 ? 15 : 43, Math.min(index, count - 1 - index) * 12);
  const turn = fan ? x + lane : end - lane;
  let lx = fan ? (turn + end) / 2 : (turn + x) / 2,
    ly = fan ? y2 : y;
  let p = `M${x} ${y}H${turn - r}q${r} 0 ${r} ${sign * r}V${y2 - r * sign}q0 ${sign * r} ${r} ${sign * r}H${end}`;
  if (span < 132 || span > 360) {
    ly = top - 27 - branch * 27;
    lx = (x + end) / 2;
    p = `M${x} ${y}h15V${ly}H${end - 15}V${y2}h15`;
  }
  const color = swatch(c);
  const thick = selected ? 4.5 : 2.6;
  const short = c.type.includes('HDBaseT') ? 'HDBaseT' : c.type.split(' · ')[0]
    .replace(/ Speaker Cable/i, '').replace(/ cable/i, '').replace('Power cord','AC').replace('Choose','Check');
  const label = trimText(short, a.w < 200 ? 7 : 10);
  const id = trimText(c.id, 7);
  const idw = 13 + id.length * 7.55,
    tw = 12 + label.length * 6.7;
  const total = idw + tw;
  if (span >= 132 && span <= 360) lx = Math.max(x + total / 2 + 8, Math.min(lx, end - total / 2 - 23));
  const left = lx - total / 2;
  const path = `<g data-wire="${xml(c.id)}">`;
  const stroke = `<path d="${p}" fill="none" stroke="${paper}" stroke-width="${thick + 4}" stroke-linejoin="round"/>
 <path d="${p}" fill="none" stroke="${color}" stroke-width="${thick}" ${isOpen(c) ? 'stroke-dasharray="6 6"' : ''} stroke-linejoin="round"/>
 <path d="${p}" fill="none" stroke="transparent" stroke-width="17"/>
 <path d="M${end - 16} ${y2 - 5}l8 5-8 5z" fill="${color}"/>`;
  let out = begin('cable', c.id, linkText(c));
  out += rect(left-3,ly-16,total+6,32,4,'transparent') +
    rect(left, ly - 12, total, 24, 5, '#fff', color, 1.25) +
    rect(left, ly - 12, idw, 24, 4, color) +
    text(left + idw / 2, ly + 4.5, id, 12, '#fff', 700, mono + ' text-anchor="middle"') +
    text(left + idw + tw / 2, ly + 4.5, label, 12.5, color, 700, 'text-anchor="middle"');
  return {line:path+stroke+'</g>',label:out+'</g>'};
}
export function draw(plan: WiringPlan, options: DrawingOptions & {stage?:[string,string]} = {}): string {
  const {devices, cables} = plan;
  const { nodes, titles, height, width } = layout(devices, cables, !!options.mobile);
  // On a phone, fold long paths into consecutive two-column stages. The
  // shared intermediary appears as both the receiving and sending device.
  // Keep a loop or a return path intact in a single zoomable drawing.
  if (options.mobile && titles.length>2 && cables.every(c=>
    nodes.get(c.to.device)!.rank===nodes.get(c.from.device)!.rank+1)) {
    return titles.slice(1).map((_,i)=>{
      const edges = cables.filter(c=>nodes.get(c.from.device)!.rank===i);
      const ids = new Set(edges.flatMap(c=>[c.from.device,c.to.device]));
      const parts = devices.filter(d=>ids.has(d.id) || (i===0 && !nodes.get(d.id)!.left.length && !nodes.get(d.id)!.right.length));
      return draw({...plan,devices:parts,cables:edges},{...options,stage:[titles[i].name,titles[i+1].name]});
    }).join('');
  }
  const all = [...nodes.values()];
  const left = Math.min(0, ...all.map((n) => n.x - 24)),
    top = Math.min(0, ...all.map((n) => n.y - 52));
  const right = Math.max(width, ...all.map((n) => n.x + n.w + 24)),
    bottom = Math.max(height, ...all.map((n) => n.y + n.h + 22));
  let branch = 0,
    body = '', labels = '';
  for (const [i,t] of titles.entries())
    body += text(t.x, top + 31, (options.stage?.[i] ?? t.name).toUpperCase(), 12, gray, 700, 'letter-spacing="1.8"');
  for (const c of cables) {
    const a = nodes.get(c.from.device),
      b = nodes.get(c.to.device);
    if (!a || !b) continue;
    const span = b.x - a.x - a.w;
    const segment = wire(c, a, b, options.selected === c.id, branch, top);
    body += segment.line;
    labels += segment.label;
    if (span < 132 || span > 360) branch++;
  }
  body += labels;
  for (const n of all) body += device(n, options);
  // Center short runs in the larger desktop drawing without enlarging
  // symbols beyond the scale used for a three-stage signal path.
  const padding = options.mobile ? 0 : Math.max(0,(1020-(right-left))/2);
  return svg(
    body,
    right - left + 2*padding,
    bottom - top + branch * 27 + (branch ? 23 : 0),
    left-padding,
    top - branch * 27 - (branch ? 23 : 0),
  );
}
