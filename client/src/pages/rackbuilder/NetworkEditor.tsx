import { useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { LayoutRow } from '@/components/ui/layout-stack';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { WiringPlan } from '@shared/rack-wiring';
import { networkChoices, networkNote, networkPartner, networkPeer,
  type NetworkDevice, type NetworkEdit, type NetworkEnd } from '@shared/network-ports';
import { DestinationSearch } from './DestinationSearch';
import type { SignalUnit } from '@shared/signal-types';
import { TerminalFace } from './TerminalFace';
import { portDrawing, targetKey } from './port-drawing';
import { NetworkConnectors } from './NetworkConnectors';

interface Props {
  plan: WiringPlan;
  busy: boolean;
  onChange?: (edit: NetworkEdit) => Promise<unknown>;
}

type AssignmentProps = Props & { end: NetworkEnd; summary?: ReactNode; compact?:boolean };
const endId = (end: NetworkEnd) => JSON.stringify([end.unit, end.port]);

// A switch and a single-device drawing edit the same connection from either end.
// Discard the draft if another port is selected or the saved peer changes.
export function NetworkAssignment(props: AssignmentProps) {
  const peer = networkPeer(props.plan, props.end);
  return <Assignment key={JSON.stringify([endId(props.end), peer && endId(peer)])} {...props} peer={peer}/>;
}

function Assignment({ plan, end, peer, summary, compact, onChange, busy }: AssignmentProps & {peer?: NetworkEnd}) {
  const [mode, setMode] = useState<'edit' | 'disconnect'>();
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const choices = onChange ? networkChoices(plan, end).map(option => ({...option, id: endId(option.end)})) : [];
  const target = choices.find(option => option.id === value);
  const partner = networkPartner(plan, end);
  const reset = () => { setMode(undefined); setValue(''); setError(''); };
  const save = async (target: NetworkEnd | null) => {
    if (!onChange || busy || (!target && !peer)) return;
    setError('');
    try {
      await onChange({ network: end, target });
      reset();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the connection. Try again.');
    }
  };
  if (!summary && (!onChange || (!peer && !choices.length))) return null;
  return <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]" data-testid="network-assignment">
    {(summary || !mode) && <LayoutRow wrap={compact ?? false} className={compact ? "justify-end @max-[17rem]:gap-1" : "justify-between"}>
      {summary}
      {onChange && !mode && (peer || choices.length > 0) &&
        <Button {...(compact ? {variant:'ghost',inset:'tight',tone:'brand'} as const : {size:'sm'} as const)}
          type="button" disabled={busy} onClick={() => setMode(choices.length ? 'edit' : 'disconnect')}>
          {peer ? choices.length ? 'Change' : 'Disconnect' : 'Assign'}
        </Button>}
    </LayoutRow>}
    {!compact && onChange && !peer && !choices.length && <p className="text-small text-muted-foreground">No compatible free port.</p>}
    {onChange && mode === 'edit' && <form className="space-y-2" onSubmit={e => {
      e.preventDefault();
      if (target) void save(target.end);
    }}>
      <DestinationSearch options={choices} value={value} disabled={busy} onChange={id => { setValue(id); setError(''); }}/>
      {target && <p className="text-small">{[target.label, target.detail].filter(Boolean).join(' · ')}</p>}
      {peer && target && <p className="text-small text-warn">Replaces {partner ?? 'the current connection'}.</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {peer && <Button type="button" variant="ghost" className="mr-auto" disabled={busy}
          onClick={() => { setError(''); setMode('disconnect'); }}>Disconnect</Button>}
        <Button type="button" variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>
        <Button type="submit" disabled={busy || !target}>Save</Button>
      </div>
    </form>}
    {onChange && mode === 'disconnect' && peer && <div className="flex flex-wrap items-center justify-end gap-2">
      <span className="mr-auto text-small">Disconnect {partner ?? 'this cable'}?</span>
      <Button type="button" variant="ghost" disabled={busy} onClick={reset}>Cancel</Button>
      <Button type="button" variant="destructive" disabled={busy} onClick={() => void save(null)}>Confirm</Button>
    </div>}
    {error && <p role="alert" className="text-small text-destructive">{error}</p>}
  </div>;
}

export function NetworkEditor({ plan, device, initialPort, busy, onChange, signals, onSignal }: Props & {
  device: NetworkDevice; initialPort?: string; signals?:SignalUnit; onSignal:(id:string)=>void;
}) {
  const [selected, select] = useState(initialPort);
  const details = useRef<HTMLDivElement>(null);
  const { profile } = device;
  const port = profile.ports.find(p => p.id === selected) ?? profile.ports[0];
  if (!port) return null;
  // Camera banks are a separate, PoE-limited panel on supported recorders.
  // Use those same assignments on the detailed drawing, never a second LAN.
  const bank = plan.panels.find(p=>p.cameraOnly && p.sourceKey===device.key);
  const resolve = (p:typeof port) => ({unit:device.key, port:
    p.id.startsWith('camera-') && bank?.sockets.some(s=>s.number===p.number) ? 'socket-'+p.number : p.id});
  const end = resolve(port);
  const reference = port.reference && end.port===port.id;
  const partner = networkPartner(plan, end);
  const unit = plan.signals?.units.find(u => device.deviceId ? u.placementId === device.deviceId : u.sourceKey === device.key);
  const drawing = signals && portDrawing(signals,profile);
  const face = profile.positionUnknown ? undefined : port.face ?? profile.face;
  const media = port.format?.toUpperCase() ?? { copper: 'RJ45', serial: 'RJ45 · dedicated link', coax: 'Coax', fiber: 'Fiber' }[port.media];
  const speed = port.speed && (port.speed >= 1000 ? port.speed / 1000 + ' Gbps' : port.speed + ' Mbps');
  const notes = new Set([port.note, networkNote(plan, end)]);
  return <div className="min-w-0 space-y-2 [overflow-wrap:anywhere]" data-testid="network-editor">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-semibold">{profile.ports.some(p => p.media === 'serial') ? 'Device connections' : 'Network connections'}</h3>
      {profile.source && <a className="text-small text-brand" aria-label={'Manufacturer documentation for ' + profile.model} href={profile.source} target="_blank" rel="noreferrer">Source ↗</a>}
    </div>
    {signals && drawing?.targets.some(t=>t.kind==='network' && t.id===port.id) ?
      <TerminalFace unit={signals} drawing={drawing} disabled={busy} selected={'network:'+port.id}
        onSelect={t=>t.kind==='network'?select(t.id):onSignal(targetKey(t))}/> :
      profile.source && <NetworkConnectors unit={unit} profile={profile} selected={port.id} disabled={busy} onSelect={select}/>}
    <div ref={details} className="space-y-2 border-y py-2">
      <NetworkAssignment plan={plan} end={end} busy={busy} onChange={reference ? undefined : onChange}
        summary={<div className="min-w-0">
          <div className="font-semibold text-brand">{port.label}</div>
          {profile.source && <div className="text-small text-muted-foreground">{[face, media, speed].filter(Boolean).join(' · ')}</div>}
          <p aria-live="polite">{partner || (reference ? 'Reference only' : 'Unassigned')}</p>
        </div>}/>
      {Array.from(notes, note => note && <p key={note} className="text-small text-muted-foreground">{note}</p>)}
    </div>
    <div className="divide-y">
      {profile.ports.map(p => {
        const connected = networkPartner(plan, resolve(p));
        return <Button key={p.id} type="button" surface="item" size="sm" disabled={busy}
          data-testid={'network-port-' + p.id} aria-pressed={p.id === port.id}
          onClick={() => { select(p.id); details.current?.scrollIntoView({ block: 'nearest' }); }}
          className="group flex w-full items-center gap-3 whitespace-normal text-left">
          <span className="w-1/3 shrink-0 font-semibold group-aria-pressed:text-brand">{p.label}</span>
          <span className={cn('min-w-0 flex-1', !connected && 'text-muted-foreground')}>
            {connected || (p.reference && p.id===resolve(p).port ? 'Reference only' : 'Unassigned')}
          </span>
          <ChevronRight className="shrink-0 text-muted-foreground"/>
        </Button>;
      })}
    </div>
  </div>;
}
