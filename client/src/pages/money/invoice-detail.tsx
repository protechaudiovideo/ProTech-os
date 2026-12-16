// One invoice issued by ProTech OS (docs/features/payments.md PAY-001..PAY-012), for the office: amount, balance,
// the client's pay link (copy, open), sending (Ben sends; others ask Ben), mark sent, record a payment, void (admins),
// the printable invoice, its payments and the job's payment schedule.
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ArrowLeft, Copy, ExternalLink, FileText, Send, Wallet } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { post } from '@/lib/api';
import { NotFoundPage } from '../main';
import { InvoiceChip, payPath, PaymentChip, RecordPaymentDialog, useCopy, type InvoiceRow, type PaymentRow } from './billing';
import { longDay, shortDay, useAct, useSeesFinances, usd } from './common';
import { row, rowLink, rows, Section, StatLine } from '../clean-kit';

interface Detail {
  invoice: InvoiceRow & { lines: Array<{ label: string; amountCents: number }>; sentVia: string | null; paidAt: string | null };
  customer: { email: string | null; firstName: string | null } | null;
  payments: PaymentRow[];
  schedule: { totalCents: number; termsName: string; milestones: Array<{ label: string; percent: number; amountCents: number; invoiceNumber: string | null; state: string }> } | null;
  permissions: { admin: boolean; office: boolean };
}

const SEND: Record<string, string> = { none: 'Not sent', awaiting_approval: 'Waiting for Ben to approve sending', held: 'Not emailed', sent: 'Sent' };

export function InvoiceDetailPage({ id }: { id: string }) {
  if (!useSeesFinances()) return <NotFoundPage />;
  return <InvoiceDetail id={id} />;
}

function InvoiceDetail({ id }: { id: string }) {
  const act = useAct();
  const copy = useCopy();
  const { data, isLoading, error, refetch } = useQuery<Detail>({ queryKey: [`/api/money/invoices/${id}`] });
  const [paying, setPaying] = useState(false);
  if (error) return <LoadError label="this invoice" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <div className="mx-auto max-w-4xl text-sm text-muted-foreground">Loading…</div>;
  const i = data.invoice;
  const open = i.status !== 'void' && i.status !== 'paid';
  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <Link href="/invoices" className="inline-flex min-h-8 items-center gap-1 text-[13px] text-muted-foreground hover:underline"><ArrowLeft className="size-3.5" /> Invoices</Link>
      <PageHeader title={`Invoice ${i.number}`} description={`${i.kindLabel} · ${i.label}`} testId="text-invoice-title"
        actions={<InvoiceChip inv={i} />} className="mb-2" />
      <StatLine className="mb-0" items={[['Amount', usd(i.amountCents)], ['Paid', usd(i.paidCents)], ['Balance', usd(i.balanceCents)], ['Due', i.dueDate ? shortDay(i.dueDate) : '—']].map(([k, v]) => ({ label: k, value: v, testId: `text-invoice-${k.toLowerCase()}` }))} />
      <div className="grid gap-5 md:grid-cols-3">
        <div className="space-y-4 md:col-span-2">
          <Section>
            <div className={rows}>
              {i.pendingCents > 0 && <p className="px-4 py-2.5 text-sm text-amber-700 dark:text-amber-400">{usd(i.pendingCents)} in a bank payment that is still clearing.</p>}
              <div className="px-4 py-2.5 text-sm text-muted-foreground">
                {i.customerName && <>For <Link href={`/customers/${i.customerId}`} className="text-foreground hover:underline">{i.customerName}</Link>{data.customer?.email ? ` (${data.customer.email})` : ' (no email)'}</>}
                {i.jobId && <> · job <Link href={`/projects/${i.jobId}?tab=invoices`} className="text-foreground hover:underline">{i.jobName}</Link></>}
              </div>
              <div className="px-4 py-2.5 text-sm text-muted-foreground" data-testid="text-send-state">{SEND[i.sendState] ?? i.sendState}{i.sentAt ? ` ${longDay(i.sentAt)}${i.sentVia === 'email' ? ' by email' : ''}` : ''}{i.sendState === 'held' && i.sendDetail ? `: ${i.sendDetail}` : ''}{i.status === 'void' && i.voidReason ? ` · Void: ${i.voidReason}` : ''}</div>
              {i.lines.map((l, n) => <div key={n} className={row}><span className="min-w-0">{l.label}</span><span className="shrink-0 tabular-nums">{usd(l.amountCents)}</span></div>)}
            </div>
          </Section>
          <div className="flex flex-wrap gap-2">
            {open && <Button size="sm" variant="outline" onClick={() => void copy(i.payUrl)} data-testid="button-copy-pay-link"><Copy /> Copy pay link</Button>}
            <Button size="sm" variant="outline" asChild><a href={payPath(i.payUrl)} target="_blank" rel="noreferrer" data-testid="link-client-view"><ExternalLink /> Client view</a></Button>
            <Button size="sm" variant="outline" asChild><a href={`${payPath(i.payUrl)}/invoice`} target="_blank" rel="noreferrer" data-testid="link-invoice-pdf"><FileText /> Printable / PDF</a></Button>
          </div>
          {open && data.permissions.office && (
            <div className="flex flex-wrap gap-2">
              {i.sendState !== 'sent' && i.sendState !== 'awaiting_approval' && (
                <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/money/invoices/${i.id}/send`), data.permissions.admin ? 'Sent (or held: see the note)' : 'Sent to Ben for approval')} data-testid="button-send-invoice">
                  <Send /> {data.permissions.admin ? 'Email it now' : 'Ask Ben to send it'}
                </Button>
              )}
              {!i.sentAt && <Button size="sm" variant="outline" onClick={() => act(() => post(`/api/money/invoices/${i.id}/mark-sent`), 'Marked as sent')} data-testid="button-mark-sent">I sent the link myself</Button>}
              <Button size="sm" onClick={() => setPaying(true)} data-testid="button-record-payment"><Wallet /> Record a payment</Button>
              {data.permissions.admin && i.paidCents === 0 && i.pendingCents === 0 && (
                <details>
                  <summary className="cursor-pointer px-2 py-2 text-sm">Invoice actions</summary>
                <Button size="sm" variant="ghost" className="text-destructive" data-testid="button-void-invoice"
                  onClick={() => { const reason = window.prompt('Void this invoice? Enter a reason of at least 3 characters to confirm.'); if (reason && reason.trim().length >= 3) void act(() => post(`/api/money/invoices/${i.id}/void`, { reason: reason.trim() }), 'Invoice voided'); }}>Void</Button>
                </details>
              )}
            </div>
          )}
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
