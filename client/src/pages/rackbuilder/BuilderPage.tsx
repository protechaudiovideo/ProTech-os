// The one-screen rack builder (D-42, plan 5.10): left the short device list and "From this job" (Add all); centre the
// front elevation (tap a device then a U, or drag on desktop); right the totals and the three checks. Every change is
// saved to the server (no browser drafts); history is kept automatically. Lock for install, then Print.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, ArrowLeftRight, CheckCircle2, ChevronLeft, History, LayoutList, Lock, MoreHorizontal, Move, Plus, Printer, Search, Settings2,
  Sparkles, Star, Trash2, Undo2, Unlock, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { useToast } from '@/hooks/use-toast';
import { ApiError, get, post, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import {
  autoArrange, firstFree, isFiller, isFree, placeableRu, rackChecks, rackTotals, RACK_DEPTHS, RACK_SIZES,
  type DeviceSpec, type RackDoc, type Side,
} from '@shared/rackbuilder-rules';
import {
  API, categoryLabel, categoryTone, dateTime, deviceName, newId, rackSize, useRackAccess, type Device, type RackView, type VersionRow,
} from './api';
import { LockBadge } from './common';
import { DRAG_TYPE, Elevation, type DragPayload } from './Elevation';

type Armed = { kind: 'new'; deviceId: string } | { kind: 'move'; id: string } | null;
type SaveState = 'saved' | 'pending' | 'saving' | 'error';

export default function BuilderPage({ rackId }: { rackId: string }) {
  const { canEdit, canManage } = useRackAccess();
  const qc = useQueryClient();
  const { toast } = useToast();
  const key = ['rb-rack', rackId];
  const rackQ = useQuery<RackView>({ queryKey: key, queryFn: () => get<RackView>(`${API}/racks/${rackId}`), staleTime: Infinity, refetchOnWindowFocus: false });
  const devicesQ = useQuery<Device[]>({ queryKey: ['rb-devices'], queryFn: () => get<Device[]>(`${API}/devices`) });
  const server = rackQ.data;

  const [doc, setDoc] = useState<RackDoc | null>(null);
  const [undo, setUndo] = useState<RackDoc[]>([]);
  const [armed, setArmed] = useState<Armed>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [listOpen, setListOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [dialog, setDialog] = useState<null | 'history' | 'size' | 'arrange'>(null);
  const version = useRef(0);
  const loaded = useRef(false);
  const pending = useRef<RackDoc | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const adopt = useCallback((view: RackView) => {
    qc.setQueryData<RackView>(key, (old) => ({ ...view, equipment: view.equipment ?? old?.equipment }));
    version.current = view.version;
  }, [qc, rackId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (server && !loaded.current) { loaded.current = true; setDoc(server.doc); version.current = server.version; }
  }, [server]);

  const reload = useCallback(async () => {
    const fresh = await get<RackView>(`${API}/racks/${rackId}`);
    pending.current = null;
    adopt(fresh);
    setDoc(fresh.doc);
    setUndo([]);
    setSaveState('saved');
  }, [rackId, adopt]);

  const saveNow = useCallback(async () => {
    const d = pending.current;
    if (!d) return;
    pending.current = null;
    setSaveState('saving');
    try {
      adopt(await put<RackView>(`${API}/racks/${rackId}`, { expectedVersion: version.current, doc: d }));
      setSaveState(pending.current ? 'pending' : 'saved');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        toast({ title: 'Rack reloaded', description: e.message });
        await reload();
      } else {
        pending.current ??= d;
        setSaveState('error');
        toast({ title: 'Not saved yet', description: `${(e as Error).message}. Your change is kept; it will be saved with the next change or when you tap Save.`, variant: 'destructive' });
      }
    }
  }, [rackId, adopt, reload, toast]);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    chain.current = chain.current.then(saveNow);
    return chain.current;
  }, [saveNow]);
  useEffect(() => () => { if (pending.current) void flush(); }, [flush]);
  useEffect(() => {
    if (saveState === 'saved') return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [saveState]);

  const readOnly = !canEdit || !!server?.locked;
  const change = (next: RackDoc) => {
    if (!doc || readOnly) return;
    setUndo((u) => [...u.slice(-49), doc]);
    setDoc(next);
    pending.current = next;
    setSaveState('pending');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 500);
  };
  const doUndo = () => {
    const prev = undo[undo.length - 1];
    if (!prev || readOnly) return;
    setUndo((u) => u.slice(0, -1));
    setDoc(prev);
    pending.current = prev;
    setSaveState('pending');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 500);
  };

  const devices = devicesQ.data ?? [];
  const specs = useMemo(() => {
    const m = new Map<string, DeviceSpec & { artworkUrl?: string | null }>();
    for (const d of devices) m.set(d.id, d);
    // A locked rack keeps the facts it was locked with; devices no longer in the list come from the saved version.
    for (const s of server?.specs ?? []) if (!s.missing && (server?.locked || !m.has(s.id))) m.set(s.id, s);
    return m;
  }, [devices, server]);
  const settings = server?.settings ?? { ventGapU: 1, heavyThresholdLb: 30 };
  const totals = useMemo(() => (doc ? rackTotals(doc, specs) : null), [doc, specs]);
  const checks = useMemo(() => (doc ? rackChecks(doc, specs, settings) : []), [doc, specs, settings]);
  const problemIds = useMemo(() => new Set(checks.flatMap((c) => c.problems.flatMap((p) => p.placementIds))), [checks]);

  const lock = useMutation({
    mutationFn: async () => { await flush(); return post<RackView>(`${API}/racks/${rackId}/lock`, { expectedVersion: version.current }); },
    onSuccess: (v) => { adopt(v); setArmed(null); setSelected(null); toast({ title: 'Locked for install' }); },
    onError: (e: Error) => toast({ title: 'Could not lock', description: e.message, variant: 'destructive' }),
  });
  const unlock = useMutation({
    mutationFn: () => post<RackView>(`${API}/racks/${rackId}/unlock`, {}),
    onSuccess: (v) => { adopt(v); toast({ title: 'Unlocked. Changes start a new version.' }); },
    onError: (e: Error) => toast({ title: 'Could not unlock', description: e.message, variant: 'destructive' }),
  });
  const print = async (copy: 'technician' | 'office') => {
    // Open the window first (phones block pop-ups opened after a wait), then point it at the PDF once saved.
    const w = window.open('', '_blank');
    await flush();
    const url = `${API}/racks/${rackId}/print.pdf${copy === 'office' ? '?copy=office' : ''}`;
    if (w) w.location.href = url; else window.location.href = url;
  };

  if (rackQ.isLoading || !doc || !server || !totals) {
    return <p className="p-6 text-sm text-muted-foreground">{rackQ.error ? (rackQ.error as Error).message : 'Loading…'}</p>;
  }

  // ---------- placing ----------
  const nameOf = (d: DeviceSpec) => deviceName(d);
  const place = (deviceId: string, u: number, side?: Side) => {
    const d = specs.get(deviceId);
    const ru = d ? placeableRu(d) : null;
    if (!d || ru == null) { toast({ title: 'Set this device’s rack units first', description: 'Edit it under Devices.' }); return false; }
    const half = d.width === 'half';
    const s = half ? side ?? (isFree(doc, specs, u, ru, 'left') ? 'left' : 'right') : undefined;
    const at = isFree(doc, specs, u, ru, s) ? u : isFree(doc, specs, u - ru + 1, ru, s) ? u - ru + 1 : null;
    if (at == null) { toast({ title: `Doesn’t fit at U${u}`, description: `${nameOf(d)} needs ${ru}U${half ? ' (half width)' : ''} of free space.` }); return false; }
    const p = { id: newId(), modelId: d.id, name: nameOf(d), uBottom: at, ...(s ? { side: s } : {}) };
    change({ ...doc, devices: [...doc.devices, p] });
    setSelected(p.id);
    return true;
  };
  const move = (id: string, u: number, side?: Side) => {
    const p = doc.devices.find((x) => x.id === id);
    const d = p ? specs.get(p.modelId) : undefined;
    const ru = (d ? placeableRu(d) : null) ?? 1;
    if (!p) return false;
    const half = d?.width === 'half';
    const s = half ? side ?? p.side ?? 'left' : undefined;
    const at = isFree(doc, specs, u, ru, s, id) ? u : isFree(doc, specs, u - ru + 1, ru, s, id) ? u - ru + 1 : null;
    if (at == null) { toast({ title: `Doesn’t fit at U${u}` }); return false; }
    change({ ...doc, devices: doc.devices.map((x) => (x.id === id ? { ...x, uBottom: at, ...(s ? { side: s } : {}) } : x)) });
    return true;
  };
  const remove = (id: string) => { change({ ...doc, devices: doc.devices.filter((x) => x.id !== id) }); setSelected(null); setArmed(null); };
  const flip = (id: string) => change({ ...doc, devices: doc.devices.map((x) => (x.id === id ? { ...x, side: x.side === 'left' ? 'right' : 'left' } : x)) });

  const onSlot = (u: number, side?: Side) => {
    if (readOnly) return;
    if (armed?.kind === 'new') { if (place(armed.deviceId, u, side)) setArmed(null); }
    else if (armed?.kind === 'move') { if (move(armed.id, u, side)) setArmed(null); }
    else setSelected(null);
  };
  const onDrop = (u: number, payload: DragPayload, side?: Side) => {
    if (payload.kind === 'new') place(payload.deviceId, u, side);
    else move(payload.id, u, side);
    setArmed(null);
  };
  const arm = (deviceId: string) => {
    if (readOnly) return;
    setArmed({ kind: 'new', deviceId });
    setSelected(null);
    setListOpen(false);
  };

  const lines = server.equipment?.lines ?? [];
  const placedCount = (deviceId: string) => doc.devices.filter((p) => p.modelId === deviceId).length;
  const addAll = () => {
    let next: RackDoc = { ...doc, devices: [...doc.devices] };
    let added = 0;
    const missed: string[] = [];
    for (const l of lines) {
      const d = l.device ? specs.get(l.device.id) : undefined;
      for (let i = l.device ? next.devices.filter((p) => p.modelId === l.device!.id).length : 0; i < l.qty; i++) {
        const spot = d ? firstFree(next, specs, d) : null;
        if (!d || !spot) { missed.push(l.name); continue; }
        next = { ...next, devices: [...next.devices, { id: newId(), modelId: d.id, name: nameOf(d), uBottom: spot.uBottom, ...(spot.side ? { side: spot.side } : {}) }] };
        added++;
      }
    }
    if (added) change(next);
    setListOpen(false);
    toast({
      title: added ? `Added ${added} ${added === 1 ? 'device' : 'devices'} from the job` : 'Nothing new to add',
      description: missed.length ? `${missed.length} did not fit: ${[...new Set(missed)].join(', ')}. Try a taller rack.` : added ? 'Tap Auto-arrange to put them in order.' : undefined,
    });
  };
  const blankPanel = devices.find((d) => isFiller(d) && placeableRu(d) === 1);
  const arrange = (fill: boolean) => {
    const res = autoArrange(doc, specs, settings, { blank: fill ? blankPanel : undefined, newId: () => newId() });
    change({ ...doc, devices: res.devices });
    setSelected(null);
    setArmed(null);
    setDialog(null);
    toast({
      title: 'Arranged',
      description: res.unplaced.length ? `Left out (did not fit): ${res.unplaced.map((u) => `${u.placement.name} (${u.reason.toLowerCase()})`).join(', ')}. Tap Undo to go back.` : 'Power at the bottom, amps with a vent above, network at the top.',
    });
  };

  const selectedPlacement = doc.devices.find((p) => p.id === selected) ?? null;
  const selectedSpec = selectedPlacement ? specs.get(selectedPlacement.modelId) : undefined;
  const armedDevice = armed?.kind === 'new' ? specs.get(armed.deviceId) : armed?.kind === 'move' ? specs.get(doc.devices.find((p) => p.id === armed.id)?.modelId ?? '') : undefined;
  const failed = checks.filter((c) => !c.ok).length;
  const back = server.job ? `/jobs/${server.job.id}` : '/';

  const devicePanel = (
    <DevicePanel devices={devices} lines={lines} unmatched={server.equipment?.unmatched ?? 0} placedCount={placedCount} readOnly={readOnly}
      armedId={armed?.kind === 'new' ? armed.deviceId : null} onArm={arm} onAddAll={addAll} />
  );
  const summary = (
    <div className="space-y-4">
      <TotalsGrid totals={totals} />
      <ChecksList checks={checks} onPick={(id) => { setSelected(id); setSummaryOpen(false); }} />
    </div>
  );

  return (
    <div className="mx-auto max-w-[1400px] pb-28 lg:pb-6">
      {/* Header */}
      <div className="mb-3 flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-0 flex-1">
          <Link href={back} className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground" data-testid="link-back">
            <ChevronLeft className="size-4" /> {server.job ? server.job.name : 'All racks'}
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="truncate text-xl font-semibold tracking-tight sm:text-2xl" data-testid="text-rack-name">{doc.rack.name}</h1>
            <LockBadge locked={server.locked} />
          </div>
          <p className="text-sm text-muted-foreground">
            {rackSize(doc.rack)}{server.job?.customerName ? ` · ${server.job.customerName}` : ''} · <SaveStatus state={saveState} readOnly={readOnly} locked={!!server.locked} onRetry={() => void flush()} />
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!readOnly && (
            <>
              <Button variant="outline" size="icon" onClick={doUndo} disabled={!undo.length} aria-label="Undo" data-testid="button-undo"><Undo2 /></Button>
              <Button variant="outline" onClick={() => setDialog('arrange')} className="hidden lg:inline-flex" data-testid="button-auto-arrange-desktop"><Sparkles /> Auto-arrange</Button>
            </>
          )}
          {canEdit && !server.locked && (
            <Button variant="outline" onClick={() => lock.mutate()} disabled={lock.isPending || !checks[0]!.ok} title={!checks[0]!.ok ? 'Fix what does not fit first' : undefined} data-testid="button-lock">
              <Lock /> <span className="hidden sm:inline">Lock for install</span><span className="sm:hidden">Lock</span>
            </Button>
          )}
          {server.locked && canManage && (
            <Button variant="outline" onClick={() => unlock.mutate()} disabled={unlock.isPending} data-testid="button-unlock"><Unlock /> Unlock</Button>
          )}
          <Button onClick={() => void print('technician')} className="hidden lg:inline-flex" data-testid="button-print-desktop"><Printer /> Print</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" aria-label="More" data-testid="button-more"><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuItem onClick={() => setDialog('history')} data-testid="menu-history"><History /> Version history</DropdownMenuItem>
              {!readOnly && <DropdownMenuItem onClick={() => setDialog('size')} data-testid="menu-rack-size"><Settings2 /> Rack name, size and depth</DropdownMenuItem>}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={() => void print('technician')}><Printer /> Print (technician copy)</DropdownMenuItem>
              {canManage && <DropdownMenuItem onClick={() => void print('office')} data-testid="menu-print-office"><Printer /> Print office copy (with prices)</DropdownMenuItem>}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      {armed && armedDevice && (
        <div className="sticky top-0 z-20 mb-3 flex items-center gap-2 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-sm" data-testid="banner-armed" role="status">
          <span className="min-w-0 flex-1">{armed.kind === 'new' ? 'Tap a U to place ' : 'Tap a U to move '}<b>{nameOf(armedDevice)}</b>{armedDevice.width === 'half' ? ' (left or right half)' : ''}</span>
          <Button size="sm" variant="ghost" onClick={() => setArmed(null)} aria-label="Cancel"><X /> Cancel</Button>
        </div>
      )}

      {/* Phone/tablet: totals and checks in one tap-to-open strip. */}
      <Card className="mb-3 lg:hidden">
        <button type="button" className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm" onClick={() => setSummaryOpen((o) => !o)} data-testid="button-summary" aria-expanded={summaryOpen}>
          <span className="min-w-0 flex-1 truncate">
            <b>{totals.ruUsed}U</b> of {totals.heightU}U used · {totals.watts.toLocaleString()} W · {totals.btu.toLocaleString()} BTU/h
          </span>
          {failed ? <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400"><AlertTriangle className="size-4" /> {failed}</span>
            : <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="size-4" /> OK</span>}
        </button>
        {summaryOpen && <div className="border-t p-3">{summary}</div>}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[300px_minmax(0,1fr)_300px]">
        <aside className="hidden lg:block"><Card className="sticky top-2 max-h-[calc(100dvh-8rem)] overflow-y-auto p-3">{devicePanel}</Card></aside>
        <main className="min-w-0">
          <Elevation doc={doc} specs={specs} selectedId={selected} problemIds={problemIds} armed={!!armed} halfArmed={armedDevice?.width === 'half'}
            readOnly={readOnly} onSlot={onSlot} onDrop={onDrop}
            onDevice={(id) => { if (armed?.kind === 'move' && armed.id === id) setArmed(null); else if (!armed) setSelected(selected === id ? null : id); }} />
          {selectedPlacement && (
            <Card className="mx-auto mt-3 hidden max-w-[460px] p-3 lg:block" data-testid="panel-selected">
              <SelectedActions name={selectedSpec ? nameOf(selectedSpec) : selectedPlacement.name} spec={selectedSpec} uBottom={selectedPlacement.uBottom}
                half={selectedSpec?.width === 'half'} readOnly={readOnly} onMove={() => setArmed({ kind: 'move', id: selectedPlacement.id })}
                onFlip={() => flip(selectedPlacement.id)} onRemove={() => remove(selectedPlacement.id)} onClose={() => setSelected(null)} />
            </Card>
          )}
        </main>
        <aside className="hidden lg:block"><Card className="sticky top-2 p-3">{summary}</Card></aside>
      </div>

      {/* Phone/tablet bottom bar */}
      <div className="fixed inset-x-0 bottom-[var(--shell-bottom-bar)] z-30 border-t bg-background/95 px-3 pb-[calc(0.5rem+var(--shell-bottom-safe))] pt-2 backdrop-blur lg:hidden">
        {selectedPlacement ? (
          <SelectedActions name={selectedSpec ? nameOf(selectedSpec) : selectedPlacement.name} spec={selectedSpec} uBottom={selectedPlacement.uBottom}
            half={selectedSpec?.width === 'half'} readOnly={readOnly} onMove={() => setArmed({ kind: 'move', id: selectedPlacement.id })}
            onFlip={() => flip(selectedPlacement.id)} onRemove={() => remove(selectedPlacement.id)} onClose={() => setSelected(null)} />
        ) : (
          <div className="flex gap-2">
            {!readOnly && <Button className="flex-1" onClick={() => setListOpen(true)} data-testid="button-add-device"><Plus /> Add device</Button>}
            {!readOnly && <Button variant="outline" className="flex-1" onClick={() => setDialog('arrange')} data-testid="button-auto-arrange"><Sparkles /> Arrange</Button>}
            <Button variant={readOnly ? 'default' : 'outline'} className="flex-1" onClick={() => void print('technician')} data-testid="button-print"><Printer /> Print</Button>
          </div>
        )}
      </div>

      <Sheet open={listOpen} onOpenChange={setListOpen}>
        <SheetContent side="bottom" className="max-h-[85dvh] overflow-y-auto rounded-t-xl p-4">
          <SheetHeader className="mb-2 text-left">
            <SheetTitle>Add a device</SheetTitle>
            <SheetDescription>Tap one, then tap a U in the rack.</SheetDescription>
          </SheetHeader>
          {devicePanel}
        </SheetContent>
      </Sheet>

      <ArrangeDialog open={dialog === 'arrange'} onOpenChange={(o) => setDialog(o ? 'arrange' : null)} blank={blankPanel} onArrange={arrange} ventGapU={settings.ventGapU} />
      <SizeDialog open={dialog === 'size'} onOpenChange={(o) => setDialog(o ? 'size' : null)} doc={doc} onSave={(rack) => { change({ ...doc, rack }); setDialog(null); }} />
      <HistoryDialog open={dialog === 'history'} onOpenChange={(o) => setDialog(o ? 'history' : null)} rackId={rackId} canRestore={!readOnly}
        onRestore={async (v) => {
          await flush();
          try {
            const view = await post<RackView>(`${API}/racks/${rackId}/restore`, { version: v, expectedVersion: version.current });
            adopt(view); setDoc(view.doc); setUndo([]); setDialog(null);
            toast({ title: `Version ${v} restored`, description: `It is now version ${view.version}.` });
          } catch (e) { toast({ title: 'Could not restore', description: (e as Error).message, variant: 'destructive' }); }
        }} />
    </div>
  );
}

function SaveStatus({ state, readOnly, locked, onRetry }: { state: SaveState; readOnly: boolean; locked: boolean; onRetry: () => void }) {
  if (locked) return <span>Locked: changes need a manager to unlock</span>;
  if (readOnly) return <span>View only</span>;
  if (state === 'error') return <button type="button" className="font-medium text-destructive underline" onClick={onRetry} data-testid="text-save-state">Not saved, tap to retry</button>;
  return <span data-testid="text-save-state" data-state={state}>{state === 'saved' ? 'Saved' : 'Saving…'}</span>;
}

function SelectedActions({ name, spec, uBottom, half, readOnly, onMove, onFlip, onRemove, onClose }: {
  name: string; spec?: DeviceSpec; uBottom: number; half: boolean; readOnly: boolean;
  onMove: () => void; onFlip: () => void; onRemove: () => void; onClose: () => void;
}) {
  const ru = spec ? placeableRu(spec) ?? 1 : 1;
  return (
    <div>
      <div className="mb-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" data-testid="text-selected-name">{name}</p>
          <p className="text-xs text-muted-foreground">
            {ru > 1 ? `U${uBottom}–${uBottom + ru - 1}` : `U${uBottom}`} · {spec ? `${categoryLabel(spec.category)}${spec.watts != null ? ` · ${spec.watts} W` : ''}${spec.weightLb != null ? ` · ${spec.weightLb} lb` : ''}` : 'Not in the device list'}
          </p>
        </div>
        <Button size="icon" variant="ghost" onClick={onClose} aria-label="Close"><X /></Button>
      </div>
      {!readOnly && (
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onMove} data-testid="button-move"><Move /> Move</Button>
          {half && <Button variant="outline" className="flex-1" onClick={onFlip} data-testid="button-flip"><ArrowLeftRight /> Other side</Button>}
          <Button variant="outline" className="flex-1 text-destructive" onClick={onRemove} data-testid="button-remove"><Trash2 /> Remove</Button>
        </div>
      )}
    </div>
  );
}

function DevicePanel({ devices, lines, unmatched, placedCount, readOnly, armedId, onArm, onAddAll }: {
  devices: Device[]; lines: NonNullable<RackView['equipment']>['lines']; unmatched: number; placedCount: (id: string) => number; readOnly: boolean;
  armedId: string | null; onArm: (id: string) => void; onAddAll: () => void;
}) {
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const shown = devices.filter((d) => !term || `${d.manufacturer} ${d.model} ${d.category} ${d.aliases.join(' ')}`.toLowerCase().includes(term));
  const remaining = lines.reduce((n, l) => n + Math.max(0, l.qty - (l.device ? placedCount(l.device.id) : 0)), 0);
  return (
    <div className="space-y-4">
      {lines.length > 0 && (
        <section>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">From this job</h2>
            {!readOnly && <Button size="sm" onClick={onAddAll} disabled={!remaining} data-testid="button-add-all"><LayoutList /> Add all{remaining ? ` (${remaining})` : ''}</Button>}
          </div>
          <ul className="space-y-1" data-testid="list-from-job">
            {lines.map((l) => {
              const placed = l.device ? placedCount(l.device.id) : 0;
              return (
                <li key={l.itemId}>
                  <DeviceButton label={`${l.device!.manufacturer} ${l.device!.model}`} sub={`${placed} of ${l.qty} placed`} category={l.device!.category}
                    done={placed >= l.qty} disabled={readOnly || !l.device!.ru} armed={armedId === l.device!.id} deviceId={l.device!.id}
                    onClick={() => onArm(l.device!.id)} testId={`job-line-${l.itemId}`} />
                </li>
              );
            })}
          </ul>
          {unmatched > 0 && <p className="mt-1.5 text-xs text-muted-foreground">{unmatched} other job {unmatched === 1 ? 'line is' : 'lines are'} not in the device list.</p>}
        </section>
      )}
      <section>
        <h2 className="mb-1.5 text-sm font-semibold">Devices</h2>
        <div className="relative mb-2">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search devices" className="pl-8" aria-label="Search devices" data-testid="input-device-search" />
        </div>
        <ul className="space-y-1">
          {shown.map((d) => (
            <li key={d.id}>
              <DeviceButton label={deviceName(d)} sub={`${d.ru ? `${d.ru}U${d.width === 'half' ? ' half' : ''}` : 'Rack units not set'} · ${categoryLabel(d.category)}`}
                category={d.category} favorite={d.favorite} disabled={readOnly || !d.ru} armed={armedId === d.id} deviceId={d.id}
                onClick={() => onArm(d.id)} testId={`library-item-${d.id}`} />
            </li>
          ))}
          {!shown.length && <li className="py-3 text-center text-sm text-muted-foreground">No devices match. <Link href="/devices" className="underline">Add one</Link></li>}
        </ul>
      </section>
    </div>
  );
}

function DeviceButton({ label, sub, category, favorite, done, disabled, armed, deviceId, onClick, testId }: {
  label: string; sub: string; category: string | null; favorite?: boolean; done?: boolean; disabled: boolean; armed: boolean;
  deviceId: string; onClick: () => void; testId: string;
}) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} data-testid={testId} draggable={!disabled}
      onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: 'new', deviceId } satisfies DragPayload)); e.dataTransfer.effectAllowed = 'copy'; }}
      className={cn('flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left text-sm hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-60',
        armed && 'border-primary bg-primary/10', done && 'opacity-70')}>
      <span className={cn('h-7 w-1.5 shrink-0 rounded-full border', categoryTone(category))} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{label}</span>
        <span className="block truncate text-xs text-muted-foreground">{sub}</span>
      </span>
      {favorite && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-400" aria-label="Favorite" />}
      {done && <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-label="All placed" />}
    </button>
  );
}

function TotalsGrid({ totals }: { totals: NonNullable<ReturnType<typeof rackTotals>> }) {
  const cell = (label: string, value: ReactNode, testId: string) => (
    <div className="rounded-md border px-2.5 py-2"><p className="text-xs text-muted-foreground">{label}</p><p className="font-semibold tabular-nums" data-testid={testId}>{value}</p></div>
  );
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">Totals</h2>
      <div className="grid grid-cols-2 gap-2">
        {cell('Space used', `${totals.ruUsed}U of ${totals.heightU}U`, 'total-ru')}
        {cell('Free', `${totals.ruFree}U`, 'total-free')}
        {cell('Power', `${totals.watts.toLocaleString()} W`, 'total-watts')}
        {cell('Heat', `${totals.btu.toLocaleString()} BTU/h`, 'total-btu')}
        {cell('Weight', `${totals.weightLb.toLocaleString()} lb`, 'total-weight')}
        {cell('PoE', `${totals.poeUsedW} / ${totals.poeBudgetW} W`, 'total-poe')}
        {cell('Outlets', totals.outlets, 'total-outlets')}
        {cell('Devices', totals.deviceCount, 'total-devices')}
      </div>
      {(totals.unknown.watts > 0 || totals.unknown.weight > 0) && (
        <p className="mt-2 text-xs text-muted-foreground">Not counted: power for {totals.unknown.watts} and weight for {totals.unknown.weight} {totals.unknown.weight === 1 ? 'device' : 'devices'} (not set in the device list).</p>
      )}
    </section>
  );
}

function ChecksList({ checks, onPick }: { checks: ReturnType<typeof rackChecks>; onPick: (placementId: string) => void }) {
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">Checks</h2>
      <ul className="space-y-2" data-testid="list-checks">
        {checks.map((c) => (
          <li key={c.key} data-testid={`check-${c.key}`} data-ok={c.ok}>
            <div className="flex items-center gap-2 text-sm">
              {c.ok ? <CheckCircle2 className="size-4 text-emerald-600" /> : <AlertTriangle className="size-4 text-amber-600" />}
              <span className="font-medium">{c.label}</span>
            </div>
            {c.problems.map((p, i) => (
              <button key={i} type="button" onClick={() => p.placementIds[0] && onPick(p.placementIds[0])} className="ml-6 block text-left text-xs text-amber-800 underline-offset-2 hover:underline dark:text-amber-300">
                {p.message}
              </button>
            ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ArrangeDialog({ open, onOpenChange, blank, onArrange, ventGapU }: {
  open: boolean; onOpenChange: (o: boolean) => void; blank?: Device; onArrange: (fill: boolean) => void; ventGapU: number;
}) {
  const [fill, setFill] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Auto-arrange</DialogTitle>
          <DialogDescription>
            Power at the bottom, then heavy gear and amps (each with {ventGapU}U open above for air), then sources and control, with network and patch at the top. You can nudge anything afterwards, or Undo.
          </DialogDescription>
        </DialogHeader>
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={fill} disabled={!blank} onCheckedChange={(v) => setFill(v === true)} data-testid="checkbox-fill-blanks" />
          <span>Fill empty spaces with blank panels{blank ? ` (${deviceName(blank)})` : ''}
            {!blank && <span className="block text-xs text-muted-foreground">Add a 1U blank or vent panel to the device list to use this.</span>}</span>
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => onArrange(fill)} data-testid="button-arrange-confirm"><Sparkles /> Arrange</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SizeDialog({ open, onOpenChange, doc, onSave }: { open: boolean; onOpenChange: (o: boolean) => void; doc: RackDoc; onSave: (rack: RackDoc['rack']) => void }) {
  const [rack, setRack] = useState(doc.rack);
  useEffect(() => { if (open) setRack(doc.rack); }, [open, doc.rack]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Rack name, size and depth</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div>
            <Label htmlFor="rb-rename" className="mb-2 block">Name</Label>
            <Input id="rb-rename" value={rack.name} maxLength={200} onChange={(e) => setRack({ ...rack, name: e.target.value })} data-testid="input-rename" />
          </div>
          <div>
            <Label className="mb-2 block">Size</Label>
            <div className="flex flex-wrap gap-2">
              {RACK_SIZES.map((s) => (
                <button key={s.key} type="button" onClick={() => setRack({ ...rack, heightU: s.heightU, type: s.type })}
                  className={cn('min-h-10 rounded-full border px-4 text-sm font-medium', rack.heightU === s.heightU && rack.type === s.type ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}>{s.label}</button>
              ))}
            </div>
            <div className="mt-2 flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Custom:</span>
              <Input type="number" inputMode="numeric" min={1} max={60} value={rack.heightU} className="w-20" aria-label="Rack units"
                onChange={(e) => setRack({ ...rack, heightU: Math.max(1, Math.min(60, Math.round(Number(e.target.value) || 1))) })} />
              <span>U</span>
              <select className="h-9 rounded-md border bg-background px-2" value={rack.type} aria-label="Rack type" onChange={(e) => setRack({ ...rack, type: e.target.value as RackDoc['rack']['type'] })}>
                <option value="wall">Wall</option><option value="swing">Swing-out</option><option value="floor">Floor</option>
              </select>
            </div>
          </div>
          <div>
            <Label className="mb-2 block">Depth (inches)</Label>
            <div className="flex flex-wrap gap-1.5">
              {RACK_DEPTHS.map((d) => (
                <button key={d} type="button" onClick={() => setRack({ ...rack, depthIn: d })}
                  className={cn('min-h-9 min-w-11 rounded-md border px-2 text-sm', rack.depthIn === d ? 'border-primary bg-primary/10 font-semibold' : 'text-muted-foreground hover:bg-muted')}>{d}"</button>
              ))}
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => rack.name.trim() && onSave({ ...rack, name: rack.name.trim() })} disabled={!rack.name.trim()} data-testid="button-size-save">Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function HistoryDialog({ open, onOpenChange, rackId, canRestore, onRestore }: {
  open: boolean; onOpenChange: (o: boolean) => void; rackId: string; canRestore: boolean; onRestore: (version: number) => void;
}) {
  const { data = [], isLoading } = useQuery<VersionRow[]>({ queryKey: ['rb-versions', rackId, open], queryFn: () => get<VersionRow[]>(`${API}/racks/${rackId}/versions`), enabled: open });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Version history</DialogTitle>
          <DialogDescription>Kept automatically. Restoring copies an older version back as the newest one.</DialogDescription>
        </DialogHeader>
        <ul className="max-h-[60dvh] divide-y overflow-y-auto rounded-md border" data-testid="list-versions">
          {isLoading && <li className="p-3 text-sm text-muted-foreground">Loading…</li>}
          {data.map((v) => (
            <li key={v.version} className="flex items-start gap-3 px-3 py-2.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="font-medium">Version {v.version}{v.current ? ' (current)' : ''}</p>
                <p className="text-xs text-muted-foreground">{dateTime(v.savedAt)} · {v.savedBy}{v.byBot ? ' (bot)' : ''} · {v.deviceCount} devices</p>
                {v.lockedForInstall && <p className="mt-0.5 text-xs text-emerald-700 dark:text-emerald-400"><Lock className="mr-1 inline size-3" />Locked for install{v.lockedForInstall.byName ? ` by ${v.lockedForInstall.byName}` : ''} · {dateTime(v.lockedForInstall.at)}</p>}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button asChild size="sm" variant="ghost"><a href={`${API}/racks/${rackId}/print.pdf?version=${v.version}`} target="_blank" rel="noreferrer">Print</a></Button>
                {canRestore && !v.current && <Button size="sm" variant="outline" onClick={() => onRestore(v.version)} data-testid={`button-restore-${v.version}`}>Restore</Button>}
              </div>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
