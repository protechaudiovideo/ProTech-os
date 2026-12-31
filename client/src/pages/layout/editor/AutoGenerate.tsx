import { ChoiceField } from '@/components/ui/choice-field';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { Input } from '@/components/ui/input';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { Loader2, Undo2, ZoomIn, Scan } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DEVICE_MAP, shapeSize } from '@shared/layout/devices';
import { assignWireLabels, isAccessPoint } from '@shared/layout/wireLabels';
import { LAYOUT_LIMITS } from '@shared/layout/doc';
import { deviceUnit, iconPrims } from '@shared/layout/geometry';
import type { Device, Floor, Pt } from '@shared/layout/types';
import { newId } from '../api';
import { PrimsSvg } from '../Prims';
import { ed, getState, useEditor } from './store';
import { WholeHome } from './WholeHome';
import { combineSheets, sheetMeasure, type SheetMeasure, type Adjustment } from './homeArea';
import type { CameraAim } from './exteriorCameras';
import { detectLevel } from './floorInfo';
import { readPlanSheet, type PlanLabel } from './planLabels';
import { renderPage, readWindowFrames } from './pdf';
import { planDraft, type Pattern, type Zone } from './placement';
import type { FloorContext, Wall } from './roomLayout';
import { DraftSelection } from './DraftSelection';
import { draftRooms, type DraftDevice } from './draftRooms';
import { wallHints } from './wallHints';

type Level = FloorContext['level'];
type Analysis = { level: Level; url: string; labels: PlanLabel[]; probe: ReturnType<typeof wallHints> };
const patterns = { pair: 'Speaker pair', grid: 'Four speakers', media: 'TV + soundbar + rears', wifi: 'Access point', exterior: 'Exterior cameras',
  shade: 'Motorized shade', patio: 'Patio speaker pair', doorbell: 'Video doorbell', rack: 'Equipment rack' };
const floorTips: Record<Level, string> = {
  unknown: 'Choose the floor to add level-specific equipment. Mark an area for scans.',
  first: 'Check the front door, patio doors and every window. Mark missing openings on the plan.',
  second: 'Check each camera pair and primary suite window. Mark the footprint if corners are missing.',
  basement: 'Check the rack location and walls between rooms. Extra partitions can call for a second AP.',
  other: 'Check the room layout and Wi-Fi coverage before adding devices.',
};

function drawHint(pattern: Pattern, second: boolean) {
  if (pattern === 'doorbell') return 'Tap beside the front door.';
  if (pattern === 'rack') return 'Tap the rack location.';
  if (pattern === 'shade') return second ? 'Tap the other end of the window.' : 'Tap one end of the window.';
  if (pattern === 'patio') return second ? 'Tap the other speaker position.' : 'Tap one speaker position beside the patio doors.';
  return `Tap ${second ? 'the opposite corner' : 'one corner'} of ${pattern === 'exterior' ? 'the exterior footprint. Check every corner and direction.' : 'the room on the plan.'}`;
}

export default function AutoGenerate({ floor, close }: { floor: Floor; close: () => void }) {
  const [start] = useState(getState);
  const doc = start.doc!;
  const [analysis, setAnalysis] = useState<Analysis>();
  const [chosen, setChosen] = useState<Level>();
  const [aim, setAim] = useState<CameraAim>('outward');
  const [manual, setManual] = useState<string | undefined>(() => doc.homeSqft?.toString());
  const [sheets, setSheets] = useState<SheetMeasure[]>([]);
  const [changes, setChanges] = useState<Record<string, Adjustment>>({});
  const measuring = sheets.length < doc.floors.length;
  const summary = useMemo(() => combineSheets(sheets, changes), [sheets, changes]);
  const sqft = manual ?? String(summary.total ?? '');
  const [failed, setFailed] = useState(false);
  const [excluded, setExcluded] = useState(() => new Set<string>());
  const [zones, setZones] = useState<Zone[]>([]);
  const [tvWalls, setTvWalls] = useState<Record<string, Wall>>({});
  const [pattern, setPattern] = useState<Pattern | ''>('');
  const [corner, setCorner] = useState<Pt>();
  const viewport = useRef<HTMLDivElement>(null);
  const sheetView = useRef({ scale: 1, left: 0, top: 0 });
  const [zoom, setZoom] = useState<'fit' | 'zoomed' | 'max'>('fit');
  const pan = useRef<{ id: number; x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const [warning, setWarning] = useState('');
  const stale = useEditor(s => s.session !== start.session || s.rev !== start.rev || s.floorId !== floor.id || s.readOnly || !!s.conflict);
  const { widthPt: w, heightPt: h } = floor;
  useEffect(() => {
    let disposed = false;
    let url = '';
    async function analyze() {
      // Decode one sheet at a time. Only the active sheet keeps a raster for
      // the preview. One failed sibling must never block equipment placement.
      const measurements = new Map<string, SheetMeasure>();
      for (const f of [floor, ...doc.floors.filter(other => other.id !== floor.id)]) {
        if (disposed) return;
        let src = '';
        try {
          const width = Math.max(1, Math.round(1300 * f.widthPt / Math.max(f.widthPt, f.heightPt)));
          src = await renderPage(start.planId, f.fileId, f.pageIndex, width);
          if (disposed) return;
          const image = new Image();
          image.src = src;
          const [sheet] = await Promise.all([readPlanSheet(start.planId, f)
            .catch(() => ({ labels: [], level: detectLevel(f.name), auxiliary: false })), image.decode()]);
          if (disposed) return;
          const probe = wallHints(image, f);
          if (f.id === floor.id) {
            if (probe.mask) probe.mask.frames = await readWindowFrames(start.planId, f.fileId, f.pageIndex).catch(() => []);
            if (disposed) return;
            url = src;
            setAnalysis({ url, ...sheet, probe });
          }
          measurements.set(f.id, sheetMeasure(doc, f, sheet, probe.mask));
        } catch {
          if (disposed) return;
          if (f.id === floor.id && !url) throw new Error('Active sheet unavailable');
          measurements.set(f.id, sheetMeasure(doc, f));
        } finally {
          if (src && src !== url) URL.revokeObjectURL(src);
        }
        setSheets(doc.floors.flatMap(other => measurements.get(other.id) ?? []));
      }
    }
    analyze().catch(() => { if (!disposed) setFailed(true); });
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [start, doc, floor]);

  const level = chosen ?? analysis?.level ?? 'unknown';
  const context = useMemo(() => ({ level, homeSqft: Number(sqft) || undefined }), [level, sqft]);
  const { groups, target } = useMemo(() => analysis
    ? planDraft(doc, floor, analysis.labels, analysis.probe, zones, tvWalls, context, aim)
    : { groups: [], target: 0 }, [analysis, zones, doc, floor, tvWalls, context, aim]);
  const rooms = useMemo(() => draftRooms(groups), [groups]);
  const devices = rooms.flatMap(room => room.types.flatMap(t => t.devices));
  const selected = devices.filter(d => !excluded.has(d.id));
  const marks = selected.map(d => d.mark);
  function toggle(items: DraftDevice[], include: boolean) {
    setExcluded(prev => {
      const next = new Set(prev);
      for (const d of items) {
        if (include) next.delete(d.id);
        else next.add(d.id);
      }
      return next;
    });
  }
  const tooMany = marks.length + doc.devices.length > LAYOUT_LIMITS.devices;
  function apply() {
    const now = getState();
    if ((measuring && !manual) || !marks.length || tooMany || pattern || now.session !== start.session || now.rev !== start.rev ||
      now.floorId !== floor.id || now.readOnly || now.conflict || now.doc !== doc) return;
    const devices: Device[] = marks.map(m => ({ ...m, id: newId(), floorId: floor.id, flagged: true, status: 'planned' }));
    ed.change(d => {
      // Only a confirmed override persists. Scale-based estimates are always
      // recomputed after floor additions, changes to geometry or recalibration.
      if (Number(manual)) d.homeSqft = Number(manual);
      else delete d.homeSqft;
      d.devices.push(...devices);
      const areas = new Map(devices.map((device, i) => [device.id, selected[i]!.group.name]));
      assignWireLabels(d, areas);
      for (const device of devices) {
        if (isAccessPoint(device.type)) continue;
        const room = areas.get(device.id)!.trim();
        const name = device.type === 'tv' ? 'Television' : device.type === 'camera' ? 'Camera' : DEVICE_MAP[device.type]!.name;
        const number = device.wireLabel?.match(/\d+$/)?.[0];
        const suffix = name + (number ? ' ' + number : '');
        device.label = [room.slice(0, 79 - suffix.length).trim(), suffix].filter(Boolean).join(' ');
      }
    });
    ed.setTool({ kind: 'select' });
    ed.setSel({ devices: devices.map(d => d.id) });
    close();
  }

  // Resize the sheet without re-rendering the device list on every trackpad tick.
  // React only needs the next zoom button step and whether dragging is available.
  const zoomAt = useCallback((next: number, x = 0, y = 0) => {
    const view = viewport.current;
    const prev = sheetView.current;
    if (!view || next === prev.scale) return;
    // A trackpad can send hundreds of subpixel steps. Preserve the exact
    // offsets between steps, resyncing from the viewport after a drag.
    const ratio = next / prev.scale;
    const offset = (actual: number, last: number, cursor: number, size: number) => {
      const start = Math.abs(actual - last) < 1 ? last : actual;
      return Math.max(0, Math.min(size * (next - 1), (start + cursor) * ratio - cursor));
    };
    const left = offset(view.scrollLeft, prev.left, x, view.clientWidth);
    const top = offset(view.scrollTop, prev.top, y, view.clientHeight);
    sheetView.current = { scale: next, left, top };
    view.style.setProperty('--sheet-size', next * 100 + '%');
    view.scrollTo(Math.round(left), Math.round(top));
    setZoom(next === 1 ? 'fit' : next >= 3 ? 'max' : 'zoomed');
  }, []);

  useEffect(() => {
    const view = viewport.current;
    if (!view) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      pan.current = null;
      const rect = view.getBoundingClientRect();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
      const dy = e.deltaY * unit;
      if (!e.ctrlKey && (e.shiftKey || !dy)) {
        view.scrollLeft += e.deltaX * unit || dy;
        return;
      }
      const factor = Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0018));
      const next = Math.min(3, Math.max(1, sheetView.current.scale * factor));
      zoomAt(next, e.clientX - rect.left, e.clientY - rect.top);
    };
    view.addEventListener('wheel', wheel, { passive: false });
    return () => view.removeEventListener('wheel', wheel);
  }, [analysis, zoomAt]);

  function startPan(e: PointerEvent<SVGSVGElement>) {
    if (!e.isPrimary) { pan.current = null; return; }
    if (e.button !== 0) return;
    const view = e.currentTarget.parentElement!;
    e.currentTarget.setPointerCapture(e.pointerId);
    pan.current = { id: e.pointerId, x: e.clientX, y: e.clientY, left: view.scrollLeft, top: view.scrollTop, moved: false };
  }

  function movePan(e: PointerEvent<SVGSVGElement>) {
    const drag = pan.current;
    if (!drag || drag.id !== e.pointerId) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (zoom !== 'fit') e.currentTarget.parentElement!.scrollTo(drag.left - dx, drag.top - dy);
  }

  function cancelPan(e: PointerEvent<SVGSVGElement>) {
    if (pan.current?.id === e.pointerId) pan.current = null;
  }

  function finishPan(e: PointerEvent<SVGSVGElement>) {
    const drag = pan.current;
    if (!drag || drag.id !== e.pointerId) return;
    movePan(e);
    pan.current = null;
    // A drag can still produce a click, even at a scroll limit. Only a
    // stationary release should mark a point in the current SVG view.
    if (drag.moved) return;
    const matrix = e.currentTarget.getScreenCTM();
    if (!analysis || !matrix || !pattern) return;
    const { x, y } = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
    if (x < 0 || y < 0 || x > w || y > h) return;
    if (!corner && pattern !== 'rack' && pattern !== 'doorbell') { setCorner([x, y]); return; }
    const [a, b] = corner ?? [x, y];
    const zone: Zone = { name: patterns[pattern], pattern, points: [[a, b], [a, y], [x, y], [x, b]] };
    const next = [...zones, zone];
    const trial = planDraft(doc, floor, analysis.labels, analysis.probe, next, tvWalls, context, aim);
    if (!trial.groups.some(g => g.id.split('/')[0] === 'zone-' + zones.length)) {
      setWarning('No clear space here. Try a different area or check for existing devices.');
    } else {
      setZones(next);
      setWarning('');
      setPattern('');
    }
    setCorner(undefined);
  }
  const existing = doc.devices.filter(d => d.floorId === floor.id);
  const apCount = [...existing, ...marks].filter(m => m.type === 'ap').length;
  const line = Math.max(w, h) / 360;
  const plot = (d: typeof marks[number], key: string, added: boolean) => {
    const scale = deviceUnit(doc, w, d);
    const [width, height] = shapeSize(DEVICE_MAP[d.type]!.shape, DEVICE_MAP[d.type]!.code);
    return <g key={key} transform={`translate(${d.x} ${d.y}) rotate(${d.rot}) scale(${scale})`} opacity={added ? 1 : 0.55}>
      {added && (d.type === 'shade'
        ? <rect x={-width / 2} y={-height / 2} width={width} height={height} fill="none" stroke="#1479ed" strokeWidth={0.09} />
        : <circle r={d.type === 'ceiling_speaker' ? width / 2 + 0.08 : 0.95} fill="#3b82f6" fillOpacity={0.2} stroke="#1479ed" strokeWidth={0.09} />)}
      <PrimsSvg prims={iconPrims(DEVICE_MAP[d.type]!)} />
    </g>;
  };

  return (
    <Dialog open onOpenChange={open => { if (!open) close(); }}>
      <DialogContent inset="compact" className="flex max-w-4xl flex-col gap-3 overflow-y-auto" data-testid="auto-preview">
        <DialogHeader>
          <DialogTitle>Auto-generate</DialogTitle>
          <DialogDescription className="truncate">{floor.name} · Residential draft</DialogDescription>
        </DialogHeader>
        {failed ? <p role="alert">Couldn’t open this sheet. Close and try again.</p> : !analysis ?
          <p role="status" className="flex items-center gap-2 py-6 text-sm"><Loader2 className="size-4 animate-spin" />Reading room labels and wall lines…</p> :
          <div className="grid min-h-32 grid-cols-[minmax(0,1fr)] gap-3 overflow-y-auto md:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="min-w-0">
              <div className="mb-2 flex min-w-0 gap-2 text-small text-ink-muted">
                <label className={fieldLabelClass + ' flex-1'}>Floor
                  <ChoiceField aria-label="Floor level" value={level} onChange={e => {
                    setChosen(e.target.value as Level);
                    setPattern(''); setCorner(undefined); setWarning('');
                  }} className="w-full">
                    <option value="unknown">Unspecified</option>
                    <option value="basement">Basement</option>
                    <option value="first">First floor</option>
                    <option value="second">Second floor</option>
                    <option value="other">Other floor</option>
                  </ChoiceField>
                </label>
                <label className={fieldLabelClass + ' flex-1'}>Whole home (sq ft)
                  <Input aria-label="Total home size in square feet" inputMode="numeric" value={sqft}
                    onFocus={e => e.target.select()} onBlur={() => { if (!Number(manual)) setManual(undefined); }}
                    onChange={e => setManual(e.target.value.split('.')[0].replace(/[^0-9]/g, '').slice(0, 7))}
                    placeholder={measuring ? 'Measuring…' : 'Optional'} />
                </label>
              </div>
              {measuring ? <p role="status" className="mb-2 text-small text-ink-muted">Measuring sheets · {sheets.length} of {doc.floors.length}</p>
                : <WholeHome summary={summary} override={!!manual} reset={() => setManual(undefined)}
                  change={(id, patch) => setChanges(prev => ({ ...prev, [id]: { ...prev[id], ...patch } }))} />}
              {level === 'second' && <label className="mb-2 flex items-center justify-between gap-2 text-small text-ink-muted">
                Camera direction
                <ChoiceField aria-label="Camera direction" value={aim} onChange={e => setAim(e.target.value as CameraAim)}>
                  <option value="outward">Away from house</option>
                  <option value="along">Along walls</option>
                </ChoiceField>
              </label>}
              <div ref={viewport} className="no-scrollbar h-[clamp(170px,33dvh,360px)] overflow-auto rounded-xl bg-white md:h-[clamp(240px,45dvh,460px)]">
              <svg className={`select-none ${zoom !== 'fit' ? 'touch-pinch-zoom active:cursor-grabbing' : ''} ${pattern ? 'cursor-crosshair' : zoom !== 'fit' ? 'cursor-grab' : ''}`}
                style={{ width: 'var(--sheet-size, 100%)', height: 'var(--sheet-size, 100%)' }} onDragStart={e => e.preventDefault()}
                onPointerDown={startPan} onPointerMove={movePan} onPointerUp={finishPan}
                onPointerCancel={cancelPan} onLostPointerCapture={cancelPan}
                viewBox={`0 0 ${w} ${h}`} aria-label="Floor plan with proposed devices in blue" data-testid="placement-sheet">
                <image href={analysis.url} width={w} height={h} preserveAspectRatio="none" />
                {zones.map((z, i) => <polygon key={i} points={z.points.map(p => p.join(',')).join(' ')} stroke="#1479ed" strokeWidth={line} strokeDasharray={line * 3} fill="#1479ed" fillOpacity={0.05} />)}
                {existing.map(d => plot(d, d.id, false))}
                {selected.map(d => plot(d.mark, d.id, true))}
                {corner && <circle cx={corner[0]} cy={corner[1]} r={line * 4} fill="#1479ed" />}
              </svg>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <ChoiceField aria-label="Mark an area" data-testid="mark-zone" className="flex-1"
                  value={pattern} onChange={e => { setCorner(undefined); setWarning(''); setPattern(e.target.value as Pattern | ''); }}>
                  <option value="">{pattern ? 'Cancel drawing' : 'Mark an area…'}</option>
                  {Object.entries(patterns).map(([k, name]) => <option key={k} value={k}>{name}</option>)}
                </ChoiceField>
                <Button variant="secondary" size="icon" aria-label={zoom === 'max' ? 'Fit preview' : 'Zoom preview'} onClick={() => zoomAt(zoom === 'max' ? 1 : Math.floor(sheetView.current.scale) + 1)}>
                  {zoom === 'max' ? <Scan className="size-4" /> : <ZoomIn className="size-4" />}
                </Button>
                {zones.length > 0 && <Button aria-label="Undo last area" variant="secondary" size="sm" onClick={() => {
                  setExcluded(new Set([...excluded].filter(id => id.split('/')[0] !== 'zone-' + (zones.length - 1))));
                  setTvWalls(Object.fromEntries(Object.entries(tvWalls).filter(([key]) => key !== 'zone-' + (zones.length - 1))));
                  setZones(zones.slice(0, -1)); setCorner(undefined); setWarning('');
                }}><Undo2 className="size-4" /></Button>}
              </div>
              <p className="mt-2 text-small text-ink-muted">{pattern ? drawHint(pattern, !!corner) : floorTips[level]}</p>
              {!pattern && level !== 'unknown' && <p className="mt-1 text-small text-ink-muted">
                {apCount} of {target} recommended APs{apCount < target ? ' · Check coverage or mark another area.' : ''}
              </p>}
              {warning && <p role="alert" className="text-small text-warn">{warning}</p>}
            </div>
            <div className="min-w-0 md:flex md:h-0 md:min-h-full md:flex-col">
              {groups.length ? <>
                <div className="flex shrink-0 items-center justify-between text-small font-semibold">
                  <span>Include in draft</span>
                  <Button variant="link" size="sm" inset="flush" type="button" onClick={() => toggle(devices, !selected.length)}>
                    {selected.length ? 'Clear all' : 'Select all'}
                  </Button>
                </div>
                <DraftSelection rooms={rooms} excluded={excluded} toggle={toggle}
                  changeWall={(id, wall) => setTvWalls(prev => ({ ...prev, [id]: wall }))} />
              </> : <p className="text-sm">No clear placements found. Mark an area here or use Draw to outline and name rooms on the plan.</p>}
            </div>
          </div>}
        {analysis && <p className="text-small text-ink-muted">{stale ? 'The plan changed. Reopen the preview.' : tooMany ? 'Too many devices. Select fewer devices.' :
          'Check against the plan and sold equipment. Added devices appear in exports, even before approval.'}</p>}
        <div className="flex shrink-0 justify-end gap-2">
          <Button variant="outline" onClick={close}>Cancel</Button>
          <Button data-testid="button-apply-suggestions" disabled={(measuring && !manual) || !marks.length || stale || tooMany || !!pattern} onClick={apply}>
            {marks.length ? `Add ${marks.length} device${marks.length === 1 ? '' : 's'}` : 'Add to plan'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
