// One invoice issued by ProTech OS (docs/features/payments.md PAY-001..PAY-012), for the office: amount, balance,
// the client's pay link (copy, open), sending (Ben sends; others ask Ben), mark sent, record a payment, void (admins),
// the printable invoice, its payments and the job's payment schedule.
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ArrowLeft, Copy, ExternalLink, FileText, Send, Wallet } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { post } from '@/lib/api';
import { NotFoundPage } from '../main';
import { InvoiceChip, payPath, PaymentChip, RecordPaymentDialog, useCopy, type InvoiceRow, type PaymentRow } from './billing';
import { longDay, shortDay, useAct, useSeesFinances, usd } from './common';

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
  const { data, isLoading } = useQuery<Detail>({ queryKey: [`/api/money/invoices/${id}`] });
  const [paying, setPaying] = useState(false);
  if (isLoading || !data) return <div className="mx-auto max-w-4xl text-sm text-muted-foreground">Loading…</div>;
  const i = data.invoice;
  const open = i.status !== 'void' && i.status !== 'paid';
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <Link href="/invoices" className="inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:underline"><ArrowLeft className="size-4" /> Invoices</Link>
      <PageHeader title={`Invoice ${i.number}`} description={`${i.kindLabel} · ${i.label}`} testId="text-invoice-title"
        actions={<InvoiceChip inv={i} />} className="mb-2" />
      <div className="grid gap-4 md:grid-cols-3">
        <Card className="md:col-span-2">
          <CardContent className="space-y-4 py-4 text-sm">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {[['Amount', usd(i.amountCents)], ['Paid', usd(i.paidCents)], ['Balance', usd(i.balanceCents)], ['Due', i.dueDate ? shortDay(i.dueDate) : '—']].map(([k, v]) => (
                <div key={k}><div className="text-xs text-muted-foreground">{k}</div><div className="font-semibold tabular-nums" data-testid={`text-invoice-${k.toLowerCase()}`}>{v}</div></div>
              ))}
            </div>
            {i.pendingCents > 0 && <p className="text-amber-700 dark:text-amber-400">{usd(i.pendingCents)} in a bank payment that is still clearing.</p>}
            <div className="text-muted-foreground">
              {i.customerName && <>For <Link href={`/customers/${i.customerId}`} className="text-foreground hover:underline">{i.customerName}</Link>{data.customer?.email ? ` (${data.customer.email})` : ' (no email)'}</>}
              {i.jobId && <> · job <Link href={`/projects/${i.jobId}?tab=invoices`} className="text-foreground hover:underline">{i.jobName}</Link></>}
            </div>
            <div className="text-muted-foreground" data-testid="text-send-state">{SEND[i.sendState] ?? i.sendState}{i.sentAt ? ` ${longDay(i.sentAt)}${i.sentVia === 'email' ? ' by email' : ''}` : ''}{i.sendState === 'held' && i.sendDetail ? `: ${i.sendDetail}` : ''}{i.status === 'void' && i.voidReason ? ` · Void: ${i.voidReason}` : ''}</div>
            <div className="space-y-1">
              {i.lines.map((l, n) => <div key={n} className="flex justify-between gap-2"><span>{l.label}</span><span className="tabular-nums">{usd(l.amountCents)}</span></div>)}
            </div>
            <div className="flex flex-wrap gap-2">
              {open && <Button variant="outline" className="min-h-10" onClick={() => void copy(i.payUrl)} data-testid="button-copy-pay-link"><Copy /> Copy pay link</Button>}
              <Button variant="outline" className="min-h-10" asChild><a href={payPath(i.payUrl)} target="_blank" rel="noreferrer" data-testid="link-client-view"><ExternalLink /> Client view</a></Button>
              <Button variant="outline" className="min-h-10" asChild><a href={`${payPath(i.payUrl)}/invoice`} target="_blank" rel="noreferrer" data-testid="link-invoice-pdf"><FileText /> Printable / PDF</a></Button>
            </div>
            {open && data.permissions.office && (
              <div className="flex flex-wrap gap-2 border-t pt-3">
                {i.sendState !== 'sent' && i.sendState !== 'awaiting_approval' && (
                  <Button className="min-h-10" onClick={() => act(() => post(`/api/money/invoices/${i.id}/send`), data.permissions.admin ? 'Sent (or held: see the note)' : 'Sent to Ben for approval')} data-testid="button-send-invoice">
                    <Send /> {data.permissions.admin ? 'Email it now' : 'Ask Ben to send it'}
                  </Button>
                )}
                {!i.sentAt && <Button variant="outline" className="min-h-10" onClick={() => act(() => post(`/api/money/invoices/${i.id}/mark-sent`), 'Marked as sent')} data-testid="button-mark-sent">I sent the link myself</Button>}
                <Button variant="outline" className="min-h-10" onClick={() => setPaying(true)} data-testid="button-record-payment"><Wallet /> Record a payment</Button>
                {data.permissions.admin && i.paidCents === 0 && i.pendingCents === 0 && (
                  <Button variant="ghost" className="min-h-10 text-destructive" data-testid="button-void-invoice"
                    onClick={() => { const reason = window.prompt('Why void this invoice?'); if (reason && reason.trim().length >= 3) void act(() => post(`/api/money/invoices/${i.id}/void`, { reason: reason.trim() }), 'Invoice voided'); }}>Void</Button>
                )}
              </div>
            )}
          </CardContent>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-base">Payments</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm" data-testid="list-invoice-payments">
              {data.payments.length === 0 && <p className="text-muted-foreground">None yet.</p>}
              {data.payments.map((p) => (
                <Link key={p.id} href={`/payments?payment=${p.id}`} className="flex min-h-10 items-center justify-between gap-2 hover:underline">
                  <span className="min-w-0 truncate">{shortDay(p.receivedAt)} · {p.methodDetail ?? p.methodLabel}</span>
                  <span className="flex items-center gap-1.5"><span className="tabular-nums">{usd(p.amountCents)}</span><PaymentChip p={p} /></span>
                </Link>
              ))}
            </CardContent>
          </Card>
          {data.schedule && (
            <Card>
              <CardHeader className="pb-2"><CardTitle className="text-base">Payment schedule</CardTitle></CardHeader>
              <CardContent className="space-y-1 text-sm">
                <p className="text-xs text-muted-foreground">{data.schedule.termsName} · {usd(data.schedule.totalCents)}</p>
                {data.schedule.milestones.map((m, n) => (
                  <div key={n} className={`flex justify-between gap-2 ${m.invoiceNumber === i.number ? 'font-medium' : ''}`}><span>{m.label} ({m.percent}%)</span><span className="tabular-nums">{usd(m.amountCents)} · {m.state === 'paid' ? 'paid' : m.state === 'invoiced' ? 'invoiced' : 'later'}</span></div>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      </div>
      {paying && <RecordPaymentDialog invoice={i} onClose={() => setPaying(false)} />}
    </div>
  );
}
