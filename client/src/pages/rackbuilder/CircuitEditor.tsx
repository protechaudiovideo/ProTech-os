import { useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ChoiceField } from '@/components/ui/choice-field';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { Input } from '@/components/ui/input';
import { fieldStackClass } from '@/components/ui/kit-styles';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import type { SignalLink, SignalPlan, Terminal } from '@shared/signal-types';
import { choices, describe, protectedLink, resolve, same } from '@shared/signal-wiring';
import {
  assessCircuit, circuitModes, circuitSummary, MAX_DROPS, nominalLoad, outputRating, roleNames, sonosRoles, tapOptions,
  type SignalCircuit,
} from '@shared/signal-circuit';

interface Props {
  plan: SignalPlan;
  link: SignalLink;
  busy: boolean;
  onSave?: (circuit: SignalCircuit | null) => Promise<unknown> | void;
}
type Mode = SignalCircuit['mode'];

export function CircuitEditor(props: Props) {
  const { plan, link, onSave } = props;
  const source = resolve(plan,link.from);
  const modes = source && circuitModes(source.port);
  if (!source || !modes?.length) return null;
  const canEdit = onSave && !protectedLink(link) && !source.unit.peer?.locked;
  if (!canEdit && !link.circuit) return null;
  // Reset the draft when the user selects a different output or a save
  // returns a changed circuit. Keep an unsaved draft on validation errors.
  return <CircuitForm key={JSON.stringify([link.from,link.to,link.circuit])} {...props}
    modes={modes} onSave={canEdit ? onSave : undefined}/>;
}

function CircuitForm({ plan, link, onSave, busy, modes }: Props & { modes: Mode[] }) {
  const container = useRef<HTMLDetailsElement>(null);
  const source = resolve(plan,link.from)!;
  const [mode,setMode] = useState<Mode | undefined>(link.circuit?.mode ?? (modes.length === 1 ? modes[0] : undefined));
  const roles = sonosRoles(source.unit,source.port);
  const [zone,setZone] = useState(link.circuit?.zone ?? '');
  const [role,setRole] = useState(link.circuit?.role);
  const [limit,setLimit] = useState(link.circuit?.limit);
  const [drops,setDrops] = useState<SignalCircuit['drops']>(link.circuit?.drops ?? [{ terminal:link.to }]);
  const [error,setError] = useState('');
  const [clearing,setClearing] = useState(false);
  const [open,setOpen] = useState(false);
  const parallel = mode === 'parallel';
  const rating = mode && outputRating(source.unit,source.port,mode);
  const draft = mode && { mode, ...(zone.trim() && {zone:zone.trim()}), ...(role && {role}),
    ...(limit !== undefined && {limit}), drops };
  const check = draft && assessCircuit(plan,link,draft);
  const options = open && onSave && mode && drops.length < MAX_DROPS && source.unit.label !== 'Origin SUBA150'
    ? choices(plan,link.from).filter(({unit,port}) => port.direction === 'in' && !drops.some(d =>
      same(d.terminal,{unit:unit.id,port:port.id}))) : [];
  const save = async (circuit: SignalCircuit | null) => {
    if (!onSave || busy) return;
    setError('');
    try {
      await onSave(circuit);
      if (container.current) container.current.open = false;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the circuit. Try again.');
    }
  };
  const cancel = () => {
    setMode(link.circuit?.mode ?? (modes.length===1 ? modes[0] : undefined));
    setZone(link.circuit?.zone ?? '');
    setRole(link.circuit?.role);
    setLimit(link.circuit?.limit);
    setDrops(link.circuit?.drops ?? [{terminal:link.to}]);
    setClearing(false);
    setError('');
    if (container.current) {
      container.current.open = false;
      container.current.querySelector('summary')?.focus();
    }
  };
  const setValue = (index:number, value?:number) => {
    setDrops(drops.map((d,i) => i === index ? { terminal:d.terminal, value } : d));
  };

  return <details ref={container} onToggle={e=>setOpen(e.currentTarget.open)} data-testid="speaker-circuit">
    <DisclosureSummary data-tap="inline" density="inline" className="text-small" secondary={link.circuit && <span className="block text-balance">{circuitSummary(plan,link)}</span>}>
      Speaker circuit
    </DisclosureSummary>
    {open && <form className="@container pt-2 text-small" onSubmit={e=>{
      e.preventDefault();
      if (!clearing && draft && check && !check.error) void save(draft);
    }}>
      <LayoutStack space="related">
        {onSave && modes.length > 1 && <label className={fieldStackClass}>Line voltage
          <ChoiceField density="compact" aria-label="Line voltage" className="w-full min-w-0 truncate" required
            value={mode ?? ''} disabled={busy} onChange={e=>{
              setMode(e.target.value as Mode || undefined);
              setLimit(undefined);
              setDrops(drops.map(({terminal})=>({terminal})));
            }}>
            <option value="">Choose the installed voltage</option>
            {modes.map(m => <option key={m} value={m}>{m}</option>)}
          </ChoiceField>
        </label>}
        {mode && <>
          {onSave && roles.length > 0 && <div className="grid min-w-0 grid-cols-2 gap-2">
            <label className={fieldStackClass}>Sonos zone
              <Input density="compact" placeholder="Optional" maxLength={80} value={zone}
                disabled={busy} onChange={e=>setZone(e.target.value)}/>
            </label>
            <label className={fieldStackClass}>Output role
              <ChoiceField density="compact" className="w-full min-w-0 truncate" aria-label="Output role"
                value={role ?? ''} disabled={busy} onChange={e=>setRole((e.target.value || undefined) as SignalCircuit['role'])}>
                <option value="">Optional</option>
                {roles.map(r=><option key={r} value={r}>{roleNames[r]}</option>)}
              </ChoiceField>
            </label>
          </div>}
          {onSave && <label className={parallel ? 'grid min-w-0 grid-cols-2 items-center gap-2' : fieldStackClass}>
            {parallel ? 'Minimum load (Ω)' : 'Usable budget after reserve (W)'}
            <Input variant="decimal" type="number" inputMode="decimal" step="any" density="compact" disabled={busy}
              placeholder={parallel && rating ? rating + ' Ω minimum' : 'Unconfirmed'}
              value={limit ?? ''} onChange={e=>setLimit(e.target.value ? e.target.valueAsNumber : undefined)}/>
          </label>}
          {!parallel && rating && <p className="text-ink-muted">Rated output · {rating} W</p>}
          {drops.map(({terminal,value},i)=>{
            const unit = resolve(plan,terminal)?.unit;
            const known = parallel && unit ? nominalLoad(unit) : undefined;
            const taps = !parallel && unit ? tapOptions(unit,mode) : [];
            const name = 'Speaker ' + (i+1) + (parallel ? ' (Ω)' : ' tap (W)');
            const reading = value ?? known;
            return <LayoutStack key={JSON.stringify(terminal)} space="tight" className="border-t pt-2">
              <LayoutRow wrap={false}>
                <span className="min-w-0 flex-1">{describe(plan,terminal)}</span>
                {onSave && i>0 && <Button disabled={busy} type="button" size="inline" variant="link"
                  aria-label={'Remove speaker '+(i+1)} onClick={()=>setDrops(drops.filter((_,j)=>j!==i))}>Remove</Button>}
              </LayoutRow>
              {!onSave ? <p className="text-ink-muted">{name} · {reading ?? 'Unknown'}</p> :
                <label className="grid min-w-0 grid-cols-2 items-center gap-2">{name}
                  {taps.length ?
                    <ChoiceField density="compact" className="w-full min-w-0 truncate" aria-label={name}
                      disabled={busy} value={value ?? ''} onChange={e=>setValue(i,e.target.value ? Number(e.target.value) : undefined)}>
                      <option value="">Unknown</option>
                      {taps.map(t => <option key={t} value={t}>{t} W</option>)}
                    </ChoiceField> :
                    <Input type="number" inputMode="decimal" density="compact" step="any" variant="decimal" aria-label={name}
                      value={reading ?? ''} placeholder="Unknown" disabled={busy} readOnly={known !== undefined && reading === known}
                      onChange={e=>setValue(i,e.target.value ? e.target.valueAsNumber : undefined)}/>}
                </label>}
            </LayoutStack>;
          })}
          {options.length > 0 && <label className={fieldStackClass}>Add speaker
            <ChoiceField density="compact" className="w-full min-w-0 truncate" aria-label="Add speaker"
              value="" disabled={busy} onChange={e=>{
                if (!e.target.value) return;
                const terminal = JSON.parse(e.target.value) as Terminal;
                setDrops([...drops,{terminal}]);
              }}>
              <option value="">Choose a free speaker input</option>
              {options.map(({unit,port})=>{
                const key = JSON.stringify({unit:unit.id,port:port.id});
                return <option key={key} value={key}>{unit.name} · {port.label}</option>;
              })}
            </ChoiceField>
          </label>}
          <div aria-live="polite">
            <p className="text-balance font-medium">{check?.summary}</p>
            {check?.error && <p className="text-danger">{check.error}</p>}
            {check?.review && <p className="text-warn">Needs verification · {check.review}</p>}
          </div>
          <p className="text-ink-muted">{roles.length ? 'Check speaker ratings and confirm the zone and role in Sonos.' : parallel ? 'Check amplifier mode and speaker ratings on site.' :
            'Confirm voltage, installed taps and shared power on site.'}</p>
        </>}
        {error && <p role="alert" className="text-danger">{error}</p>}
        {onSave && (clearing ? <>
          <p>Clear the load settings and extra speakers? The original cable stays connected.</p>
          <LayoutRow className="justify-end">
            <Button type="button" disabled={busy} size="sm" variant="ghost" onClick={()=>setClearing(false)}>Cancel</Button>
            <Button type="button" disabled={busy} size="sm" variant="destructive" onClick={()=>void save(null)}>Confirm</Button>
          </LayoutRow>
        </> : <LayoutRow className="justify-end">
          {link.circuit && <Button size="inline" variant="link" type="button" disabled={busy}
            onClick={()=>setClearing(true)}>Clear circuit</Button>}
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={cancel}>Cancel</Button>
          <Button size="sm" type="submit" disabled={busy || !draft || !!check?.error}>Save circuit</Button>
        </LayoutRow>)}
      </LayoutStack>
    </form>}
  </details>;
}
