import type { ReactNode } from 'react';
import type { ViewContent, ViewKey, ViewPage, ViewSource } from '@shared/connect-views';
import type { PlanDoc } from '@shared/layout/types';
import { DEVICE_MAP, baseIconPt } from '@shared/layout/devices';
import { cableCaption, deviceExtent, deviceUnit, iconPrims, legendLayout, polylineMidpoint } from '@shared/layout/geometry';
import { fitRoomName, roomBoxes } from '@shared/layout/roomLabel';
import { PrimsSvg } from '@/pages/layout/Prims';
import { ApiError, get } from '@/lib/api';

export type ReviewDocument = {
  width: number;
  height: number;
  artwork: ReactNode;
  plan?: PlanDoc;
  legend?: { x: number; y: number; w: number; h: number };
  release?: () => void;
};

export function pageKey({ kind, id, version, pageId }: ViewKey): ViewKey {
  return { kind, id, version, pageId };
}

export function pageQuery({ kind, id, version, pageId }: ViewKey) {
  return new URLSearchParams({ kind, id, version: String(version), pageId }).toString();
}

export function samePage(a: ViewKey, b: ViewKey) {
  return a.kind === b.kind && a.id === b.id && a.version === b.version && a.pageId === b.pageId;
}

// The editor's PDF cache is global and keyed by file ID. Re-check the session and
// revision on each open instead, and discard these bytes when leaving the page.
async function floorImage(url: string, floor: PlanDoc['floors'][number], signal: AbortSignal) {
  const [{ openPdfFromBytes, renderWidth }, res] = await Promise.all([
    import('@/pages/layout/editor/pdf'),
    fetch(url, { credentials: 'same-origin', cache: 'no-store', signal }),
  ]);
  if (!res.ok) throw new ApiError(res.status, 'The floor plan could not be opened.');
  const pdf = await openPdfFromBytes(await res.arrayBuffer());
  const canvas = document.createElement('canvas');
  try {
    signal.throwIfAborted();
    const page = await pdf.getPage(floor.pageIndex + 1);
    // Layout points already include the PDF's rotation. Use that rotation once.
    const upright = page.getViewport({ scale: 1, rotation: floor.rotation });
    const width = renderWidth(upright.width, upright.height);
    const viewport = page.getViewport({ scale: width / upright.width, rotation: floor.rotation });
    if (Math.abs(upright.width / upright.height * floor.heightPt - floor.widthPt) > 2)
      throw new Error('Plan dimensions changed');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const render = page.render({ canvas, viewport, canvasContext: canvas.getContext('2d')! });
    const cancel = () => render.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try { await render.promise; } finally { signal.removeEventListener('abort', cancel); }
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(b => b ? resolve(b) : reject(new Error('Plan preview failed')), 'image/png'));
    signal.throwIfAborted();
    return URL.createObjectURL(blob);
  } finally {
    canvas.width = canvas.height = 0;
    await pdf.loadingTask.destroy();
  }
}

function floorDrawing(doc: PlanDoc, name: string, image: string) {
  const floor = doc.floors[0]!;
  const { widthPt: width, heightPt: height } = floor;
  const unit = baseIconPt(width, 1);
  const legend = floor.legend.visible && legendLayout(doc, name, floor);
  const devices = doc.devices.map(d => ({ ...d, radius: deviceExtent(doc, width, d) }));
  const measure = document.createElement('canvas').getContext('2d')!;
  const size = Math.max(unit * 0.46, width / 66);
  measure.font = 'bold 100px Arial';
  const artwork = <>
    <image href={image} width={width} height={height} preserveAspectRatio="none"/>
    {doc.rooms.map(r => {
      const label = r.name !== r.printedName && fitRoomName(roomBoxes(r.points), r.name, size,
        line => measure.measureText(line).width * size / 100, devices);
      return <g key={r.id} className="text-brand-indigo">
        <polygon points={r.points.join(' ')} fill="none" stroke="currentColor" strokeOpacity={0.65}
          strokeDasharray="6 4" vectorEffect="non-scaling-stroke"/>
        {label && <text x={label.x} y={label.y - (label.lines.length - 1) * label.leading / 2}
          fill="currentColor" stroke="white" strokeWidth={size / 4} paintOrder="stroke"
          dominantBaseline="middle" textAnchor="middle" fontWeight="bold" fontSize={size}>
          {label.lines.map((line, i) => <tspan key={i} x={label.x} dy={i ? label.leading : 0}>{line}</tspan>)}
        </text>}
      </g>;
    })}
    {doc.cables.filter(c => c.points.length > 1).map(c => {
      const [x, y] = polylineMidpoint(c.points);
      return <g key={c.id}>
        <polyline points={c.points.join(' ')} fill="none" stroke={c.color} strokeWidth={unit * 0.08}
          strokeDasharray={`${unit * 0.4} ${unit * 0.2}`}/>
        <text textAnchor="middle" x={x} y={y - unit / 3} fontSize={unit * 0.4} fill={c.color}>
          {cableCaption(c, floor)}
        </text>
      </g>;
    })}
    {devices.map(d => {
      const def = DEVICE_MAP[d.type];
      if (!def) return null;
      const scale = deviceUnit(doc, width, d);
      return <g key={d.id} data-testid="review-device" transform={`translate(${d.x} ${d.y})`}>
        <g transform={`rotate(${d.rot}) scale(${scale})`} opacity={d.status === 'done' ? 0.55 : 1}>
          <PrimsSvg prims={iconPrims(def)}/>
        </g>
        {d.flagged && <circle r={d.radius + unit / 6} className="stroke-warn" fill="none" strokeDasharray="4 2"/>}
      </g>;
    })}
    {legend && <g>
      <PrimsSvg prims={legend.prims}/>
      <image href="/brand/protech-logo-trim.png" x={legend.logo.x} y={legend.logo.y} width={legend.logo.w} height={legend.logo.h}/>
      {legend.icons.map((icon, i) => <g key={i} transform={`translate(${icon.cx} ${icon.cy}) scale(${icon.unit})`}>
        <PrimsSvg prims={iconPrims(icon.def)}/>
      </g>)}
    </g>}
  </>;
  return { artwork, legend: legend ? legend.box : undefined };
}

// A proposal must wrap identically at different viewport widths. Use the bundled
// proposal face and fixed paper coordinates, then zoom that sheet as one unit.
async function proposalDrawing(content: Extract<ViewContent, {kind: 'proposal'}>, label: string, page: string): Promise<ReviewDocument> {
  await Promise.all([400, 600].map(weight => document.fonts.load(`${weight} 16px Poppins`)));
  const measure = document.createElement('canvas').getContext('2d')!;
  const width = 760;
  const margin = 42;
  const lines: ReactNode[] = [];
  let y = margin;
  function paragraph(text: string, size: number, weight = 400, color = 'fill-ink', right = width - margin) {
    measure.font = `${weight} ${size}px Poppins`;
    const fits = (line: string) => measure.measureText(line).width < right - margin;
    function print(line: string) {
      lines.push(<text key={lines.length} x={margin} y={y} fontSize={size} fontWeight={weight} className={color}>{line}</text>);
      y += size * 1.55;
    }
    for (const part of text.split(/\r?\n/)) {
      let line = '';
      for (const word of part.split(/\s+/)) {
        if (line && !fits(line + ' ' + word)) { print(line); line = ''; }
        if (line) line += ' ';
        for (const char of word) {
          if (!fits(line + char)) { print(line); line = ''; }
          line += char;
        }
      }
      print(line);
    }
  }
  function rule() {
    lines.push(<line key={lines.length} x1={margin} x2={width - margin} y1={y} y2={y} className="stroke-line"/>);
    y += 31;
  }
  paragraph(label, 15, 600, 'fill-brand-indigo');
  y += 9;
  paragraph(page, 25, 600);
  rule();
  if (content.scope) paragraph(content.scope, 17);
  if (content.items.length) {
    lines.push(<text key={lines.length} x={width - margin} y={y} fontSize={14} textAnchor="end" className="fill-ink-muted">Quantity</text>);
    paragraph('Equipment', 14, 400, 'fill-ink-muted');
    for (const item of content.items) {
      rule();
      lines.push(<text key={lines.length} x={width - margin} y={y} fontSize={18} fontWeight={600} textAnchor="end"
        className="fill-ink tabular-nums">{item.quantity}</text>);
      if (item.model) paragraph(item.model, 17, 600, 'fill-ink', width - 150);
      if (item.description) paragraph(item.description, 16, 400, 'fill-ink-muted', width - 150);
      y += 2;
    }
  } else if (!content.scope) paragraph('No scope or equipment is listed for this section.', 16);
  return { width, height: Math.max(450, y + margin), artwork: <g fontFamily="Poppins, sans-serif">{lines}</g> };
}

export async function loadDocument(root: string, source: ViewSource, page: ViewPage, signal: AbortSignal): Promise<ReviewDocument> {
  const query = pageQuery({ ...source, pageId: page.id });
  const content = await get<ViewContent>(`${root}/page?${query}`);
  signal.throwIfAborted();
  if (content.kind === 'proposal') return proposalDrawing(content, source.label, page.name);
  const { doc } = content;
  const floor = doc.floors[0];
  if (!floor || floor.id !== page.id) throw new Error('Unknown floor');
  const image = await floorImage(`${root}/file?${query}`, floor, signal);
  const release = () => URL.revokeObjectURL(image);
  try {
    return { width: floor.widthPt, height: floor.heightPt, plan: doc,
      ...floorDrawing(doc, source.name, image), release };
  } catch (error) { release(); throw error; }
}
