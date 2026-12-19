import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, Cable, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { faceplateNote, loadSummary, socketName, socketRows, swapWiring, type WiringPanel, type WiringPlan, type WiringSocket, type WiringSwap } from '@shared/rack-wiring';

interface Props {
  plan: WiringPlan;
  initialDeviceId?: string;
  onSwap?: (swap: WiringSwap) => void;
}

function Jack({ panel, socket }: { panel: WiringPanel; socket: WiringSocket }) {
  const n = socket.number;
  const rotation = panel.layout === 'wb8' ? 90 : panel.layout === 'wb12' || panel.layout === 'wb6' ? [180, -90, 90, 0][Math.floor((n - 1) / 3)] : 0;
  return panel.kind === 'power' ? (
    <svg className="size-7" viewBox="0 0 32 32" style={{ transform: 'rotate(' + rotation + 'deg)' }} aria-hidden>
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

function Panel({ panel, plan, onSwap }: Props & { panel: WiringPanel }) {
  const [number, setNumber] = useState(1);
  const [moving, setMoving] = useState(false);
  const [destination, setDestination] = useState(0);
  const grid = useRef<HTMLDivElement>(null);
  const socket = panel.sockets.find(s => s.number === number) ?? panel.sockets[0];
  const rows = socketRows(panel);
  const power = panel.kind === 'power';
  const spares = panel.sockets.filter(s => !s.sourceKey && !s.reserved).length;
  const swap = { deviceId: panel.deviceId, from: socket.number, to: destination };
  const canMove = !!onSwap && !!socket.sourceKey && !socket.reserved;
  const selecting = canMove && moving;
  const choose = (n: number) => {
    setNumber(n);
    setMoving(false);
    setDestination(0);
  };
  useEffect(() => {
    const board = grid.current;
    const item = board?.querySelector<HTMLButtonElement>('[aria-pressed="true"]');
    if (board && item) board.scrollLeft = item.offsetLeft - (board.clientWidth - item.clientWidth) / 2;
  }, [number]);
  return (
    <div data-testid="wiring-panel" className="min-w-0">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1 text-xs text-muted-foreground">
        <span>{panel.layout === 'schematic' ? 'Number guide · verify layout' : (panel.face ?? '') + ' view'} · {spares} spare</span>
        <span>{loadSummary(panel)}</span>
      </div>
      <div className={cn("rounded-xl bg-zinc-900 p-1.5 text-white shadow-sm", rows.length <= 4 && "sticky top-0 z-[1]")}>
        <div ref={grid} className="relative overflow-x-auto rounded-lg">
          <div className="grid w-full gap-y-1" style={{ gridTemplateColumns: 'repeat(' + rows[0].length + ', minmax(' + (power ? '37' : '26') + 'px, 1fr))' }}>
            {rows.flat().map(s =>
              <button type="button" key={s.number} onClick={() => choose(s.number)} data-testid={'socket-' + s.number}
                aria-pressed={s.number === socket.number} aria-label={socketName(panel, s) + ', ' + s.label}
                className={cn('flex min-h-11 flex-col items-center justify-center gap-0.5 rounded-md px-0.5 py-1 text-xs font-semibold tabular-nums outline-offset-[-2px]',
                  s.number === socket.number ? 'bg-blue-500 text-white' : s.reserved ? 'text-amber-300' : s.sourceKey ? 'text-emerald-300' : 'text-zinc-400')}>
                <Jack panel={panel} socket={s} />{s.number}
              </button>)}
          </div>
        </div>
        <div aria-live="polite" className="mt-1 flex min-h-9 items-center gap-2 border-t border-white/15 px-2 pt-1 text-[13px]">
          <span className="shrink-0 font-medium text-zinc-300">{socketName(panel, socket)}</span>
          <span className="min-w-0 flex-1 break-words font-semibold">{socket.label}</span>
          {canMove && <button type="button" className="flex min-h-10 shrink-0 items-center gap-1 text-blue-200"
            aria-expanded={selecting} onClick={() => { setMoving(!moving); setDestination(0); }}>
            <ArrowLeftRight className="size-4" />{moving ? 'Cancel' : 'Move'}
          </button>}
        </div>
        {selecting && <div className="flex gap-2 p-1">
          <select className="min-h-10 min-w-0 flex-1 rounded-lg bg-zinc-800 px-2 text-base text-white" aria-label="Move to" value={destination}
            onChange={e => setDestination(Number(e.target.value))}>
            <option value="0">Move or swap with…</option>
            {panel.sockets.map(s => s.number !== socket.number && !s.reserved &&
              <option key={s.number} value={s.number} disabled={!swapWiring(plan, { ...swap, to: s.number })}>{s.number} · {s.label}</option>)}
          </select>
          <Button size="sm" disabled={!swapWiring(plan, swap)} onClick={() => {
            onSwap?.(swap);
            choose(destination);
          }}>Apply</Button>
        </div>}
      </div>
      {panel.faceplate && <p className="mt-2 text-xs text-muted-foreground">{faceplateNote(panel)}</p>}
      {panel.sfp != null && <p className="mt-2 text-xs text-muted-foreground">{panel.sfp} additional SFP uplinks reserved for optics.</p>}
      {panel.cameraOnly && <p className="mt-2 text-xs text-muted-foreground">Recorder camera ports only. Verify camera compatibility.</p>}
      <div className="mt-2 divide-y divide-border">
        {panel.sockets.map(s => (
          <button type="button" key={s.number} data-testid={'connection-' + s.number}
            onClick={() => choose(s.number)} aria-pressed={s.number === socket.number}
            className={cn('flex min-h-12 w-full items-center gap-3 rounded-md px-2 py-2 text-left text-sm', s.number === socket.number && 'bg-primary/10')}>
            <span className="w-16 shrink-0 text-xs font-semibold tabular-nums text-muted-foreground">{socketName(panel, s)}</span>
            <span className={cn('min-w-0 flex-1 break-words font-medium', !s.sourceKey && !s.reserved && 'text-muted-foreground')}>{s.label}</span>
            {s.watts != null && <span className="shrink-0 text-xs text-muted-foreground">{s.estimate && power ? 'W?' : (s.estimate ? '≈ ' : '') + s.watts + ' W'}</span>}
          </button>))}
      </div>
    </div>
  );
}

export function Wiring({ plan, initialDeviceId, onSwap }: Props) {
  const [deviceId, setDeviceId] = useState(initialDeviceId);
  const panel = plan.panels.find(p => p.deviceId === deviceId) ?? plan.panels[0];
  return (
    <div data-testid="wiring" className="min-w-0 space-y-3">
      {plan.panels.length > 1 ? (
        <label className="relative block">
          <select value={panel.deviceId} onChange={e => setDeviceId(e.target.value)} aria-label="Wiring device"
            className="h-11 w-full appearance-none truncate rounded-xl border border-border bg-background pl-3 pr-8 text-base font-medium">
            {(['network','power'] as const).map(kind => plan.panels.some(p => p.kind === kind) &&
              <optgroup key={kind} label={kind === 'power' ? 'Power' : 'Network'}>
                {plan.panels.filter(p => p.kind === kind).map(p => <option key={p.deviceId} value={p.deviceId}>{p.name}</option>)}
              </optgroup>)}
          </select>
          <ChevronDown className="pointer-events-none absolute right-3 top-3.5 size-4" />
        </label>
      ) : panel ? <h3 className="text-base font-medium">{panel.name}</h3> : (
        <div className="space-y-2 py-5 text-center text-sm text-muted-foreground">
          <Cable className="mx-auto size-7" />
          <p>Add a switch or PDU with a port or outlet count to see its connections.</p>
        </div>
      )}
      {!!plan.warnings.length && <details className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium">{plan.warnings.length} {plan.warnings.length === 1 ? 'item' : 'items'} to review</summary>
        <ul className="ml-4 mt-2 list-disc space-y-1 text-xs">{plan.warnings.map(w => <li key={w}>{w}</li>)}</ul>
      </details>}
      {panel && <Panel key={panel.deviceId} plan={plan} panel={panel} onSwap={onSwap} />}
    </div>
  );
}
