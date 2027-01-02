import { EmptyState } from '@/components/ds/empty-state';
import { ChoiceField } from '@/components/ui/choice-field';
import { PageTools } from '@/shell/PageTools';
import { PageSearch } from '../money/common';
import { DToolsArchive } from './dtools-archive';
// Finance → Payments (docs/features/payments.md PAY-030..PAY-038, PAY-050..PAY-056): every payment (Stripe card and
// bank, checks, cash, wires) with filters, totals (received, Stripe's fees, refunds, net), CSV export, one payment's
// details with refunds (admins), and the payment settings (Stripe mode and live switch, automatic sending, client
// emails, card fee, change orders, invoice terms). Admins and Account Balances users only (D-39).
import { LoadError } from '@/components/load-error';
import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useSearch } from 'wouter';
import { AlertTriangle, Download, ExternalLink } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { del, post, put } from '@/lib/api';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS, PAYMENT_STATUS_LABELS, PAYMENT_STATUSES, type CardFeeReview, type PaymentSettings } from '@shared/payments';
import { NotFoundPage } from '../main';
import { PaymentChip, type PaymentRow } from './billing';
import { Chip, longDay, shortDay, useAct, useSeesFinances, usd } from './common';
import { FilterBar, pill, rows, Section, StatLine } from '../clean-kit';

interface List { rows: PaymentRow[]; totals: { count: number; grossCents: number; feeCents: number; refundedCents: number; netCents: number; pendingCents: number }; permissions: { admin: boolean; office: boolean } }
interface StripeState { mode: 'off' | 'test' | 'live'; ready: boolean; fake: boolean; liveKeys: boolean; livePayments: boolean; outboundEnabled: boolean; webhookConfigured: boolean; issues: string[]; label: string }
interface SettingsView { settings: PaymentSettings; cardFee: CardFeeReview; stripe: StripeState; webhookUrl: string; permissions: { admin: boolean } }

export function PaymentsPage() {
  if (!useSeesFinances()) return <NotFoundPage />;
  return <Payments />;
}

const datePill = `${pill} max-[390px]:flex-col max-[390px]:items-stretch max-[390px]:gap-0 max-[390px]:h-auto! max-[390px]:pt-0.5`;

const initialFilters = { from: '', to: '', status: '', method: '', q: '' };

function Payments() {
  const search = useSearch();
  const [, navigate] = useLocation();
  const [f, setF] = useState(initialFilters);
  const qs = useMemo(() => new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString(), [f]);
  const { data, isLoading, error, refetch } = useQuery<List>({ queryKey: [`/api/money/payments${qs ? `?${qs}` : ''}`] });
  const open = new URLSearchParams(search).get('payment');
  const setOpen = (id: string | null) => navigate(id ? `/payments?payment=${id}` : '/payments');
  return (
    <div className="w-full min-w-0">
      <PageHeader title="Payments" description="Every payment: online by card or bank, and checks, cash and wires recorded by hand." className="mb-4" />
      <PageTools
        search={<PageSearch id="pf-q" aria-label="Customer, job or invoice" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="Search payments" data-testid="input-payment-search" />}
        action={<Button size="sm" variant="outline" asChild><a href={`/api/money/payments.csv${qs ? `?${qs}` : ''}`} data-testid="button-export-csv"><Download /> <span><span className="max-[375px]:sr-only">Export </span>CSV</span></a></Button>}
      />
      <DToolsArchive initial="transaction" />
      {error ? <LoadError label="payments" error={error} retry={() => void refetch()} /> : data && <StatLine wrap items={[
        { label: 'Received', value: usd(data.totals.grossCents), testId: 'stat-gross' }, { label: 'Stripe fees', value: usd(data.totals.feeCents), testId: 'stat-fees' },
        { label: 'Refunded', value: usd(data.totals.refundedCents), testId: 'stat-refunded' }, { label: 'Net', value: usd(data.totals.netCents), testId: 'stat-net' },
        { label: 'Bank payments clearing', value: usd(data.totals.pendingCents), testId: 'stat-pending' },
      ]} />}
      <div data-testid="payment-filters">
        <FilterBar wrap className="max-[390px]:[&>div]:grid-cols-[1.25fr_1fr]">
          <label htmlFor="pf-from" className={datePill}><span className="text-ink-muted">From</span><Input id="pf-from" type="date" variant="filter" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label>
          <label htmlFor="pf-to" className={datePill}><span className="text-ink-muted">To</span><Input id="pf-to" type="date" variant="filter" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label>
          <label htmlFor="pf-status" className={pill}><span className="sr-only">Status</span>
            <ChoiceField id="pf-status" density="filter" value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })} data-testid="select-payment-status">
              <option value="">All statuses</option>{PAYMENT_STATUSES.map((s) => <option key={s} value={s}>{PAYMENT_STATUS_LABELS[s]}</option>)}<option value="voided">Undone</option>
            </ChoiceField>
          </label>
          <label htmlFor="pf-method" className={pill}><span className="sr-only">Method</span>
            <ChoiceField id="pf-method" density="filter" value={f.method} onChange={(e) => setF({ ...f, method: e.target.value })} data-testid="select-payment-method-filter">
              <option value="">All methods</option>{PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
            </ChoiceField>
          </label>
        </FilterBar>
      </div>
      <Section className="mb-6">
          {isLoading && <p className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>}
          {data && data.rows.length === 0 && (
            <EmptyState density="compact" icon={null} testId="text-no-payments"
              title={qs ? 'No payments match.' : 'No payments yet.'}
              onClearFilter={qs ? () => setF(initialFilters) : undefined} />
          )}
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
              <div className={`${rows} sm:hidden`} data-testid="list-payments-phone">
                {data.rows.map((p) => (
                  <Button surface="directory-row" key={p.id} type="button" className="justify-between" onClick={() => setOpen(p.id)} data-testid={`card-payment-${p.id}`}>
                    <span className="min-w-0"><span className="block font-medium">{p.customerName ?? '—'}</span><span className="block text-xs text-muted-foreground">{shortDay(p.receivedAt)} · {p.methodDetail ?? p.methodLabel}{p.invoiceNumber ? ` · ${p.invoiceNumber}` : ''}</span></span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5"><span className="tabular-nums">{usd(p.amountCents)}</span><PaymentChip p={p} /></span>
                  </Button>
                ))}
              </div>
            </>
          )}
      </Section>
      <PaymentSettingsCard />
      {open && <PaymentDialog id={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

interface Detail { payment: PaymentRow; refunds: Array<{ id: string; amountCents: number; reason: string | null; status: string; createdAt: string }>; permissions: { admin: boolean } }

function PaymentDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const act = useAct();
  const { data, error, refetch } = useQuery<Detail>({
    queryKey: [`/api/money/payments/${id}`],
    refetchInterval: query => query.state.data?.payment.receiptEmails?.some(email => email.state === 'sending') ? 5000 : false,
  });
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
      <DialogContent viewport="small">
        <DialogHeader>
          <DialogTitle>{p ? `${usd(p.amountCents)} · ${p.customerName ?? 'Payment'}` : 'Payment'}</DialogTitle>
          <DialogDescription>{p ? `${longDay(p.receivedAt)} · ${p.methodDetail ?? p.methodLabel}` : error ? 'Payment details unavailable.' : 'Loading…'}</DialogDescription>
        </DialogHeader>
        {error && <LoadError label="this payment" error={error} retry={() => void refetch()} />}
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
              {p.receiptEmails?.map(email => (
                <div key={email.phase} data-testid={'receipt-' + email.phase} className="space-y-1 border-t border-line py-2 text-sm">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="font-medium">{email.phase === 'processing' ? 'Bank transfer notice' : 'Receipt email'}</span>
                    {email.startedAt && <time dateTime={email.startedAt} className="text-xs text-ink-muted">
                      {new Date(email.startedAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
                    </time>}
                  </div>
                  {email.state === 'uncertain' ? (
                    <div className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                      <p><span className="font-medium">Email status unknown.</span> {email.detail}</p>
                    </div>
                  ) : <p className="text-ink-muted">
                    {email.state === 'sent' ? 'The email provider accepted this message.'
                      : email.state === 'recorded' ? 'Previously marked sent. Provider confirmation is unavailable.'
                      : email.state === 'sending' ? 'Waiting for the email provider to confirm.'
                      : 'Email held. ' + (email.detail ?? '')}
                  </p>}
                </div>
              ))}
            </div>
            {data.refunds.length > 0 && (
              <div className="space-y-1"><div className="text-xs font-medium uppercase text-muted-foreground">Refunds</div>
                {data.refunds.map((r) => <div key={r.id} className="flex justify-between gap-2"><span>{shortDay(r.createdAt)}{r.reason ? ` · ${r.reason}` : ''}</span><span className="tabular-nums">{usd(r.amountCents)}{r.status !== 'succeeded' ? ` (${r.status})` : ''}</span></div>)}
              </div>
            )}
            {data.permissions.admin && refundable && !refund && <Button variant="outline" onClick={() => setRefund(true)} data-testid="button-refund">Refund…</Button>}
            {data.permissions.admin && refund && (
              <div className="space-y-2 rounded-md border border-destructive/40 p-3" data-testid="refund-form">
                <div className="grid grid-cols-2 gap-2">
                  <FieldStack><Label htmlFor="rf-amount">Refund ($)</Label><Input id="rf-amount" type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="input-refund-amount" /></FieldStack>
                  <FieldStack><Label htmlFor="rf-why">Reason</Label><Input id="rf-why" value={reason} onChange={(e) => setReason(e.target.value)} /></FieldStack>
                </div>
                <p className="text-xs text-muted-foreground">Up to {usd(left)}. {p.provider === 'stripe' ? 'Stripe returns it to the client’s card or bank; this cannot be undone.' : 'This only records that you returned the money.'}</p>
                <label className="flex min-h-10 items-center gap-2"><Checkbox checked={sure} onCheckedChange={(v) => setSure(v === true)} data-testid="checkbox-refund-confirm" /> Yes, refund {Number.isFinite(cents) ? usd(cents) : ''}</label>
                <div className="flex gap-2">
                  <Button variant="destructive" disabled={!sure || !(cents > 0 && cents <= left)} data-testid="button-confirm-refund"
                    onClick={async () => { if (await act(() => post(`/api/money/payments/${p.id}/refund`, { amountCents: cents, reason: reason.trim() || undefined, confirm: true }), 'Refunded')) { setRefund(false); setSure(false); setAmount(''); } }}>Refund</Button>
                  <Button variant="ghost" onClick={() => setRefund(false)}>Cancel</Button>
                </div>
              </div>
            )}
            {data.permissions.admin && p.provider === 'manual' && !p.voided && (
              <Button variant="ghost" tone="destructive" data-testid="button-undo-payment"
                onClick={() => { if (window.confirm('Undo this payment? The invoice will show it as unpaid again.')) void act(() => del(`/api/money/payments/${p.id}`), 'Payment undone'); }}>Undo this payment</Button>
            )}
          </div>
        )}
        <DialogFooter><Button variant="ghost" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function PaymentSettingsCard() {
  const act = useAct();
  const { data, error, refetch } = useQuery<SettingsView>({ queryKey: ['/api/money/payments/settings'] });
  const [draft, setDraft] = useState<PaymentSettings | null>(null);
  const [live, setLive] = useState<null | 'on' | 'off'>(null);
  const [typed, setTyped] = useState('');
  useEffect(() => { if (data && !draft) setDraft(data.settings); }, [data, draft]);
  if (error) return <LoadError label="payment settings" error={error} retry={() => void refetch()} />;
  if (!data || !draft) return null;
  const admin = data.permissions.admin;
  const s = data.stripe;
  const toggle = 'flex min-h-11 items-center justify-between gap-3 px-4 py-2 text-sm';
  return (
    // Not card-payment-…: that prefix names the payment rows in the phone list.
    <Section title="Payment settings" testId="section-payment-settings" plain>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <div className="overflow-hidden rounded-xl bg-surface ring-1 ring-line/70">
            <div className="space-y-2 px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">Stripe</span>
                <Chip tone={s.ready ? (s.mode === 'live' ? 'good' : 'info') : 'muted'} testId="text-stripe-mode">{s.mode === 'live' ? (s.ready ? 'Live' : 'Live keys, not taking payments') : s.mode === 'test' ? 'Test mode' : 'Off'}</Chip>
              </div>
              <p className="text-muted-foreground" data-testid="text-stripe-label">{s.label}</p>
              {s.issues.map((i) => <p key={i} className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{i}</p>)}
              <p className="break-all text-xs text-muted-foreground">Webhook address for Stripe: <span className="font-mono">{data.webhookUrl}</span></p>
            </div>
          </div>
          <div className={`overflow-hidden rounded-xl bg-surface ring-1 ring-line/70 ${rows}`}>
            <label className={toggle}>
              <span><span className="font-medium">Live payments</span><span className="block text-xs text-muted-foreground">Allow real card and bank payments through Stripe. This switch leaves email delivery unchanged.</span></span>
              <Switch checked={draft.livePayments} disabled={!admin} onCheckedChange={(v) => { setLive(v ? 'on' : 'off'); setTyped(''); }} data-testid="switch-live-payments" />
            </label>
            <label className={toggle}><span>Send invoices automatically (otherwise each waits for your approval)</span><Switch checked={draft.autoSendInvoices} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, autoSendInvoices: v })} data-testid="switch-auto-send" /></label>
            <label className={toggle}><span>Email invoices with their pay link to clients</span><Switch checked={draft.emailInvoices} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, emailInvoices: v })} data-testid="switch-email-invoices" /></label>
            <label className={toggle}><span>Email receipts to clients</span><Switch checked={draft.emailReceipts} disabled={!admin} onCheckedChange={(v) => setDraft({ ...draft, emailReceipts: v })} data-testid="switch-email-receipts" /></label>
          </div>
          <p className="px-1 text-xs text-muted-foreground">Client emails also need sending switched on for ProTech OS{s.outboundEnabled ? ' (it is on)' : ' (it is off, so they are held)'} and a send-from address (Invoices → Overdue reminders).</p>
        </div>
        <div className="space-y-4">
          <div className={`overflow-hidden rounded-xl bg-surface ring-1 ring-line/70 ${rows}`}>
            <div className="space-y-2 px-4 py-3 text-sm" data-testid="card-fee-status">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">Card processing fee</span>
                <Chip tone="muted">{data.cardFee.customerPercent}% for clients</Chip>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">Saved setting</span>
                <span className="tabular-nums">{data.settings.cardFeeEnabled ? 'On' : 'Off'} · {data.settings.cardFeePercent}%</span>
              </div>
              <p className="text-xs text-muted-foreground">
                {data.cardFee.status === 'simulation'
                  ? 'Simulated credit card payments use ' + data.cardFee.simulatedPercent + '% in this local test only.'
                  : data.cardFee.status === 'unverified'
                    ? 'Checkout cannot verify whether a card qualifies for this fee. The saved rate stays on file.'
                    : 'Clients pay the invoice balance by card or bank transfer without an added fee.'}
              </p>
            </div>
            <div className={toggle}><Label htmlFor="ps-co" className="font-normal">Change orders invoiced on acceptance (%)</Label><Input id="ps-co" type="number" min={1} max={100} density="compact" className="w-24 shrink-0 text-right" disabled={!admin} value={draft.changeOrderPercent} onChange={(e) => setDraft({ ...draft, changeOrderPercent: Number(e.target.value) })} data-testid="input-co-percent" /></div>
            <FieldStack className="px-4 py-3 text-sm">
              <Label htmlFor="ps-terms" className="font-normal">Payment instructions for new invoices and schedules</Label>
              <Textarea id="ps-terms" rows={3} disabled={!admin} value={draft.terms} onChange={(e) => setDraft({ ...draft, terms: e.target.value })} />
              <p className="text-xs text-muted-foreground">Existing invoices and installment schedules keep their original wording.</p>
            </FieldStack>
          </div>
          {admin && <Button size="sm" onClick={() => { const { livePayments: _l, cardFeeEnabled: _enabled, cardFeePercent: _rate, ...rest } = draft; void act(() => put('/api/money/payments/settings', rest), 'Payment settings saved'); }} data-testid="button-save-payment-settings">Save</Button>}
        </div>
      </div>
      {live && (
        <Dialog open onOpenChange={(o) => !o && setLive(null)}>
          <DialogContent className="max-w-md">
            <DialogHeader>
              <DialogTitle>{live === 'on' ? 'Switch live payments on?' : 'Switch live payments off?'}</DialogTitle>
              <DialogDescription>{live === 'on' ? 'Clients will pay with real cards and bank accounts, and real money moves through Stripe. Type LIVE to confirm.' : 'Clients will not be able to pay online with the live keys until you switch it back on.'}</DialogDescription>
            </DialogHeader>
            {live === 'on' && <Input value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Type LIVE to confirm" placeholder="LIVE" autoFocus data-testid="input-live-confirm" />}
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
    </Section>
  );
}
