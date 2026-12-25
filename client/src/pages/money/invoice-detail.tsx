// One invoice issued by ProTech OS (docs/features/payments.md PAY-001..PAY-012), for the office: amount, balance,
// the client's pay link (copy, open), sending (Ben sends; others ask Ben), mark sent, record a payment, void (admins),
// the printable invoice, its payments and the job's payment schedule.
import { TextActionDialog } from '@/components/ui/text-action-dialog';
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { Copy, ExternalLink, FileText, Send, Wallet } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { post } from '@/lib/api';
import { NotFoundPage } from '../main';
import { InvoiceDelivery, type Delivery } from './invoice-delivery';
import { CollectionPanel } from './collection-review';
import { FollowUpControl } from './follow-up';
import { InvoiceChip, payPath, PaymentChip, RecordPaymentDialog, CopyPayLink, type InvoiceRow, type PaymentRow } from './billing';
import { longDay, shortDay, useAct, useSeesFinances, usd } from './common';
import { row, rowLink, rows, Section, StatLine } from '../clean-kit';

interface Detail {
  delivery: Delivery | null;
  invoice: InvoiceRow & { lines: Array<{ label: string; amountCents: number }>; sentVia: string | null; paidAt: string | null };
  customer: { email: string | null; firstName: string | null } | null;
  payments: PaymentRow[];
  schedule: { totalCents: number; termsName: string; milestones: Array<{ label: string; percent: number; amountCents: number; invoiceNumber: string | null; state: string }> } | null;
  permissions: { admin: boolean; office: boolean };
}

const SEND: Record<string, string> = { none: 'Not sent', awaiting_approval: 'Waiting for Ben to approve sending', held: 'Not emailed', sent: 'Sent', sending: 'Sending email', uncertain: 'Email delivery unconfirmed' };

export function InvoiceDetailPage({ id }: { id: string }) {
  if (!useSeesFinances()) return <NotFoundPage />;
  return <InvoiceDetail id={id} />;
}

function InvoiceDetail({ id }: { id: string }) {
  const act = useAct();
  const { data, isLoading, error, refetch } = useQuery<Detail>({ queryKey: [`/api/money/invoices/${id}`] });
  const [paying, setPaying] = useState(false);
  if (error) return <LoadError label="this invoice" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <div className="mx-auto max-w-4xl text-sm text-muted-foreground">Loading…</div>;
  const i = data.invoice;
  const inFlight = ['sending', 'uncertain'].includes(i.sendState);
  const open = i.status !== 'void' && i.status !== 'paid';
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <PageHeader title={`Invoice ${i.number}`} description={`${i.kindLabel} · ${i.label}`} testId="text-invoice-title"
        actions={<InvoiceChip inv={i} />} className="mb-2" />
      <StatLine className="mb-2 max-sm:[&_dl]:w-full max-sm:[&_dl]:flex-wrap max-sm:[&_dl>div]:flex-auto max-sm:[&_dl>div]:min-w-max max-sm:[&_dl>div]:px-1.5" items={[['Amount', usd(i.amountCents)], ['Paid', usd(i.paidCents)], ['Balance', usd(i.balanceCents)], ['Due', i.dueDate ? shortDay(i.dueDate) : '—']].map(([k, v]) => ({ label: k, value: v, testId: `text-invoice-${k.toLowerCase()}` }))} />
      <div className="grid gap-5 md:grid-cols-3">
        <div className="space-y-4 md:col-span-2">
          <Section>
            <div className={rows}>
              {i.pendingCents > 0 && <p className="px-4 py-2.5 text-sm text-amber-700 dark:text-amber-400">{usd(i.pendingCents)} in a bank payment that is still clearing.</p>}
              <div className="px-4 py-2.5 text-sm text-muted-foreground">
                {i.customerName && <>For <Link href={`/customers/${i.customerId}`} className="text-foreground hover:underline">{i.customerName}</Link>{data.customer?.email ? ` (${data.customer.email})` : ' (no email)'}</>}
                {i.jobId && <> · job <Link href={`/projects/${i.jobId}?tab=invoices`} className="text-foreground hover:underline">{i.jobName}</Link></>}
              </div>
              <div className="px-4 py-2.5 text-sm text-muted-foreground" data-testid="text-send-state">{SEND[i.sendState] ?? i.sendState}{i.sentAt && !inFlight ? ` ${longDay(i.sentAt)}${i.sentVia === 'email' ? ' by email' : ''}` : ''}{['held', 'sent'].includes(i.sendState) && i.sendDetail ? `: ${i.sendDetail}` : ''}{i.status === 'void' && i.voidReason ? ` · Void: ${i.voidReason}` : ''}</div>
              {i.lines.map((l, n) => <div key={n} className={row}><span className="min-w-0">{l.label}</span><span className="shrink-0 tabular-nums">{usd(l.amountCents)}</span></div>)}
            </div>
          </Section>
          <div className="flex flex-wrap gap-2">
            {open && !inFlight && <CopyPayLink link={i.payUrl} size="sm" variant="outline" data-testid="button-copy-pay-link"><Copy /> Copy pay link</CopyPayLink>}
            <Button size="sm" variant="outline" asChild><a href={payPath(i.payUrl)} target="_blank" rel="noreferrer" data-testid="link-client-view"><ExternalLink /> Client view</a></Button>
            <Button size="sm" variant="outline" asChild><a href={`${payPath(i.payUrl)}/invoice`} target="_blank" rel="noreferrer" data-testid="link-invoice-pdf"><FileText /> Printable / PDF</a></Button>
          </div>
          {inFlight && <Section title="Invoice delivery" testId="invoice-delivery">
            <div className="space-y-3 px-4 py-3 text-sm">
              {i.sendState === 'sending' ? <p>A delivery attempt is in progress. Refresh to check its status.</p>
                : <p>{data.delivery ? 'Check the original message in the email provider before sending another copy.'
                  : 'Ask an administrator to verify the original message before sending another copy.'}</p>}
              {i.sendState === 'uncertain' && data.delivery && <InvoiceDelivery id={i.id} number={i.number}
                delivery={data.delivery} balance={i.balanceCents} email={data.customer?.email ?? null} review />}
            </div>
          </Section>}
          {open && data.permissions.office && (
            <div className="flex flex-wrap gap-2">
              {open && i.sentAt && <FollowUpControl subject="invoices" id={i.id} hold={i.followUpHold} pending={i.pendingCents > 0} />}
              {!inFlight && !i.sentAt && i.sendState !== 'awaiting_approval' && !i.pendingCents && (
                <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/money/invoices/${i.id}/send`), data.permissions.admin ? 'Check the delivery status on this invoice' : 'Sent to Ben for approval')} data-testid="button-send-invoice">
                  <Send /> {data.permissions.admin ? 'Email now' : 'Ask Ben to send it'}
                </Button>
              )}
              {!i.sentAt && !inFlight && <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/money/invoices/${i.id}/mark-sent`), 'Marked as sent')} title="I sent the link myself" data-testid="button-mark-sent">Mark as sent</Button>}
              <Button size="sm" onClick={() => setPaying(true)} data-testid="button-record-payment"><Wallet /> Record a payment</Button>
              {data.permissions.admin && !inFlight && !i.pendingCents && (i.paidCents === 0 || (i.sentAt && data.customer?.email)) && (
                <details className="open:w-full">
                  <summary className="cursor-pointer px-2 py-1.5 text-sm">Invoice actions</summary>
                  {i.sentAt && data.customer?.email && data.delivery && <InvoiceDelivery id={i.id} number={i.number}
                    delivery={data.delivery} balance={i.balanceCents} email={data.customer.email} review={false} />}
                  {i.paidCents === 0 && (
                    <TextActionDialog
                      title={`Void invoice ${i.number}?`} label="Reason" description="Enter at least 3 characters to confirm."
                      submitLabel="Void invoice" minLength={3} destructive
                      onConfirm={reason => void act(() => post(`/api/money/invoices/${i.id}/void`, { reason: reason.trim() }), 'Invoice voided')}
                    >
                      <Button size="sm" variant="ghost" className="text-destructive" data-testid="button-void-invoice">Void</Button>
                    </TextActionDialog>
                  )}
                </details>
              )}
            </div>
          )}
          {open && i.sentAt && <CollectionPanel subject="invoices" id={i.id} />}
        </div>
        <div className="space-y-5">
          <Section title="Payments">
            <div className={rows} data-testid="list-invoice-payments">
              {data.payments.length === 0 && <p className="px-4 py-2.5 text-sm text-muted-foreground">None yet.</p>}
              {data.payments.map((p) => (
                <Link key={p.id} href={`/payments?payment=${p.id}`} className={rowLink}>
                  <span className="min-w-0">{shortDay(p.receivedAt)} · {p.methodDetail ?? p.methodLabel}</span>
                  <span className="flex shrink-0 items-center gap-1.5"><span className="tabular-nums">{usd(p.amountCents)}</span><PaymentChip p={p} /></span>
                </Link>
              ))}
            </div>
          </Section>
          {data.schedule && (
            <Section title="Payment schedule">
              <div className={rows}>
                <p className="px-4 py-2 text-xs text-muted-foreground">{data.schedule.termsName} · {usd(data.schedule.totalCents)}</p>
                {data.schedule.milestones.map((m, n) => (
                  <div key={n} className={`${row} ${m.invoiceNumber === i.number ? 'font-medium' : ''}`}><span className="min-w-0">{m.label} ({m.percent}%)</span><span className="shrink-0 tabular-nums">{usd(m.amountCents)} · {m.state === 'paid' ? 'paid' : m.state === 'invoiced' ? 'invoiced' : 'later'}</span></div>
                ))}
              </div>
            </Section>
          )}
        </div>
      </div>
      {paying && <RecordPaymentDialog invoice={i} onClose={() => setPaying(false)} />}
    </div>
  );
}
