import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { ChoiceField } from '@/components/ui/choice-field';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { routeOptions, type RouteEdit } from '@shared/signal-routing';
import type { SignalPlan, Terminal } from '@shared/signal-types';

interface Props {
  plan: SignalPlan;
  selected: Terminal;
  busy: boolean;
  onSave?: (edit: RouteEdit) => Promise<void> | void;
}

export function RouteEditor({plan, selected, busy, onSave}: Props) {
  const route = routeOptions(plan,selected);
  if (!route) return null;
  const {current,options,issue,readOnly} = route;
  const active = options.find(o=>o.port.id === current?.input.port);
  const text = issue ? 'Needs review' : active?.port.label ?? 'Unconfirmed';
  const title = 'Video source · ' + text;
  if (!onSave || readOnly) return current
    ? <p className="text-small">{title} · {issue ?? active?.source}</p>
    : null;
  return <details data-testid="video-route" key={JSON.stringify([selected,current,issue])}>
    <DisclosureSummary>{title}</DisclosureSummary>
    <ConfirmSource output={selected} onSave={onSave} busy={busy} {...route}/>
  </details>;
}

function ConfirmSource({output, current, options, issue, onSave, busy}:
  NonNullable<ReturnType<typeof routeOptions>> & {
    output:Terminal; onSave:NonNullable<Props['onSave']>; busy:boolean;
  }) {
  const [choice,setChoice] = useState(issue ? '' : current?.input.port ?? '');
  const selected = options.find(o=>o.port.id === choice);
  const clear = choice === 'clear' && !!current;
  const valid = clear || (selected?.available && (issue || selected.port.id !== current?.input.port));
  const input = selected ? {unit:output.unit,port:selected.port.id} : null;
  return <div className="space-y-2 text-small">
    {issue && <p className="text-warn">{issue}</p>}
    {!options.length
      ? <p className="text-muted-foreground">Connect a video input to record the route.</p>
      : !options.some(o=>o.available) &&
        <p className="text-muted-foreground">Check the paired output, locked cables and signal path.</p>}
    {(!!options.length || !!current) && <>
      <label className={fieldLabelClass}>Input feeding this output
        <ChoiceField className="w-full" aria-label="Input feeding this output" value={choice}
          disabled={busy} onChange={e=>setChoice(e.target.value)}>
          <option value="">Choose a connected input</option>
          {options.map(o=><option key={o.port.id} value={o.port.id} disabled={!o.available}>
            {o.port.label} · {o.source}
          </option>)}
          {current && <option value="clear">Clear this route</option>}
        </ChoiceField>
      </label>
      {selected && <p>From {selected.source} · {selected.sourcePort}</p>}
      <p className="text-muted-foreground">
        {clear ? 'Both cables stay connected.' : 'Check the device first. This records its routing without changing any settings.'}
      </p>
      <div className="flex justify-end">
        <Button type="button" variant={clear?'destructive':'secondary'} size="sm" disabled={busy || !valid}
          onClick={()=>void onSave({route:output,input})}>{clear?'Clear route':'Confirm route'}</Button>
      </div>
    </>}
  </div>;
}
