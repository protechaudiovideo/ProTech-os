import { useState } from 'react';
import { Copy, Send } from 'lucide-react';
import type { ConduitPlan } from '@shared/conduit/plan';
import { materialList, runSchema, type Run } from '@shared/conduit/engine';
import { conduits } from '@shared/conduit/profiles';
import { Button } from '@/components/ui/button';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { FieldStack } from '@/components/ui/field-stack';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { inches } from './FillResult';

function itemText(group: ReturnType<typeof materialList>['groups'][number]) {
  const unit = conduits.find(c => c.id === group.type)?.flexible ? 'roll' : 'piece';
  const product = (group.type === 'custom' ? '' : inches(group.size) + ' ') + group.name;
  return [product, group.pieces + ' × ' + group.stockFt + ' ft ' + unit + (group.pieces === 1 ? '' : 's'), group.lengthFt + ' ft total'];
}

export function MaterialList({ run, runs, edit, plan, busy, dirty, handoff }: {
  run: Run; runs: Run[]; edit?: (patch: Partial<Run>) => void; plan?: ConduitPlan;
  busy: boolean; dirty: boolean; handoff: (action: 'queue' | 'cancel') => void;
}) {
  const [copied, setCopied] = useState('');
  const isRoll = conduits.find(c => c.id === run.type)?.flexible;
  const total = (run.lengthFt || 0) + (run.heightFt || 0);
  const valid = runs.every(r => runSchema.safeParse(r).success);
  const list = valid && materialList(runs);
  const fields = [
    ['lengthFt', 'Length (ft)'], ['heightFt', 'Rise (ft)'], ['stockFt', isRoll ? 'Roll (ft)' : 'Piece (ft)'],
  ] as const;
  const assumption = list && list.groups.some(g => conduits.find(c => c.id === g.type)?.flexible)
    ? 'Rolls keep runs continuous. Rigid pieces reuse offcuts.'
    : 'Minimum assuming reusable offcuts.';
  const summary = list && list.groups.map(g => itemText(g).join(' · ')).join('\n');
  async function copy() {
    if (!summary) return;
    try {
      await navigator.clipboard.writeText([plan?.name ?? 'Conduit', summary, assumption + ' Review only.'].join('\n'));
      setCopied('Copied');
    } catch { setCopied('Select the list to copy it.'); }
  }

  return <details data-testid="conduit-materials">
    <DisclosureSummary secondary={total > 0 ? Number(total.toFixed(4)) + ' ft this run' : 'Optional'}>Length &amp; materials</DisclosureSummary>
    <LayoutStack className="pt-1">
      <div className="grid grid-cols-3 items-end gap-2">
        {fields.map(([field, label]) => <FieldStack key={field}>
          <Label htmlFor={field} className="text-small">{label}</Label>
          <Input id={field} disabled={!edit} type="number" min={field === 'stockFt' ? 0.0001 : 0} max={1000000}
            inputMode="decimal" step="any" placeholder={field === 'stockFt' ? 'Size' : '0'}
            value={run[field] ?? ''} onChange={e => edit?.({ [field]: e.target.value === '' ? undefined : e.target.valueAsNumber })} />
        </FieldStack>)}
      </div>
      <p className="text-small text-ink-muted">Enter the conduit path once. Add a rise or drop only if the length excludes it.</p>
      {!list ? <p className="text-small text-danger">Check names, dimensions and quantities before totaling runs.</p> : <>
        {list.groups.length > 0 && <>
          <LayoutRow className="justify-between">
            <h3 className="text-heading">All runs</h3>
            {list.complete && <Button size="inline" variant="link" onClick={copy}><Copy />Copy list</Button>}
          </LayoutRow>
          {copied && <span className="text-small" role="status">{copied}</span>}
          <div data-testid="conduit-stock" className="divide-y divide-line">
            {list.groups.map((g, i) => {
              const [name, pieces, feet] = itemText(g);
              return <div key={i} className="py-1">
                <LayoutRow className="justify-between text-body"><strong>{name}</strong><strong>{pieces}</strong></LayoutRow>
                <p className="text-small text-ink-muted [overflow-wrap:anywhere]">{feet} · {g.runs.join(', ')}</p>
              </div>;
            })}
          </div>
          <p className="text-small text-ink-muted">{assumption} Check stock lengths before ordering.</p>
        </>}
        {list.missing.length > 0 && <p className="text-small text-ink-muted [overflow-wrap:anywhere]">
          Excluded until complete · {list.missing.map(m => m.name + ' needs ' +
            [m.cables && 'cables', m.length && 'length', m.stock && 'stock size', m.longerRoll && 'a longer roll'].filter(Boolean).join(' and ')).join(' · ')}
        </p>}
      </>}
      {plan?.canHandoff && <>
        {!plan.queued && <Button data-testid="conduit-queue" variant="secondary" className="sm:self-start" disabled={busy || dirty || !!plan.handoffBlockers.length}
          onClick={() => handoff('queue')}><Send />Send to GrokBot for review</Button>}
        {plan.queued && <Button variant="outline" disabled={busy || dirty} data-testid="conduit-cancel" onClick={() => handoff('cancel')}>Cancel review</Button>}
        <p className="text-small text-ink-muted">
          {dirty ? 'Save changes before sending. ' : plan.handoffBlockers.length ? plan.handoffBlockers.join(' ') + ' ' : ''}
          GrokBot can check stock and prepare purchasing. Ordering requires separate approval.
        </p>
      </>}
      {!plan && <p className="text-small text-ink-muted">Open a project to save this list and request purchasing review.</p>}
    </LayoutStack>
  </details>;
}
