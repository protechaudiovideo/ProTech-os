// Returns (PUR-100..103), Vendor inbox review (PUR-094..096), the payment run proposal (PUR-110..114) and the
// purchasing settings (PUR-120).
import { ChoiceField } from '@/components/ui/choice-field';
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { currentPaymentCycle } from '@shared/balances/approved';
import { PAYMENT_MAX_AGE_MS, summarizePaymentRun } from '@shared/balances/plan';
import { runSite } from '../balances/api';
import { PageHeader } from '@/components/page-chrome';
import { Segmented } from '@/components/ds/segmented';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, patch, post, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Chip, day, money, nativeSelect, PurchasingTabs, useAct, useMeta, when, type Order } from './common';
import { RequestReturnBox } from './returns';
import { rows, Section } from '../clean-kit';

// ---------- Returns ----------

export interface Ret {
  id: string; orderId: string | null; jobName: string | null; itemName: string; quantity: number; vendor: string | null; reason: string | null; windowEndsOn: string | null;
  method: string; rmaNumber: string | null; labelFileId: string | null; labelNote: string | null; status: string; refundExpectedCents: number | null;
  refundReceivedCents: number | null; refundCheckedAt: string | null; refundCheckedByName: string | null; refundHidden: boolean; notes: string | null; createdAt: string;
  /** Request a return (GrokBot): the hand-off and the label, when there is one. */
  handoff?: { status: string; held: string | null } | null;
  label?: { id: string; filename: string; contentType: string; url: string } | null;
  requestedAt?: string | null;
  deliveredAt?: string | null;
}

const RETURN_STATUS: Record<string, string> = {
  requested: 'Waiting for GrokBot', open: 'To do', label_ready: 'Label ready', sent: 'Sent back', refund_pending: 'Waiting for refund', refunded: 'Refunded', closed: 'Closed',
  failed: 'GrokBot could not get a label',
};
const METHODS: Record<string, string> = { ship_back: 'Ship back', drop_off: 'Drop off', vendor_pickup: 'Vendor pickup', rma_replacement: 'RMA replacement', keep: 'Keep it (decided)' };

function daysLeft(ymd: string | null): number | null {
  if (!ymd) return null;
  return Math.round((new Date(`${ymd}T12:00:00`).getTime() - Date.now()) / 86_400_000);
}

export function VendorReturns({ linkedIds }: { linkedIds: ReadonlySet<string> }) {
  const [all, setAll] = useState(false);
  const { data, isLoading, error, refetch } = useQuery<{ items: Ret[] }>({ queryKey: [`/api/purchasing/returns${all ? '?all=1' : ''}`] });
  const { data: meta } = useMeta();
  const [adding, setAdding] = useState(false);
  const standalone = data?.items.filter(r => !linkedIds.has(r.id)) ?? [];
  return (
    <div className="mb-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Vendor returns and refunds</h2>
        <label className="flex items-center gap-2 text-[13px] text-muted-foreground"><Switch checked={all} onCheckedChange={setAll} data-testid="switch-all-returns" />Show finished</label>
      </div>
      {meta?.canEdit && <RequestReturnBox onManual={() => setAdding(true)} />}
      {error ? <LoadError label="returns" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : standalone.length === 0 ? (
        <Section><p className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-no-returns">No vendor return records to show.</p></Section>
      ) : (
        <div className="space-y-3">{standalone.map((r) => <ReturnCard key={r.id} r={r} canEdit={!!meta?.canEdit} admin={!!meta?.seesAllCosts} />)}</div>
      )}
      {adding && <NewReturnDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

export function ReturnCard({ r, canEdit, admin, detail = false }: { r: Ret; canEdit: boolean; admin: boolean; detail?: boolean }) {
  const act = useAct();
  const left = daysLeft(r.windowEndsOn);
  const save = (body: Record<string, unknown>, title = 'Saved') => act(() => patch(`/api/purchasing/returns/${r.id}`, body), title);
  return (
    <section className="min-w-0 overflow-hidden rounded-xl bg-surface ring-1 ring-line/70" data-testid={`card-return-${r.id}`}>
      <div className="space-y-2.5 px-4 py-3 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            {detail ? <h2 className="font-semibold">Return tracking</h2> : (
              <>
                <div className="font-medium">{r.quantity} × {r.itemName}</div>
                <div className="text-xs text-muted-foreground">{[r.vendor, r.jobName, r.reason].filter(Boolean).join(' · ')}</div>
              </>
            )}
            <div className="flex flex-wrap gap-x-3 [&>a]:inline-flex [&>a]:items-center max-sm:[&>a]:min-h-10">
              {!detail && <Link href={`/returns/${r.id}`} className="text-xs text-primary hover:underline" data-testid={`link-return-${r.id}`}>Open the return</Link>}
              {r.orderId && <Link href={`~/purchasing/orders/${r.orderId}`} className="text-xs text-primary hover:underline">Open the order</Link>}
              {!detail && r.label && <a href={r.label.url} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline" data-testid={`link-return-label-${r.id}`}>Open the label</a>}
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {left != null && !['refunded', 'closed'].includes(r.status) && (
              <Chip tone={left < 0 ? 'bad' : left <= 7 ? 'warn' : 'muted'} testId={`window-${r.id}`}>{left < 0 ? `Window closed ${-left} days ago` : `Window ends in ${left} ${left === 1 ? 'day' : 'days'}`}</Chip>
            )}
            {r.status === 'requested' && r.handoff?.status === 'held' && <Chip tone="warn" testId={`return-held-${r.id}`}>Held: {r.handoff.held}</Chip>}
            <Chip tone={r.status === 'refunded' || r.status === 'closed' || r.status === 'label_ready' ? 'good' : r.status === 'failed' ? 'bad' : 'muted'} testId={`return-status-${r.id}`}>{RETURN_STATUS[r.status] ?? r.status}</Chip>
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 text-muted-foreground [overflow-wrap:anywhere]">
            {[METHODS[r.method] ?? r.method, r.rmaNumber && 'RMA ' + r.rmaNumber, r.labelNote].filter(Boolean).join(' · ')}
          </p>
        </div>
        {canEdit && (
          <details>
            <summary className="cursor-pointer py-2 font-medium text-primary">Edit details</summary>
            <p className="mb-1.5 text-xs text-muted-foreground">Changes save as you go.</p>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 max-sm:[&_input]:min-h-9 max-sm:[&_select]:min-h-9">
              <FieldStack className="col-span-2 sm:col-span-1">
                <Label htmlFor={`return-status-${r.id}`}>Status</Label>
                <ChoiceField id={`return-status-${r.id}`} density="compact" className="w-full" aria-label="Return status" value={r.status} disabled={!canEdit} onChange={(e) => save({ status: e.target.value })} data-testid={`select-return-status-${r.id}`}>
                  {Object.entries(RETURN_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </ChoiceField>
              </FieldStack>
              <FieldStack>
                <Label htmlFor={`return-method-${r.id}`}>How</Label>
                <ChoiceField id={`return-method-${r.id}`} density="compact" className="w-full" aria-label="Return method" value={r.method} disabled={!canEdit} onChange={(e) => save({ method: e.target.value })}>
                  {Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </ChoiceField>
              </FieldStack>
              <FieldStack className="order-last col-span-2 sm:order-none sm:col-span-1">
                <Label htmlFor={`return-rma-${r.id}`}>RMA number</Label>
                <Input id={`return-rma-${r.id}`} className="h-8" aria-label="RMA number" defaultValue={r.rmaNumber ?? ''} disabled={!canEdit} onBlur={(e) => e.target.value !== (r.rmaNumber ?? '') && save({ rmaNumber: e.target.value || null })} />
              </FieldStack>
              <FieldStack>
                <Label htmlFor={`return-label-${r.id}`}>Label</Label>
                <Input id={`return-label-${r.id}`} className="h-8" placeholder="Where the label is" aria-label="Label location" defaultValue={r.labelNote ?? ''} disabled={!canEdit} onBlur={(e) => e.target.value !== (r.labelNote ?? '') && save({ labelNote: e.target.value || null })} />
              </FieldStack>
            </div>
          </details>
        )}
        <div className="-mx-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line px-4 pt-2.5">
          <label className="flex items-center gap-2">
            <Switch checked={!!r.refundCheckedAt} disabled={!canEdit} onCheckedChange={(v) => save({ refundChecked: v }, v ? 'Refund checked' : 'Refund not checked')} data-testid={`switch-refund-${r.id}`} />
            Refund checked{r.refundCheckedByName ? ` (${r.refundCheckedByName})` : ''}
          </label>
          {admin && !r.refundHidden && (
            <span className="text-muted-foreground">Expected {money(r.refundExpectedCents)} · received {money(r.refundReceivedCents)}</span>
          )}
          {admin && (
            <Input className="h-8 w-32" type="number" step="0.01" min={0} placeholder="Refund $" aria-label="Refund received"
              onBlur={(e) => e.target.value && save({ refundReceived: Number(e.target.value) }, 'Refund recorded')} data-testid={`input-refund-${r.id}`} />
          )}
        </div>
      </div>
    </section>
  );
}

export function NewReturnDialog({ order, onClose }: { order?: Pick<Order, 'id' | 'vendor'> & { lines?: Order['lines'] }; onClose: () => void }) {
  const act = useAct();
  const { data: meta } = useMeta();
  const firstLine = order?.lines?.[0];
  const [form, setForm] = useState({ itemName: firstLine?.itemName ?? '', quantity: '1', vendor: order?.vendor ?? '', reason: '', windowEndsOn: '', method: 'ship_back', rmaNumber: '' });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Start a return</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          {order?.lines?.length ? (
            <FieldStack><Label htmlFor="ret-line">Item</Label>
              <ChoiceField id="ret-line" className="w-full" value={form.itemName} onChange={set('itemName')}>
                {order.lines.map((l) => <option key={l.id} value={l.itemName}>{l.itemName}</option>)}
              </ChoiceField>
            </FieldStack>
          ) : <FieldStack><Label htmlFor="ret-item">Item</Label><Input id="ret-item" value={form.itemName} onChange={set('itemName')} data-testid="input-return-item" /></FieldStack>}
          <div className="grid grid-cols-2 items-end gap-3">
            <FieldStack><Label htmlFor="ret-qty">Quantity</Label><Input id="ret-qty" type="number" min={1} value={form.quantity} onChange={set('quantity')} /></FieldStack>
            <FieldStack><Label htmlFor="ret-window">Return by</Label><Input id="ret-window" type="date" value={form.windowEndsOn} onChange={set('windowEndsOn')} data-testid="input-return-window" /></FieldStack>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FieldStack><Label htmlFor="ret-vendor">Vendor</Label>
              <ChoiceField id="ret-vendor" className="w-full" value={form.vendor} onChange={set('vendor')}>
                <option value="">—</option>{meta?.vendors.map((v) => <option key={v} value={v}>{v}</option>)}
              </ChoiceField>
            </FieldStack>
            <FieldStack><Label htmlFor="ret-method">How</Label>
              <ChoiceField id="ret-method" className="w-full" value={form.method} onChange={set('method')}>{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</ChoiceField>
            </FieldStack>
          </div>
          <FieldStack><Label htmlFor="ret-reason">Why</Label><Textarea id="ret-reason" rows={2} value={form.reason} onChange={set('reason')} data-testid="input-return-reason" /></FieldStack>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!form.itemName.trim()} data-testid="button-save-return" onClick={async () => {
            const ok = await act(() => post('/api/purchasing/returns', {
              orderId: order?.id ?? null, itemName: form.itemName, quantity: Number(form.quantity) || 1, vendor: form.vendor || null, reason: form.reason || null,
              windowEndsOn: form.windowEndsOn || null, method: form.method, rmaNumber: form.rmaNumber || null,
            }), 'Return started');
            if (ok) onClose();
          }}>Start return</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Vendor inbox ----------

interface Email {
  id: string; receivedAt: string; fromAddress: string | null; subject: string | null; vendor: string | null; kind: string; orderNumbers: string[]; totalCents: number | null;
  tracking: Array<{ number: string; carrier: string }>; poName: string | null; bodyText: string | null; status: string; notes: string[]; matchedOrderId: string | null; reviewedByName: string | null;
}

export function InboxPage() {
  const [status, setStatus] = useState<'unmatched' | 'matched' | 'dismissed'>('unmatched');
  const { data, isLoading, error, refetch } = useQuery<{ items: Email[]; enabled: boolean }>({ queryKey: [`/api/purchasing/inbox?status=${status}`] });
  const { data: orders } = useQuery<{ items: Order[] }>({ queryKey: ['/api/purchasing/orders'] });
  const { data: meta } = useMeta();
  const act = useAct();
  const [pick, setPick] = useState<Record<string, string>>({});
  const attachable = (orders?.items ?? []).filter((o) => ['claimed', 'placed', 'shipped', 'partial', 'received'].includes(o.status));
  return (
    <div className="mx-auto max-w-6xl">
      <PurchasingTabs />
      <PageHeader title="Vendor inbox" description="Review vendor emails and attach them to the correct order." className="mb-4" />
      {data && !data.enabled && (
        <p className="mb-4 rounded-xl bg-warn-soft px-4 py-2.5 text-sm" data-testid="text-inbox-off">
          The inbox address is off: it starts once the PURCHASING_INBOUND_EMAIL_SECRET setting exists and contact@ forwards vendor emails to it.
        </p>
      )}
      <Segmented
        aria-label="Which emails"
        value={status}
        onChange={setStatus}
        size="compact"
        className="mb-4 sm:[&>button]:min-h-7"
        options={[
          { value: 'unmatched', label: 'To review', testId: 'filter-inbox-unmatched' },
          { value: 'matched', label: 'Matched', testId: 'filter-inbox-matched' },
          { value: 'dismissed', label: 'Dismissed', testId: 'filter-inbox-dismissed' },
        ]}
      />
      {error ? <LoadError label="vendor messages" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.items.length === 0 ? (
        <Section><p className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-no-emails">Nothing here.</p></Section>
      ) : (
        <Section bodyClassName={rows}>
          {data.items.map((e) => (
            <div key={e.id} data-testid={`card-email-${e.id}`}>
              <div className="space-y-2 px-4 py-3 text-sm [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium">{e.subject ?? '(no subject)'}</div>
                    <div className="text-xs text-muted-foreground">{e.fromAddress} · {when(e.receivedAt)}</div>
                  </div>
                  <Chip>{e.vendor ?? 'Vendor not recognised'}</Chip>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                  <div><dt className="text-muted-foreground">Kind</dt><dd>{e.kind}</dd></div>
                  <div><dt className="text-muted-foreground">Order numbers</dt><dd data-testid={`email-numbers-${e.id}`}>{e.orderNumbers.join(', ') || '—'}</dd></div>
                  <div><dt className="text-muted-foreground">PO name</dt><dd>{e.poName ?? '—'}</dd></div>
                  <div><dt className="text-muted-foreground">Tracking</dt><dd className="break-all">{e.tracking.map((t) => t.number).join(', ') || '—'}</dd></div>
                </dl>
                {e.notes.length > 0 && <p className="text-xs text-muted-foreground">{e.notes.join(' ')}</p>}
                <details><summary className="cursor-pointer text-xs text-primary">Show the email</summary><pre className="mt-2 max-h-60 overflow-auto whitespace-pre-wrap text-xs text-muted-foreground">{e.bodyText}</pre></details>
                {e.status === 'matched' && e.matchedOrderId && <Link href={`/purchasing/orders/${e.matchedOrderId}`} className="text-xs text-primary hover:underline">Open the order</Link>}
                {e.status === 'unmatched' && meta?.canEdit && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <ChoiceField className="max-w-full flex-1 max-sm:basis-full" value={pick[e.id] ?? ''} onChange={(ev) => setPick({ ...pick, [e.id]: ev.target.value })} aria-label="Order" data-testid={`select-attach-${e.id}`}>
                      <option value="">Attach to an order…</option>
                      {attachable.map((o) => <option key={o.id} value={o.id}>{o.title}{o.vendorOrderNumber ? ` (${o.vendorOrderNumber})` : ''}</option>)}
                    </ChoiceField>
                    <Button size="sm" disabled={!pick[e.id]} onClick={() => act(() => post(`/api/purchasing/inbox/${e.id}/attach`, { orderId: pick[e.id] }), 'Attached')} data-testid={`button-attach-${e.id}`}>Attach</Button>
                    <Button size="sm" variant="ghost" onClick={() => act(() => post(`/api/purchasing/inbox/${e.id}/dismiss`), 'Dismissed')} data-testid={`button-dismiss-email-${e.id}`}>Not an order email</Button>
                  </div>
                )}
              </div>
            </div>
          ))}
        </Section>
      )}
      {meta?.canEdit && <details className="mt-4"><summary className="cursor-pointer py-3 text-sm font-medium text-primary">Request a return</summary><RequestReturnBox /></details>}
    </div>
  );
}

// ---------- Payment run ----------

interface Run {
  id: string; runDate: string; throughDate: string; lines: Array<{ siteId: string; vendor: string; kind: 'credit' | 'invoice'; reference: string; dueDate: string | null; amountCents: number; held: boolean }>;
  invoicesCents: number; creditsCents: number; totalCents: number; overStop: boolean; warnings: string[]; status: string; decidedByName: string | null; decidedAt: string | null; createdAt: string;
}

export function PaymentRunPage() {
  const { data, isLoading, error, refetch } = useQuery<{ items: Run[]; paused: string[]; paymentsLive: boolean }>({
    queryKey: ['/api/purchasing/payment-runs'], refetchOnMount: 'always', refetchInterval: 60_000,
  });
  const act = useAct();
  const [vendor, setVendor] = useState<'both' | 'snapav' | 'origin'>('both');
  const [working, setWorking] = useState(false);
  const run = data?.items[0];
  const current = currentPaymentCycle();
  const expired = run && (run.runDate !== current || Date.now() - Date.parse(run.createdAt) > PAYMENT_MAX_AGE_MS);
  const propose = async (refresh: boolean) => {
    setWorking(true);
    try {
      await act(async () => {
        if (refresh) {
          const ids = vendor === 'both' ? ['origin', 'snapav'] as const : [vendor] as const;
          const results = await Promise.allSettled(ids.map(id => runSite(id, 'manual')));
          if (results.some(r => r.status === 'rejected' || r.value.status !== 'ok')) {
            throw new ApiError(409, 'A balance could not be refreshed. Check Account Balances or select just the other vendor.');
          }
        }
        return post('/api/purchasing/payment-runs/propose', { cycle: 'current', vendor });
      }, 'Proposal ready for review');
    } finally { setWorking(false); }
  };
  return (
    <div className="mx-auto max-w-5xl">
      <PurchasingTabs />
      <PageHeader
        title="Payment run"
        description="Each cycle covers open invoices due through the following 15th. Credits stay with each vendor."
        actions={<Button size="sm" variant="outline" asChild><Link href="/balances">Account balances</Link></Button>}
        className="mb-4"
      />
      <div className="mb-4 rounded-xl bg-surface-sunk px-4 py-3 text-[13px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-semibold">Cycle beginning {day(current)}</span>
          {data && <span>{data.paused?.length ? <Link href="/admin/health" className="text-primary">Check paused schedules →</Link> : 'Monthly preparation on'} · {data.paymentsLive ? 'Live checkout' : 'Validation only'}</span>}
        </div>
        <p className="mt-1 text-ink-muted" data-testid="text-nothing-paid">Approval records your decision. Each vendor needs a separate checkout. Leave out any vendor already paid or still processing elsewhere.</p>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <select aria-label="Vendors to include" className={nativeSelect} disabled={working} value={vendor} onChange={e => setVendor(e.target.value as typeof vendor)} data-testid="run-vendor">
            <option value="both">Snap AV and Origin</option>
            <option value="snapav">Snap AV only</option>
            <option value="origin">Origin Acoustics only</option>
          </select>
          <Button size="sm" disabled={working} onClick={() => void propose(true)} data-testid="refresh-propose-run">{working ? 'Preparing…' : 'Refresh and propose'}</Button>
          <Button size="sm" disabled={working} variant="ghost" onClick={() => void propose(false)} data-testid="button-propose-run">Use latest balances</Button>
        </div>
      </div>
      {error ? <LoadError label="payment runs" error={error} retry={() => void refetch()} /> : isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !run ? (
        <Section><p className="px-4 py-8 text-center text-sm text-muted-foreground" data-testid="text-no-run">No proposal yet. Choose vendors above to prepare one for the current cycle.</p></Section>
      ) : (
        <Section testId={`card-run-${run.id}`} title={<>Run for {day(run.runDate)} · due through {day(run.throughDate)}</>}
          action={<Chip tone={run.status === 'approved' ? 'good' : run.status === 'declined' ? 'bad' : run.overStop ? 'warn' : 'muted'} testId="run-status">
              {run.status === 'proposed' ? (run.overStop ? 'Over the $25,000 stop' : 'Waiting for you') : run.status === 'approved' ? `Approved by ${run.decidedByName}` : `Declined by ${run.decidedByName}`}
            </Chip>}>
          <div className="text-sm">
            <div className="flex flex-wrap gap-2 px-4 py-2 text-xs text-ink-muted">
              <span>Prepared {when(run.createdAt)}</span>
              {expired && <span>· Refresh and propose again before checkout.</span>}
              {run.overStop && <span>· The entire run is on hold above $25,000.</span>}
            </div>
            <div className="grid gap-3 px-4 pb-3 sm:grid-cols-2">
              {summarizePaymentRun(run.lines, run.warnings).map(plan => (
                <div key={plan.siteId} className="rounded-xl border border-line p-3" data-testid={`vendor-plan-${plan.siteId}`}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">{plan.vendor}</span>
                    <span className="font-semibold tabular-nums">{plan.held && !plan.invoiceNumbers.length ? '—' : money(plan.totalCents)}</span>
                  </div>
                  <p className="mt-1 text-xs text-ink-muted">
                    {plan.held || run.overStop ? 'On hold' : !plan.invoiceNumbers.length ? 'Nothing due' :
                      `${plan.invoiceNumbers.length} ${plan.invoiceNumbers.length === 1 ? 'invoice' : 'invoices'} · ${plan.suggestedCard ? 'Verify card •••• ' + plan.suggestedCard : 'Covered by credits'}`}
                  </p>
                  {run.status === 'approved' && !working && !expired && !plan.held && !run.overStop && plan.invoiceNumbers.length > 0 &&
                    <Button asChild size="sm" className="mt-3" variant="secondary"><Link href={`/balances/invoices/${plan.siteId}?run=${run.id}`}>Review {plan.vendor} →</Link></Button>}
                </div>
              ))}
            </div>
            {run.warnings.length > 0 && <ul className="list-disc space-y-1 bg-warn-soft py-2 pl-8 pr-4 text-xs">{run.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
            <ul className="divide-y divide-line" data-testid="list-run-lines">
              {run.lines.map((l, i) => (
                <li key={i} className={cn('flex flex-wrap items-center justify-between gap-2 px-4 py-2', l.held && 'text-muted-foreground')}>
                  <span>{l.vendor} · {l.kind === 'credit' ? 'Credit' : 'Invoice'} {l.reference}{l.dueDate ? ` · due ${day(l.dueDate)}` : ''}{l.held ? ' · held' : ''}</span>
                  <span className="tabular-nums">{l.kind === 'credit' ? `−${money(l.amountCents)}` : money(l.amountCents)}</span>
                </li>
              ))}
              {run.lines.length === 0 && <li className="px-4 py-6 text-center text-muted-foreground">{run.warnings.length ? 'No verified invoices in this proposal.' : 'Nothing due through ' + day(run.throughDate) + '.'}</li>}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5">
              <span data-testid="text-run-total">Invoices {money(run.invoicesCents)} − credits {money(run.creditsCents)} = <span className="font-semibold">{money(run.totalCents)}</span></span>
              {run.status === 'proposed' && (
                <div className="flex gap-2">
                  <Button size="sm" disabled={working || expired || run.overStop} onClick={() => act(() => post(`/api/purchasing/payment-runs/${run.id}/approve`), 'Approved (nothing was paid)')} data-testid="button-approve-run">Approve</Button>
                  <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/purchasing/payment-runs/${run.id}/decline`), 'Declined')} data-testid="button-decline-run">Decline</Button>
                </div>
              )}
            </div>
          </div>
        </Section>
      )}
    </div>
  );
}

// ---------- Settings ----------

interface SettingsValue { totalTolerancePercent: number; unquotedAutoLimitCents: number; namedItemNoticeLimitCents: number; claimMinutes: number; returnLabelWaitMinutes: number }

export function SettingsPage() {
  const { data, error, refetch } = useQuery<{ value: SettingsValue; defaults: SettingsValue }>({ queryKey: ['/api/purchasing/settings'] });
  const { data: meta } = useMeta();
  const act = useAct();
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const v = data?.value;
  const f = form ?? (v ? { tol: String(v.totalTolerancePercent), unq: String(v.unquotedAutoLimitCents / 100), named: String(v.namedItemNoticeLimitCents / 100), claim: String(v.claimMinutes), wait: String(v.returnLabelWaitMinutes ?? 30) } : null);
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...(f ?? {}), [k]: e.target.value });
  return (
    <div className="mx-auto max-w-3xl">
      <PurchasingTabs />
      <PageHeader title="Purchasing settings" description="Limits the purchase rules use. Vendor routing, ship-to, PO naming, order timing and the card split are in Admin → Business rules." className="mb-4" />
      {error ? <LoadError label="purchasing settings" error={error} retry={() => void refetch()} /> : !f ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <div className="space-y-3">
          <Section bodyClassName={rows}>
            {([
              ['s-tol', 'tol', 'Allowed overage on approved total (%)', { min: 0, max: 50, 'data-testid': 'input-setting-tolerance' }],
              ['s-unq', 'unq', 'Auto-approve necessary unquoted parts up to ($)', { min: 0 }],
              ['s-named', 'named', 'Auto-approve named items and notify Ben below ($)', { min: 0 }],
              ['s-claim', 'claim', "GrokBot order or return claim (minutes)", { min: 5 }],
              ['s-wait', 'wait', 'Notify Ben if no return label after (minutes)', { min: 5, 'data-testid': 'input-setting-return-wait' }],
            ] as const).map(([id, k, label, extra]) => (
              <div key={id} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm">
                <Label htmlFor={id} className="font-normal leading-5">{label.replace(/ \(.*\)$/, "")}</Label>
                <div className="flex shrink-0 items-center gap-1">
                  <Input id={id} type="number" aria-label={label} className="w-20 text-right sm:h-8" value={f[k]} onChange={set(k)} {...extra} />
                  <span className="w-7 text-xs text-muted-foreground">{id === 's-tol' ? '%' : id === 's-claim' || id === 's-wait' ? 'min' : '$'}</span>
                </div>
              </div>
            ))}
          </Section>
          <p className="px-1 text-xs text-muted-foreground">Mike (Project Manager) and Ben have no set limit for items they add themselves (D-41). Substitutions, backorders and items showing "Call" always wait for Ben.</p>
          {meta?.canApprove && (
            <Button size="sm" data-testid="button-save-settings" onClick={() => act(() => put('/api/purchasing/settings', {
              totalTolerancePercent: Number(f.tol), unquotedAutoLimitCents: Math.round(Number(f.unq) * 100), namedItemNoticeLimitCents: Math.round(Number(f.named) * 100), claimMinutes: Number(f.claim),
              returnLabelWaitMinutes: Number(f.wait) || 30,
            }), 'Saved').then(() => setForm(null))}>Save</Button>
          )}
        </div>
      )}
    </div>
  );
}
