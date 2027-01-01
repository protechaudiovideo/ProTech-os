import { socketFloorLink, type FloorLinks } from '@shared/signal-floor-links';
import { WiringPathEditor } from './WiringPathEditor';
import { FloorLocation } from './FieldCheck';
import { SignalPanel, Schematic } from './SignalPanel';
import { ChoiceField } from '@/components/ui/choice-field';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Cable, Pencil } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { darkControlClass } from '@/components/ui/kit-styles';
import { FieldStack } from '@/components/ui/field-stack';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { type AraknisLayout, AraknisDiagram, araknisGrid, WattBoxDiagram, wattBoxTargets } from './RackPanelArt';
import {
  WIRING_LABEL_MAX, faceplateNote, loadSummary, socketName, socketRows, swapWiring,
  type WiringLabelEdit, type WiringPanel, type WiringPlan, type WiringSocket, type WiringSwap,
} from '@shared/rack-wiring';

interface Props {
  plan: WiringPlan;
  floorLinks?: FloorLinks;
  initialSocket?: number;
  initialDeviceId?: string;
  busy: boolean;
  onUpdate?: (edit: { swap: WiringSwap } | { labelEdit: WiringLabelEdit } | { signalEdit: import('@shared/signal-types').SignalChange } | { pathEdit: import('@shared/wiring-paths').WiringPathEdit }) => Promise<unknown>;
}

function Jack({ panel, socket }: { panel: WiringPanel; socket: WiringSocket }) {
  const n = socket.number;
  return panel.kind === 'power' ? (
    <svg className="size-7" viewBox="0 0 32 32" aria-hidden>
      <rect x="1" y="1" width="30" height="30" rx="5" fill="#14181f" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 6h3v11H8zm13 1h3v9h-3zm-8 17a3 3 0 1 1 6 0v3h-6z" fill="currentColor" />
    </svg>
  ) : (
    <svg className="w-[19px]" viewBox="0 0 24 20" style={{ transform: panel.layout === 'paired' && n % 2 === 0 ? 'rotate(180deg)' : undefined }} aria-hidden>
      <path d="M1 5h5V3h3V1h6v2h3v2h5v14H1z" fill="#090c10" stroke="currentColor" strokeWidth="1.5" />
      {Array.from({ length: 8 }, (_, k) => <path key={k} d={'M' + (5 + k * 2) + ' 12v6'} stroke="#dfb76b" strokeWidth="1.1" />)}
    </svg>
  );
}

// Older saved plans have only a schematic layout. Match the model and the
// complete copper port count before drawing a physical panel over the plan.
function araknisPanel(panel: WiringPanel): AraknisLayout | undefined {
  if (panel.kind !== 'network' || panel.cameraOnly) return;
  const model = panel.name.match(/\bAN-(110|210|220|620)-SW-([FR])-(8|16|24)\b/i);
  if (!model || +model[3] !== panel.sockets.length || panel.sockets.some((s, i) => s.number !== i + 1)) return;
  return { front: model[2].toUpperCase() === 'F', multiGig: model[1] === '620', sfp: panel.sfp ?? (model[1] === '110' ? 0 : 2) };
}

type Diagram = 'wb12' | 'wb6' | 'wb8' | AraknisLayout;

function DeviceMap({ panel, diagram, selected, choose, disabled }: {
  panel: WiringPanel; diagram: Diagram; selected: number; choose: (n: number) => void; disabled: boolean;
}) {
  const board = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(true);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setCompact(entry.contentRect.width < 500));
    observer.observe(board.current!);
    return () => observer.disconnect();
  }, []);
  const state = {
    selected,
    assigned: panel.sockets.filter(s => s.sourceKey).map(s => s.number),
    reserved: panel.sockets.filter(s => s.reserved).map(s => s.number),
  };
  const grid = typeof diagram === 'string' ? { ...wattBoxTargets(diagram, compact), layout: diagram }
    : araknisGrid(panel.sockets.length, diagram, compact);
  return <div ref={board} className="relative w-full" data-testid={'cells' in grid ? 'araknis-map' : 'wattbox-map'}
    style={{ aspectRatio: '1000 / ' + grid.height }}>
    {'cells' in grid ? <AraknisDiagram grid={grid} {...state} />
      : <WattBoxDiagram layout={grid.layout} compact={compact} {...state} />}
    {grid.targets.map(t => {
      const s = panel.sockets.find(item => item.number === t.number);
      if (!s && !('cells' in grid)) return null;
      return <button key={t.number} type="button" data-tap="inline" data-testid={'socket-' + t.number}
        className="absolute rounded-md outline-offset-[-2px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
        style={{ left: t.x - t.width / 2 + '%', top: t.y - t.height / 2 + '%', width: t.width + '%', height: t.height + '%' }}
        aria-pressed={t.number === selected} aria-label={s ? socketName(panel, s) + ', ' + s.label : 'SFP ' + t.number + ', reserved for optics'}
        disabled={disabled} onClick={() => choose(t.number)} />;
    })}
  </div>;
}

function Panel({ panel, plan, floorLinks, initialSocket, onUpdate, busy, editing, setEditing }: Props & {
  panel: WiringPanel; editing: boolean; setEditing: (value: boolean) => void;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [number, setNumber] = useState(initialSocket ?? 1);
  const [moving, setMoving] = useState(false);
  const [destination, setDestination] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const socket = panel.sockets.find(s => s.number === number) ?? panel.sockets[0];
  const rows = socketRows(panel);
  const power = panel.kind === 'power';
  const spares = panel.sockets.filter(s => !s.sourceKey && !s.reserved).length;
  const swap = { deviceId: panel.deviceId, from: socket.number, to: destination };
  const name = socketName(panel, socket);
  const layout = panel.layout;
  const araknis = araknisPanel(panel);
  const diagram = layout === 'wb12' || layout === 'wb6' || layout === 'wb8' ? layout : araknis;
  const optic = araknis && number > panel.sockets.length;
  const view = araknis ? (araknis.front ? 'Front view' : 'Rear view')
    : layout === 'schematic' ? 'Number guide · verify layout' : (panel.face ?? '') + ' view';
  const canMove = !optic && !!onUpdate && !!socket.sourceKey && !socket.reserved;
  const selecting = canMove && moving;
  const choose = (n: number) => {
    setError('');
    setNumber(n);
    setMoving(false);
    setDestination(0);
  };
  const save = async (label: string | null) => {
    if (!onUpdate || busy) return;
    setError('');
    try {
      await onUpdate({ labelEdit: { deviceId: panel.deviceId, number: socket.number, label } });
      setEditing(false);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  useEffect(() => {
    const board = grid.current;
    const item = board?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (board && item) board.scrollLeft = item.offsetLeft - (board.clientWidth - item.clientWidth) / 2;
  }, [number]);
  return (
    <div data-testid="wiring-panel" className="min-w-0">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1 text-xs text-muted-foreground">
        <span>{view} · {spares} spare</span>
        <span>{loadSummary(panel)}</span>
      </div>
      <div className={cn(darkControlClass, "dark rounded-xl bg-zinc-900 p-1.5", rows.length <= 4 && "sticky top-0 z-[1] has-[details[open]]:static")}>
        {diagram
          ? <DeviceMap panel={panel} diagram={diagram} selected={number} choose={choose} disabled={editing || busy} />
          : <div ref={grid} className="relative overflow-x-auto rounded-lg">
          <div className="grid w-full gap-y-1" style={{ gridTemplateColumns: 'repeat(' + rows[0].length + ', minmax(' + (power ? '37' : '26') + 'px, 1fr))' }}>
            {rows.flat().map(s =>
              <button type="button" key={s.number} disabled={editing || busy} onClick={() => choose(s.number)} data-testid={'socket-' + s.number}
                aria-pressed={s.number === socket.number} aria-label={socketName(panel, s) + ', ' + s.label}
                className={cn('flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 py-1 text-xs font-semibold tabular-nums outline-offset-[-2px]',
                  s.number === socket.number ? 'bg-blue-500 text-white' : s.reserved ? 'text-amber-300' : s.sourceKey ? 'text-emerald-300' : 'text-zinc-400')}>
                <Jack panel={panel} socket={s} />{s.number}
              </button>)}
          </div>
        </div>}
        {optic ? (
          <div aria-live="polite" className="mt-1 border-t border-white/15 px-2 py-3 text-sm">
            <strong>SFP {number}</strong> · Reserved for optics
          </div>
        ) : editing && onUpdate ? (
          <form className="mt-2 space-y-2 border-t border-white/15 px-1 pt-2" onSubmit={e => {
            e.preventDefault();
            if (draft.trim() && draft.trim() !== socket.label) void save(draft.trim());
          }}>
            <FieldStack>
              <label className="text-xs font-semibold text-zinc-300" htmlFor="wiring-label">{name} label</label>
              <Input autoFocus id="wiring-label" data-testid="wiring-label" maxLength={WIRING_LABEL_MAX}
                className="text-white" enterKeyHint="done"
                value={draft} disabled={busy} onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)} />
            </FieldStack>
            <div className="flex items-center justify-end gap-2">
              {socket.autoLabel != null && <Button type="button" variant="ghost" tone="brand" className="mr-auto" inset="tight"
                disabled={busy} onClick={() => void save(null)}>Reset label</Button>}
              <Button type="button" variant="ghost" inset="compact" disabled={busy}
                onClick={() => { setEditing(false); setError(''); }}>Cancel</Button>
              <Button type="submit" disabled={busy || !draft.trim() || draft.trim() === socket.label}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="mt-1 border-t border-white/15 px-2 pt-1">
            <div className="flex items-center gap-3 text-[13px]">
              <span className="mr-auto font-semibold text-zinc-300">
                {name}{socket.autoLabel != null && !socket.sourceKey && (socket.reserved ? ' · Reserved' : ' · Spare')}
              </span>
              {onUpdate && !selecting && <Button type="button" variant="ghost" disabled={busy} data-testid="edit-wiring-label"
                aria-label={'Edit label for ' + name} tone="brand" inset="tight"
                onClick={() => { setError(''); setDraft(socket.label); setEditing(true); }}>
                <Pencil />Edit
              </Button>}
              {canMove && <Button type="button" variant="ghost" disabled={busy} tone="brand" inset="tight"
                aria-expanded={selecting} onClick={() => { setError(''); setMoving(!moving); setDestination(0); }}>
                <ArrowLeftRight />{moving ? 'Cancel' : 'Move'}
              </Button>}
            </div>
            {socket.sourceKey && !selecting ? <>
              <WiringPathEditor key={panel.deviceId + ':' + socket.number} plan={plan} panel={panel} socket={socket} busy={busy}
                onSave={onUpdate && (async pathEdit=>{await onUpdate({pathEdit});})}/>
              <FloorLocation target={socketFloorLink(floorLinks,socket)}/>
            </> : <div aria-live="polite" className="break-words pb-1.5 text-sm font-semibold">{socket.label}</div>}
          </div>
        )}
        {error && <p role="alert" className="px-2 py-1 text-sm text-red-300">{error}</p>}
        {selecting && <div className="flex gap-2 p-1">
          <ChoiceField className="flex-1 text-white" disabled={busy} aria-label="Move to" value={destination}
            onChange={e => setDestination(Number(e.target.value))}>
            <option value="0">Move or swap with…</option>
            {panel.sockets.map(s => s.number !== socket.number && !s.reserved &&
              <option key={s.number} value={s.number} disabled={!swapWiring(plan, { ...swap, to: s.number })}>{s.number} · {s.label}</option>)}
          </ChoiceField>
          <Button size="sm" disabled={busy || !swapWiring(plan, swap)} onClick={async () => {
            try {
              await onUpdate?.({ swap });
              choose(destination);
            } catch (e) { setError((e as Error).message); }
          }}>Apply</Button>
        </div>}
      </div>
      {panel.faceplate && <p className="mt-2 text-xs text-muted-foreground">{faceplateNote(panel)}</p>}
      {!optic && panel.sfp != null && <p className="mt-2 text-xs text-muted-foreground">{panel.sfp} additional SFP uplinks reserved for optics.</p>}
      {panel.cameraOnly && <p className="mt-2 text-xs text-muted-foreground">Recorder camera ports only. Verify camera compatibility.</p>}
      <div className="mt-2 divide-y divide-border">
        {panel.sockets.map(s => (
          <Button surface="row" type="button" key={s.number} data-testid={'connection-' + s.number}
            disabled={editing || busy} onClick={() => choose(s.number)} aria-pressed={s.number === number}
            className={cn('flex min-h-12 w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm', s.number === number && 'bg-primary/10')}>
            <span className="w-16 shrink-0 text-xs font-semibold tabular-nums text-muted-foreground">{socketName(panel, s)}</span>
            <span className={cn('min-w-0 flex-1 break-words font-medium', !s.sourceKey && !s.reserved && 'text-muted-foreground')}>{s.label}</span>
            {s.watts != null && <span className="shrink-0 text-xs text-muted-foreground">{s.estimate && power ? 'W?' : (s.estimate ? '≈ ' : '') + s.watts + ' W'}</span>}
          </Button>))}
      </div>
    </div>
  );
}

export function Wiring({ plan, initialDeviceId, floorLinks, onUpdate, busy }: Props) {
  const [initialSocket,setSocket] = useState<number>();
  const [editingPanel, setEditingPanel] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState(initialDeviceId);
  const [map,setMap] = useState(false);
  const [portId,setPort] = useState<string>();
  const units = plan.signals?.units ?? [];
  const unit = units.find(u=>u.id===deviceId) ?? (!plan.panels.length ? units[0] : undefined);
  const panel = unit ? undefined : plan.panels.find(p => p.deviceId === deviceId) ?? plan.panels[0];
  const select = (id:string, port?:string, socket?:number) => {
    setSocket(socket);
    setMap(false);setDeviceId(id);setPort(port);
    document.querySelector('[data-testid="wiring"]')?.closest('[role="dialog"]')?.scrollTo(0,0);
  };
  const open = (t:import('@shared/signal-types').Terminal) => select(t.unit,t.port);
  const edit = onUpdate && ((signalEdit:import('@shared/signal-types').SignalChange)=>onUpdate({signalEdit}));
  const editing = !!onUpdate && panel?.deviceId === editingPanel;
  return (
    <div data-testid="wiring" className="min-w-0 space-y-3">
      <div className="flex min-w-0 items-center justify-between gap-2">
      {map ? <h3 className="font-semibold">Schematic</h3> : plan.panels.length + units.length > 1 ? (
        <label className="relative block min-w-0 flex-1">
          <ChoiceField disabled={editing || busy} value={unit?.id ?? panel?.deviceId} onChange={e => select(e.target.value)} aria-label="Wiring device"
            className="w-full truncate">
            {(['network','power'] as const).map(kind => plan.panels.some(p => p.kind === kind) &&
              <optgroup key={kind} label={kind === 'power' ? 'Power' : 'Network'}>
                {plan.panels.filter(p => p.kind === kind).map(p => <option key={p.deviceId} value={p.deviceId}>{p.name}</option>)}
              </optgroup>)}
            {(['Rack','Other racks','Rooms','Verify ports'] as const).map(group=>{
              const list = units.filter(u=>(!u.ports.length?'Verify ports':u.peer?'Other racks':u.placementId?'Rack':'Rooms')===group);
              return !!list.length && <optgroup key={group} label={group}>{list.map(u=><option key={u.id} value={u.id}>{u.name}</option>)}</optgroup>;
            })}
          </ChoiceField>
        </label>
      ) : unit ? <h3 className="font-medium">{unit.name}</h3> : panel ? <h3 className="text-base font-medium">{panel.name}</h3> : (
        <div className="space-y-2 py-5 text-center text-sm text-muted-foreground">
          <Cable className="mx-auto size-7" />
          <p>Add a switch or PDU with a port or outlet count to see its connections.</p>
        </div>
      )}
      {(!!units.length || !!plan.signals?.links.length || !!plan.panels.length) &&
        <Button variant="link" size="inline" disabled={editing || busy} onClick={()=>setMap(!map)}>{map?'Devices':'Schematic'}</Button>}
      </div>
      {!map && !unit && !!plan.warnings.length && <details className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium">{plan.warnings.length} {plan.warnings.length === 1 ? 'item' : 'items'} to review</summary>
        <ul className="ml-4 mt-2 list-disc space-y-1 text-xs">{plan.warnings.map(w => <li key={w}>{w}</li>)}</ul>
      </details>}
      {map ? <Schematic wiring={plan} open={open} panel={(id,n)=>select(id,undefined,n)} floorLinks={floorLinks} busy={busy} edit={edit}/> :
        unit && plan.signals ? <SignalPanel key={JSON.stringify([unit.id,portId])} unit={unit} plan={plan.signals}
          onEdit={edit} busy={busy} floorLinks={floorLinks} onOpen={open} portId={portId}/> :
        panel && <Panel key={panel.deviceId} plan={plan} initialSocket={initialSocket} floorLinks={floorLinks} panel={panel} onUpdate={onUpdate} busy={busy} editing={editing}
        setEditing={value => setEditingPanel(value ? panel.deviceId : null)} />}
    </div>
  );
}
