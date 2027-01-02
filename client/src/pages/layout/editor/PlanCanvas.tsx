// The plan itself (ported from the standalone app): the floor's PDF page as an image with rooms, cable runs, device
// icons and the legend drawn on top as SVG in page points. Drag the background to pan, Shift-drag to box-select.
// H, Space and middle/right drag also pan. Wheel and pinch zoom, Fit, place, move, rotate and draw.
// Read-only (view access): pan, zoom and tap a device to see its details.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { EDGE_SWIPE_ZONE } from '@/shell/AppsPanel';
import { Check, Copy, Lock, LockOpen, Undo2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fitRoomName, roomBoxes } from '@shared/layout/roomLabel';
import { DEVICE_MAP, baseIconPt } from '@shared/layout/devices';
import { automaticLegend, legendSheetWidth, cableCaption, deviceBounds, deviceDimensions, deviceExtent, deviceUnit, iconPrims, legendLayout, polylineMidpoint, roomOf } from '@shared/layout/geometry';
import type { Device, Floor, Pt } from '@shared/layout/types';
import { ed, getState, useEditor, type Selection, type Tool } from './store';
import { renderPage, renderWidth } from './pdf';
import { DeviceMark, PrimsSvg } from '../Prims';
import { DeviceFrame, resizeDevice, type ResizeHandle } from './DeviceFrame';
import { wireLabels } from '@shared/layout/wireLabels';
import { DeviceLabels } from './DeviceLabels';
import { pageInk, positionLegend } from './legendPosition';
import { ScaleDialog } from './dialogs';

type View = { tx: number; ty: number; s: number };

type Drag =
  | { kind: 'pan'; sx: number; sy: number; tx: number; ty: number; start: Pt; drawTarget?: Element; moved?: boolean }
  | { kind: 'move'; sx: number; sy: number; ids: string[]; orig: Record<string, Pt>; moved: boolean; wasSelected: boolean }
  | { kind: 'rotate'; device: Device; start: Pt; moved: boolean }
  | { kind: 'resize'; device: Device; start: Pt; handle: ResizeHandle; moved: boolean; delta?: Pt }
  | { kind: 'marquee'; x0: number; y0: number; x1: number; y1: number }
  | { kind: 'legend'; sx: number; sy: number; ox: number; oy: number }
  | { kind: 'vertex'; roomId: string; index: number }
  | null;

const BLUE = '#2563c9';

export function fitPlan() { window.dispatchEvent(new Event('layout-fit')); }
export function zoomPlan(f: number) { window.dispatchEvent(new CustomEvent('layout-zoom', { detail: f })); }

export default function PlanCanvas({ floor, reserveDrawerEdge = false }: { floor: Floor; reserveDrawerEdge?: boolean }) {
  const doc = useEditor((s) => s.doc)!;
  const planId = useEditor((s) => s.planId);
  const planName = useEditor((s) => s.planName);
  const tool = useEditor((s) => s.tool);
  const sel = useEditor((s) => s.sel);
  const layers = useEditor((s) => s.layers);
  const hiddenTypes = useEditor((s) => s.hiddenTypes);
  const readOnly = useEditor((s) => s.readOnly);

  const [coarse] = useState(() => window.matchMedia('(any-pointer: coarse)').matches);
  const wrapRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const pageKey = `${floor.fileId}:${floor.pageIndex}`;
  const [imgState, setImgState] = useState<{ key: string; url: string | null; err: string | null }>({ key: '', url: null, err: null });
  const img = imgState.key === pageKey ? imgState.url : null;
  const imgErr = imgState.key === pageKey ? imgState.err : null;
  const [view, setView] = useState<View>({ tx: 0, ty: 0, s: 0.3 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const [drag, setDrag] = useState<Drag>(null);
  const dragRef = useRef<Drag>(null);
  dragRef.current = drag;
  const [draftState, setDraftState] = useState<{ key: string; pts: Pt[] }>({ key: '', pts: [] });
  const draftKey = `${tool.kind}:${floor.id}:${tool.kind === 'room' ? tool.outlineId ?? '' : ''}`;
  const draft = draftState.key === draftKey ? draftState.pts : [];
  const setDraft = (pts: Pt[]) => setDraftState({ key: draftKey, pts });
  const [scaleLine, setScaleLine] = useState<number | null>(null);
  const [cursor, setCursor] = useState<Pt | null>(null);
  const [hover, setHover] = useState<{ id: string; x: number; y: number } | null>(null);
  const spaceDown = useRef(false);
  const enterDown = useRef(false);
  const [lockRatio, setLockRatio] = useState(false);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ d: number; s: number; cx: number; cy: number; tx: number; ty: number } | null>(null);

  const W = floor.widthPt;
  const H = floor.heightPt;

  const auto = layers.legend && automaticLegend(floor);
  const [scan, setScan] = useState<{ key: string; ink: ImageData | null }>();
  useEffect(() => {
    if (!auto) return;
    let active = true;
    pageInk(planId, floor).then(ink => {
      if (active) setScan({ key: pageKey, ink });
    }, () => { if (active) setScan({ key: pageKey, ink: null }); });
    return () => { active = false; };
  }, [auto, planId, pageKey, floor]);
  const legend = useMemo(() => {
    const placed = auto && scan?.key === pageKey ? positionLegend(doc, floor, scan.ink) : floor;
    return legendLayout(doc, planName, placed);
  }, [auto, scan, pageKey, doc, floor, planName]);
  const sheetWidth = legendSheetWidth(W, layers.legend && floor.legend.visible ? legend.box : undefined);

  // ------------------------------------------------------------ render page image
  useEffect(() => {
    let url: string | null = null;
    let cancelled = false;
    renderPage(planId, floor.fileId, floor.pageIndex, renderWidth(W, H))
      .then((u) => {
        if (cancelled) URL.revokeObjectURL(u);
        else {
          url = u;
          setImgState({ key: pageKey, url: u, err: null });
        }
      })
      .catch((e) => !cancelled && setImgState({ key: pageKey, url: null, err: String(e?.message || e) }));
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [planId, floor.fileId, floor.pageIndex, W, H, pageKey]);

  const fit = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const s = Math.min(r.width / sheetWidth, r.height / H) * 0.94;
    setView({ s, tx: (r.width - sheetWidth * s) / 2, ty: (r.height - H * s) / 2 });
  }, [sheetWidth, H]);

  useEffect(() => {
    fit();
  }, [floor.id, fit]);

  // Fit again when the editor's size changes (panels opening on a tablet, rotating a phone) until the person zooms.
  const touched = useRef(false);
  useEffect(() => {
    touched.current = false;
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => {
      setViewport({ width: entry.contentRect.width, height: entry.contentRect.height });
      if (!touched.current) fit();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit, floor.id]);

  function zoomBy(f: number, cx?: number, cy?: number) {
    const el = wrapRef.current;
    if (!el) return;
    touched.current = true;
    const r = el.getBoundingClientRect();
    const px = cx ?? r.width / 2;
    const py = cy ?? r.height / 2;
    const v = viewRef.current;
    const s = Math.min(20, Math.max(0.02, v.s * f));
    const k = s / v.s;
    setView({ s, tx: px - (px - v.tx) * k, ty: py - (py - v.ty) * k });
  }

  useEffect(() => {
    const onFit = () => { touched.current = false; fit(); };
    const onZoom = (e: Event) => zoomBy((e as CustomEvent<number>).detail);
    window.addEventListener('layout-fit', onFit);
    window.addEventListener('layout-zoom', onZoom);
    return () => {
      window.removeEventListener('layout-fit', onFit);
      window.removeEventListener('layout-zoom', onZoom);
    };
  });

  // wheel zoom (non-passive so we can preventDefault); Shift+wheel pans sideways
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || !e.shiftKey) {
        const f = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018));
        zoomBy(f, e.clientX - r.left, e.clientY - r.top);
      } else {
        touched.current = true;
        setView((v) => ({ ...v, tx: v.tx - e.deltaY }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  function resize(d: Extract<Drag, { kind: 'resize' }>, dx: number, dy: number) {
    d.delta = [dx, dy];
    const current = getState().doc?.devices.find(dev => dev.id === d.device.id);
    if (!current) return;
    const next = resizeDevice(d.device, deviceUnit(doc, W, d.device), d.handle, dx, dy, lockRatio || enterDown.current);
    if (next.stretchX === (current.stretchX ?? 1) && next.stretchY === (current.stretchY ?? 1)) return;
    ed.updateDevices([current.id], dev => Object.assign(dev, next), !d.moved);
    d.moved = true;
  }

  // ------------------------------------------------------------ keyboard (drafting + space-pan)
  useEffect(() => {
    const changeLock = (held: boolean) => {
      if (enterDown.current === held) return;
      enterDown.current = held;
      const d = dragRef.current;
      if (d?.kind === 'resize' && d.delta) resize(d, ...d.delta);
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && dragRef.current?.kind === 'resize') {
        e.preventDefault();
        changeLock(true);
        return;
      }
      if ((e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable],[role="dialog"]')) return;
      if (e.key === 'Enter' && tool.kind === 'select' && !readOnly && !e.defaultPrevented &&
          !(e.target as HTMLElement)?.closest('button,a[href],[role="menu"],[role="listbox"]')) changeLock(true);
      if (e.code === 'Space') spaceDown.current = true;
      if (e.key === 'Escape') setDraft([]);
      // Let the focused command handle Enter, especially Undo and Stop drawing.
      if (e.key === 'Enter' && draft.length && !e.defaultPrevented && !(e.target as HTMLElement)?.closest('button,a[href],[role="menu"]')) finishDraft();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'Enter') changeLock(false);
      if (e.code === 'Space') spaceDown.current = false;
    };
    const blur = () => { enterDown.current = false; spaceDown.current = false; };
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('blur', blur);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  });

  function finishDraft() {
    const t = getState().tool;
    if (t.kind === 'room' && draft.length >= 3) {
      const id = ed.addRoom(draft);
      ed.setSel({ room: id });
      window.dispatchEvent(new CustomEvent('layout-room-created', { detail: id }));
    } else if (t.kind === 'cable' && draft.length >= 2) {
      const id = ed.addCable(draft);
      ed.setSel({ cable: id });
    }
    setDraft([]);
  }

  // ------------------------------------------------------------ helpers
  function toPage(clientX: number, clientY: number): Pt {
    const r = svgRef.current!.getBoundingClientRect();
    const v = viewRef.current;
    return [(clientX - r.left - v.tx) / v.s, (clientY - r.top - v.ty) / v.s];
  }

  // Filter the canvas and its hit targets only. The legend and wire numbering use the complete plan.
  const floorDevices = useMemo(() => doc.devices.filter(d => d.floorId === floor.id && !hiddenTypes.includes(d.type)),
    [doc.devices, floor.id, hiddenTypes]);
  const floorRooms = useMemo(() => doc.rooms.filter((r) => r.floorId === floor.id && r.points.length >= 3), [doc.rooms, floor.id]);
  const floorCables = useMemo(() => doc.cables.filter((c) => c.floorId === floor.id), [doc.cables, floor.id]);
  const labeledDevices = useMemo(() => {
    if (layers.labels !== 'wire') return floorDevices;
    const wires = wireLabels(doc);
    return floorDevices.map(d => ({ ...d, label: wires.get(d.id) }));
  }, [layers.labels, floorDevices, doc]);
  const selSet = useMemo(() => new Set(sel.devices), [sel.devices]);

  // ------------------------------------------------------------ pointer handling
  function selectExisting(selection: Partial<Selection>) {
    if (!readOnly && tool.kind !== 'select') {
      // The phone placement bar disappears. Keep the plan under the pointer.
      if (tool.kind === 'place') touched.current = true;
      ed.setTool({ kind: 'select' });
    }
    ed.setSel(selection);
  }

  function showDevice(id: string, details = false) {
    const device = floorDevices.find(d => d.id === id);
    if (!device) return;
    selectExisting({ devices: [id] });
    // The first tap on a plain editable symbol leaves its grips immediately
    // usable. A label or an installation record goes straight to details.
    if (details || readOnly || !coarse || device.equipment?.length || device.photoIds?.length ||
        device.type === 'outlet' || device.type === 'media_box') {
      window.dispatchEvent(new CustomEvent('layout-device-details', { detail: id }));
    }
  }

  // Only the paper and room interiors accept new devices. SVG groups also catch
  // their icons and labels, so selecting one never creates an undo or save.
  function placeOrSelect(type: string, p: Pt, target: Element | null) {
    const device = target?.closest('[data-dev]')?.getAttribute('data-dev');
    if (device) return showDevice(device);
    const cable = target?.closest('[data-cable]')?.getAttribute('data-cable');
    if (cable) return selectExisting({ cable });
    if (target?.closest('[data-legend]')) return selectExisting({ legend: true });
    const room = target?.closest('[data-room-label]')?.getAttribute('data-room-label');
    if (room) return selectExisting({ room });
    if (!target?.hasAttribute('data-plan-space') || p[0] < 0 || p[0] > W || p[1] < 0 || p[1] > H) return;
    const id = ed.addDevice(type, p[0], p[1]);
    ed.setSel({ devices: [id] });
  }

  function drawAt(t: Tool, p: Pt, e: React.PointerEvent, target: Element) {
    const touch = e.pointerType === 'touch';
    if (t.kind === 'place') {
      // Pointer capture sends the release to the SVG. Respect the original
      // hit, and avoid placing if a small finger movement ends on an icon.
      const hit = target.hasAttribute('data-plan-space') ? document.elementFromPoint(e.clientX, e.clientY) : target;
      return placeOrSelect(t.type, p, hit);
    }
    if (t.kind === 'room' || t.kind === 'cable') {
      if (t.kind === 'room' && draft.length >= 3) {
        const first = draft[0]!;
        const closeDist = (touch ? 18 : 10) / viewRef.current.s;
        if (Math.hypot(first[0] - p[0], first[1] - p[1]) < closeDist) {
          finishDraft();
          return;
        }
      }
      if (e.detail >= 2 && !touch) {
        finishDraft();
        return;
      }
      setDraft([...draft, snapOrtho(draft, p, e.shiftKey)]);
      return;
    }
    if (t.kind === 'calibrate') {
      const next = [...draft, p];
      if (next.length === 2) {
        setDraft(next);
        setScaleLine(Math.hypot(next[1]![0] - next[0]![0], next[1]![1] - next[0]![1]));
      } else setDraft(next);
      return;
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    // An edge pull belongs to the app drawer, even when the plan is zoomed in.
    if (reserveDrawerEdge && !pointers.current.size && e.pointerType === 'touch' && e.clientX <= EDGE_SWIPE_ZONE) return;
    const svg = svgRef.current!;
    svg.setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      // A second pointer takes over for pinch zoom.
      const [a, b] = [...pointers.current.values()];
      const r = svg.getBoundingClientRect();
      const v = viewRef.current;
      pinch.current = { d: Math.hypot(a!.x - b!.x, a!.y - b!.y), s: v.s, cx: (a!.x + b!.x) / 2 - r.left, cy: (a!.y + b!.y) / 2 - r.top, tx: v.tx, ty: v.ty };
      setDrag(null);
      return;
    }
    if (pointers.current.size > 2) return;
    const p = toPage(e.clientX, e.clientY);
    const target = e.target as Element;
    const t = getState().tool;
    const touch = e.pointerType === 'touch';
    const pan = { kind: 'pan' as const, sx: e.clientX, sy: e.clientY, tx: viewRef.current.tx, ty: viewRef.current.ty, start: p };

    if (e.button === 1 || e.button === 2 || spaceDown.current || t.kind === 'pan' || readOnly) {
      // In pan mode a tap still opens a device's details.
      setDrag(pan);
      return;
    }
    if (t.kind !== 'select') {
      // Wait for a completed click or tap so a pan or pinch never places a device.
      if (touch || t.kind === 'place') setDrag({ ...pan, drawTarget: target });
      else drawAt(t, p, e, target);
      return;
    }

    // select tool
    const handle = target.closest('[data-handle]') as HTMLElement | null;
    if (single && handle?.dataset.handle === 'resize') {
      setDrag({ kind: 'resize', device: single, start: p, handle: handle.dataset.corner as ResizeHandle, moved: false });
      return;
    }
    if (single && handle?.dataset.handle === 'rotate') {
      setDrag({ kind: 'rotate', device: single, start: p, moved: false });
      return;
    }
    if (handle?.dataset.handle === 'vertex') {
      ed.snapshot();
      setDrag({ kind: 'vertex', roomId: handle.dataset.room!, index: Number(handle.dataset.index) });
      return;
    }
    const devEl = target.closest('[data-dev]') as HTMLElement | null;
    if (devEl) {
      const id = devEl.dataset.dev!;
      let ids = sel.devices;
      if (e.shiftKey || e.metaKey || e.ctrlKey) {
        ids = selSet.has(id) ? ids.filter((x) => x !== id) : [...ids, id];
        ed.setSel({ devices: ids });
        return;
      }
      if (!selSet.has(id)) {
        ids = [id];
        ed.setSel({ devices: ids });
      }
      const orig: Record<string, Pt> = {};
      for (const d of floorDevices) if (ids.includes(d.id)) orig[d.id] = [d.x, d.y];
      setDrag({ kind: 'move', sx: p[0], sy: p[1], ids, orig, moved: false, wasSelected: selSet.has(id) });
      return;
    }
    if (target.closest('[data-legend]')) {
      ed.setSel({ legend: true });
      ed.snapshot();
      setDrag({ kind: 'legend', sx: p[0], sy: p[1], ox: legend.box.x, oy: legend.box.y });
      return;
    }
    const cabEl = target.closest('[data-cable]') as HTMLElement | null;
    if (cabEl) {
      ed.setSel({ cable: cabEl.dataset.cable! });
      return;
    }
    // Empty plan or room fill. A stationary click still selects a room or clears selection.
    if (e.shiftKey) {
      setDrag({ kind: 'marquee', x0: p[0], y0: p[1], x1: p[0], y1: p[1] });
    } else {
      setDrag(pan);
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      const r = svgRef.current!.getBoundingClientRect();
      const pc = pinch.current;
      touched.current = true;
      const s = Math.min(20, Math.max(0.02, pc.s * (Math.hypot(a!.x - b!.x, a!.y - b!.y) / pc.d)));
      const cx = (a!.x + b!.x) / 2 - r.left;
      const cy = (a!.y + b!.y) / 2 - r.top;
      const k = s / pc.s;
      setView({ s, tx: cx - (pc.cx - pc.tx) * k, ty: cy - (pc.cy - pc.ty) * k });
      return;
    }
    const p = toPage(e.clientX, e.clientY);
    const t = getState().tool;
    if (t.kind === 'room' || t.kind === 'cable' || t.kind === 'calibrate') setCursor(snapOrtho(draft, p, e.shiftKey));
    const d = dragRef.current;
    if (!d) return;
    switch (d.kind) {
      case 'pan': {
        const dx = e.clientX - d.sx;
        const dy = e.clientY - d.sy;
        if (!d.moved && Math.hypot(dx, dy) < 4) return;
        d.moved = true;
        touched.current = true;
        setView((v) => ({ ...v, tx: d.tx + dx, ty: d.ty + dy }));
        break;
      }
      case 'move': {
        const dx = p[0] - d.sx;
        const dy = p[1] - d.sy;
        if (!d.moved && Math.hypot(dx, dy) * viewRef.current.s < (e.pointerType === 'touch' ? 6 : 3)) return;
        // Start the undo step only on an actual change. A click must preserve redo.
        ed.updateDevices(d.ids, (dev) => {
          const o = d.orig[dev.id];
          if (o) { dev.x = o[0] + dx; dev.y = o[1] + dy; }
        }, !d.moved);
        d.moved = true;
        break;
      }
      case 'resize':
      case 'rotate': {
        const { device, start } = d;
        const dx = p[0] - start[0], dy = p[1] - start[1];
        if (!d.moved && Math.hypot(dx, dy) * viewRef.current.s < (e.pointerType === 'touch' ? 5 : 2)) return;
        const current = floorDevices.find((dev) => dev.id === device.id);
        if (!current) return;
        if (d.kind === 'resize') return resize(d, dx, dy);
        const angle = ([x, y]: Pt) => Math.atan2(y - device.y, x - device.x);
        let rot = device.rot + (angle(p) - angle(start)) * 180 / Math.PI;
        if (!e.shiftKey) rot = Math.round(rot / 15) * 15;
        rot = ((rot % 360) + 360) % 360;
        if (rot === current.rot) return;
        ed.updateDevices([device.id], (dev) => { dev.rot = rot; }, !d.moved);
        d.moved = true;
        break;
      }
      case 'legend':
        ed.mutate((pr) => {
          const f = pr.floors.find((x) => x.id === floor.id);
          if (f) {
            f.legend.x = d.ox + p[0] - d.sx;
            f.legend.y = d.oy + p[1] - d.sy;
          }
        });
        break;
      case 'vertex':
        ed.mutate((pr) => {
          const r = pr.rooms.find((x) => x.id === d.roomId);
          if (r) r.points[d.index] = p;
        });
        break;
      case 'marquee':
        setDrag({ ...d, x1: p[0], y1: p[1] });
        break;
    }
  }

  function onPointerUp(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
    if (pinch.current) {
      if (pointers.current.size < 2) pinch.current = null;
      return;
    }
    const d = dragRef.current;
    setDrag(null);
    if (!d) return;
    if (d.kind === 'move' && !d.moved && d.ids.length === 1 && e.type !== 'pointercancel') {
      showDevice(d.ids[0], d.wasSelected);
    }
    if (d.kind === 'rotate' && d.moved) {
      const dev = getState().doc?.devices.find((x) => x.id === d.device.id);
      if (dev) ed.setLastRot(dev.type, dev.rot);
    }
    if (d.kind === 'pan' && !d.moved && e.type !== 'pointercancel') {
      if (d.drawTarget) drawAt(getState().tool, d.start, e, d.drawTarget);
      else tapAt(e, d.start);
    }
    if (d.kind === 'marquee' && e.type !== 'pointercancel') {
      const x0 = Math.min(d.x0, d.x1), x1 = Math.max(d.x0, d.x1);
      const y0 = Math.min(d.y0, d.y1), y1 = Math.max(d.y0, d.y1);
      if ((x1 - x0) * viewRef.current.s < 4 && (y1 - y0) * viewRef.current.s < 4) {
        tapAt(e, [d.x0, d.y0], true);
        return;
      }
      const hit = floorDevices.filter((dv) => dv.x >= x0 && dv.x <= x1 && dv.y >= y0 && dv.y <= y1).map((dv) => dv.id);
      ed.setSel({ devices: [...new Set([...sel.devices, ...hit])] });
    }
  }

  /** A tap or click without a drag: a device's details, else the room under it, else clear the selection. */
  function tapAt(e: React.PointerEvent, p: Pt, add = false) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const devEl = el?.closest('[data-dev]') as HTMLElement | null;
    if (devEl) return showDevice(devEl.dataset.dev!, true);
    const cabEl = el?.closest('[data-cable]') as HTMLElement | null;
    if (cabEl) return selectExisting({ cable: cabEl.dataset.cable! });
    const room = roomOf({ x: p[0], y: p[1], floorId: floor.id } as Device, floorRooms);
    if (room && layers.rooms) ed.setSel({ room: room.id });
    else if (!add) ed.clearSel();
  }

  // ------------------------------------------------------------ drag from palette
  function onDrop(e: React.DragEvent) {
    const type = e.dataTransfer.getData('text/x-device-type');
    if (!type || !DEVICE_MAP[type] || readOnly) return;
    e.preventDefault();
    placeOrSelect(type, toPage(e.clientX, e.clientY), e.target as Element);
  }

  // ------------------------------------------------------------ render
  const s = view.s;
  const hpx = (n: number) => n / s; // n screen pixels in page units
  // Use one screen size even on selection. Zoom reveals names in smaller spaces.
  const roomSize = hpx(11);
  const boxes = useMemo(() => floorRooms.map(r => roomBoxes(r.points)), [floorRooms]);
  const roomLabels = useMemo(() => {
    if (!layers.rooms || !layers.roomNames) return [];
    const ctx = document.createElement('canvas').getContext('2d');
    if (!ctx) return [];
    ctx.font = 'bold 100px Arial, sans-serif';
    const measure = (line: string) => ctx.measureText(line).width * roomSize / 100;
    const markers = floorDevices.map(d => ({ x: d.x, y: d.y, radius: deviceExtent(doc, W, d) }));
    return floorRooms.map((r, i) => r.printedName === r.name ? null : fitRoomName(boxes[i], r.name, roomSize, measure, markers));
  }, [floorRooms, boxes, roomSize, layers.rooms, layers.roomNames, floorDevices, doc, W]);
  const single = sel.devices.length === 1 ? floorDevices.find((d) => d.id === sel.devices[0]) : undefined;
  const editable = !!single && tool.kind === 'select' && !readOnly;
  const actions = useMemo(() => {
    if (!single || !editable || !viewport.width) return;
    const x = view.tx + single.x * s, y = view.ty + single.y * s;
    const { halfWidth, halfHeight } = deviceBounds(doc, W, single);
    if (x < 0 || y < 0 || x > viewport.width || y > viewport.height) return;
    const w = 32, h = coarse ? 68 : 32;
    // Leave room for grips and keep the commands opposite the rotation knob.
    const distance = halfWidth * s + (coarse ? 32 : 22);
    const left = x - distance - w, right = x + distance;
    const preferLeft = Math.sin(single.rot * Math.PI / 180) > 0.3;
    const side = (preferLeft || right + w > viewport.width) && left >= 0 ? left : right;
    const top = side + w <= viewport.width ? y - h / 2 : y + halfHeight * s + 30;
    return { x: Math.min(viewport.width - w, side), y: Math.max(0, Math.min(viewport.height - h, top)), w, h };
  }, [single, editable, viewport, view, s, doc, W, coarse]);
  const hoverDev = hover && !selSet.has(hover.id) ? floorDevices.find((d) => d.id === hover.id) : undefined;
  const cursorClass = drag?.kind === 'pan' || drag?.kind === 'rotate' ? 'cursor-grabbing'
    : drag?.kind === 'move' ? 'cursor-move'
    : drag?.kind === 'marquee' ? 'cursor-crosshair'
    : tool.kind === 'select' || tool.kind === 'pan' ? 'cursor-grab' : 'cursor-crosshair';
  const drafting = tool.kind === 'room' || tool.kind === 'cable' || tool.kind === 'calibrate';
  const unitPt = baseIconPt(W, 1);

  return (
    <div ref={wrapRef} className="relative h-full w-full touch-none overflow-hidden bg-surface-sunk" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}
      onContextMenu={(e) => e.preventDefault()} data-testid="plan-canvas-wrap">
      <svg ref={svgRef} className={`absolute inset-0 h-full w-full select-none ${cursorClass}`} data-testid="plan-canvas"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp} onPointerLeave={() => setHover(null)}>
        <g transform={`translate(${view.tx} ${view.ty}) scale(${s})`}>
          <rect data-plan-space="" x={0} y={0} width={sheetWidth} height={H} fill="#fff" stroke="#94a3b8" strokeWidth={hpx(1)} />
          {img && <image href={img} x={0} y={0} width={W} height={H} preserveAspectRatio="none" pointerEvents="none" />}

          {/* rooms */}
          {layers.rooms && floorRooms.map((r, index) => {
            const isSel = sel.room === r.id;
            const label = roomLabels[index];
            return (
              <g key={r.id} data-testid="plan-room">
                <polygon data-plan-space="" points={r.points.map((q) => q.join(',')).join(' ')} fill={isSel ? 'rgba(37,99,201,0.14)' : 'rgba(37,99,201,0.05)'}
                  stroke={isSel ? BLUE : 'rgba(37,99,201,0.55)'} strokeWidth={hpx(isSel ? 2 : 1.2)} strokeDasharray={`${hpx(6)} ${hpx(4)}`} />
                {label && (
                  <g>
                    <rect x={label.x - label.w / 2} y={label.y - label.h / 2} width={label.w} height={label.h}
                      rx={roomSize * 0.22} fill="#fff" fillOpacity={0.95} pointerEvents="none" />
                    <text x={label.x} y={label.y + roomSize * 0.35 - (label.lines.length - 1) * label.leading / 2} fontSize={roomSize} fontFamily="Arial, sans-serif"
                      textAnchor="middle" fontWeight={700} fill={BLUE}
                      data-room-label={r.id} className={tool.kind === 'place' ? 'cursor-pointer' : undefined} opacity={0.85}>
                      {label.lines.map((line, i) => <tspan key={i} x={label.x} dy={i ? label.leading : 0}>{line}</tspan>)}
                    </text>
                  </g>
                )}
                {isSel && tool.kind === 'select' && !readOnly && r.points.map((q, i) => (
                  <rect key={i} data-handle="vertex" data-room={r.id} data-index={i} x={q[0] - hpx(7)} y={q[1] - hpx(7)} width={hpx(14)} height={hpx(14)}
                    fill="#fff" stroke={BLUE} strokeWidth={hpx(1.5)} className="cursor-move" />
                ))}
              </g>
            );
          })}

          {/* cables */}
          {layers.cables && floorCables.map((c) => {
            const caption = layers.labels !== 'off' ? cableCaption(c, floor) : '';
            const mid = caption ? polylineMidpoint(c.points) : null;
            return (
              <g key={c.id} data-cable={c.id} data-testid="plan-cable" className={tool.kind === 'select' || tool.kind === 'place' ? 'cursor-pointer' : undefined}>
                <polyline points={c.points.map((q) => q.join(',')).join(' ')} fill="none" stroke="transparent" strokeWidth={hpx(14)} />
                <polyline points={c.points.map((q) => q.join(',')).join(' ')} fill="none" stroke={c.color} strokeWidth={hpx(sel.cable === c.id ? 3.5 : 2)}
                  strokeDasharray={`${hpx(8)} ${hpx(4)}`} strokeLinejoin="round" />
                {mid && (
                  <text x={mid[0]} y={mid[1] - Math.max(hpx(8), unitPt * 0.35)} fontSize={Math.max(hpx(10), unitPt * 0.36)} textAnchor="middle" fill={c.color}
                    stroke="#fff" strokeWidth={Math.max(hpx(3), unitPt * 0.08)} paintOrder="stroke">
                    {caption}
                  </text>
                )}
              </g>
            );
          })}

          {/* devices */}
          {floorDevices.map((d) => {
            const def = DEVICE_MAP[d.type];
            if (!def) return null;
            const unit = deviceUnit(doc, W, d);
            const [width, height] = deviceDimensions(d, unit);
            const hitWidth = Math.max(width, hpx(32)), hitHeight = Math.max(height, hpx(32));
            return (
              <g key={d.id} data-dev={d.id} data-testid="plan-device" data-type={d.type} className={tool.kind === 'select' && !readOnly ? 'cursor-move' : 'cursor-pointer'}
                onPointerEnter={(e) => e.pointerType === 'mouse' && setHover({ id: d.id, x: e.clientX, y: e.clientY })}
                onPointerLeave={() => setHover((h) => (h?.id === d.id ? null : h))}>
                {/* a bigger invisible target so a finger can hit a small icon */}
                <rect x={-hitWidth / 2} y={-hitHeight / 2} width={hitWidth} height={hitHeight} fill="transparent"
                  transform={`translate(${d.x} ${d.y}) rotate(${d.rot})`} />
                <DeviceMark device={d} def={def} unit={unit} padding={hpx(3)} />
              </g>
            );
          })}

          {/* legend / title block */}
          {layers.legend && floor.legend.visible && (!auto || scan?.key === pageKey) && (
            <g data-legend="1" data-testid="plan-legend" className={tool.kind === 'select' && !readOnly ? 'cursor-move' : undefined}>
              <PrimsSvg prims={legend.prims} hiddenTypes={hiddenTypes} />
              <image href="/brand/protech-logo-trim.png" aria-label="ProTech Audio & Video" pointerEvents="none"
                x={legend.logo.x} y={legend.logo.y} width={legend.logo.w} height={legend.logo.h} />
              {legend.icons.map((ic, i) => (
                <g key={i} transform={`translate(${ic.cx} ${ic.cy}) scale(${ic.unit})`}>
                  <PrimsSvg prims={iconPrims(ic.def)} />
                </g>
              ))}
              {sel.legend && <rect x={legend.box.x} y={legend.box.y} width={legend.box.w} height={legend.box.h} fill="none" stroke={BLUE} strokeWidth={hpx(2)} />}
            </g>
          )}

          {/* Outside the artwork so handles never change its hit area or PDF export. */}
          {floorDevices.filter((d) => selSet.has(d.id) && DEVICE_MAP[d.type]).map((d) => (
            <DeviceFrame key={d.id} device={d} unit={deviceUnit(doc, W, d)} zoom={s} coarse={coarse}
              editable={editable} />
          ))}

          {/* drafting overlays */}
          {draft.length > 0 && (
            <g style={{ pointerEvents: 'none' }}>
              <polyline points={[...draft, ...(cursor && !scaleLine ? [cursor] : [])].map((q) => q.join(',')).join(' ')}
                fill={tool.kind === 'room' ? 'rgba(37,99,201,0.08)' : 'none'} stroke={tool.kind === 'calibrate' ? '#dc2626' : BLUE} strokeWidth={hpx(2)} />
              {draft.map((q, i) => (
                <circle key={i} cx={q[0]} cy={q[1]} r={hpx(i === 0 ? 7 : 5)} fill="#fff" stroke={tool.kind === 'calibrate' ? '#dc2626' : BLUE} strokeWidth={hpx(1.5)} />
              ))}
            </g>
          )}
          {drag?.kind === 'marquee' && (
            <rect x={Math.min(drag.x0, drag.x1)} y={Math.min(drag.y0, drag.y1)} width={Math.abs(drag.x1 - drag.x0)} height={Math.abs(drag.y1 - drag.y0)}
              fill="rgba(37,99,201,0.08)" stroke={BLUE} strokeWidth={hpx(1)} strokeDasharray={`${hpx(4)} ${hpx(3)}`} />
          )}
        </g>
      </svg>

      {layers.labels !== 'off' && (
        <DeviceLabels devices={labeledDevices} doc={doc} pageWidth={W} view={view} selected={selSet}
          editable={editable} coarse={coarse}
          actions={actions} onDetails={!drafting ? id => showDevice(id, true) : undefined}
          legend={layers.legend && floor.legend.visible ? legend.box : undefined} />
      )}

      {actions && (
        <div className="absolute flex flex-col gap-1" data-glass-off="" style={{ left: actions.x, top: actions.y }}>
          <Button type="button" variant="default" size="sm" iconOnly="always" title="Duplicate device" aria-label="Duplicate device"
            data-testid="button-canvas-duplicate" onClick={() => ed.duplicateSelection(Math.max(unitPt, hpx(18)))}>
            <Copy />
          </Button>
          {coarse && (
            <Button type="button" variant={lockRatio ? 'default' : 'media'} size="sm" iconOnly="always" title="Keep proportions"
              aria-label="Keep proportions" aria-pressed={lockRatio} data-testid="button-canvas-lock" onClick={() => setLockRatio(v => !v)}>
              {lockRatio ? <Lock /> : <LockOpen />}
            </Button>
          )}
        </div>
      )}

      {!img && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-small text-ink-muted">
          {imgErr ? `The plan did not load: ${imgErr}` : 'Drawing the plan…'}
        </div>
      )}

      {hoverDev && !drag && hover && <HoverCard d={hoverDev} x={hover.x} y={hover.y} />}

      {drafting && (
        <div className="absolute inset-x-0 top-2 z-10 flex justify-center px-2" data-glass-off="">
          <div className="flex max-w-full items-center gap-1 rounded-xl bg-ink/85 py-1 pl-3 pr-1 text-small text-surface shadow-sheet" data-testid="draft-bar">
            <span className="min-w-0 truncate py-1">
              {tool.kind === 'room' && (draft.length < 3 ? 'Tap each corner of the room' : 'Tap the first corner, or Finish')}
              {tool.kind === 'cable' && (draft.length < 2 ? 'Tap points along the cable run' : 'Keep tapping, or Finish')}
              {tool.kind === 'calibrate' && 'Tap both ends of a known length (a dimension line)'}
            </span>
            {tool.kind !== 'calibrate' && draft.length > 0 && (
              <Button type="button" variant="ghost" size="sm" iconOnly="always" className="hover:bg-white/15!" aria-label="Undo last point" onClick={() => setDraft(draft.slice(0, -1))} data-testid="button-draft-undo">
                <Undo2 />
              </Button>
            )}
            {tool.kind !== 'calibrate' && draft.length >= (tool.kind === 'room' ? 3 : 2) && (
              <Button type="button" size="sm" inset="compact" onClick={finishDraft} data-testid="button-draft-finish">
                <Check /> Finish
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" iconOnly="always" className="hover:bg-white/15!" aria-label="Stop drawing"
              onClick={() => { setDraft([]); ed.setTool({ kind: 'select' }); }} data-testid="button-draft-cancel">
              <X />
            </Button>
          </div>
        </div>
      )}

      <ScaleDialog
        open={scaleLine !== null}
        current={floor.ptsPerFt}
        onCancel={() => { setScaleLine(null); setDraft([]); }}
        onSet={(ft) => {
          const dist = scaleLine!;
          ed.change((pr) => { const f = pr.floors.find((x) => x.id === floor.id); if (f) f.ptsPerFt = dist / ft; });
          setScaleLine(null);
          setDraft([]);
          ed.setTool({ kind: 'select' });
        }}
      />
    </div>
  );
}

function HoverCard({ d, x, y }: { d: Device; x: number; y: number }) {
  const doc = useEditor((s) => s.doc)!;
  const def = DEVICE_MAP[d.type];
  const room = roomOf(d, doc.rooms);
  return (
    <div className="pointer-events-none fixed z-50 max-w-64 rounded-xl border border-line bg-surface px-3 py-2 text-small shadow-sheet" style={{ left: x + 14, top: y + 14 }} data-testid="hover-card">
      <div className="font-semibold text-ink">{d.label ? `${d.label} · ` : ''}{def?.name}</div>
      <div className="text-ink-muted">{room ? room.name : 'Not in a room'}{d.status === 'done' ? ' · Installed' : ''}</div>
      {d.note && <div className="mt-1 text-ink">{d.note}</div>}
      {d.flagged && <div className="mt-1 text-warn">Auto-placed: review</div>}
    </div>
  );
}

function snapOrtho(draft: Pt[], p: Pt, on: boolean): Pt {
  if (!on || !draft.length) return p;
  const last = draft[draft.length - 1]!;
  return Math.abs(p[0] - last[0]) > Math.abs(p[1] - last[1]) ? [p[0], last[1]] : [last[0], p[1]];
}
