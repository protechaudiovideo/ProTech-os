// Finance → Payments (docs/features/payments.md PAY-030..PAY-038, PAY-050..PAY-056): every payment (Stripe card and
// bank, checks, cash, wires) with filters, totals (received, Stripe's fees, refunds, net), CSV export, one payment's
// details with refunds (admins), and the payment settings (Stripe mode and live switch, automatic sending, client
// emails, card fee, change orders, invoice terms). Admins and Account Balances users only (D-39).
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearch } from 'wouter';
import { AlertTriangle, Download, ExternalLink } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { del, post, put } from '@/lib/api';
import { MAX_CARD_FEE_PERCENT, PAYMENT_METHOD_LABELS, PAYMENT_METHODS, PAYMENT_STATUS_LABELS, PAYMENT_STATUSES, type PaymentSettings } from '@shared/payments';
import { NotFoundPage } from '../main';
import { PaymentChip, type PaymentRow } from './billing';
import { Chip, longDay, nativeSelect, shortDay, useAct, useSeesFinances, usd } from './common';

interface List { rows: PaymentRow[]; totals: { count: number; grossCents: number; feeCents: number; refundedCents: number; netCents: number; pendingCents: number }; permissions: { admin: boolean; office: boolean } }
interface StripeState { mode: 'off' | 'test' | 'live'; ready: boolean; fake: boolean; liveKeys: boolean; livePayments: boolean; outboundEnabled: boolean; webhookConfigured: boolean; issues: string[]; label: string }
interface SettingsView { settings: PaymentSettings; stripe: StripeState; webhookUrl: string; permissions: { admin: boolean } }

export function PaymentsPage() {
  if (!useSeesFinances()) return <NotFoundPage />;
  return <Payments />;
}

function Payments() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const [f, setF] = useState({ from: '', to: '', status: '', method: '', q: '' });
  const qs = useMemo(() => new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString(), [f]);
  const { data, isLoading } = useQuery<List>({ queryKey: [`/api/money/payments${qs ? `?${qs}` : ''}`] });
  const open = new URLSearchParams(search).get('payment');
  const setOpen = (id: string | null) => navigate(id ? `/payments?payment=${id}` : '/payments');
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Payments" description="Every payment: online by card or bank, and checks, cash and wires recorded by hand."
        actions={<Button variant="outline" asChild className="min-h-10 sm:min-h-9"><a href={`/api/money/payments.csv${qs ? `?${qs}` : ''}`} data-testid="button-export-csv"><Download /> Export CSV</a></Button>} />
      <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          ['Received', usd(data?.totals.grossCents ?? 0), 'stat-gross'], ['Stripe fees', usd(data?.totals.feeCents ?? 0), 'stat-fees'], ['Refunded', usd(data?.totals.refundedCents ?? 0), 'stat-refunded'],
          ['Net', usd(data?.totals.netCents ?? 0), 'stat-net'], ['Bank payments clearing', usd(data?.totals.pendingCents ?? 0), 'stat-pending'],
        ].map(([k, v, id]) => <Card key={id}><CardContent className="py-3"><div className="text-xs text-muted-foreground">{k}</div><div className="mt-0.5 text-lg font-semibold tabular-nums" data-testid={id}>{v}</div></CardContent></Card>)}
      </div>
      <Card className="mb-4">
        <CardContent className="grid grid-cols-2 gap-3 py-4 sm:grid-cols-5" data-testid="payment-filters">
          <div className="col-span-2 grid gap-1.5 sm:col-span-1"><Label htmlFor="pf-q">Customer, job or invoice</Label><Input id="pf-q" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Search" data-testid="input-payment-search" /></div>
          <div className="grid gap-1.5"><Label htmlFor="pf-from">From</Label><Input id="pf-from" type="date" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pf-to">To</Label><Input id="pf-to" type="date" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="pf-status">Status</Label>
            <select id="pf-status" className={nativeSelect} value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} data-testid="select-payment-status">
              <option value="">All</option>{PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{PAYMENT_STATUS_LABELS[s]}</option>)}<option value="voided">Undone</option>
            </select>
          </div>
          <div className="grid gap-1.5"><Label htmlFor="pf-method">Method</Label>
            <select id="pf-method" className={nativeSelect} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} data-testid="select-payment-method-filter">
              <option value="">All</option>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
            </select>
          </div>
        </CardContent>
      </Card>
      <Card className="mb-6">
        <CardContent className="p-0">
          {isLoading && <p className="p-4 text-sm text-muted-foreground">Loading…</p>}
          {data && data.rows.length === 0 && <p className="p-4 text-sm text-muted-foreground" data-testid="text-no-payments">No payments match.</p>}
          {data && data.rows.length > 0 && (
            <>
              <div className="hidden sm:block">
                <Table data-testid="table-payments">
                  <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>Customer</TableHead><TableHead>Method</TableHead><TableHead>Invoice</TableHead><TableHead className="text-right">Amount</TableHead><TableHead className="text-right">Fee</TableHead><TableHead className="text-right">Net</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {data.rows.map((p) => (
                      <TableRow key={p.id} className="cursor-pointer" onClick={() => setOpen(p.id)} data-testid={`row-payment-${p.id}`}>
                        <TableCell className="whitespace-nowrap">{shortDay(p.receivedAt)}</TableCell>
                        <TableCell><div className="font-medium">{p.customerName ?? '—'}</div><div className="text-xs text-muted-foreground">{p.jobName ?? ''}</div></TableCell>
                        <TableCell><div>{p.methodLabel}</div><div className="text-xs text-muted-foreground">{p.methodDetail}</div></TableCell>
                        <TableCell>{p.invoiceNumber ?? '—'}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(p.amountCents)}{p.refundedCents > 0 && <div className="text-xs text-muted-foreground">−{usd(p.refundedCents)} refunded</div>}</TableCell>
                        <TableCell className="text-right tabular-nums text-muted-foreground">{p.feeCents == null ? '—' : usd(p.feeCents)}</TableCell>
                        <TableCell className="text-right tabular-nums">{usd(p.netCents)}</TableCell>
                        <TableCell><PaymentChip p={p} />{p.provider === 'stripe' && !p.livemode && <span className="ml-1 text-xs text-muted-foreground">test</span>}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <div className="divide-y sm:hidden" data-testid="list-payments-phone">
                {data.rows.map((p) => (
                  <button key={p.id} type="button" className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left" onClick={() => setOpen(p.id)} data-testid={`card-payment-${p.id}`}>
                    <span className="min-w-0"><span className="block truncate font-medium">{p.customerName ?? '—'}</span><span className="block truncate text-xs text-muted-foreground">{shortDay(p.receivedAt)} · {p.methodDetail ?? p.methodLabel}{p.invoiceNumber ? ` · ${p.invoiceNumber}` : ''}</span></span>
                    <span className="shrink-0 text-right"><span className="block tabular-nums">{usd(p.amountCents)}</span><PaymentChip p={p} /></span>
                  </button>
                ))}
              </div>
            </>
          )}
        </CardContent>
      </Card>
      <PaymentSettingsCard />
      {open && <PaymentDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface Detail { payment: PaymentRow; refunds: Array<{ id: string; amountCents: number; reason: string | null; status: string; createdAt: string }>; permissions: { admin: boolean } }

function PaymentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const act = useAct();
  const { data } = useQuery<Detail>({ queryKey: [`/api/money/payments/${id}`] });
  const [refund, setRefund] = useState(false);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [sure, setSure] = useState(false);
  const p = data?.payment;
  const left = p ? p.amountCents - p.refundedCents : 0;
  useEffect(() => { if (p && !amount) setAmount((left / 100).toFixed(2)); }, [p, left, amount]);
  const cents = Math.round(Number(amount) * 100);
  const refundable = !!p && ['succeeded', 'partially_refunded'].includes(p.status) && !p.voided;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90svh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{p ? `${usd(p.amountCents)} · ${p.customerName ?? 'Payment'}` : 'Payment'}</DialogTitle>
          <DialogDescription>{p ? `${longDay(p.receivedAt)} · ${p.methodDetail ?? p.methodLabel}` : 'Loading…'}</DialogDescription>
        </DialogHeader>
        {p && (
          <div className="space-y-3 text-sm" data-testid="payment-detail">
            <div className="flex flex-wrap gap-2"><PaymentChip p={p} />{p.provider === 'stripe' ? <Chip>{p.livemode ? 'Stripe' : 'Stripe test'}</Chip> : <Chip>Recorded by hand</Chip>}</div>
            {p.failureReason && <p className="text-destructive">{p.failureReason}</p>}
            {p.providerStatus === 'processing' && <p className="text-muted-foreground">A bank payment: it clears in a few business days. The invoice counts it as paid once it does.</p>}
            {p.providerStatus === 'verification_required' && <p className="text-muted-foreground">Waiting for the client to confirm Stripe’s small test deposits in their bank account.</p>}
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 tabular-nums">
              <dt className="text-muted-foreground">Amount</dt><dd className="text-right">{usd(p.amountCents)}</dd>
              {p.surchargeCents > 0 && <><dt className="text-muted-foreground">Card fee charged</dt><dd className="text-right">{usd(p.surchargeCents)}</dd></>}
              <dt className="text-muted-foreground">Toward the invoice</dt><dd className="text-right">{usd(p.appliedCents)}</dd>
              <dt className="text-muted-foreground">Stripe fee</dt><dd className="text-right">{p.feeCents == null ? 'Not known yet' : usd(p.feeCents)}</dd>
              <dt className="text-muted-foreground">Refunded</dt><dd className="text-right">{usd(p.refundedCents)}</dd>
              <dt className="font-medium">Net</dt><dd className="text-right font-medium">{usd(p.netCents)}</dd>
            </dl>
            <div className="space-y-1">
              {p.invoiceId && <Link href={`/invoices/${p.invoiceId}`} className="flex min-h-10 items-center gap-1 text-primary hover:underline" data-testid="link-payment-invoice">Invoice {p.invoiceNumber} <ExternalLink className="size-3" /></Link>}
              {p.jobId && <Link href={`/projects/${p.jobId}?tab=invoices`} className="flex min-h-10 items-center gap-1 text-primary hover:underline">Job: {p.jobName}</Link>}
              {p.customerId && <Link href={`/customers/${p.customerId}`} className="flex min-h-10 items-center gap-1 text-primary hover:underline">Customer: {p.customerName}</Link>}
              {p.receiptState === 'held' && <p className="text-xs text-muted-foreground">Receipt email held: {p.receiptDetail}</p>}
              {p.receiptState === 'sent' && <p className="text-xs text-muted-foreground">Receipt emailed.</p>}
            </div>
            {data.refunds.length > 0 && (
              <div className="space-y-1"><div className="text-xs font-medium uppercase text-muted-foreground">Refunds</div>
                {data.refunds.map((r) => <div key={r.id} className="flex justify-between gap-2"><span>{shortDay(r.createdAt)}{r.reason ? ` · ${r.reason}` : ''}</span><span className="tabular-nums">{usd(r.amountCents)}{r.status !== 'succeeded' ? ` (${r.status})` : ''}</span></div>)}
              </div>
            )}
            {data.permissions.admin && refundable && !refund && <Button variant="outline" className="min-h-10" onClick={() => setRefund(true)} data-testid="button-refund">Refund…</Button>}
            {data.permissions.admin && refund && (
              <div className="space-y-2 rounded-md border border-destructive/40 p-3" data-testid="refund-form">
                <div className="grid grid-cols-2 gap-2">
                  <div className="grid gap-1.5"><Label htmlFor="rf-amount">Refund ($)</Label><Input id="rf-amount" type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="input-refund-amount" /></div>
                  <div className="grid gap-1.5"><Label htmlFor="rf-why">Reason</Label><Input id="rf-why" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
                </div>
                <p className="text-xs text-muted-foreground">Up to {usd(left)}. {p.provider === 'stripe' ? 'Stripe returns it to the client’s card or bank; this cannot be undone.' : 'This only records that you returned the money.'}</p>
                <label className="flex min-h-10 items-center gap-2"><Checkbox checked={sure} onCheckedChange={(v) => setSure(v === true)} data-testid="checkbox-refund-confirm" /> Yes, refund {Number.isFinite(cents) ? usd(cents) : ''}</label>
                <div className="flex gap-2">
                  <Button variant="destructive" className="min-h-10" disabled={!sure || !(cents > 0 && cents <= left)} data-testid="button-confirm-refund"
                    onClick={async () => { if (await act(() => post(`/api/money/payments/${p.id}/refund`, { amountCents: cents, reason: reason.trim() || undefined, confirm: true }), 'Refunded')) { setRefund(false); setSure(false); setAmount(''); } }}>Refund</Button>
                  <Button variant="ghost" className="min-h-10" onClick={() => setRefund(false)}>Cancel</Button>
                </div>
              </div>
            )}
            {data.permissions.admin && p.provider === 'manual' && !p.voided && (
              <Button variant="ghost" className="min-h-10 text-destructive" data-testid="button-undo-payment"
                onClick={() => { if (window.confirm('Undo this payment? The invoice will show it as unpaid again.')) void act(() => del(`/api/money/payments/${p.id}`), 'Payment undone'); }}>Undo this payment</Button>
            )}
          </div>
        )}
        <DialogFooter><Button variant="ghost" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function PaymentSettingsCard() {
  const act = useAct();
  const { data } = useQuery<SettingsView>({ queryKey: ['/api/money/payments/settings'] });
  const [draft, setDraft] = useState<PaymentSettings | null>(null);
  const [live, setLive] = useState<null | 'on' | 'off'>(null);
  const [typed, setTyped] = useState('');
  useEffect(() => { if (data && !draft) setDraft(data.settings); }, [data, draft]);
  if (!data || !draft) return null;
  const admin = data.permissions.admin;
  const s = data.stripe;
  return (
    <Card data-testid="card-payment-settings">
      <CardHeader className="pb-3"><CardTitle className="text-base">Payment settings</CardTitle></CardHeader>
      <CardContent className="grid gap-6 text-sm lg:grid-cols-2">
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Stripe</span>
            <Chip tone={s.ready ? (s.mode === 'live' ? 'good' : 'info') : 'muted'} testId="text-stripe-mode">{s.mode === 'live' ? (s.ready ? 'Live' : 'Live keys, not taking payments') : s.mode === 'test' ? 'Test mode' : 'Off'}</Chip>
          </div>
          <p className="text-muted-foreground" data-testid="text-stripe-label">{s.label}</p>
          {s.issues.map((i) => <p key={i} className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{i}</p>)}
          <p className="break-all text-xs text-muted-foreground">Webhook address for Stripe: <span className="font-mono">{data.webhookUrl}</span> (events: payment_intent.succeeded, .processing, .payment_failed, charge.refunded, charge.dispute.created, checkout.session.completed).</p>
          <div className="rounded-md border p-3">
            <label className="flex min-h-10 items-center gap-2">
              <Switch checked={draft.livePayments} disabled={!admin} onCheckedChange={(v) => { setLive(v ? 'on' : 'off'); setTyped(''); }} data-testid="switch-live-payments" />
              <span><span className="font-medium">Live payments</span><span className="block text-xs text-muted-foreground">Real cards and bank accounts are charged. Needs live Stripe keys and sending switched on.</span></span>
            </label>
          </div>
          <label className="flex min-h-10 items-center gap-2"><Switch checked={draft.autoSendInvoices} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, autoSendInvoices: v })} data-testid="switch-auto-send" /> Send invoices automatically (otherwise each waits for your approval)</label>
          <label className="flex min-h-10 items-center gap-2"><Switch checked={draft.emailInvoices} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, emailInvoices: v })} data-testid="switch-email-invoices" /> Email invoices with their pay link to clients</label>
          <label className="flex min-h-10 items-center gap-2"><Switch checked={draft.emailReceipts} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, emailReceipts: v })} data-testid="switch-email-receipts" /> Email receipts to clients</label>
          <p className="text-xs text-muted-foreground">Client emails also need sending switched on for ProTech OS{s.outboundEnabled ? ' (it is on)' : ' (it is off, so they are held)'} and a send-from address (Invoices → Overdue reminders).</p>
        </div>
        <div className="space-y-3">
          <label className="flex min-h-10 items-center gap-2"><Switch checked={draft.cardFeeEnabled} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, cardFeeEnabled: v })} data-testid="switch-card-fee" /> Add a card processing fee</label>
          <div className="grid max-w-48 gap-1.5"><Label htmlFor="ps-fee">Card fee (%)</Label><Input id="ps-fee" type="number" min={0} max={MAX_CARD_FEE_PERCENT} step="0.1" disabled={!admin || !draft.cardFeeEnabled} value={draft.cardFeePercent} onChange={(e) => setDraft({ ...draft, cardFeePercent: Number(e.target.value) })} data-testid="input-card-fee" /></div>
          <p className="text-xs text-muted-foreground">Shown to the client before they pay, only on cards; bank payments never have a fee. Surcharges have legal limits: card networks cap them at {MAX_CARD_FEE_PERCENT}%, some states do not allow them, debit and prepaid cards cannot be surcharged, and the card networks expect notice before you start. Check before switching it on.</p>
          <div className="grid max-w-48 gap-1.5"><Label htmlFor="ps-co">Change orders invoiced on acceptance (%)</Label><Input id="ps-co" type="number" min={1} max={100} disabled={!admin} value={draft.changeOrderPercent} onChange={(e) => setDraft({ ...draft, changeOrderPercent: Number(e.target.value) })} data-testid="input-co-percent" /></div>
          <div className="grid gap-1.5"><Label htmlFor="ps-terms">Terms on every invoice</Label><Textarea id="ps-terms" rows={3} disabled={!admin} value={draft.terms} onChange={(e) => setDraft({ ...draft, terms: e.target.value })} /></div>
          {admin && <Button className="min-h-10" onClick={() => { const { livePayments: _l, ...rest } = draft; void act(() => put('/api/money/payments/settings', rest), 'Payment settings saved'); }} data-testid="button-save-payment-settings">Save</Button>}
        </div>
      </CardContent>
      {live && (
        <Dialog open onOpenChange={(o) => !o && setLive(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{live === 'on' ? 'Switch live payments on?' : 'Switch live payments off?'}</DialogTitle>
              <DialogDescription>{live === 'on' ? 'Clients will pay with real cards and bank accounts, and real money moves through Stripe. Type LIVE to confirm.' : 'Clients will not be able to pay online with the live keys until you switch it back on.'}</DialogDescription>
            </DialogHeader>
            {live === 'on' && <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="LIVE" autoFocus data-testid="input-live-confirm" />}
            <DialogFooter>
              <Button variant="ghost" onClick={() => setLive(null)}>Cancel</Button>
              <Button variant={live === 'on' ? 'destructive' : 'default'} disabled={live === 'on' && typed !== 'LIVE'} data-testid="button-confirm-live"
                onClick={async () => {
                  const out = await act(() => post<{ settings: PaymentSettings }>('/api/money/payments/settings/live', { enabled: live === 'on', confirm: typed || undefined }), live === 'on' ? 'Live payments on' : 'Live payments off');
                  if (out) setDraft({ ...draft, livePayments: out.settings.livePayments });
                  setLive(null);
                }}>{live === 'on' ? 'Switch live on' : 'Switch off'}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </Card>
  );
}
