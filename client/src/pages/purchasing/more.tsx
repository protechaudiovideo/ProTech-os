// Returns (PUR-100..103), Vendor inbox review (PUR-094..096), the payment run proposal (PUR-110..114) and the
// purchasing settings (PUR-120).
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { patch, post, put } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Chip, day, money, nativeSelect, PurchasingTabs, useAct, useMeta, when, type Order } from './common';
import { RequestReturnBox } from './returns';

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

export function ReturnsPage() {
  const [all, setAll] = useState(false);
  const { data, isLoading } = useQuery<{ items: Ret[] }>({ queryKey: [`/api/purchasing/returns${all ? '?all=1' : ''}`] });
  const { data: meta } = useMeta();
  const [adding, setAdding] = useState(false);
  return (
    <div className="mx-auto max-w-6xl">
      <PurchasingTabs />
      <PageHeader
        title="Returns"
        description="Every return and RMA: the return window, how it goes back, the label, and whether the refund arrived."
        actions={<div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-muted-foreground"><Switch checked={all} onCheckedChange={setAll} data-testid="switch-all-returns" />Show finished</label>
          {meta?.canEdit && <Button onClick={() => setAdding(true)} data-testid="button-new-return"><Plus /> New return</Button>}
        </div>}
      />
      {meta?.canEdit && <RequestReturnBox />}
      {isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.items.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-returns">No open returns.</CardContent></Card>
      ) : (
        <div className="space-y-3">{data.items.map((r) => <ReturnCard key={r.id} r={r} canEdit={!!meta?.canEdit} admin={!!meta?.seesAllCosts} />)}</div>
      )}
      {adding && <NewReturnDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

export function ReturnCard({ r, canEdit, admin }: { r: Ret; canEdit: boolean; admin: boolean }) {
  const act = useAct();
  const left = daysLeft(r.windowEndsOn);
  const save = (body: Record<string, unknown>, title = 'Saved') => act(() => patch(`/api/purchasing/returns/${r.id}`, body), title);
  return (
    <Card data-testid={`card-return-${r.id}`}>
      <CardContent className="space-y-3 py-4 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="font-medium">{r.quantity} × {r.itemName}</div>
            <div className="text-xs text-muted-foreground">{[r.vendor, r.jobName, r.reason].filter(Boolean).join(' · ')}</div>
            <div className="flex flex-wrap gap-x-3">
              <Link href={`/purchasing/returns/${r.id}`} className="text-xs text-primary hover:underline" data-testid={`link-return-${r.id}`}>Open the return</Link>
              {r.orderId && <Link href={`/purchasing/orders/${r.orderId}`} className="text-xs text-primary hover:underline">Open the order</Link>}
              {r.label && <a href={r.label.url} target="_blank" rel="noreferrer" className="text-xs text-primary hover:underline" data-testid={`link-return-label-${r.id}`}>Open the label</a>}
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
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="grid gap-1"><Label className="text-xs">Status</Label>
            <select className={nativeSelect} value={r.status} disabled={!canEdit} onChange={(e) => save({ status: e.target.value })} data-testid={`select-return-status-${r.id}`}>
              {Object.entries(RETURN_STATUS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="grid gap-1"><Label className="text-xs">How</Label>
            <select className={nativeSelect} value={r.method} disabled={!canEdit} onChange={(e) => save({ method: e.target.value })}>
              {Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </div>
          <div className="grid gap-1"><Label className="text-xs">RMA number</Label>
            <Input className="h-9" defaultValue={r.rmaNumber ?? ''} disabled={!canEdit} onBlur={(e) => e.target.value !== (r.rmaNumber ?? '') && save({ rmaNumber: e.target.value || null })} />
          </div>
          <div className="grid gap-1"><Label className="text-xs">Label</Label>
            <Input className="h-9" placeholder="Where the label is" defaultValue={r.labelNote ?? ''} disabled={!canEdit} onBlur={(e) => e.target.value !== (r.labelNote ?? '') && save({ labelNote: e.target.value || null })} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4">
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
      </CardContent>
    </Card>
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
            <div className="grid gap-1.5"><Label htmlFor="ret-line">Item</Label>
              <select id="ret-line" className={nativeSelect} value={form.itemName} onChange={set('itemName')}>
                {order.lines.map((l) => <option key={l.id} value={l.itemName}>{l.itemName}</option>)}
              </select>
            </div>
          ) : <div className="grid gap-1.5"><Label htmlFor="ret-item">Item</Label><Input id="ret-item" value={form.itemName} onChange={set('itemName')} data-testid="input-return-item" /></div>}
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="ret-qty">Quantity</Label><Input id="ret-qty" type="number" min={1} value={form.quantity} onChange={set('quantity')} /></div>
            <div className="grid gap-1.5"><Label htmlFor="ret-window">Return window ends</Label><Input id="ret-window" type="date" value={form.windowEndsOn} onChange={set('windowEndsOn')} data-testid="input-return-window" /></div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5"><Label htmlFor="ret-vendor">Vendor</Label>
              <select id="ret-vendor" className={nativeSelect} value={form.vendor} onChange={set('vendor')}>
                <option value="">—</option>{meta?.vendors.map((v) => <option key={v} value={v}>{v}</option>)}
              </select>
            </div>
            <div className="grid gap-1.5"><Label htmlFor="ret-method">How</Label>
              <select id="ret-method" className={nativeSelect} value={form.method} onChange={set('method')}>{Object.entries(METHODS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </div>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="ret-reason">Why</Label><Textarea id="ret-reason" rows={2} value={form.reason} onChange={set('reason')} data-testid="input-return-reason" /></div>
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
  const { data, isLoading } = useQuery<{ items: Email[]; enabled: boolean }>({ queryKey: [`/api/purchasing/inbox?status=${status}`] });
  const { data: orders } = useQuery<{ items: Order[] }>({ queryKey: ['/api/purchasing/orders'] });
  const { data: meta } = useMeta();
  const act = useAct();
  const [pick, setPick] = useState<Record<string, string>>({});
  const attachable = (orders?.items ?? []).filter((o) => ['claimed', 'placed', 'shipped', 'partial', 'received'].includes(o.status));
  return (
    <div className="mx-auto max-w-6xl">
      <PurchasingTabs />
      <PageHeader title="Vendor inbox" description="Order confirmations and shipping emails forwarded from contact@. Matched ones are on their order; the rest wait here." />
      {data && !data.enabled && (
        <p className="mb-4 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" data-testid="text-inbox-off">
          The inbox address is off: it starts once the PURCHASING_INBOUND_EMAIL_SECRET setting exists and contact@ forwards vendor emails to it.
        </p>
      )}
      <div className="mb-4 flex gap-1.5" role="group" aria-label="Which emails">
        {(['unmatched', 'matched', 'dismissed'] as const).map((s) => (
          <button key={s} onClick={() => setStatus(s)} className={cn('rounded-full border px-3 py-1 text-sm', status === s ? 'border-primary bg-primary/10' : 'text-muted-foreground')} data-testid={`filter-inbox-${s}`}>
            {{ unmatched: 'To review', matched: 'Matched', dismissed: 'Dismissed' }[s]}
          </button>
        ))}
      </div>
      {meta?.canEdit && <RequestReturnBox />}
      {isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.items.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-emails">Nothing here.</CardContent></Card>
      ) : (
        <div className="space-y-3">
          {data.items.map((e) => (
            <Card key={e.id} data-testid={`card-email-${e.id}`}>
              <CardContent className="space-y-2 py-4 text-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-medium">{e.subject ?? '(no subject)'}</div>
                    <div className="text-xs text-muted-foreground">{e.fromAddress} · {when(e.receivedAt)}</div>
                  </div>
                  <Chip>{e.vendor ?? 'Vendor not recognised'}</Chip>
                </div>
                <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-4">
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
                    <select className={cn(nativeSelect, 'min-w-0 max-w-full flex-1')} value={pick[e.id] ?? ''} onChange={(ev) => setPick({ ...pick, [e.id]: ev.target.value })} aria-label="Order" data-testid={`select-attach-${e.id}`}>
                      <option value="">Attach to an order…</option>
                      {attachable.map((o) => <option key={o.id} value={o.id}>{o.title}{o.vendorOrderNumber ? ` (${o.vendorOrderNumber})` : ''}</option>)}
                    </select>
                    <Button size="sm" disabled={!pick[e.id]} onClick={() => act(() => post(`/api/purchasing/inbox/${e.id}/attach`, { orderId: pick[e.id] }), 'Attached')} data-testid={`button-attach-${e.id}`}>Attach</Button>
                    <Button size="sm" variant="ghost" onClick={() => act(() => post(`/api/purchasing/inbox/${e.id}/dismiss`), 'Dismissed')} data-testid={`button-dismiss-email-${e.id}`}>Not an order email</Button>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------- Payment run ----------

interface Run {
  id: string; runDate: string; throughDate: string; lines: Array<{ siteId: string; vendor: string; kind: 'credit' | 'invoice'; reference: string; dueDate: string | null; amountCents: number; held: boolean }>;
  invoicesCents: number; creditsCents: number; totalCents: number; overStop: boolean; warnings: string[]; status: string; decidedByName: string | null; decidedAt: string | null; createdAt: string;
}

export function PaymentRunPage() {
  const { data, isLoading } = useQuery<{ items: Run[] }>({ queryKey: ['/api/purchasing/payment-runs'] });
  const act = useAct();
  const run = data?.items[0];
  return (
    <div className="mx-auto max-w-5xl">
      <PurchasingTabs />
      <PageHeader
        title="Payment run"
        description="The vendor payment run for the 16th, proposed from Account Balances: everything due through the 15th of next month, credits first, stopping above $25,000."
        actions={<Button variant="outline" onClick={() => act(() => post('/api/purchasing/payment-runs/propose'), 'Proposal ready')} data-testid="button-propose-run">Propose now</Button>}
      />
      <p className="mb-4 rounded-md border bg-muted/40 px-3 py-2 text-sm" data-testid="text-nothing-paid">ProTech OS never pays anything here. Approving records your decision; you pay in Account Balances or on the vendor's site.</p>
      {isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : !run ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-run">No proposal yet. One is made on the 16th, or press Propose now.</CardContent></Card>
      ) : (
        <Card data-testid={`card-run-${run.id}`}>
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
            <CardTitle className="text-base">Run for {day(run.runDate)} · due through {day(run.throughDate)}</CardTitle>
            <Chip tone={run.status === 'approved' ? 'good' : run.status === 'declined' ? 'bad' : run.overStop ? 'warn' : 'muted'} testId="run-status">
              {run.status === 'proposed' ? (run.overStop ? 'Over the $25,000 stop' : 'Waiting for you') : run.status === 'approved' ? `Approved by ${run.decidedByName}` : `Declined by ${run.decidedByName}`}
            </Chip>
          </CardHeader>
          <CardContent className="space-y-3 p-0 text-sm">
            {run.warnings.length > 0 && <ul className="mx-4 list-disc space-y-1 rounded-md bg-amber-500/10 py-2 pl-8 pr-3 text-xs">{run.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>}
            <ul className="divide-y border-t" data-testid="list-run-lines">
              {run.lines.map((l, i) => (
                <li key={i} className={cn('flex flex-wrap items-center justify-between gap-2 px-4 py-2', l.held && 'text-muted-foreground')}>
                  <span>{l.vendor} · {l.kind === 'credit' ? 'Credit' : 'Invoice'} {l.reference}{l.dueDate ? ` · due ${day(l.dueDate)}` : ''}{l.held ? ' · held for you (past the stop)' : ''}</span>
                  <span className="tabular-nums">{l.kind === 'credit' ? `−${money(l.amountCents)}` : money(l.amountCents)}</span>
                </li>
              ))}
              {run.lines.length === 0 && <li className="px-4 py-6 text-center text-muted-foreground">Nothing due through {day(run.throughDate)}.</li>}
            </ul>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3">
              <span data-testid="text-run-total">Invoices {money(run.invoicesCents)} − credits {money(run.creditsCents)} = <span className="font-semibold">{money(run.totalCents)}</span></span>
              {run.status === 'proposed' && (
                <div className="flex gap-2">
                  <Button onClick={() => act(() => post(`/api/purchasing/payment-runs/${run.id}/approve`), 'Approved (nothing was paid)')} data-testid="button-approve-run">Approve</Button>
                  <Button variant="outline" onClick={() => act(() => post(`/api/purchasing/payment-runs/${run.id}/decline`), 'Declined')} data-testid="button-decline-run">Decline</Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// ---------- Settings ----------

interface SettingsValue { totalTolerancePercent: number; unquotedAutoLimitCents: number; namedItemNoticeLimitCents: number; claimMinutes: number; returnLabelWaitMinutes: number }

export function SettingsPage() {
  const { data } = useQuery<{ value: SettingsValue; defaults: SettingsValue }>({ queryKey: ['/api/purchasing/settings'] });
  const { data: meta } = useMeta();
  const act = useAct();
  const [form, setForm] = useState<Record<string, string> | null>(null);
  const v = data?.value;
  const f = form ?? (v ? { tol: String(v.totalTolerancePercent), unq: String(v.unquotedAutoLimitCents / 100), named: String(v.namedItemNoticeLimitCents / 100), claim: String(v.claimMinutes), wait: String(v.returnLabelWaitMinutes ?? 30) } : null);
  const set = (k: string) => (e: { target: { value: string } }) => setForm({ ...(f ?? {}), [k]: e.target.value });
  return (
    <div className="mx-auto max-w-3xl">
      <PurchasingTabs />
      <PageHeader title="Purchasing settings" description="Limits the purchase rules use. Vendor routing, ship-to, PO naming, order timing and the card split are in Admin → Business rules." />
      {!f ? <p className="text-sm text-muted-foreground">Loading…</p> : (
        <Card>
          <CardContent className="grid grid-cols-1 gap-4 py-5 sm:grid-cols-2">
            <div className="grid gap-1.5"><Label htmlFor="s-tol">Placed total may be over the approved total by (%)</Label><Input id="s-tol" type="number" min={0} max={50} value={f.tol} onChange={set('tol')} data-testid="input-setting-tolerance" /></div>
            <div className="grid gap-1.5"><Label htmlFor="s-unq">Necessary parts not in the scope approve themselves up to ($)</Label><Input id="s-unq" type="number" min={0} value={f.unq} onChange={set('unq')} /></div>
            <div className="grid gap-1.5"><Label htmlFor="s-named">Named items approve themselves, with a notice to Ben, under ($)</Label><Input id="s-named" type="number" min={0} value={f.named} onChange={set('named')} /></div>
            <div className="grid gap-1.5"><Label htmlFor="s-claim">GrokBot's claim on an order or a return lasts (minutes)</Label><Input id="s-claim" type="number" min={5} value={f.claim} onChange={set('claim')} /></div>
            <div className="grid gap-1.5"><Label htmlFor="s-wait">Tell Ben when a requested return has no label after (minutes)</Label><Input id="s-wait" type="number" min={5} value={f.wait} onChange={set('wait')} data-testid="input-setting-return-wait" /></div>
            <p className="text-xs text-muted-foreground sm:col-span-2">Mike (Project Manager) and Ben have no set limit for items they add themselves (D-41). Substitutions, backorders and items showing "Call" always wait for Ben.</p>
            {meta?.canApprove && (
              <div className="sm:col-span-2">
                <Button data-testid="button-save-settings" onClick={() => act(() => put('/api/purchasing/settings', {
                  totalTolerancePercent: Number(f.tol), unquotedAutoLimitCents: Math.round(Number(f.unq) * 100), namedItemNoticeLimitCents: Math.round(Number(f.named) * 100), claimMinutes: Number(f.claim),
                  returnLabelWaitMinutes: Number(f.wait) || 30,
                }), 'Saved').then(() => setForm(null))}>Save</Button>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
