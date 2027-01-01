import { peerRow } from '@/components/ui/peer-row';
import { LayoutRow } from '@/components/ui/layout-stack';
import { SearchField } from '@/components/ui/search-field';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Segmented } from '@/components/ds/segmented';
import { PageHeader } from '@/components/page-chrome';
import { NetworkPlanner } from '@/components/network/NetworkPlanner';
// The one-screen rack builder (D-42, plan 5.10): left the project and catalog tabs; centre the
// front elevation (tap a device then a U, or drag on desktop); right the totals and the three checks. Every change is
// saved to the server (no browser drafts); history is kept automatically. Lock for install, then Print.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Cable, Tags, AlertTriangle, ArrowLeftRight, CheckCircle2, History, LayoutList, Lock, MoreHorizontal, Move, Plus, Printer, Settings2,
  Sparkles, Star, Trash2, Undo2, Unlock, X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { sonosAmpMountCapacity } from '@shared/rack-placement';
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
  autoArrange, BUILTIN_ACCESSORIES, expansionIssue, isFiller, isHalf, placeGroup, placeableRu, rackChecks, rackTotals, recommendRackSize,
  type DeviceSpec, type RackDoc, type Side,
} from '@shared/rackbuilder-rules';
import {
  API, categoryLabel, categoryTone, dateTime, deviceName, powerLabel, newId, rackSize, useRackAccess, type Device, type RackView, type VersionRow,
} from './api';
import { DeviceHeightDialog, type HeightDevice, LockBadge, RackNav, RackSizeFields } from './common';
import { RulesDialog } from './DevicesPage';
import { Wiring } from './Wiring';
import { canAddDisplay } from '@shared/rack-placement';
import { reconcileInventory } from '@shared/rack-inventory';
import type { WiringLabelEdit, WiringSwap } from '@shared/rack-wiring';
import { DRAG_TYPE, Elevation, type DragPayload } from './Elevation';

type Armed = { kind: 'new'; deviceId: string; sourceKey?: string } | { kind: 'move'; id: string } | null;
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
  const [face, setFace] = useState<'front' | 'rear'>('front');
  const [labels, setLabels] = useState(false);
  const [printLabels,setPrintLabels] = useState(false);
  const [wiringEntry] = useState(()=>new URLSearchParams(window.location.search).get('wiring'));
  const startView = wiringEntry==='list' || wiringEntry==='diagram' ? wiringEntry : undefined;
  const [wiringId, setWiringId] = useState<string | null>(startView || wiringEntry==='1' ? '' : null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [dialog, setDialog] = useState<null | 'history' | 'size' | 'arrange' | 'print'>(null);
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
    for (const d of [...devices, ...BUILTIN_ACCESSORIES]) m.set(d.id, d);
    for (const l of server?.equipment?.lines ?? []) if (l.product) m.set(l.product.id, l.product);
    // A locked rack keeps the facts it was locked with; devices no longer in the list come from the saved version.
    for (const s of server?.specs ?? []) if (!s.missing && (server?.locked || !m.has(s.id))) m.set(s.id, s);
    return m;
  }, [devices, server]);
  const settings = server?.settings ?? { ventGapU: 1, heavyThresholdLb: 30 };
  const totals = useMemo(() => (doc ? rackTotals(doc, specs, server?.wiring, settings) : null), [doc, specs, server?.wiring, settings]);
  const checks = useMemo(() => (doc ? rackChecks(doc, specs, settings) : []), [doc, specs, settings]);
  const problemIds = useMemo(() => new Set(checks.flatMap((c) => c.problems.flatMap((p) => p.placementIds))), [checks]);

  const updateWiring = useMutation({
    mutationFn: async (edit: { networkEdit: import('@shared/network-ports').NetworkEdit } | { swap: WiringSwap } | { labelEdit: WiringLabelEdit } | { signalEdit: import('@shared/signal-types').SignalChange } | { pathEdit: import('@shared/wiring-paths').WiringPathEdit }) => {
      await flush();
      if (pending.current) throw new Error('Save the rack before changing connections.');
      return put<RackView>(API + '/racks/' + rackId, { expectedVersion: version.current, doc, ...edit, expectedWiringRevision:server?.wiringRevision });
    },
    onSuccess: adopt,
    onError: async (e: Error) => {
      if (e instanceof ApiError && e.status === 409) await reload();
    },
  });
  const lock = useMutation({
    mutationFn: async () => { await flush(); if (pending.current) throw new Error('Save the rack before locking.'); return post<RackView>(`${API}/racks/${rackId}/lock`, { expectedVersion: version.current }); },
    onSuccess: (v) => { adopt(v); setArmed(null); setSelected(null); toast({ title: 'Locked for install' }); },
    onError: (e: Error) => toast({ title: 'Could not lock', description: e.message, variant: 'destructive' }),
  });
  const unlock = useMutation({
    mutationFn: () => post<RackView>(`${API}/racks/${rackId}/unlock`, {}),
    onSuccess: (v) => { adopt(v); toast({ title: 'Unlocked. Changes start a new version.' }); },
    onError: (e: Error) => toast({ title: 'Could not unlock', description: e.message, variant: 'destructive' }),
  });
  const print = async (copy: 'technician' | 'office' | 'illustrated') => {
    // Open the window first (phones block pop-ups opened after a wait), then point it at the PDF once saved.
    const w = window.open('', '_blank');
    await flush();
    const params = new URLSearchParams();
    if (copy !== 'technician') params.set('copy',copy);
    if (printLabels) params.set('labels','1');
    const url = `${API}/racks/${rackId}/print.pdf${params.size ? '?'+params : ''}`;
    if (w) w.location.href = url; else window.location.href = url;
  };

  const choosePrint = () => { setPrintLabels(false); setDialog('print'); };

  if (rackQ.isLoading || !doc || !server || !totals) {
    return <p className="p-6 text-sm text-muted-foreground">{rackQ.error ? (rackQ.error as Error).message : 'Loading…'}</p>;
  }

  // ---------- placing ----------
  const nameOf = (d: DeviceSpec) => deviceName(d);
  const place = (deviceId: string, u: number, side?: Side) => {
    const d = specs.get(deviceId);
    const ru = d ? placeableRu(d) : null;
    if (!d || ru == null) { toast({ title: 'Set this device’s rack units first', description: 'Edit it under Devices.' }); return false; }
    const sourceKey = armed?.kind === 'new' ? armed.sourceKey : undefined;
    const p = { id: newId(), modelId: d.id, name: nameOf(d).slice(0, 200), sourceKey, uBottom: u, side };
    const next = placeGroup(doc, specs, p, settings) ?? placeGroup(doc, specs, { ...p, uBottom: u - ru + 1 }, settings);
    if (!next) { toast({ title: 'No room here', description: nameOf(d) + ' needs space for the device and its mounting hardware.' }); return false; }
    change({ ...doc, devices: next });
    setFace(next.find(it => it.id === p.id)?.face ?? 'front');
    setSelected(p.id);
    return true;
  };
  const move = (id: string, u: number, side?: Side) => {
    const p = doc.devices.find(x => x.id === id);
    if (!p) return false;
    const next = placeGroup(doc, specs, { ...p, uBottom: u, side: side ?? p.side }, settings);
    if (!next) { toast({ title: 'The assembly does not fit at U' + u }); return false; }
    change({ ...doc, devices: next });
    return true;
  };
  const remove = (id: string) => {
    const target = doc.devices.find(p => p.id === id);
    if (!target) return;
    const shared = target.shelfId && doc.devices.some(p => p.shelfId === target.shelfId && p.id !== id);
    const remaining = doc.devices.filter(p => {
      if (p.id === id) return false;
      if (shared || !target.groupId || p.groupId !== target.groupId) return true;
      return p.id === target.shelfId && !p.id.startsWith('accessory-');
    });
    change({ ...doc, devices: remaining });
    setSelected(null); setArmed(null);
  };
  const flip = (id: string) => {
    const target = doc.devices.find(p => p.id === id);
    if (!target) return;
    const next = doc.devices.map(p => {
      if (p.id !== id && !(p.side && p.uBottom === target.uBottom && p.face === target.face)) return p;
      return { ...p, side: (p.side === 'left' ? 'right' : 'left') as Side };
    });
    const affected = new Set(next.filter((p, i) => p !== doc.devices[i]).map(p => p.id));
    const swapped = { ...doc, devices: next };
    if (rackChecks(swapped, specs, settings)[0].problems.some(issue => issue.placementIds.some(key => affected.has(key)))) {
      toast({ title: 'No room on the other side' });
      return;
    }
    change(swapped);
  };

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
  const arm = (deviceId: string, sourceKey?: string) => {
    if (readOnly) return;
    setArmed({ kind: 'new', deviceId, sourceKey });
    setSelected(null);
    setListOpen(false);
  };

  const lines = server.equipment?.lines ?? [];
  const inventory = reconcileInventory(lines, doc.devices);
  const placedCount = (id: string) => (lines.find(line => line.itemId === id)?.qty ?? 0) - (inventory.remaining.get(id)?.length ?? 0);
  const addAll = () => {
    const missing = lines.flatMap(l => {
      const d = l.device && specs.get(l.device.id);
      if (!d) return [];
      return (inventory.remaining.get(l.itemId) ?? []).map(sourceKey => ({
        id: newId(), modelId: d.id, name: nameOf(d).slice(0, 200), sourceKey, uBottom: 1,
      }));
    });
    const next = { ...doc, devices: [...inventory.placements] };
    if (!next.devices.length) {
      next.devices = autoArrange({ ...next, devices: missing }, specs, settings).devices;
    } else {
      // Fill holes without moving existing assemblies or manual placements.
      for (const p of missing) {
        for (let u = 1; u <= doc.rack.heightU; u++) {
          const added = placeGroup(next, specs, { ...p, uBottom: u }, settings);
          if (added) { next.devices = added; break; }
        }
      }
    }
    const missed = missing.filter(p => !next.devices.some(x => x.id === p.id));
    if (missed.length < missing.length) change(next);
    if (!missed.some(p => !specs.get(p.modelId)?.ru)) setListOpen(false);
    if (missed.length) toast({ title: 'Review remaining equipment', description: [...new Set(missed.map(p => p.name +
      (specs.get(p.modelId)?.ru ? ' needs more room' : ' needs a height')))].join(', ') });
  };
  const blankPanel = devices.find((d) => isFiller(d) && placeableRu(d) === 1);
  const hasWattBoxDisplayOption = canAddDisplay(doc, specs);
  const display = doc.rack.wattBoxDisplay ?? settings.wattBoxDisplay ?? true;
  const arrange = (fill: boolean, addDisplay: boolean) => {
    const plan = hasWattBoxDisplayOption && addDisplay !== display
      ? { ...doc, rack: { ...doc.rack, wattBoxDisplay: addDisplay } } : doc;
    const res = autoArrange(plan, specs, settings, { blank: fill ? blankPanel : undefined, newId: () => newId() });
    if (res.unplaced.length) {
      const size = recommendRackSize(plan, specs, settings);
      toast({ title: 'Layout kept', description: res.unplaced[0]!.placement.name + ' · ' + res.unplaced[0]!.reason +
        (size ? '. Try a ' + size.label + ' rack.' : '. Check the rack size and equipment.') });
      setDialog(null);
      return;
    }
    change({ ...plan, devices: res.devices });
    setSelected(null);
    setArmed(null);
    setDialog(null);
  };

  const selectedPlacement = doc.devices.find((p) => p.id === selected) ?? null;
  const selectedSpec = selectedPlacement ? specs.get(selectedPlacement.modelId) : undefined;
  const fixedSide = (id?: string) => {
    const shelf = id && doc.devices.find(p => p.id === id);
    const support = shelf && specs.get(shelf.modelId);
    return !!support && sonosAmpMountCapacity(support) === 1;
  };
  const armedDevice = armed?.kind === 'new' ? specs.get(armed.deviceId) : armed?.kind === 'move' ? specs.get(doc.devices.find((p) => p.id === armed.id)?.modelId ?? '') : undefined;
  const shortage = expansionIssue(totals.expansion);
  const chooseSide = !!armedDevice && isHalf(armedDevice) &&
    !(armed?.kind === 'move' && fixedSide(doc.devices.find(p => p.id === armed.id)?.shelfId));
  const lockIssue = !checks[0]!.ok ? 'Fix what does not fit first' : shortage;
  const failed = checks.filter((c) => !c.ok).length + server.wiring.warnings.length + Number(!!shortage);
  const showWiring = (id = '') => { setWiringId(id); void flush(); };
  const choose = (id: string) => {
    if (armed) { if (armed.kind === 'move' && armed.id === id) setArmed(null); return; }
    const item = doc.devices.find(p => p.id === id);
    const network = server.wiring.network?.devices.find(d=>d.deviceId===id);
    const panel = server.wiring.panels.find(p => p.deviceId === id || (!network && p.deviceId === item?.groupId));
    setSelected(selected === id ? null : id);
    if (panel) showWiring(panel.deviceId);
    else {
      const signal = server.wiring.signals?.units.find(u => u.placementId === id && u.ports.length);
      if (signal) showWiring(signal.id);
      else if (network) showWiring('net:'+network.key);
    }
  };

  const devicePanel = (
    <DevicePanel devices={devices} lines={lines} unmatched={server.equipment?.unmatched ?? 0} placedCount={placedCount} readOnly={readOnly}
      armedId={armed?.kind === 'new' ? armed.deviceId : null} onArm={(id, itemId) => arm(id, itemId ? inventory.remaining.get(itemId)?.[0] : undefined)} onAddAll={addAll} />
  );
  const summary = (
    <div className="space-y-4">
      <TotalsGrid totals={totals} />
      <ChecksList checks={checks} onPick={(id) => { setFace(doc.devices.find(x => x.id === id)?.face ?? 'front'); setSelected(id); setSummaryOpen(false); }} />
      {server.wiring.warnings.length > 0 && (
        <Button type="button" variant="link" size="inline" tabIndex={0} className="flex max-w-full justify-start gap-2 text-left" onClick={() => showWiring()}>
          <AlertTriangle className="text-warn" />
          <span className="text-warn">Review wiring and equipment ({server.wiring.warnings.length})</span>
        </Button>
      )}
    </div>
  );

  return (
    <div className="mx-auto max-w-[1400px] pb-28 lg:pb-6">
      <RackNav jobId={server.job?.id} />
      <PageHeader title={doc.rack.name} testId="text-rack-name" actions={<LockBadge locked={server.locked} />} />
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 grow basis-24 [overflow-wrap:anywhere] text-sm text-muted-foreground">
          {server.job && <Link href={`/jobs/${server.job.id}`} className="text-brand">{server.job.name} · </Link>}
          {rackSize(doc.rack)}{server.job?.customerName ? ` · ${server.job.customerName}` : ''} · <SaveStatus state={saveState} readOnly={readOnly} locked={!!server.locked} onRetry={() => void flush()} />
        </p>
        <LayoutRow>
          {!readOnly && (
            <>
              <Button variant="outline" size="icon" onClick={doUndo} disabled={!undo.length} aria-label="Undo" data-testid="button-undo"><Undo2 /></Button>
              <Button variant="outline" onClick={() => setDialog('arrange')} className="hidden lg:inline-flex" data-testid="button-auto-arrange-desktop"><Sparkles /> Auto-arrange</Button>
            </>
          )}
          {canEdit && !server.locked && (
            <Button variant="outline" onClick={() => lock.mutate()} disabled={lock.isPending || !!lockIssue} title={lockIssue ?? undefined} data-testid="button-lock">
              <Lock /> <span className="hidden sm:inline">Lock for install</span><span className="sm:hidden">Lock</span>
            </Button>
          )}
          {server.locked && canManage && (
            <Button variant="outline" onClick={() => unlock.mutate()} disabled={unlock.isPending} data-testid="button-unlock"><Unlock /> Unlock</Button>
          )}
          <Button onClick={choosePrint} className="hidden lg:inline-flex" data-testid="button-print-desktop"><Printer /> Print</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" aria-label="More" data-testid="button-more"><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-60">
              <DropdownMenuItem onClick={() => setDialog('history')} data-testid="menu-history"><History /> Version history</DropdownMenuItem>
              {!readOnly && <DropdownMenuItem onClick={() => setDialog('size')} data-testid="menu-rack-size"><Settings2 /> Rack name and size</DropdownMenuItem>}
              {canManage && <DropdownMenuItem onClick={() => setRulesOpen(true)} data-testid="menu-rack-settings"><Settings2 /> Rack settings</DropdownMenuItem>}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={choosePrint}><Printer /> Print rack</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </LayoutRow>
      </div>

      {armed && armedDevice && (
        <div className="sticky top-[var(--shell-header-height)] z-10 mb-3 flex items-center gap-2 rounded-md border border-primary/40 bg-background px-3 py-2 text-sm" data-testid="banner-armed" role="status">
          <span className="min-w-0 flex-1">{armed.kind === 'new' ? 'Tap a U to place ' : 'Tap a U to move '}<b>{nameOf(armedDevice)}</b>{chooseSide ? ' (left or right half)' : ''}</span>
          <Button size="sm" variant="ghost" onClick={() => setArmed(null)} aria-label="Cancel"><X /> Cancel</Button>
        </div>
      )}

      {/* Phone/tablet: totals and checks in one tap-to-open strip. */}
      <Card className="mb-3 lg:hidden">
        <Button surface="row" type="button" className="px-3 py-2.5 text-sm" onClick={() => setSummaryOpen((o) => !o)} data-testid="button-summary" aria-expanded={summaryOpen}>
          <span className="min-w-0 flex-1 truncate max-[370px]:text-xs">
            <b>{totals.ruUsed}</b>/{totals.heightU}U · {planningPower(totals)}{totals.unknown.watts > 0 && totals.watts > 0 && ' known'} · {totals.btu.toLocaleString()} BTU/h
          </span>
          {failed ? <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400"><AlertTriangle className="size-4" /> {failed}</span>
            : <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="size-4" /> OK</span>}
        </Button>
        {summaryOpen && <div className="border-t p-3">{summary}</div>}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[300px_minmax(0,1fr)_300px]">
        <aside className="hidden lg:block"><Card className="sticky top-2 max-h-[calc(100dvh-8rem)] overflow-y-auto p-3">{devicePanel}</Card></aside>
        <main className="min-w-0">
          <div className="@container mx-auto mb-2 flex max-w-[476px] items-center justify-between gap-1 text-sm font-medium">
            <Segmented<'front' | 'rear'>
              aria-label="Rack view"
              fill={false}
              className="[&>button]:min-h-9 [&>button]:px-2.5 min-[336px]:[&>button]:px-3"
              value={face}
              onChange={side => { setFace(side); setSelected(null); }}
              options={[
                { value: 'front', label: 'Front', testId: 'rack-front' },
                { value: 'rear', label: 'Rear', testId: 'rack-rear' },
              ]}
            />
            <Button variant={labels ? 'secondary' : 'ghost'} inset="compact" className="gap-1.5" aria-pressed={labels}
              data-testid="rack-labels" onClick={() => setLabels(v => !v)}><Tags className="@max-[17rem]:hidden" /> Labels</Button>
            <Button className="gap-1.5" data-testid="rack-wiring" onClick={() => showWiring()}><Cable className="@max-[17rem]:hidden" /> Wiring</Button>
          </div>
          <Elevation doc={doc} specs={specs} face={face} labels={labels} selectedId={selected} problemIds={problemIds}
            armed={!!armed} halfArmed={chooseSide} readOnly={readOnly}
            onSlot={onSlot} onDrop={onDrop} onDevice={choose} />
          {selectedPlacement && (
            <Card className="mx-auto mt-3 hidden max-w-[460px] p-3 lg:block" data-testid="panel-selected">
              <SelectedActions name={selectedSpec ? nameOf(selectedSpec) : selectedPlacement.name} spec={selectedSpec} uBottom={selectedPlacement.uBottom}
                assembly={!!selectedPlacement.groupId && !selectedPlacement.shelfId} half={!!selectedSpec && isHalf(selectedSpec) && !fixedSide(selectedPlacement.shelfId)} readOnly={readOnly} onMove={() => setArmed({ kind: 'move', id: selectedPlacement.id })}
                onFlip={() => flip(selectedPlacement.id)} onRemove={() => remove(selectedPlacement.id)} onClose={() => setSelected(null)} />
            </Card>
          )}
        </main>
        <aside className="hidden lg:block"><Card className="sticky top-2 p-3">{summary}</Card></aside>
      </div>

      {/* Phone/tablet bottom bar */}
      <div data-phone-tools="" className="fixed inset-x-0 bottom-[var(--shell-bottom-bar)] z-30 border-t bg-background/95 px-3 pb-[calc(0.5rem+var(--shell-bottom-safe))] pt-2 backdrop-blur lg:hidden">
        {selectedPlacement ? (
          <SelectedActions name={selectedSpec ? nameOf(selectedSpec) : selectedPlacement.name} spec={selectedSpec} uBottom={selectedPlacement.uBottom}
            assembly={!!selectedPlacement.groupId && !selectedPlacement.shelfId} half={!!selectedSpec && isHalf(selectedSpec) && !fixedSide(selectedPlacement.shelfId)} readOnly={readOnly} onMove={() => setArmed({ kind: 'move', id: selectedPlacement.id })}
            onFlip={() => flip(selectedPlacement.id)} onRemove={() => remove(selectedPlacement.id)} onClose={() => setSelected(null)} />
        ) : (
          <div className={cn(peerRow('fill'), '@container gap-2')}>
            {!readOnly && <Button inset="compact" aria-label="Add device" onClick={() => setListOpen(true)} data-testid="button-add-device">
              <Plus className="@max-[17rem]:hidden" /><span>Add<span className="@max-xs:hidden"> device</span></span>
            </Button>}
            {!readOnly && <Button variant="outline" inset="compact" onClick={() => setDialog('arrange')} data-testid="button-auto-arrange"><Sparkles className="@max-[17rem]:hidden" /> Arrange</Button>}
            <Button variant={readOnly ? 'default' : 'outline'} inset="compact" onClick={choosePrint} aria-label="Print rack" data-testid="button-print"><Printer className="@max-[17rem]:hidden" /> Print</Button>
          </div>
        )}
      </div>

      {canManage && <RulesDialog open={rulesOpen} onOpenChange={setRulesOpen} />}
      <Sheet open={wiringId !== null} onOpenChange={open => { if (!open && !updateWiring.isPending) setWiringId(null); }}>
        <SheetContent side="bottom" centeredFromSm onEscapeKeyDown={e=>{
          if (e.target instanceof Element && e.target.closest('[data-wiring-path-draft]')) e.preventDefault();
        }} className="max-h-[90dvh] overflow-y-auto rounded-t-2xl px-4 pt-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <SheetHeader className="mb-3 text-left">
            <SheetTitle>Wiring</SheetTitle>
            <SheetDescription>{doc.rack.name}</SheetDescription>
          </SheetHeader>
          {server.job && <NetworkPlanner projectId={server.job.id} variant="link" size="lg" className="mb-3" />}
          {saveState === 'saved' ? <Wiring plan={server.wiring} floorLinks={server.floorLinks} initialDeviceId={wiringId || undefined} initialView={wiringId ? undefined : startView}
            busy={updateWiring.isPending} onUpdate={readOnly ? undefined : edit => updateWiring.mutateAsync(edit)} />
            : <p role="status">{saveState === 'error' ? 'Save the rack to update wiring.' : 'Updating connections…'}</p>}
        </SheetContent>
      </Sheet>

      <Sheet open={listOpen} onOpenChange={setListOpen}>
        <SheetContent side="bottom" centeredFromSm className="max-h-[85dvh] overflow-y-auto rounded-t-xl p-4">
          <SheetHeader className="mb-2 text-left">
            <SheetTitle>Add a device</SheetTitle>
            <SheetDescription>Tap one, then tap a U in the rack.</SheetDescription>
          </SheetHeader>
          {devicePanel}
        </SheetContent>
      </Sheet>

      {dialog === 'print' && (
        <Dialog open onOpenChange={open => { if (!open) setDialog(null); }}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>Print rack</DialogTitle>
              <DialogDescription>The illustrated PDF includes the front and rear rack views and device connections.</DialogDescription>
            </DialogHeader>
            <Button data-testid="menu-print-illustrated" onClick={() => { setDialog(null); void print('illustrated'); }}>
              Illustrated copy · No prices
            </Button>
            <Button variant="outline" data-testid="menu-print-technician" onClick={() => { setDialog(null); void print('technician'); }}>
              Technician copy · No prices
            </Button>
            {canManage && <Button variant="outline" data-testid="menu-print-office" onClick={() => { setDialog(null); void print('office'); }}>
              Office copy · With prices
            </Button>}
            <label className="flex items-center gap-2 text-small">
              <Checkbox checked={printLabels} onCheckedChange={value=>setPrintLabels(value===true)}/>
              Include cable labels and job QR codes
            </label>
          </DialogContent>
        </Dialog>
      )}
      <ArrangeDialog open={dialog === 'arrange'} onOpenChange={(o) => setDialog(o ? 'arrange' : null)} blank={blankPanel}
        onArrange={arrange} ventGapU={settings.ventGapU} display={hasWattBoxDisplayOption ? display : undefined} />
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
  if (state === 'error') return (
    <Button type="button" variant="link" size="inline" onClick={onRetry} data-testid="text-save-state">
      <span className="text-destructive underline">Not saved, tap to retry</span>
    </Button>
  );
  return <span data-testid="text-save-state" data-state={state}>{state === 'saved' ? 'Saved' : 'Saving…'}</span>;
}

function SelectedActions({ name, spec, uBottom, half, assembly, readOnly, onMove, onFlip, onRemove, onClose }: {
  name: string; spec?: DeviceSpec; uBottom: number; half: boolean; assembly: boolean; readOnly: boolean;
  onMove: () => void; onFlip: () => void; onRemove: () => void; onClose: () => void;
}) {
  const ru = spec ? placeableRu(spec) ?? 1 : 1;
  return (
    <div>
      <div className="mb-2 flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium" data-testid="text-selected-name">{name}</p>
          <p className="text-xs text-muted-foreground">
            {ru > 1 ? `U${uBottom}–${uBottom + ru - 1}` : `U${uBottom}`} · {spec ? `${categoryLabel(spec.category)} · ${powerLabel(spec)}${spec.weightLb != null ? ` · ${spec.weightLb} lb` : ''}` : 'Not in the device list'}
          </p>
        </div>
        <Button size="icon" variant="ghost" onClick={onClose} aria-label="Close"><X /></Button>
      </div>
      {!readOnly && (
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onMove} data-testid="button-move"><Move /> Move</Button>
          {half && <Button variant="outline" className="flex-1" onClick={onFlip} data-testid="button-flip"><ArrowLeftRight /> Other side</Button>}
          <Button variant="outline" className="flex-1" tone="destructive" onClick={onRemove} aria-label={`Remove ${name} from rack`} data-testid="button-remove"><Trash2 /> {assembly ? 'Remove group' : 'Remove'}</Button>
        </div>
      )}
    </div>
  );
}

function DevicePanel({ devices, lines, unmatched, placedCount, readOnly, armedId, onArm, onAddAll }: {
  devices: Device[]; lines: NonNullable<RackView['equipment']>['lines']; unmatched: number; placedCount: (id: string) => number; readOnly: boolean;
  armedId: string | null; onArm: (id: string, itemId?: string) => void; onAddAll: () => void;
}) {
  const [heightDevice, setHeightDevice] = useState<HeightDevice | null>(null);
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const shown = devices.filter((d) => !term || `${d.manufacturer} ${d.model} ${d.category} ${d.aliases.join(' ')}`.toLowerCase().includes(term));
  const project = lines.flatMap(line => line.device ? [{ ...line, device: line.device }] : []);
  const remaining = project.reduce((n, l) => n + Math.max(0, l.qty - placedCount(l.itemId)), 0);
  return (
    <Tabs defaultValue={project.length ? 'project' : 'all'}>
      <TabsList aria-label="Device source" className="w-full">
        <TabsTrigger value="project">This project</TabsTrigger>
        <TabsTrigger value="all">All devices</TabsTrigger>
      </TabsList>
      <TabsContent value="project">
        {project.length ? <>
          <div className="mb-1.5 flex items-center justify-between gap-2 text-small text-muted-foreground">
            <span>{remaining ? `${remaining} left to place` : 'All matched devices placed'}</span>
            {!readOnly && remaining > 0 && <Button size="sm" onClick={onAddAll} data-testid="button-add-all"><LayoutList /> Add all</Button>}
          </div>
          <ul className="space-y-1" data-testid="list-from-job">
            {project.map((l) => {
              const d = devices.find((device) => device.id === l.device.id) ?? l.device;
              const placed = placedCount(l.itemId);
              return (
                <li key={l.itemId}>
                  <DeviceButton label={deviceName(d)} sub={[l.location, `${placed} of ${l.qty} placed`].filter(Boolean).join(' · ')} category={d.category}
                    done={placed >= l.qty} disabled={readOnly} needsHeight={!d.ru} armed={armedId === d.id} deviceId={d.id}
                    onClick={() => d.ru ? onArm(d.id, l.itemId) : setHeightDevice(d)} testId={`job-line-${l.itemId}`} />
                </li>
              );
            })}
          </ul>
        </> : <p className="text-small text-muted-foreground">No rack devices matched this project. Choose one from All devices.</p>}
        {unmatched > 0 && <p className="mt-1.5 text-small text-muted-foreground">{unmatched} project {unmatched === 1 ? 'item is' : 'items are'} missing from the device list.</p>}
      </TabsContent>
      <TabsContent value="all">
        <SearchField inToolbar label="Search devices" className="mb-2" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-device-search" />
        <ul className="space-y-1">
          {shown.map((d) => (
            <li key={d.id}>
              <DeviceButton label={deviceName(d)} sub={d.rackMountable === false ? 'Not rack-mounted' :
                [d.ru ? `${d.ru}U${isHalf(d) ? ' half' : ''}` : '', categoryLabel(d.category)].filter(Boolean).join(' · ')}
                category={d.category} favorite={d.favorite} disabled={readOnly || d.rackMountable === false} needsHeight={!d.ru && d.rackMountable !== false}
                armed={armedId === d.id} deviceId={d.id} onClick={() => d.ru ? onArm(d.id) : setHeightDevice(d)} testId={`library-item-${d.id}`} />
            </li>
          ))}
          {!shown.length && <li className="py-3 text-center text-sm text-muted-foreground">No devices match. <Link href="/devices" className="underline">Add one</Link></li>}
        </ul>
      </TabsContent>
      {!readOnly && heightDevice && <DeviceHeightDialog device={heightDevice} onClose={() => setHeightDevice(null)} onPlace={onArm} />}
    </Tabs>
  );
}

function DeviceButton({ label, sub, category, favorite, done, disabled, needsHeight, armed, deviceId, onClick, testId }: {
  label: string; sub: string; category: string | null; favorite?: boolean; done?: boolean; disabled: boolean; needsHeight: boolean; armed: boolean;
  deviceId: string; onClick: () => void; testId: string;
}) {
  return (
    <Button surface="row" type="button" onClick={onClick} disabled={disabled} data-testid={testId} draggable={!disabled && !needsHeight}
      onDragStart={(e) => { e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ kind: 'new', deviceId } satisfies DragPayload)); e.dataTransfer.effectAllowed = 'copy'; }}
      className={cn('flex w-full items-center gap-2 rounded-md border px-2.5 py-2 text-left text-sm hover:bg-muted/60 disabled:cursor-not-allowed disabled:opacity-60',
        armed && 'border-primary bg-primary/10', done && 'opacity-70')}>
      <span className={cn('h-7 w-1.5 shrink-0 rounded-full border', categoryTone(category))} aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{label}</span>
        <span className="block truncate text-xs text-muted-foreground">{sub}</span>
      </span>
      {needsHeight && <span className="shrink-0 text-xs font-medium text-brand">{disabled ? 'Height needed' : 'Set height'}</span>}
      {favorite && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-400" aria-label="Favorite" />}
      {done && <CheckCircle2 className="size-4 shrink-0 text-emerald-600" aria-label="All placed" />}
    </Button>
  );
}

function planningPower(totals: ReturnType<typeof rackTotals>) {
  if (totals.unknown.watts && !totals.watts) return 'Check power';
  return (totals.estimatedWattsCount ? '≈' : '') + totals.watts.toLocaleString() + ' W';
}

function TotalsGrid({ totals }: { totals: NonNullable<ReturnType<typeof rackTotals>> }) {
  const { availableU, requiredU, ok } = totals.expansion;
  const cell = (label: string, value: ReactNode, testId: string) => (
    <div className="rounded-md border px-2.5 py-2"><p className="text-xs text-muted-foreground">{label}</p><p className="font-semibold tabular-nums" data-testid={testId}>{value}</p></div>
  );
  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">Totals</h2>
      <div className="grid grid-cols-2 gap-2">
        {cell('Space used', `${totals.ruUsed}U of ${totals.heightU}U`, 'total-ru')}
        {cell(`Spare · ${requiredU}U min`, <span className={cn(!ok && 'text-warn')} title={expansionIssue(totals.expansion) ?? undefined}>
          {availableU === null ? 'Check height' : ok ? `${availableU}U free` : `${requiredU - availableU}U short`}
        </span>, 'total-free')}
        {cell(totals.unknown.watts ? 'Known power' : 'Power', planningPower(totals), 'total-watts')}
        {cell('Heat', `${totals.btu.toLocaleString()} BTU/h`, 'total-btu')}
        {cell('Weight', `${totals.weightLb.toLocaleString()} lb`, 'total-weight')}
        {cell('PoE', `${totals.poeUsedW} / ${totals.poeBudgetW} W`, 'total-poe')}
        {cell('Outlets', totals.outlets, 'total-outlets')}
        {cell('Devices', totals.deviceCount, 'total-devices')}
      </div>
      {(totals.unknown.watts > 0 || totals.unknown.weight > 0 || !!totals.estimatedWattsCount) && (
        <p className="mt-2 text-xs text-muted-foreground">
          {!!totals.estimatedWattsCount && 'Includes base or typical loads. '}
          {totals.unknown.watts > 0 && `Power missing for ${totals.unknown.watts}. `}
          {totals.unknown.weight > 0 && `Weight missing for ${totals.unknown.weight}.`}
        </p>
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
            {c.problems.length > 0 && (
              <div className="ml-6 flex flex-col items-start">
                {c.problems.map((p, i) => {
                  const placementId = p.placementIds.find(Boolean);
                  if (!placementId) return <p key={i} className="text-small text-warn [overflow-wrap:anywhere]">{p.message}</p>;
                  return (
                    <Button key={i} type="button" variant="link" size="inline" tabIndex={0}
                      className="max-w-full justify-start text-left" onClick={() => onPick(placementId)}>
                      <span className="text-small font-medium text-warn">{p.message}</span>
                    </Button>
                  );
                })}
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function ArrangeDialog({ open, onOpenChange, blank, onArrange, ventGapU, display }: {
  open: boolean; onOpenChange: (o: boolean) => void; blank?: Device; onArrange: (fill: boolean, addDisplay: boolean) => void; ventGapU: number; display?: boolean;
}) {
  const [fill, setFill] = useState(false);
  const [addDisplay, setAddDisplay] = useState(!!display);
  useEffect(() => { if (open) setAddDisplay(!!display); }, [open, display]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Auto-arrange</DialogTitle>
          <DialogDescription>
            Apply the current rack rules, including shelves, rear power, cooling panels and {ventGapU}U above amplifiers. You can undo this change.
          </DialogDescription>
        </DialogHeader>
        {display !== undefined && (
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <Checkbox checked={addDisplay} onCheckedChange={v => setAddDisplay(v === true)} data-testid="checkbox-rack-display" />
            Auto-add a WattBox faceplate
          </label>
        )}
        <label className="flex items-start gap-2 text-sm">
          <Checkbox checked={fill} disabled={!blank} onCheckedChange={(v) => setFill(v === true)} data-testid="checkbox-fill-blanks" />
          <span>Add blank panels outside the expansion space{blank ? ` (${deviceName(blank)})` : ''}
            {!blank && <span className="block text-xs text-muted-foreground">Add a 1U blank or vent panel to the device list to use this.</span>}</span>
        </label>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={() => onArrange(fill, addDisplay)} data-testid="button-arrange-confirm"><Sparkles /> Arrange</Button>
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
        <DialogHeader><DialogTitle>Rack name and size</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div>
            <Label htmlFor="rb-rename" className="mb-2 block">Name</Label>
            <Input id="rb-rename" value={rack.name} maxLength={200} onChange={(e) => setRack({ ...rack, name: e.target.value })} data-testid="input-rename" />
          </div>
          <RackSizeFields value={rack} original={doc.rack} onChange={(next) => setRack({ ...rack, ...next })} />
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
