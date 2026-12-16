import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { Loader2, Undo2, ZoomIn, Scan } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DEVICE_MAP } from '@shared/layout/devices';
import { LAYOUT_LIMITS } from '@shared/layout/doc';
import { deviceUnit, iconPrims } from '@shared/layout/geometry';
import type { Device, Floor, Pt } from '@shared/layout/types';
import { newId } from '../api';
import { IconPreview, PrimsSvg } from '../Prims';
import { ed, getState, useEditor } from './store';
import { readPlanLabels, type PlanLabel } from './planLabels';
import { renderPage } from './pdf';
import { suggest, type Pattern, type Zone } from './placement';
import { walls, type Wall } from './roomLayout';
import { wallHints } from './wallHints';

type Analysis = { url: string; labels: PlanLabel[]; probe: ReturnType<typeof wallHints> };
const patterns = { pair: 'Speaker pair', grid: 'Four speakers', media: 'TV + soundbar + rears', wifi: 'Access point', exterior: 'Exterior cameras' };

export default function AutoGenerate({ floor, close }: { floor: Floor; close: () => void }) {
  const [start] = useState(getState);
  const doc = start.doc!;
  const [analysis, setAnalysis] = useState<Analysis>();
  const [failed, setFailed] = useState(false);
  const [excluded, setExcluded] = useState<string[]>([]);
  const [zones, setZones] = useState<Zone[]>([]);
  const [tvWalls, setTvWalls] = useState<Record<string, Wall>>({});
  const [pattern, setPattern] = useState<Pattern | ''>('');
  const [corner, setCorner] = useState<Pt>();
  const [zoom, setZoom] = useState(1);
  const [warning, setWarning] = useState('');
  const stale = useEditor(s => s.session !== start.session || s.rev !== start.rev || s.floorId !== floor.id || s.readOnly || !!s.conflict);
  const { widthPt: w, heightPt: h } = floor;
  useEffect(() => {
    let disposed = false;
    let url = '';
    async function analyze() {
      const width = Math.max(1, Math.round(1300 * w / Math.max(w, h)));
      url = await renderPage(start.planId, floor.fileId, floor.pageIndex, width);
      if (disposed) return URL.revokeObjectURL(url);
      const image = new Image();
      image.src = url;
      const [labels] = await Promise.all([readPlanLabels(start.planId, floor).catch(() => []), image.decode()]);
      if (!disposed) setAnalysis({ url, labels, probe: wallHints(image, floor) });
    }
    analyze().catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [start, floor, w, h]);

  const groups = useMemo(() => analysis ? suggest(doc, floor, analysis.labels, analysis.probe, zones, tvWalls) : [], [analysis, zones, doc, floor, tvWalls]);
  const selected = groups.filter(g => !excluded.includes(g.id));
  const marks = selected.flatMap(g => g.marks);
  const tooMany = marks.length + doc.devices.length > LAYOUT_LIMITS.devices;
  function apply() {
    const now = getState();
    if (!marks.length || tooMany || pattern || now.session !== start.session || now.rev !== start.rev ||
      now.floorId !== floor.id || now.readOnly || now.conflict || now.doc !== doc) return;
    const devices: Device[] = marks.map(m => ({ ...m, id: newId(), floorId: floor.id, flagged: true, status: 'planned' }));
    ed.change(d => { d.devices.push(...devices); });
    ed.setTool({ kind: 'select' });
    ed.setSel({ devices: devices.map(d => d.id) });
    close();
  }

  function draw(e: MouseEvent<SVGSVGElement>) {
    const matrix = e.currentTarget.getScreenCTM();
    if (!analysis || !matrix || !pattern) return;
    const { x, y } = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
    if (x < 0 || y < 0 || x > w || y > h) return;
    if (!corner) { setCorner([x, y]); return; }
    const [a, b] = corner;
    const zone: Zone = { name: patterns[pattern], pattern, points: [[a, b], [a, y], [x, y], [x, b]] };
    const next = [...zones, zone];
    if (!suggest(doc, floor, analysis.labels, analysis.probe, next, tvWalls).some(g => g.id === 'zone-' + zones.length)) {
      setWarning('No clear space here. Try a different area or check for existing devices.');
    } else {
      setZones(next);
      setWarning('');
      setPattern('');
    }
    setCorner(undefined);
  }
  const existing = doc.devices.filter(d => d.floorId === floor.id);
  const line = Math.max(w, h) / 360;
  const plot = (d: typeof marks[number], key: string, added: boolean) => {
    const scale = deviceUnit(doc, w, d);
    return <g key={key} transform={`translate(${d.x} ${d.y}) rotate(${d.rot}) scale(${scale})`} opacity={added ? 1 : 0.55}>
      {added && <circle r={0.95} fill="#3b82f6" fillOpacity={0.2} stroke="#1479ed" strokeWidth={0.09} />}
      <PrimsSvg prims={iconPrims(DEVICE_MAP[d.type]!)} />
    </g>;
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent className="flex max-w-4xl flex-col gap-3 overflow-y-auto p-4" data-testid="auto-preview">
        <DialogHeader>
          <DialogTitle>Auto-generate</DialogTitle>
          <DialogDescription className="truncate">{floor.name} · Residential draft</DialogDescription>
        </DialogHeader>
        {failed ? <p role="alert">Couldn’t open this sheet. Close and try again.</p> : !analysis ?
          <p role="status" className="flex items-center gap-2 py-6 text-sm"><Loader2 className="size-4 animate-spin" />Reading room labels and wall lines…</p> :
          <div className="grid min-h-32 grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto md:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="min-w-0">
              <div className="h-[clamp(170px,33dvh,360px)] overflow-auto rounded-xl bg-white md:h-[clamp(240px,45dvh,460px)]">
              <svg className={`${pattern ? 'cursor-crosshair' : ''}`} style={{ width: zoom * 100 + '%', height: zoom * 100 + '%' }}
                viewBox={`0 0 ${w} ${h}`} onClick={draw} aria-label="Floor plan with proposed devices in blue" data-testid="placement-sheet">
                <image href={analysis.url} width={w} height={h} preserveAspectRatio="none" />
                {zones.map((z, i) => <polygon key={i} points={z.points.map(p => p.join(',')).join(' ')} stroke="#1479ed" strokeWidth={line} strokeDasharray={line * 3} fill="#1479ed" fillOpacity={0.05} />)}
                {existing.map(d => plot(d, d.id, false))}
                {selected.map(g => g.marks.map((m, i) => plot(m, g.id + '-' + i, true)))}
                {corner && <circle cx={corner[0]} cy={corner[1]} r={line * 4} fill="#1479ed" />}
              </svg>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <select aria-label="Mark an area" data-testid="mark-zone" className="h-10 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 text-base text-ink md:text-sm"
                  value={pattern} onChange={e => { setCorner(undefined); setWarning(''); setPattern(e.target.value as Pattern | ''); }}>
                  <option value="">{pattern ? 'Cancel drawing' : 'Mark an area…'}</option>
                  {Object.entries(patterns).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
                </select>
                <Button variant="secondary" size="icon" aria-label={zoom === 3 ? 'Fit preview' : 'Zoom preview'} onClick={() => setZoom(zoom === 3 ? 1 : zoom + 1)}>
                  {zoom === 3 ? <Scan className="size-4" /> : <ZoomIn className="size-4" />}
                </Button>
                {zones.length > 0 && <Button aria-label="Undo last area" variant="secondary" size="sm" onClick={() => {
                  setExcluded(excluded.filter(id => id !== 'zone-' + (zones.length - 1)));
                  setTvWalls(Object.fromEntries(Object.entries(tvWalls).filter(([key]) => key !== 'zone-' + (zones.length - 1))));
                  setZones(zones.slice(0, -1)); setCorner(undefined); setWarning('');
                }}><Undo2 className="size-4" /></Button>}
              </div>
              <p className="mt-2 text-small text-ink-muted">{pattern ?
                `Tap ${corner ? 'the opposite corner' : 'one corner'} of ${pattern === 'exterior' ? 'the exterior footprint. Check every corner and direction.' : 'the room on the plan.'}`
                : 'Blue rings show suggestions. Mark an area for scans or exterior cameras.'}</p>
              {warning && <p role="alert" className="text-small text-warn">{warning}</p>}
            </div>
            <div className="min-w-0 md:max-h-[48dvh] md:overflow-y-auto">
              {groups.length ? <>
                <div className="flex items-center justify-between text-small font-semibold">
                  <span>Include in draft</span>
                  <button className="px-1 py-2 text-brand" type="button" onClick={() => setExcluded(selected.length ? groups.map(g => g.id) : [])}>{selected.length ? 'Clear all' : 'Select all'}</button>
                </div>
                {groups.map(g => {
                  const media = g.wall || g.marks.some(m => m.type === 'soundbar' || m.type === 'tv');
                  const count = g.marks.length;
                  const description = media ? [
                    g.marks.some(m => m.type === 'tv') && 'TV',
                    g.marks.some(m => m.type === 'soundbar') && 'Soundbar',
                    g.marks.some(m => m.type === 'ceiling_speaker') && '2 rear surrounds',
                  ].filter(Boolean).join(' · ') : g.marks[0]!.type === 'ap' ? 'Access point'
                    : g.marks[0]!.type === 'camera' ? (count === 1 ? '1 camera' : count + ' cameras') : count + ' speakers';
                  return <div className="border-t border-line" key={g.id}>
                    <label className="flex cursor-pointer items-center gap-2 py-2">
                      <input type="checkbox" className="size-4 shrink-0" checked={!excluded.includes(g.id)}
                        onChange={e => setExcluded(e.target.checked ? excluded.filter(id => id !== g.id) : [...excluded, g.id])} />
                      <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{g.name}</span>
                        <span className="block text-label text-ink-muted">{media ? description : g.source + ' · ' + description}</span>
                      </span>
                      <IconPreview def={DEVICE_MAP[g.marks[0]!.type]!} size={24} />
                    </label>
                    {g.wall && <label className="mb-2 ml-6 flex items-center justify-between gap-2 text-small">
                      TV wall
                      <select aria-label="TV wall" value={g.wall} disabled={excluded.includes(g.id)}
                        className="h-9 min-w-0 rounded-lg border border-line bg-surface px-2 text-base text-ink md:text-sm"
                        onChange={e => setTvWalls({ ...tvWalls, [g.id]: e.target.value as Wall })}>
                        {walls.map(w => <option key={w} value={w}>{w[0]!.toUpperCase() + w.slice(1)}</option>)}
                      </select>
                    </label>}
                  </div>;
                })}
              </> : <p className="text-sm">No clear placements found. Mark an area here or use Draw to outline and name rooms on the plan.</p>}
            </div>
          </div>}
        {analysis && <p className="text-small text-ink-muted">{stale ? 'The plan changed. Reopen the preview.' : tooMany ? 'Too many devices. Select fewer groups.' :
          'Check against the plan and sold equipment. Added devices appear in exports, even before approval.'}</p>}
        <div className="flex shrink-0 justify-end gap-2">
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button data-testid="button-apply-suggestions" disabled={!marks.length || stale || tooMany || !!pattern} onClick={apply}>
            {marks.length ? `Add ${marks.length} device${marks.length === 1 ? '' : 's'}` : 'Add to plan'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
