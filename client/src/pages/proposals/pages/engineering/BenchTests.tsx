import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import type { EngineeringReview } from '@shared/engineering';
import type { BenchTask, BenchView, TestEquipment } from '@shared/engineering-tests';
import { get, post } from '@/lib/api';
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
      <summary>Add equipment test</summary>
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
          <input required name="title" maxLength={160} placeholder="Play the Control4 source in the remote room" />
        </label>
        <label>
          Due
          <select name="due">
            <option value="critical">Before presentation · critical</option>
            <option value="later">On receipt · before installation</option>
          </select>
        </label>
        <fieldset>
          <legend>Equipment needed</legend>
          {review.context.lines
            .filter((l) => l.selected && (!room || (l.location.trim() || 'Whole project') === room))
            .map((l) => (
              <label key={l.id} className="bench-check">
                <input type="checkbox" name="line" value={l.id} />
                {l.quantity} × {name(l)}
              </label>
            ))}
        </fieldset>
        {Array.from({ length: steps }, (_, i) => (
          <div className="bench-pair" key={i}>
            <label>
              Step {i + 1}
              <input name={'step' + i} required />
            </label>
            <label>
              Expected result
              <input name={'expect' + i} required />
            </label>
          </div>
        ))}
        <div className="bench-actions">
          {steps < 12 && (
            <button type="button" onClick={() => set(steps + 1)}>
              Add step
            </button>
          )}
          {steps > 1 && (
            <button type="button" onClick={() => set(steps - 1)}>
              Remove last step
            </button>
          )}
          <button className="bench-primary">Create test</button>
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
          <summary>Find equipment</summary>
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
              <select name="stock">
                <option value="">Demo or loaner</option>
                {line.stock
                  .filter((s) => s.free)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              Loaner reference or contact
              <input name="reference" />
            </label>
            <label>
              Quantity on hand
              <input name="quantity" type="number" min="1" max={need} defaultValue={need} required />
            </label>
            <button>Confirm availability</button>
          </form>
          {view.buyer && view.purchaseHold && <p role="status">{view.purchaseHold}</p>}
          {view.buyer && !view.purchaseHold && (
            <details>
              <summary>Request a test purchase</summary>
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
                  <input name="vendor" required />
                </label>
                <div className="bench-pair">
                  <label>
                    Quantity
                    <input name="quantity" type="number" min="1" max={need} defaultValue={need} required />
                  </label>
                  <label>
                    Total including tax and freight ($)
                    <input name="total" type="number" step=".01" min=".01" required />
                  </label>
                </div>
                <label>
                  Purpose and availability checks
                  <input name="purpose" required />
                </label>
                <label>
                  Payment and return terms
                  <input name="terms" required />
                </label>
                <label>
                  Return by
                  <input name="returnBy" type="date" required />
                </label>
                <button>Request approval</button>
              </form>
            </details>
          )}
        </details>
      )}
      {orders.map((o) => {
        const order = (decision: string, extra = {}) => save({ action: 'order', orderId: o.id, decision, ...extra });
        return (
          <details key={o.id} open={!['closed', 'declined'].includes(o.status)}>
            <summary>
              Test order · {o.status} · {o.vendor}
            </summary>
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
                <button onClick={() => order('approve')}>Approve exact cart</button>
              )}
              {view.purchaseOwner && ['requested', 'approved', 'claimed'].includes(o.status) && (
                <button onClick={() => order('decline')}>Decline cart</button>
              )}
              {o.status === 'approved' && !o.approvalHold && (
                <button onClick={() => order('claim')}>Claim for manual ordering</button>
              )}
            </div>
            {o.canRecordPlacement && !o.approvalHold && (
              <form onSubmit={submit((v) => order('placed', { reference: v.get('reference') }))}>
                <label>
                  Vendor order number
                  <input required name="reference" />
                </label>
                <button>Record order placed externally</button>
              </form>
            )}
            {o.status === 'placed' && (
              <form onSubmit={submit((v) => order('received', { quantity: Number(v.get('quantity')) }))}>
                <label>
                  Total physically received to date
                  <input required name="quantity" type="number" min="1" max={o.quantity} />
                </label>
                <button>Record receipt</button>
              </form>
            )}
          </details>
        );
      })}
      {equipment.map((u) => (
        <details key={u.id}>
          <summary>
            Reconcile {u.quantity} × {u.source}
          </summary>
          {u.source !== 'stock' && (view.buyer || u.source === 'loaner') && (
            <form
              onSubmit={submit((v) =>
                save({ action: 'dispose', unitId: u.id, disposition: 'returned', destination: v.get('reference') }),
              )}
            >
              <label>
                Return or handback reference
                <input name="reference" required />
              </label>
              <button>Record handback</button>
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
                  <select name="stock" required>
                    <option value="">Choose stock location</option>
                    {line.stock.map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <button>Return to stock</button>
            </form>
          )}
          {view.owner && u.source !== 'loaner' && line.itemId && task.outcome === 'passed' && !task.stale && (
            <button
              onClick={() =>
                save({ action: 'dispose', unitId: u.id, disposition: 'allocated', destination: line.itemId })
              }
            >
              Approve allocation to job locker
            </button>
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
      <summary>
        <span className={'bench-dot ' + (t.resolved ? 'done' : t.critical || t.outcome ? 'hold' : '')} />
        <span>
          <strong>{t.title}</strong>
          <span className="bench-meta">
            {t.label} · {t.assignedName || 'Unassigned'}
          </span>
        </span>
        <span className="bench-status">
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
      </summary>
      <div className="bench-body" key={t.revision}>
        {view.editor && (
          <div className="bench-actions">
            <a href={'/proposals/quotes/' + encodeURIComponent(t.quoteId) + '?tab=engineering'}>Open proposal</a>
            <label>
              Assigned to
              <select value={t.assignee ?? ''} onChange={(e) => save({ action: 'assign', assignee: e.target.value })}>
                <option disabled value="">
                  Choose a tester
                </option>
                {view.people.map((u) => (
                  <option value={u.id} key={u.id}>
                    {u.name}
                  </option>
                ))}
              </select>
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
              <textarea name="note" required minLength={10} />
            </label>
            <button>Confirm verified redesign</button>
          </form>
        )}
        {t.canTest && !t.stale && (
          <details>
            <summary>{t.measurement ? 'Record measurement' : t.outcome ? 'Record retest' : 'Record test'}</summary>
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
                <textarea name="conditions" required />
              </label>
              {t.steps.map((s, i) => (
                <label key={i}>
                  {t.measurement ? (i === 0 ? 'Route and measured length with units' : 'Cable type and installation notes') : 'Observed at step ' + (i + 1)}
                  <textarea name="observation" required placeholder={t.measurement
                    ? (i === 0 ? 'Closet to entry, 65 ft. Enter one measured run per line.' : 'Cat6, label and terminate both ends.')
                    : undefined} />
                </label>
              ))}
              <label>
                Private photo or evidence link (optional)
                <input name="proof" type="url" placeholder="https://" />
              </label>
              <label>
                Result
                <select name="outcome" defaultValue="" required>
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
                </select>
              </label>
              <button className="bench-primary">Save evidence</button>
            </form>
          </details>
        )}
        {!!t.history.length && (
          <details>
            <summary>Activity and evidence ({t.history.length})</summary>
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
        {error.message} <button onClick={() => void refetch()}>Retry tests</button>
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
          <button
            onClick={() => {
              update.reset();
              void refetch();
            }}
          >
            Refresh tests
          </button>
        </p>
      )}
    </section>
  );
}
