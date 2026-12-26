// Invoices and payments on a job or a customer (docs/features/payments.md PAY-060, PAY-061): the invoices ProTech OS
// issued with their balance and pay link, the payments, totals, and the office's actions (new invoice, record a
// payment by hand, send, copy the pay link). Only admins and Account Balances users get here (the server checks).
import { ChoiceField } from '@/components/ui/choice-field';
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import { useState } from 'react';
import type { JobHistoryReview } from '@shared/job-invoice-history';
import { ReviewCharge } from './job-history';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Copy, ExternalLink, Plus, Wallet } from 'lucide-react';
import { Button, type ButtonProps } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/hooks/use-toast';
import { post, put } from '@/lib/api';
import { INVOICE_KIND_LABELS, INVOICE_STATUS_LABELS, MANUAL_METHODS, PAYMENT_METHOD_LABELS, type InvoiceKindValue, type InvoiceStatus, type ReceiptEmailEvidence } from '@shared/payments';
import { Chip, shortDay, todayYmd, useAct, usd } from './common';

export interface InvoiceRow {
  followUpHold: import('@shared/money').FollowUpHold | null;
  id: string; number: string; kind: string; kindLabel: string; status: string; label: string; amountCents: number; paidCents: number; pendingCents: number; balanceCents: number;
  dueDate: string | null; overdue: boolean; daysOverdue: number; issuedAt: string; sentAt: string | null; sendState: string; sendDetail: string | null;
  jobId: string | null; jobName: string | null; customerId: string | null; customerName: string | null; milestoneId: string | null; payUrl: string; voidReason: string | null;
}
export interface PaymentRow {
  id: string; receivedAt: string; status: string; statusLabel: string; method: string; methodLabel: string; methodDetail: string | null; provider: string; providerRef: string | null; livemode: boolean;
  amountCents: number; surchargeCents: number; appliedCents: number; feeCents: number | null; refundedCents: number; netCents: number;
  invoiceId: string | null; invoiceNumber: string | null; jobId: string | null; jobName: string | null; customerId: string | null; customerName: string | null;
  providerStatus: string | null; verifyUrl: string | null; failureReason: string | null; note: string | null; voided: boolean; receiptState: string | null; receiptDetail: string | null; receiptEmails: ReceiptEmailEvidence[];
}
interface Billing {
  invoices: InvoiceRow[]; payments: PaymentRow[];
  totals: { invoicedCents: number; paidCents: number; pendingCents: number; balanceCents: number; overdueCents: number; receivedCents: number; feeCents: number };
  autoInvoice?: boolean | null;
}

export function InvoiceChip({ inv }: { inv: Pick<InvoiceRow, 'status' | 'overdue' | 'daysOverdue' | 'pendingCents'> & { id?: string } }) {
  const tone = inv.status === 'paid' ? 'good' : inv.status === 'void' ? 'muted' : inv.overdue ? 'bad' : inv.status === 'partially_paid' ? 'warn' : 'info';
  const label = inv.overdue && inv.status !== 'paid' && inv.status !== 'void' ? `Overdue ${inv.daysOverdue} ${inv.daysOverdue === 1 ? 'day' : 'days'}` : inv.pendingCents > 0 && inv.status !== 'paid' ? 'Bank payment clearing' : INVOICE_STATUS_LABELS[inv.status as InvoiceStatus] ?? inv.status;
  return <Chip tone={tone} testId={inv.id ? `status-invoice-${inv.id}` : undefined}>{label}</Chip>;
}

export function PaymentChip({ p }: { p: Pick<PaymentRow, 'status' | 'statusLabel' | 'providerStatus' | 'id'> }) {
  const tone = p.status === 'succeeded' ? 'good' : p.status === 'pending' ? 'warn' : p.status === 'failed' || p.status === 'disputed' ? 'bad' : 'muted';
  return <Chip tone={tone} testId={`status-payment-${p.id}`}>{p.providerStatus === 'verification_required' ? 'Waiting for bank check' : p.statusLabel}</Chip>;
}

export function CopyPayLink({ link, children, ...props }: Omit<ButtonProps, 'onClick'> & { link: string }) {
  const { toast } = useToast();
  const [manual, setManual] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      toast({ title: 'Pay link copied' });
    } catch {
      setManual(true);
    }
  }
  return (
    <>
      <Button {...props} type="button" onClick={() => void copy()}>{children}</Button>
      <TextActionDialog
        open={manual} onOpenChange={setManual}
        title="Copy pay link" description="Automatic copying is unavailable. Copy the selected link."
        label="Pay link" readOnly initialValue={link}
      />
    </>
  );
}

/** The pay page's path (works on whichever address ProTech OS is opened at). */
export const payPath = (url: string) => url.replace(/^https?:\/\/[^/]+/, '');

const SEND_TEXT: Record<string, string> = { awaiting_approval: 'Waiting for Ben to approve sending', held: 'Not emailed', sent: 'Sent', sending: 'Sending email', uncertain: 'Check email delivery', approved: 'Approved' };

/** The job's (or customer's) invoices, payments and balance. */
export function BillingCard({ jobId, customerId, title = 'Invoices and payments', history }: { jobId?: string; customerId?: string; title?: string; history?: JobHistoryReview | null }) {
  const url = jobId ? `/api/money/jobs/${jobId}/billing` : `/api/money/customers/${customerId}/billing`;
  const { data } = useQuery<Billing>({ queryKey: [url] });
  const act = useAct();
  const [dialog, setDialog] = useState<null | 'new' | { pay: InvoiceRow }>(null);
  if (!data) return null;
  const t = data.totals;
  return (
    <Card data-testid="card-billing">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0 pb-3">
        <CardTitle className="text-base">{title}</CardTitle>
        <Button size="sm" variant="outline" onClick={() => setDialog('new')} data-testid="button-new-invoice"><Plus /> New invoice</Button>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-4">
          {[
            ['Invoiced', usd(t.invoicedCents), 'stat-billing-invoiced'], ['Paid', usd(t.paidCents), 'stat-billing-paid'],
            ['Balance', usd(t.balanceCents), 'stat-billing-balance'], ['Overdue', usd(t.overdueCents), 'stat-billing-overdue'],
          ].map(([k, v, id]) => <div key={id} className="min-w-0"><div className="font-semibold tabular-nums" data-testid={id}>{v}</div><div className="text-[11px] text-muted-foreground">{k}</div></div>)}
        </div>
        {t.pendingCents > 0 && <p className="text-xs text-amber-700 dark:text-amber-400">{usd(t.pendingCents)} in bank payments still clearing.</p>}
        {history && data.autoInvoice != null && <p className="text-small text-ink-muted">Issue new charges manually after reviewing the original invoices.</p>}
        {jobId && !history && data.autoInvoice != null && (
          <label className="flex min-h-10 items-center gap-2 text-sm">
            <Switch checked={data.autoInvoice} onCheckedChange={(v) => act(() => put(`/api/money/jobs/${jobId}/auto-invoice`, { enabled: v }), v ? 'Invoices will be issued as milestones come due' : 'Automatic invoices off for this job')} data-testid="switch-auto-invoice" />
            Issue invoices automatically as milestones come due
          </label>
        )}
        <div className="divide-y divide-line overflow-hidden rounded-xl ring-1 ring-line/70" data-testid="list-billing-invoices">
          {data.invoices.length === 0 && <p className="px-3 py-2.5 text-muted-foreground">No invoices from ProTech OS yet.</p>}
          {data.invoices.map((i) => (
            <div key={i.id} className="space-y-1.5 px-3 py-2.5" data-testid={`row-invoice-${i.number}`}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <Link href={`/invoices/${i.id}`} className="font-medium hover:underline" data-testid={`link-invoice-${i.number}`}>{i.number}</Link>
                  <span className="text-muted-foreground"> · {INVOICE_KIND_LABELS[i.kind as InvoiceKindValue] ?? i.kind} · {i.label}</span>
                  <div className="text-xs text-muted-foreground">{i.dueDate ? `Due ${shortDay(i.dueDate)}` : ''}{i.sendState !== 'none' ? ` · ${SEND_TEXT[i.sendState] ?? i.sendState}` : ''}{i.sendState === 'held' && i.sendDetail ? `: ${i.sendDetail}` : ''}</div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="tabular-nums">{usd(i.amountCents)}</span>
                  {i.status !== 'paid' && i.status !== 'void' && i.paidCents > 0 && <span className="text-xs text-muted-foreground">({usd(i.balanceCents)} left)</span>}
                  <InvoiceChip inv={i} />
                </div>
              </div>
              {i.status !== 'void' && i.status !== 'paid' && (
                <div className="-ml-2 flex flex-wrap gap-1">
                  <CopyPayLink link={i.payUrl} size="sm" variant="ghost" data-testid={`button-copy-link-${i.number}`}><Copy /> Copy pay link</CopyPayLink>
                  <Button size="sm" variant="ghost" onClick={() => setDialog({ pay: i })} data-testid={`button-record-payment-${i.number}`}><Wallet /> Record a payment</Button>
                  <Button size="sm" variant="ghost" asChild><a href={payPath(i.payUrl)} target="_blank" rel="noreferrer" data-testid={`link-client-view-${i.number}`}><ExternalLink /> Client view</a></Button>
                </div>
              )}
            </div>
          ))}
        </div>
        {data.payments.length > 0 && (
          <div className="space-y-1" data-testid="list-billing-payments">
            <div className="px-1 text-[13px] font-semibold text-ink-muted">Payments</div>
            {data.payments.map((p) => (
              <Link key={p.id} href={`/payments?payment=${p.id}`} className="flex min-h-10 items-center justify-between gap-2 rounded-md px-1 hover:bg-accent/50">
                <span className="min-w-0 truncate">{shortDay(p.receivedAt)} · {p.methodDetail ?? p.methodLabel}{p.invoiceNumber ? ` · ${p.invoiceNumber}` : ''}</span>
                <span className="flex shrink-0 items-center gap-1.5"><span className="tabular-nums">{usd(p.amountCents)}</span><PaymentChip p={p} /></span>
              </Link>
            ))}
          </div>
        )}
      </CardContent>
      {dialog === 'new' && <NewInvoiceDialog history={history} scheduled={data.autoInvoice != null} jobId={jobId} customerId={customerId} onClose={() => setDialog(null)} />}
      {dialog && dialog !== 'new' && <RecordPaymentDialog invoice={dialog.pay} onClose={() => setDialog(null)} />}
    </Card>
  );
}

export function NewInvoiceDialog({ jobId, customerId, scheduled, onClose, history }: { history?: JobHistoryReview | null; scheduled?: boolean; jobId?: string; customerId?: string; onClose: () => void }) {
  const act = useAct();
  const [kind, setKind] = useState<InvoiceKindValue>('service');
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [due, setDue] = useState(todayYmd());
  const cents = Math.round(Number(amount) * 100);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const fingerprint = JSON.stringify([history?.revision, cents, kind, label, due]);
  const reviewed = !history?.needsReconciliation || confirmed === fingerprint;
  const ok = label.trim() && Number.isFinite(cents) && cents > 0 && reviewed;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>New invoice</DialogTitle><DialogDescription>Numbered by ProTech OS, with a pay link for the client. It goes to Ben before it is emailed.</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <FieldStack><Label htmlFor="ni-kind">Kind</Label>
            <ChoiceField id="ni-kind" className="w-full" value={kind} onChange={(e) => setKind(e.target.value as InvoiceKindValue)} data-testid="select-new-invoice-kind">
              {(['service', 'change_order', 'progress', 'deposit', 'final', 'other'] as const).filter(k => !(jobId && k === 'change_order') && (!scheduled || !['deposit', 'progress', 'final'].includes(k))).map((k) => <option key={k} value={k}>{INVOICE_KIND_LABELS[k]}</option>)}
            </ChoiceField>
          </FieldStack>
          {jobId && <p className="text-sm text-muted-foreground">Bill changes from the signed change order.{scheduled && ' Use the job’s schedule for deposit, progress and final invoices.'}</p>}
          <FieldStack><Label htmlFor="ni-label">What it is for</Label><Input id="ni-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Service call, Friday Dec 18" data-testid="input-new-invoice-label" /></FieldStack>
          <div className="grid grid-cols-2 gap-3">
            <FieldStack><Label htmlFor="ni-amount">Amount ($)</Label><Input id="ni-amount" type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="input-new-invoice-amount" /></FieldStack>
            <FieldStack><Label htmlFor="ni-due">Due</Label><Input id="ni-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></FieldStack>
          </div>
          {history?.needsReconciliation && <ReviewCharge history={history} cents={cents} checked={reviewed}
            onChange={v => setConfirmed(v ? fingerprint : null)} />}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!ok} data-testid="button-create-invoice"
            onClick={async () => { if (await act(() => post('/api/money/invoices', { jobId: jobId ?? null, customerId: customerId ?? null, kind, label: label.trim(), amountCents: cents, dueDate: due || null,
              archiveReview: history?.needsReconciliation ? { revision: history.revision, distinctCharge: true } : undefined }), 'Invoice issued')) onClose(); }}>Issue invoice</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function RecordPaymentDialog({ invoice, onClose }: { invoice: Pick<InvoiceRow, 'id' | 'number' | 'balanceCents' | 'pendingCents'>; onClose: () => void }) {
  const act = useAct();
  const open = Math.max(0, invoice.balanceCents - invoice.pendingCents);
  const [amount, setAmount] = useState((open / 100).toFixed(2));
  const [method, setMethod] = useState<(typeof MANUAL_METHODS)[number]>('check');
  const [on, setOn] = useState(todayYmd());
  const [ref, setRef] = useState('');
  const cents = Math.round(Number(amount) * 100);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Record a payment</DialogTitle><DialogDescription>{invoice.number}: {usd(open)} open. For checks, cash and wires (online payments record themselves).</DialogDescription></DialogHeader>
        <div className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <FieldStack><Label htmlFor="rp-amount">Amount ($)</Label><Input id="rp-amount" type="number" inputMode="decimal" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="input-payment-amount" /></FieldStack>
            <FieldStack><Label htmlFor="rp-method">Method</Label>
              <ChoiceField id="rp-method" className="w-full" value={method} onChange={(e) => setMethod(e.target.value as typeof method)} data-testid="select-payment-method">
                {MANUAL_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>)}
              </ChoiceField>
            </FieldStack>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FieldStack><Label htmlFor="rp-on">Received</Label><Input id="rp-on" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></FieldStack>
            <FieldStack><Label htmlFor="rp-ref">Check / reference</Label><Input id="rp-ref" value={ref} onChange={(e) => setRef(e.target.value)} data-testid="input-payment-ref" /></FieldStack>
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!(cents > 0)} data-testid="button-save-payment"
            onClick={async () => { if (await act(() => post(`/api/money/invoices/${invoice.id}/payments`, { amountCents: cents, method, receivedOn: on || undefined, reference: ref.trim() || undefined }), 'Payment recorded')) onClose(); }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
