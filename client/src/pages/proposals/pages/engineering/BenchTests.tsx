import { DisclosureSummary } from '@/components/ui/disclosure';
import { Checkbox } from '@/components/ui/checkbox';
import { ChoiceField } from '@/components/ui/choice-field';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { EngineeringReview } from '@shared/engineering';
import type { BenchTask, BenchView, TestEquipment } from '@shared/engineering-tests';
import { get, post } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import './bench-tests.css';

const endpoint = '/api/engineering/tests';
const labels: Record<string, string> = {
  passed: 'Passed',
  failed: 'Failed',
  partial: 'Partial',
  unable: 'Unable to test',
  redesigned: 'Redesign verified',
};
const name = (e: TestEquipment) => [e.manufacturer, e.model || e.sku, e.name, e.location].filter(Boolean).join(' · ');
type Save = (input: Record<string, unknown>) => void;
function submit(fn: (v: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    fn(new FormData(event.currentTarget));
  };
}

function NewTest({ review, save, room }: { review: EngineeringReview; save: Save; room?: string }) {
  const [steps, set] = useState(1);
  return (
    <details className="bench-create">
      <DisclosureSummary density="row">Add equipment test</DisclosureSummary>
      <form
        onSubmit={submit((v) =>
          save({
            quoteId: review.context.quoteId,
            quoteRevision: review.context.quoteRevision,
            title: v.get('title'),
            lineIds: v.getAll('line'),
            critical: v.get('due') === 'critical',
            steps: Array.from({ length: steps }, (_, i) => ({
              action: v.get('step' + i),
              expected: v.get('expect' + i),
            })),
          }),
        )}
      >
        <label>
          Required behavior
          <Input required name="title" maxLength={160} placeholder="Play the Control4 source in the remote room" />
        </label>
        <label>
          Due
          <ChoiceField name="due">
            <option value="critical">Before presentation · critical</option>
            <option value="later">On receipt · before installation</option>
          </ChoiceField>
        </label>
        <fieldset>
          <legend>Equipment needed</legend>
          {review.context.lines
            .filter((l) => l.selected && (!room || (l.location.trim() || 'Whole project') === room))
            .map((l) => (
              <label key={l.id} className="bench-check">
                <Checkbox name="line" value={l.id} />
                {l.quantity} × {name(l)}
              </label>
            ))}
        </fieldset>
        {Array.from({ length: steps }, (_, i) => (
          <div className="bench-pair" key={i}>
            <label>
              Step {i + 1}
              <Input name={'step' + i} required />
            </label>
            <label>
              Expected result
              <Input name={'expect' + i} required />
            </label>
          </div>
        ))}
        <div className="bench-actions">
          {steps < 12 && (
            <Button type="button" variant="outline" onClick={() => set(steps + 1)}>
              Add step
            </Button>
          )}
          {steps > 1 && (
            <Button type="button" variant="outline" onClick={() => set(steps - 1)}>
              Remove last step
            </Button>
          )}
          <Button type="submit">Create test</Button>
        </div>
      </form>
    </details>
  );
}

type Panel = { task: BenchTask; view: BenchView; save: Save };
function Supply({ task, view, save, e }: { e: TestEquipment } & Panel) {
  const line = task.availability.find((l) => l.lineId === e.id)!;
  const need = e.quantity - line.available;
  const equipment = task.units.filter((u) => u.lineId === e.id && !u.disposition);
  const orders = task.orders.filter((o) => o.lineId === e.id);
  const open = orders.some((o) => !['declined', 'closed', 'received'].includes(o.status));
  return (
    <div className="bench-item">
      <strong>
        {e.quantity} × {name(e)}
      </strong>
      <div className="bench-meta">
        {line.available} available · {line.received} received for job
        {line.pickup && need > 0 ? ' · Check pickup and confirm the received quantity in Purchasing.' : ''}
      </div>
      {view.editor && need > 0 && !task.stale && !task.resolved && !open && (
        <details>
          <DisclosureSummary density="row">Find equipment</DisclosureSummary>
          <p>
            {view.inventory
              ? line.stock.length
                ? line.stock.map((s) => s.name + ' · ' + s.free + ' free').join(' / ')
                : 'No matching free stock found.'
              : 'Ask Inventory to check stock and existing reservations.'}
          </p>
          <p>
            Check the model, demo units and loaners before requesting a purchase. Checking out stock deducts it from
            Inventory.
          </p>
          <form
            onSubmit={submit((v) =>
              save({
                action: 'reserve',
                lineId: e.id,
                quantity: Number(v.get('quantity')),
                source: v.get('stock') ? 'stock' : 'loaner',
                reference: v.get('stock') || v.get('reference'),
              }),
            )}
          >
            <label>
              Confirmed source
              <ChoiceField name="stock">
                <option value="">Demo or loaner</option>
                {line.stock
                  .filter((s) => s.free)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </ChoiceField>
            </label>
            <label>
              Loaner reference or contact
              <Input name="reference" />
            </label>
            <label>
              Quantity on hand
              <Input name="quantity" type="number" min="1" max={need} defaultValue={need} required />
            </label>
            <Button type="submit" variant="outline">Confirm availability</Button>
          </form>
          {view.buyer && view.purchaseHold && <p role="status">{view.purchaseHold}</p>}
          {view.buyer && !view.purchaseHold && (
            <details>
              <DisclosureSummary density="row">Request a test purchase</DisclosureSummary>
              <p>
                Each cart needs the signed-in company owner’s approval. This internal request sends nothing to the vendor.
              </p>
              <form
                onSubmit={submit((v) =>
                  save({
                    action: 'request',
                    lineId: e.id,
                    quantity: Number(v.get('quantity')),
                    vendor: v.get('vendor'),
                    totalCents: Math.round(Number(v.get('total')) * 100),
                    terms: v.get('terms'),
                    returnBy: v.get('returnBy'),
                    purpose: v.get('purpose'),
                  }),
                )}
              >
                <label>
                  Vendor
                  <Input name="vendor" required />
                </label>
                <div className="bench-pair">
                  <label>
                    Quantity
                    <Input name="quantity" type="number" min="1" max={need} defaultValue={need} required />
                  </label>
                  <label>
                    Total including tax and freight ($)
                    <Input name="total" type="number" step=".01" min=".01" required />
                  </label>
                </div>
                <label>
                  Purpose and availability checks
                  <Input name="purpose" required />
                </label>
                <label>
                  Payment and return terms
                  <Input name="terms" required />
                </label>
                <label>
                  Return by
                  <Input name="returnBy" type="date" required />
                </label>
                <Button type="submit" variant="outline">Request approval</Button>
              </form>
            </details>
          )}
        </details>
      )}
      {orders.map((o) => {
        const order = (decision: string, extra = {}) => save({ action: 'order', orderId: o.id, decision, ...extra });
        return (
          <details key={o.id} open={!['closed', 'declined'].includes(o.status)}>
            <DisclosureSummary density="row">
              Test order · {o.status} · {o.vendor}
            </DisclosureSummary>
            <p>
              {o.quantity} × {e.model || e.name} · ${(o.totalCents / 100).toFixed(2)} total · Return by {o.returnBy}
            </p>
            <p>
              {o.purpose} · {o.terms} {o.placedRef && ' · ' + o.placedRef}
            </p>
            {o.approvalHold ? (
              <p role="status">{o.approvalHold}</p>
            ) : o.status === 'requested' && !view.purchaseOwner ? (
              <p>Waiting for the company owner to review this cart in Equipment tests.</p>
            ) : o.status === 'claimed' && !o.canRecordPlacement ? (
              <p>Only the buyer who claimed this cart can record the vendor order.</p>
            ) : null}
            <div className="bench-actions">
              {view.purchaseOwner && o.status === 'requested' && !o.approvalHold && (
                <Button type="button" variant="outline" onClick={() => order('approve')}>Approve exact cart</Button>
              )}
              {view.purchaseOwner && ['requested', 'approved', 'claimed'].includes(o.status) && (
                <Button type="button" variant="outline" onClick={() => order('decline')}>Decline cart</Button>
              )}
              {o.status === 'approved' && !o.approvalHold && (
                <Button type="button" variant="outline" onClick={() => order('claim')}>Claim for manual ordering</Button>
              )}
            </div>
            {o.canRecordPlacement && !o.approvalHold && (
              <form onSubmit={submit((v) => order('placed', { reference: v.get('reference') }))}>
                <label>
                  Vendor order number
                  <Input required name="reference" />
                </label>
                <Button type="submit" variant="outline">Record order placed externally</Button>
              </form>
            )}
            {o.status === 'placed' && (
              <form onSubmit={submit((v) => order('received', { quantity: Number(v.get('quantity')) }))}>
                <label>
                  Total physically received to date
                  <Input required name="quantity" type="number" min="1" max={o.quantity} />
                </label>
                <Button type="submit" variant="outline">Record receipt</Button>
              </form>
            )}
          </details>
        );
      })}
      {equipment.map((u) => (
        <details key={u.id}>
          <DisclosureSummary density="row">
            Reconcile {u.quantity} × {u.source}
          </DisclosureSummary>
          {u.source !== 'stock' && (view.buyer || u.source === 'loaner') && (
            <form
              onSubmit={submit((v) =>
                save({ action: 'dispose', unitId: u.id, disposition: 'returned', destination: v.get('reference') }),
              )}
            >
              <label>
                Return or handback reference
                <Input name="reference" required />
              </label>
              <Button type="submit" variant="outline">Record handback</Button>
            </form>
          )}
          {view.inventory && u.source !== 'loaner' && (
            <form
              onSubmit={submit((v) =>
                save({
                  action: 'dispose',
                  unitId: u.id,
                  disposition: 'stock',
                  destination: v.get('stock') || u.reference,
                }),
              )}
            >
              {u.source === 'order' && (
                <label>
                  Matching Inventory record
                  <ChoiceField name="stock" required>
                    <option value="">Choose stock location</option>
                    {line.stock.map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </ChoiceField>
                </label>
              )}
              <Button type="submit" variant="outline">Return to stock</Button>
            </form>
          )}
          {view.owner && u.source !== 'loaner' && line.itemId && task.outcome === 'passed' && !task.stale && (
            <Button type="button" variant="outline"
              onClick={() =>
                save({ action: 'dispose', unitId: u.id, disposition: 'allocated', destination: line.itemId })
              }
            >
              Approve allocation to job locker
            </Button>
          )}
        </details>
      ))}
    </div>
  );
}

function Test({ task: t, view, save }: Panel) {
  const ready = t.activeAt && (t.measurement || t.critical || t.equipment.every((e, i) => t.availability[i].available >= e.quantity));
  return (
    <details className="bench-row">
      <DisclosureSummary density="row" contentClassName="grid items-center grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-3">
        <span className={'bench-dot ' + (t.resolved ? 'done' : t.critical || t.outcome ? 'hold' : '')} />
        <span>
          <strong>{t.title}</strong>
          <span className="bench-meta">
            {t.label} · {t.assignedName || 'Unassigned'}
          </span>
        </span>
        <span className="bench-status max-sm:col-start-2">
          {t.stale && !t.resolved
            ? 'Design changed'
            : t.outcome
              ? labels[t.outcome]
              : ready
                ? t.measurement ? 'Ready to measure' : 'Ready to test'
                : 'Awaiting equipment'}
          <span className="bench-meta">
            {!t.resolved && (t.critical ? 'Presentation on hold' : t.measurement ? 'Before wire purchase' : 'Required before installation')}
          </span>
        </span>
      </DisclosureSummary>
      <div className="bench-body" key={t.revision}>
        {view.editor && (
          <div className="bench-actions">
            <a href={'/proposals/quotes/' + encodeURIComponent(t.quoteId) + '?tab=engineering'}>Open proposal</a>
            <label>
              Assigned to
              <ChoiceField value={t.assignee ?? ''} onChange={(e) => save({ action: 'assign', assignee: e.target.value })}>
                <option disabled value="">
                  Choose a tester
                </option>
                {view.people.map((u) => (
                  <option value={u.id} key={u.id}>
                    {u.name}
                  </option>
                ))}
              </ChoiceField>
            </label>
          </div>
        )}
        {!t.measurement && t.equipment.map((e) => (
          <Supply key={e.id} task={t} view={view} save={save} e={e} />
        ))}
        {t.steps.map((s, i) => (
          <div key={i}>
            <strong>
              {i + 1}. {s.action}
            </strong>
            <div className="bench-meta">Expected · {s.expected}</div>
          </div>
        ))}
        {t.outcome && !t.resolved && (
          <p>
            Retest or verify a redesign.{' '}
            {t.alternatives.join(' ') || 'Compare an alternative with documented support for this requirement.'}
          </p>
        )}
        {t.stale && !t.resolved && view.owner && (
          <form onSubmit={submit((v) => save({ action: 'redesign', note: v.get('note') }))}>
            <label>
              How did you verify that the revised design removes this requirement?
              <Textarea rows={2} name="note" required minLength={10} />
            </label>
            <Button type="submit" variant="outline">Confirm verified redesign</Button>
          </form>
        )}
        {t.canTest && !t.stale && (
          <details>
            <DisclosureSummary density="row">{t.measurement ? 'Record measurement' : t.outcome ? 'Record retest' : 'Record test'}</DisclosureSummary>
            <form
              onSubmit={submit((v) =>
                save({
                  action: 'result',
                  outcome: v.get('outcome'),
                  conditions: v.get('conditions'),
                  proof: v.get('proof') || undefined,
                  observations: v.getAll('observation'),
                }),
              )}
            >
              <label>
                {t.measurement ? 'Site and access conditions' : 'Conditions, firmware and setup'}
                <Textarea rows={2} name="conditions" required />
              </label>
              {t.steps.map((s, i) => (
                <label key={i}>
                  {t.measurement ? (i === 0 ? 'Route and measured length with units' : 'Cable type and installation notes') : 'Observed at step ' + (i + 1)}
                  <Textarea rows={2} name="observation" required placeholder={t.measurement
                    ? (i === 0 ? 'Closet to entry, 65 ft. Enter one measured run per line.' : 'Cat6, label and terminate both ends.')
                    : undefined} />
                </label>
              ))}
              <label>
                Private photo or evidence link (optional)
                <Input name="proof" type="url" placeholder="https://" />
              </label>
              <label>
                Result
                <ChoiceField name="outcome" defaultValue="" required>
                  <option disabled value="">
                    Choose outcome
                  </option>
                  {Object.entries(labels)
                    .filter(([k]) => k !== 'redesigned')
                    .map(([k, label]) => (
                      <option key={k} value={k} disabled={!ready && k !== 'unable'}>
                        {label}
                      </option>
                    ))}
                </ChoiceField>
              </label>
              <Button type="submit">Save evidence</Button>
            </form>
          </details>
        )}
        {!!t.history.length && (
          <details>
            <DisclosureSummary density="row">Activity and evidence ({t.history.length})</DisclosureSummary>
            {[...t.history].reverse().map((h, i) => (
              <div key={i} className="bench-item">
                <strong>
                  {labels[h.action] || h.action} · {h.actor}
                </strong>
                <span className="bench-meta">{new Date(h.at).toLocaleString()}</span>
                <p>{[h.conditions, ...(h.observations || []), h.note].filter(Boolean).join(' · ')}</p>
                {h.proof && (
                  <a href={h.proof} target="_blank" rel="noreferrer">
                    Open evidence
                  </a>
                )}
              </div>
            ))}
          </details>
        )}
      </div>
    </details>
  );
}

export function BenchTests({
  quoteId,
  review,
  mine,
  jobId,
  materialsId,
  disabled,
  room,
}: {
  quoteId?: string;
  review?: EngineeringReview;
  mine?: boolean;
  jobId?: string;
  materialsId?: string;
  disabled?: boolean;
  room?: string;
}) {
  const client = useQueryClient();
  const query = new URLSearchParams(
    quoteId ? { quoteId } : jobId ? { jobId } : materialsId ? { materialsId } : mine ? { mine: 'true' } : {},
  ).toString();
  const { data, error, refetch } = useQuery({
    queryKey: ['engineering', 'bench', query, review?.revision, review?.status, review?.corrections?.token],
    queryFn: () => get<BenchView>(endpoint + '?' + query),
  });
  const [created, setCreated] = useState(0);
  const update = useMutation({
    mutationFn: ({ task, input }: { task?: BenchTask; input: Record<string, unknown> }) =>
      task ? post(endpoint + '/' + task.id, { revision: task.revision, input }) : post(endpoint, input),
    onSuccess: async (_, v) => {
      if (!v.task) setCreated((x) => x + 1);
      await client.invalidateQueries({ queryKey: ['engineering', 'bench'] });
      await client.invalidateQueries({ queryKey: ['engineering', 'quote'] });
      await client.invalidateQueries({
        predicate: (q) =>
          q.queryKey.some((k) => typeof k === 'string' && /readiness|lifecycle|engineering-review/.test(k)),
      });
    },
  });
  const lines = review?.context.lines.some(
    (l) => l.selected && (!room || (l.location.trim() || 'Whole project') === room),
  );
  if (error)
    return (
      <div className="bench-tests" role="alert">
        {error.message} <Button type="button" variant="outline" onClick={() => void refetch()}>Retry tests</Button>
      </div>
    );
  const tasks =
    data?.tasks.filter((t) => !room || t.equipment.some((e) => (e.location.trim() || 'Whole project') === room)) ?? [];
  if (!data || (!tasks.length && !(lines && data.editor))) return null;
  const open = tasks.filter((t) => !t.resolved).length;
  return (
    <section className="bench-tests" aria-label="Equipment tests">
      <div className="bench-actions">
        <h3>
          <ClipboardCheck size={18} /> Equipment tests
        </h3>
        <span className="bench-meta">{open} unresolved</span>
      </div>
      <fieldset disabled={disabled || update.isPending}>
        {lines && review && data.editor && (
          <NewTest key={created + '-' + room} room={room} review={review} save={(input) => update.mutate({ input })} />
        )}
        {tasks.map((task) => (
          <Test key={task.id} task={task} view={data} save={(input) => update.mutate({ input, task })} />
        ))}
      </fieldset>
      {update.error && (
        <p role="alert">
          {update.error.message}{' '}
          <Button type="button" variant="outline"
            onClick={() => {
              update.reset();
              void refetch();
            }}
          >
            Refresh tests
          </Button>
        </p>
      )}
    </section>
  );
}
