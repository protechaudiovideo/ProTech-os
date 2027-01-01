import { useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import type { WiringPanel, WiringPlan, WiringSocket } from '@shared/rack-wiring';
import { pathMax, pathProblem, traceSocket, type WiringPath, type WiringPathEdit } from '@shared/wiring-paths';

type Props = {
  plan: WiringPlan;
  panel: WiringPanel;
  socket: WiringSocket;
  busy: boolean;
  onSave?: (edit: WiringPathEdit) => Promise<unknown> | void;
};
type Draft = WiringPath & { feed?: string };
type Field = [keyof Draft, string, string];
const powerFields: Field[] = [
  ['feed','Feed for this power unit','UPS A · Outlet 4'],
  ['adapter','Power adapter','Streaming player adapter'],
];
const networkFields: Field[] = [
  ['feed','Upstream for this panel','Router · LAN 1'],
  ['injector','PoE injector','Injector in media rack'],
  ['patch','Patch position','Panel A · 12'],
  ['run','Cable run','Living room CAT6'],
  ['jack','Room jack','Living room · West wall 2'],
];

export function WiringPathEditor({ plan, panel, socket, busy, onSave }: Props) {
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState('');
  const editButton = useRef<HTMLButtonElement>(null);
  const id = useId();
  if (!socket.sourceKey) return null;
  const trace = traceSocket(plan,panel,socket);
  const fields = panel.kind === 'power' ? powerFields : networkFields;
  const current: Draft = { ...socket.path, feed:panel.feed };
  const changed = draft && fields.some(([k]) => (draft[k]?.trim() || '') !== (current[k] || ''));
  const finish = () => {
    setDraft(undefined);
    setError('');
    requestAnimationFrame(() => editButton.current?.focus());
  };
  async function save() {
    if (!onSave || !draft || busy || !changed) return;
    const path: NonNullable<WiringPathEdit['path']> = {};
    for (const [key] of fields) {
      const value = draft[key]?.trim();
      if (key === 'feed') {
        if (value !== panel.feed) path.feed = value || null;
      } else if (value) path[key] = value;
    }
    const edit = { deviceId: panel.deviceId, number: socket.number, path: Object.keys(path).length ? path : null };
    const problem = pathProblem(plan, edit);
    if (problem) { setError(problem); return; }
    try { await onSave(edit); finish(); }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not save this route. Try again.'); }
  }
  return <details className="min-w-0 [overflow-wrap:anywhere]" onKeyDown={e => {
    if (draft && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!busy) finish(); }
  }}>
    <DisclosureSummary density="inline" data-tap="inline" data-testid="wiring-path"
      aria-label={'Trace route for ' + socket.label} className="pb-1.5 text-sm font-semibold">
      <span aria-live="polite">{socket.label}</span>
    </DisclosureSummary>
    {draft && onSave ? <form data-wiring-path-draft="" className="space-y-3 py-2" onSubmit={e => { e.preventDefault(); void save(); }}>
      <p className="text-small text-muted-foreground">Use the exact labels. Leave unknown steps blank.</p>
      {fields.map(([key, label, placeholder]) => <FieldStack key={key}>
        <label htmlFor={id + key} className="text-small font-medium">{label}</label>
        <Input id={id + key} density="compact" disabled={busy} maxLength={pathMax} placeholder={placeholder}
          value={draft[key] ?? ''} onChange={e => { setError(''); setDraft({ ...draft, [key]: e.target.value }); }}/>
      </FieldStack>)}
      {panel.feed && draft.feed?.trim() !== panel.feed && <p className="text-small text-warn">This changes the feed for every connection on this panel.</p>}
      {error && <p className="text-small text-destructive" role="alert">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={finish}>Cancel</Button>
        <Button size="sm" type="submit" disabled={!changed || busy}>{busy ? 'Saving…' : 'Save route'}</Button>
      </div>
    </form> : <div className="space-y-2 py-2 text-small">
      <ol className="list-inside list-decimal space-y-1" aria-label="Cable route">
        {trace.steps.map((step,i) => <li key={i}>{step}</li>)}
      </ol>
      {trace.powerSteps && <p><strong>Panel power</strong> · {trace.powerSteps.join(' → ')}</p>}
      {trace.warnings.map(w => <p className="text-warn" key={w}>{w}</p>)}
      {onSave && <Button ref={editButton} size="sm" type="button" variant="ghost" tone="brand" disabled={busy}
        data-testid="edit-wiring-path" onClick={() => setDraft(current)}>Edit route</Button>}
    </div>}
  </details>;
}
