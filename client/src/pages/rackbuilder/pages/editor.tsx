import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DndContext, DragOverlay, MouseSensor, TouchSensor, pointerWithin, rectIntersection, useSensor, useSensors,
  type CollisionDetection, type DragEndEvent, type DragMoveEvent, type DragStartEvent,
} from '@dnd-kit/core';
import { Archive, CloudUpload, FileInput, Library, SlidersHorizontal, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Link } from 'wouter';
import { useListDevices, useValidateRack, type Device } from '@/pages/rackbuilder/api';
import { AccountMenu, NavLinks } from '@/pages/rackbuilder/components/app-shell';
import { DeviceFormDialog } from '@/pages/rackbuilder/components/device-form-dialog';
import { useCanEdit, useMe } from '@/pages/rackbuilder/lib/auth';
import { SaveToProjectDialog } from '@/pages/rackbuilder/components/projects/save-to-project-dialog';
import { ValidationDock, type ValidationState } from '@/pages/rackbuilder/components/rack/validation-dock';
import { useToast } from '@/hooks/use-toast';
import { useTheme } from '@/hooks/use-theme';
import { DetailsPanel } from '@/pages/rackbuilder/components/rack/details-panel';
import { DeviceFace } from '@/pages/rackbuilder/components/rack/device-face';
import { LibraryPanel } from '@/pages/rackbuilder/components/rack/library-panel';
import { NewRackDialog } from '@/pages/rackbuilder/components/rack/new-rack-dialog';
import { RackCanvas, type LandingPreview } from '@/pages/rackbuilder/components/rack/rack-canvas';
import { TopBar, type SaveState } from '@/pages/rackbuilder/components/rack/top-bar';
import {
  addDevice, createRack, duplicateDevices, moveDevice, removeDevices, renameDevice, renameRack,
  type ActionResult, type NewRackInput,
} from '@/pages/rackbuilder/lib/rack/actions';
import { getModel, registerDbDevices } from '@/pages/rackbuilder/lib/rack/library';
import { snapTopOffsetToU, validatePlacement } from '@/pages/rackbuilder/lib/rack/placement';
import { loadDraft, saveDraft } from '@/pages/rackbuilder/lib/rack/storage';
import type { DeviceModel, RackDoc } from '@/pages/rackbuilder/lib/rack/types';

const HISTORY_LIMIT = 100;
const PHONE_MAX = 767;
function useViewport() {
  const read = () => (typeof window === 'undefined' ? { w: 1280, h: 800 } : { w: window.innerWidth, h: window.innerHeight });
  const [vp, setVp] = useState(read);
  useEffect(() => {
    let raf = 0;
    const on = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setVp((o) => { const n = read(); return o.w === n.w && o.h === n.h ? o : n; })); };
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    window.visualViewport?.addEventListener('resize', on);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('resize', on); window.removeEventListener('orientationchange', on); window.visualViewport?.removeEventListener('resize', on); };
  }, []);
  return vp;
}
const collision: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length ? hits : rectIntersection(args);
};

type DragInfo = { kind: 'library'; model: DeviceModel } | { kind: 'device'; model: DeviceModel; deviceId: string; name: string };

export interface EditorStatus { errors: number; warnings: number; excluded: number; pending: boolean }

export interface EditorProps {
  /** Server-backed mode: start from this doc and never touch the root browser draft. */
  initialDoc?: RackDoc;
  /** When set, edits are blocked and this reason is shown. */
  locked?: string | null;
  onDocChange?: (doc: RackDoc) => void;
  onStatus?: (s: EditorStatus) => void;
  saveSlot?: ReactNode;
  titleSlot?: ReactNode;
  banner?: ReactNode;
  hideNew?: boolean;
}

export default function Editor(props: EditorProps = {}) {
  const { toast } = useToast();
  const isAdmin = useMe().role === 'admin';
  const canEdit = useCanEdit();
  const serverMode = !!props.initialDoc;
  const [initial] = useState<{ doc: RackDoc; error?: string }>(() => (props.initialDoc ? { doc: props.initialDoc } : loadDraft()));
  const lockedRef = useRef(props.locked);
  lockedRef.current = props.locked;
  const onDocChangeRef = useRef(props.onDocChange);
  onDocChangeRef.current = props.onDocChange;
  const onStatusRef = useRef(props.onStatus);
  onStatusRef.current = props.onStatus;
  const [hist, setHist] = useState<{ doc: RackDoc; past: RackDoc[]; future: RackDoc[] }>({ doc: initial.doc, past: [], future: [] });
  const doc = hist.doc;
  const [selection, setSelection] = useState<string[]>([]);
  const [armedId, setArmedId] = useState<string | null>(null);
  const [hoverU, setHoverU] = useState<number | null>(null);
  const [zoom, setZoomRaw] = useState(() => {
    if (typeof window === 'undefined') return 1;
    if (window.innerWidth <= PHONE_MAX) return 1;
    const avail = window.innerHeight - 200;
    const fit = Math.floor((avail / (initial.doc.rack.heightU * 24 + 40)) * 10) / 10;
    return Math.min(1, Math.max(0.6, fit));
  });
  const vp = useViewport();
  const phone = vp.w <= PHONE_MAX;
  const narrow = vp.w <= 1100;
  const [leftOpen, setLeftOpen] = useState(() => !(typeof window !== 'undefined' && window.innerWidth <= PHONE_MAX));
  const [rightOpen, setRightOpen] = useState(() => !(typeof window !== 'undefined' && window.innerWidth <= 1100));
  // Crossing the phone breakpoint (rotation, resize): sheets close on phone, library returns on desktop.
  const prevPhone = useRef(phone);
  useEffect(() => {
    if (prevPhone.current === phone) return;
    prevPhone.current = phone;
    if (phone) { setLeftOpen(false); setRightOpen(false); setZoomRaw(1); }
    else { setLeftOpen(true); setRightOpen(!narrow); }
  }, [phone, narrow]);
  // RCK-027: the app's own light/dark switch now drives the ProTech OS theme.
  const theme = useTheme();
  const dark = theme.choice === 'dark' || (theme.choice === 'system' && typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  const [newOpen, setNewOpen] = useState(false);
  const [save, setSave] = useState<SaveState>({ status: 'saved', at: new Date() });
  const [drag, setDrag] = useState<DragInfo | null>(null);
  const [preview, setPreview] = useState<LandingPreview | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const [deviceFormOpen, setDeviceFormOpen] = useState(false);
  const [editingDevice, setEditingDevice] = useState<Device | null>(null);
  const [legacyDismissed, setLegacyDismissed] = useState(false);
  const [saveProjOpen, setSaveProjOpen] = useState(false);

  // ProTech library (server). Registry must update before children read getModel().
  const devicesQ = useListDevices();
  const devices = devicesQ.data;
  useMemo(() => registerDbDevices(devices ?? []), [devices]);
  const excluded = useMemo(() => {
    if (!devices) return [];
    return doc.devices.flatMap((d) => {
      const m = getModel(d.modelId);
      return m && m.source !== 'db' ? [{ id: d.id, name: d.name, source: m.source as 'sample' | 'missing' }] : [];
    });
  }, [doc, devices]);

  // Debounced server validation. Only library-backed placements are sent.
  const validate = useValidateRack();
  const validateRef = useRef(validate.mutate);
  validateRef.current = validate.mutate;
  const [vstate, setVstate] = useState<ValidationState>({ status: 'idle' });
  const [vNonce, setVNonce] = useState(0);
  const seqRef = useRef(0);
  useEffect(() => {
    if (!devices) return;
    const seq = ++seqRef.current;
    const lastOf = (st: ValidationState) => (st.status === 'done' ? st.result : st.status === 'idle' ? undefined : st.last);
    setVstate((st) => ({ status: 'pending', last: lastOf(st) }));
    const t = setTimeout(() => {
      const placements = doc.devices
        .filter((d) => getModel(d.modelId)?.source === 'db')
        .map((d) => ({ id: d.id, deviceId: d.modelId, uBottom: d.uBottom }));
      validateRef.current(
        { data: { heightU: doc.rack.heightU, depthIn: doc.rack.depthIn, placements } },
        {
          onSuccess: (result) => { if (seq === seqRef.current) setVstate({ status: 'done', result }); },
          onError: (e) => { if (seq === seqRef.current) setVstate((st) => ({ status: 'error', message: e.message || 'Validation request failed', last: lastOf(st) })); },
        },
      );
    }, 600);
    return () => clearTimeout(t);
  }, [doc, devices, vNonce]);

  const uPx = Math.round(24 * zoom);
  // Phone: at 100% the rack face fits the screen width (rails, U numbers, frame and gutters are ~140px).
  const phoneFitW = Math.max(180, Math.min(430, vp.w - 140));
  const mountW = phone ? Math.round(phoneFitW * zoom) : Math.round(430 * Math.min(1.4, Math.max(0.8, zoom)));
  const sheetOpen = phone && (leftOpen || rightOpen);
  const armed = armedId ? getModel(armedId) ?? null : null;
  const setZoom = useCallback((z: number) => setZoomRaw(Math.min(1.8, Math.max(0.6, Math.round(z * 10) / 10))), []);

  // load error notice
  useEffect(() => {
    if (initial.error) toast({ title: 'Draft not restored', description: initial.error, variant: 'destructive' });
  }, [initial.error, toast]);

  // persist
  const persist = useCallback((d: RackDoc) => {
    const r = saveDraft(d);
    setSave(r.ok ? { status: 'saved', at: new Date() } : { status: 'error', message: r.error });
  }, []);
  useEffect(() => {
    if (!serverMode) persist(doc);
    onDocChangeRef.current?.(doc);
  }, [doc, persist, serverMode]);

  useEffect(() => {
    const res = vstate.status === 'done' ? vstate.result : vstate.status === 'idle' ? undefined : vstate.last;
    const f = res?.findings ?? [];
    onStatusRef.current?.({
      errors: f.filter((x) => x.severity === 'error').length,
      warnings: f.filter((x) => x.severity === 'warning').length,
      excluded: excluded.length,
      pending: vstate.status !== 'done',
    });
  }, [vstate, excluded]);

  const lockToast = useCallback(() => {
    toast({ title: 'Rack is locked', description: lockedRef.current ?? '', variant: 'destructive' });
  }, [toast]);

  const commit = useCallback((next: RackDoc) => {
    if (lockedRef.current) { lockToast(); return; }
    setHist((h) => (next === h.doc ? h : { doc: next, past: [...h.past, h.doc].slice(-HISTORY_LIMIT), future: [] }));
  }, [lockToast]);

  const run = useCallback((r: ActionResult, opts?: { select?: boolean; title?: string }) => {
    if (!r.ok) {
      toast({ title: opts?.title ?? 'Not placed', description: r.reason, variant: 'destructive' });
      return false;
    }
    commit(r.doc);
    if (opts?.select) setSelection(r.ids);
    return true;
  }, [commit, toast]);

  const undo = useCallback(() => lockedRef.current ? lockToast() : setHist((h) => {
    if (!h.past.length) return h;
    const prev = h.past[h.past.length - 1];
    return { doc: prev, past: h.past.slice(0, -1), future: [h.doc, ...h.future] };
  }), [lockToast]);
  const redo = useCallback(() => lockedRef.current ? lockToast() : setHist((h) => {
    if (!h.future.length) return h;
    return { doc: h.future[0], past: [...h.past, h.doc], future: h.future.slice(1) };
  }), [lockToast]);

  // prune stale selection after undo/redo
  useEffect(() => {
    setSelection((s) => {
      const f = s.filter((id) => doc.devices.some((d) => d.id === id));
      return f.length === s.length ? s : f;
    });
  }, [doc]);

  const deleteSelected = useCallback(() => {
    if (!selection.length) return;
    if (run(removeDevices(doc, selection))) setSelection([]);
  }, [doc, selection, run]);
  const duplicateSelected = useCallback(() => {
    if (!selection.length) return;
    run(duplicateDevices(doc, selection), { select: true, title: 'Cannot duplicate' });
  }, [doc, selection, run]);

  const onSelect = useCallback((id: string, additive: boolean) => {
    setArmedId(null);
    setSelection((s) => (additive ? (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : [id]));
  }, []);

  // keyboard
  const kbRef = useRef({ undo, redo, deleteSelected, duplicateSelected, selection, doc, run });
  kbRef.current = { undo, redo, deleteSelected, duplicateSelected, selection, doc, run };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (t.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      const k = kbRef.current;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) { k.redo(); } else { k.undo(); } }
      else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); k.redo(); }
      else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); k.duplicateSelected(); }
      else if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelection(k.doc.devices.map((d) => d.id)); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { if (k.selection.length) { e.preventDefault(); k.deleteSelected(); } }
      else if (e.key === 'Escape') { setArmedId(null); setSelection([]); }
      else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && k.selection.length === 1) {
        e.preventDefault();
        const d = k.doc.devices.find((x) => x.id === k.selection[0]);
        if (d) k.run(moveDevice(k.doc, d.id, d.uBottom + (e.key === 'ArrowUp' ? 1 : -1)), { title: 'Cannot move' });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // tap-to-place
  const onSlotClick = (u: number) => {
    if (!armed) return;
    if (run(addDevice(doc, armed.id, u), { select: true })) setArmedId(null);
  };

  // dnd
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
  );

  const onDragStart = (e: DragStartEvent) => {
    const data = e.active.data.current as { kind: 'library'; modelId: string } | { kind: 'device'; deviceId: string } | undefined;
    if (!data) return;
    setArmedId(null);
    if (data.kind === 'library') {
      if (phone) setLeftOpen(false);
      const model = getModel(data.modelId);
      if (model) setDrag({ kind: 'library', model });
    } else {
      const d = doc.devices.find((x) => x.id === data.deviceId);
      const model = d && getModel(d.modelId);
      if (d && model) {
        setDrag({ kind: 'device', model, deviceId: d.id, name: d.name });
        if (!selection.includes(d.id)) setSelection([d.id]);
      }
    }
  };

  const computePreview = (e: DragMoveEvent | DragEndEvent): LandingPreview | null => {
    if (!drag || e.over?.id !== 'rack' || !mountRef.current) return null;
    const top = e.active.rect.current.translated?.top;
    if (top == null) return null;
    const rect = mountRef.current.getBoundingClientRect();
    // A library row is not the size of a rack device. Place its full rack face
    // around the pointer, rather than using the unrelated sidebar row's top.
    const origin = e.activatorEvent;
    const pointerY = 'clientY' in origin ? Number(origin.clientY)
      : 'touches' in origin ? (origin as TouchEvent).touches[0]?.clientY : undefined;
    const dropTop = drag.kind === 'library' && pointerY != null
      ? pointerY + e.delta.y - drag.model.ru * uPx / 2 : top;
    const uBottom = snapTopOffsetToU(dropTop - rect.top, uPx, doc.rack.heightU, drag.model.ru);
    const v = validatePlacement(doc, drag.model, uBottom, drag.kind === 'device' ? [drag.deviceId] : []);
    return { model: drag.model, uBottom, ...v };
  };

  const onDragMove = (e: DragMoveEvent) => {
    const p = computePreview(e);
    setPreview((old) => (old && p && old.uBottom === p.uBottom && old.ok === p.ok ? old : p));
  };

  const onDragEnd = (e: DragEndEvent) => {
    const d = drag;
    const p = computePreview(e);
    setDrag(null);
    setPreview(null);
    if (!d) return;
    if (e.over?.id === 'trash' && d.kind === 'device') {
      run(removeDevices(doc, [d.deviceId]));
      setSelection((s) => s.filter((x) => x !== d.deviceId));
      toast({ title: 'Removed from rack', description: `${d.name} — Ctrl+Z to undo` });
      return;
    }
    if (!p) {
      toast({ title: 'Not placed', description: 'Drop inside the rack rails, or click the library item and then a rack position.' });
      return;
    }
    if (!p.ok) { toast({ title: d.kind === 'library' ? 'Not placed' : 'Not moved', description: p.reason, variant: 'destructive' }); return; }
    if (d.kind === 'library') run(addDevice(doc, d.model.id, p.uBottom), { select: true });
    else run(moveDevice(doc, d.deviceId, p.uBottom), { select: true });
  };

  const createNew = (i: NewRackInput) => {
    commit(createRack(i));
    setSelection([]);
    setNewOpen(false);
    toast({ title: 'New rack created', description: `${i.heightU}U, ${i.depthIn}" usable depth` });
  };

  return (
    <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragMove={onDragMove} onDragOver={onDragMove} onDragEnd={onDragEnd} onDragCancel={() => { setDrag(null); setPreview(null); }} autoScroll={{ threshold: { x: 0.1, y: 0.15 } }}>
      <div className="h-full flex flex-col bg-background text-foreground overflow-hidden">
        <TopBar
          rackName={doc.rack.name}
          isSample={!!doc.isSample}
          canUndo={hist.past.length > 0}
          canRedo={hist.future.length > 0}
          selectionCount={selection.length}
          zoom={zoom}
          dark={dark}
          leftOpen={leftOpen}
          rightOpen={rightOpen}
          save={save}
          onNew={() => setNewOpen(true)}
          onUndo={undo}
          onRedo={redo}
          onDuplicate={duplicateSelected}
          onDelete={deleteSelected}
          onZoom={setZoom}
          onToggleDark={() => theme.setChoice(dark ? 'light' : 'dark')}
          onToggleLeft={() => { setLeftOpen((x) => !x); if (phone) setRightOpen(false); }}
          onToggleRight={() => { setRightOpen((x) => !x); if (phone) setLeftOpen(false); }}
          onRetrySave={() => persist(doc)}
          nav={<NavLinks compact />}
          saveSlot={props.saveSlot}
          extra={props.titleSlot ?? (canEdit && <>
            <Link href="/import" className="shrink-0 whitespace-nowrap h-8 px-2.5 inline-flex items-center gap-1.5 rounded-[7px] btn-plain text-[12.5px] font-medium" title="Generate a new rack from a proposal file" data-testid="link-import-proposal">
              <FileInput className="h-3.5 w-3.5" /> <span className="hidden xl:inline">Import proposal</span>
            </Link>
            <button onClick={() => setSaveProjOpen(true)} className="shrink-0 whitespace-nowrap h-8 px-2.5 inline-flex items-center gap-1.5 rounded-[7px] btn-plain text-[12.5px] font-medium" title="File this browser draft into a project" data-testid="button-save-to-project">
              <CloudUpload className="h-3.5 w-3.5" /> <span className="hidden xl:inline">Save to project</span>
            </button>
          </>)}
          hideNew={props.hideNew}
          account={<AccountMenu />}
        />
        <div className="flex-1 min-h-0 flex relative">
          {sheetOpen && (
            <button type="button" aria-label="Close panel" onClick={() => { setLeftOpen(false); setRightOpen(false); }} className="absolute inset-0 z-40 bg-[hsl(240_10%_8%/.38)] fade-up" data-testid="button-sheet-backdrop" />
          )}
          <div className={!leftOpen ? 'hidden' : phone ? 'mobile-sheet mobile-sheet-left' : 'contents'} aria-hidden={!leftOpen || undefined}>
          {phone && <SheetHead title="Library" onClose={() => setLeftOpen(false)} testId="library" />}
          <LibraryPanel devices={devices} isLoading={devicesQ.isLoading} isError={devicesQ.isError} onRetry={() => devicesQ.refetch()} onCreate={isAdmin ? () => { setEditingDevice(null); setDeviceFormOpen(true); } : undefined} onEdit={isAdmin ? (device) => { setEditingDevice(device); setDeviceFormOpen(true); } : undefined} armedId={armedId} onArm={(id) => { setArmedId(id); setHoverU(null); if (id) { setSelection([]); if (phone) setLeftOpen(false); } }} />
          </div>
          <div className="relative flex-1 min-w-0 flex flex-col">
            {props.banner}
            {armed && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 max-w-[calc(100%-16px)] flex items-center gap-2 rounded-md border border-primary/40 bg-card/95 backdrop-blur pl-3 pr-1 py-1 shadow-md text-[12px]" data-testid="banner-armed">
                <span className="h-2 w-2 rounded-[2px]" style={{ background: `hsl(var(--cat-${armed.category}))` }} />
                <span className="min-w-0 truncate">Tap a U position to place <b className="font-semibold">{armed.name}</b></span> <span className="font-mono text-muted-foreground shrink-0">{armed.ru}U</span>
                <button onClick={() => setArmedId(null)} className="shrink-0 h-6 w-6 max-md:h-10 max-md:w-10 inline-flex items-center justify-center rounded hover:bg-muted" aria-label="Cancel placement" data-testid="button-cancel-armed"><X className="h-3.5 w-3.5" /></button>
              </div>
            )}
            {excluded.length > 0 && !legacyDismissed && (
              <div className="absolute top-3 left-3 z-10 w-[min(340px,calc(100%-24px))] max-h-[50%] overflow-y-auto overscroll-contain rounded-md border border-[hsl(var(--warn)/.55)] bg-card/95 backdrop-blur px-3 py-2.5 text-[11.5px] leading-snug shadow-md" role="status" data-testid="banner-legacy">
                <div className="flex items-center gap-1.5 font-semibold text-[12px]"><Archive className="h-3.5 w-3.5 text-[hsl(var(--warn))]" /> {excluded.length} item{excluded.length === 1 ? '' : 's'} not in the ProTech library</div>
                <p className="mt-1 text-muted-foreground">
                  {doc.isSample ? 'This is the older sample rack. ' : ''}These placements use {excluded.some((x) => x.source === 'sample') ? 'legacy generic sample IDs' : 'library records that are archived or removed'}.
                  They are kept exactly as they were, marked on the rack, and skipped by the server check. They were not matched or renamed to library devices.
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <button onClick={() => setNewOpen(true)} className="h-7 px-2 rounded-[8px] btn-primary font-medium" data-testid="button-legacy-fresh">Start a fresh rack</button>
                  <button onClick={() => { run(removeDevices(doc, excluded.map((x) => x.id))); toast({ title: 'Unmatched items removed', description: 'Ctrl+Z restores them' }); }} className="h-7 px-2 rounded-md border hover:bg-muted" data-testid="button-legacy-remove">Remove unmatched</button>
                  <button onClick={() => setLegacyDismissed(true)} className="h-7 px-2 rounded-md hover:bg-muted text-muted-foreground" data-testid="button-legacy-keep">Keep them</button>
                </div>
              </div>
            )}
            <ValidationDock key={phone ? 'p' : 'd'} defaultOpen={!phone} className={phone ? 'bottom-[calc(72px+env(safe-area-inset-bottom))] left-2 right-2' : undefined} state={vstate} excluded={excluded} onRetry={() => setVNonce((n) => n + 1)} onSelect={(ids) => { setArmedId(null); setSelection(ids.filter((id) => doc.devices.some((d) => d.id === id))); }} />
            <RackCanvas
              doc={doc}
              uPx={uPx}
              mountW={mountW}
              selection={selection}
              armed={armed}
              preview={preview}
              hoverU={hoverU}
              draggingDeviceId={drag?.kind === 'device' ? drag.deviceId : null}
              mountRef={mountRef}
              onSelect={onSelect}
              onClearSelection={() => setSelection([])}
              onSlotClick={onSlotClick}
              onSlotHover={setHoverU}
              onZoomWheel={(dz) => setZoomRaw((z) => Math.min(1.8, Math.max(0.6, Math.round((z + dz) * 10) / 10)))}
              compact={phone}
            />
            {phone && (
              <div className="absolute left-0 right-0 bottom-0 z-30 px-2 pt-2 pb-[calc(8px+env(safe-area-inset-bottom))] flex gap-2 surface-glass border-t border-[var(--hairline)]" data-testid="bar-mobile-editor">
                <button type="button" onClick={() => { setLeftOpen(true); setRightOpen(false); }} className="flex-1 h-12 rounded-[10px] btn-primary inline-flex items-center justify-center gap-2 text-[14px] font-medium" data-testid="button-mobile-library">
                  <Library className="h-4 w-4" /> {armed ? 'Change item' : 'Add equipment'}
                </button>
                <button type="button" onClick={() => { setRightOpen(true); setLeftOpen(false); }} className="flex-1 h-12 rounded-[10px] btn-plain inline-flex items-center justify-center gap-2 text-[14px] font-medium" data-testid="button-mobile-details">
                  <SlidersHorizontal className="h-4 w-4" /> {selection.length ? `Details (${selection.length})` : 'Rack details'}
                </button>
              </div>
            )}
          </div>
          <div className={!rightOpen ? 'hidden' : phone ? 'mobile-sheet mobile-sheet-right' : 'contents'}>
          {phone && <SheetHead title="Details" onClose={() => setRightOpen(false)} testId="details" />}
          {(rightOpen || phone) && (
            <DetailsPanel
              doc={doc}
              selection={selection}
              onSelect={onSelect}
              onRename={(id, name) => run(renameDevice(doc, id, name), { title: 'Cannot rename' })}
              onRenameRack={(name) => run(renameRack(doc, name), { title: 'Cannot rename' })}
              onMove={(id, u) => run(moveDevice(doc, id, u), { title: 'Cannot move' })}
              onDelete={deleteSelected}
              onDuplicate={duplicateSelected}
            />
          )}
          </div>
        </div>
      </div>
      <DragOverlay dropAnimation={null}>
        {drag && (
          <div style={{ width: mountW, height: drag.model.ru * uPx }} className="cursor-grabbing">
            <DeviceFace model={drag.model} name={drag.kind === 'device' ? drag.name : drag.model.name} heightPx={drag.model.ru * uPx} lifted />
          </div>
        )}
      </DragOverlay>
      {!serverMode && (
        <SaveToProjectDialog
          open={saveProjOpen}
          onOpenChange={setSaveProjOpen}
          doc={doc}
          errors={(vstate.status === 'done' ? vstate.result : vstate.status === 'idle' ? undefined : vstate.last)?.findings.filter((f) => f.severity === 'error').length ?? 0}
          excluded={excluded.length}
        />
      )}
      {isAdmin && <DeviceFormDialog open={deviceFormOpen} onOpenChange={setDeviceFormOpen} device={editingDevice} categories={Array.from(new Set((devices ?? []).map(d => d.category))).sort()} manufacturers={Array.from(new Set((devices ?? []).map(d => d.manufacturer))).sort()} />}
      <NewRackDialog open={newOpen} onOpenChange={setNewOpen} populatedCount={doc.devices.length} onCreate={createNew} />
    </DndContext>
  );
}

function SheetHead({ title, onClose, testId }: { title: string; onClose: () => void; testId: string }) {
  return (
    <div className="shrink-0 h-12 flex items-center justify-between pl-4 pr-1.5 border-b bg-sidebar">
      <span className="text-[15px] font-semibold tracking-tight">{title}</span>
      <button type="button" onClick={onClose} aria-label={`Close ${title.toLowerCase()}`} className="h-11 w-11 inline-flex items-center justify-center rounded-[9px] hover:bg-muted" data-testid={`button-close-${testId}`}><X className="h-5 w-5" /></button>
    </div>
  );
}
