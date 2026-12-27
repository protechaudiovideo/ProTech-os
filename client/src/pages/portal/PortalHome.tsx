// The job's portal page: everything the client has with ProTech for this project, with a pay button on each open
// invoice (the payments build's pay page).
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ChevronRight, CreditCard, Download, FileSignature, FileText, Receipt, Wallet } from 'lucide-react';
import { StatusBadge, type StatusTone } from '@/components/ds/status-badge';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError, post } from '@/lib/api';
import { base, day, openPayLink, usd, type CoState, type PortalOverview, type ProposalState } from './api';

export const PROPOSAL_STATE: Record<ProposalState, { label: string; tone: StatusTone }> = {
  open: { label: 'Ready for you', tone: 'info' },
  signing: { label: 'Waiting for your signature', tone: 'warn' },
  accepted: { label: 'Accepted', tone: 'ok' },
  expired: { label: 'Expired', tone: 'neutral' },
  replaced: { label: 'Unavailable', tone: 'neutral' },
  withdrawn: { label: 'Unavailable', tone: 'neutral' },
};
export const CO_STATE: Record<CoState, { label: string; tone: StatusTone }> = {
  open: { label: 'Ready for you', tone: 'info' },
  signing: { label: 'Waiting for your signature', tone: 'warn' },
  accepted: { label: 'Accepted', tone: 'ok' },
  declined: { label: 'Declined', tone: 'neutral' },
  withdrawn: { label: 'Being updated', tone: 'neutral' },
};
const METHOD: Record<string, string> = { card: 'Card', ach: 'Bank transfer (ACH)', check: 'Check', cash: 'Cash', wire: 'Wire', other: 'Other' };

export function PortalStatus({ loading, error }: { loading: boolean; error: unknown }) {
  if (loading) return <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  return (
    <Card><CardContent role="alert" className="py-8 text-center text-sm" data-testid="text-portal-invalid">
      {error instanceof ApiError && error.status === 404 ? 'This link is not active any more. Please ask ProTech for a new one.' : error instanceof ApiError && error.status === 429 ? 'Too many requests. Please wait a minute and try again.' : 'This page could not load. Please try again in a moment.'}
    </CardContent></Card>
  );
}

function Row({ href, title, sub, badge }: { href: string; title: string; sub: string; badge: React.ReactNode }) {
  return (
    <Link href={href} className="flex min-h-14 items-center justify-between gap-3 rounded-lg border bg-background p-3 text-left transition-colors hover:bg-muted/50" data-testid={`row-${href.split('/').slice(-2).join('-')}`}>
      <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 flex-[1_1_8rem] [overflow-wrap:anywhere]">
          <span className="block font-medium">{title}</span>
          <span className="block text-xs text-muted-foreground">{sub}</span>
        </span>
        {badge}
      </span>
      <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

export function PortalHome({ token }: { token: string }) {
  const { data, error, isLoading } = useQuery<PortalOverview>({ queryKey: [base(token)], retry: false, staleTime: 0, gcTime: 0 });
  const [paying, setPaying] = useState<string | null>(null);
  const [payError, setPayError] = useState<string | null>(null);
  if (isLoading || error || !data) return <PortalStatus loading={isLoading} error={error} />;

  const pay = async (id: string) => {
    setPaying(id);
    setPayError(null);
    try {
      const r = await post<{ payUrl: string }>(`${base(token)}/invoices/${encodeURIComponent(id)}/pay`);
      openPayLink(r.payUrl);
    } catch (e) {
      setPayError(e instanceof ApiError ? e.message : 'Payment could not start. Please try again.');
      setPaying(null);
    }
  };
  const proposal = data.proposals.find(p => p.state === 'open' || p.state === 'signing');
  const change = data.changeOrders.find(c => c.state === 'open' || c.state === 'signing');
  const due = data.invoices.reduce((s, i) => s + (i.state === 'open' || i.state === 'partial' ? i.balanceCents : 0), 0);
  return (
    <LayoutStack space="section" className="[overflow-wrap:anywhere]">
      <section className="space-y-1 [overflow-wrap:anywhere]">
        <p className="text-sm text-muted-foreground">Hello{data.customerName ? `, ${data.customerName}` : ''}</p>
        <h1 className="text-2xl font-semibold tracking-tight" data-testid="text-portal-job">{data.job.name}</h1>
        {data.job.address && <p className="text-sm text-muted-foreground">{data.job.address}</p>}
      </section>

      {due > 0 && (
        <Card variant="selected" data-testid="card-balance-due">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
            <Button surface="cell" type="button" className="text-left" onClick={() => document.getElementById("portal-invoices")?.focus()}><span className="block text-sm text-brand">Balance due · View invoices</span><span className="text-2xl font-semibold tabular-nums">{usd(due)}</span></Button>
            <Wallet className="size-8 text-primary" />
            {proposal ? <Link className="w-full text-sm text-brand" href={'/portal/' + token + '/proposals/' + proposal.id}>Review proposal · {proposal.title}</Link>
              : change && <Link className="w-full text-sm text-brand" href={'/portal/' + token + '/change-orders/' + change.id}>Review change · {change.title}</Link>}
          </CardContent>
        </Card>
      )}

      {data.guide && (
        <Card data-testid="card-portal-guide">
          <CardHeader className="pb-2"><CardTitle>Your system guide</CardTitle></CardHeader>
          <CardContent className="space-y-3 text-sm">
            <p>Everyday controls, equipment, warranty details and how to get help.</p>
            <LayoutRow>
              <Button asChild><a href={`${base(token)}/guide`} rel="noreferrer">Open guide</a></Button>
              <Button asChild variant="secondary"><a href={`${base(token)}/guide.pdf`} rel="noreferrer"><Download /> Printable PDF</a></Button>
            </LayoutRow>
          </CardContent>
        </Card>
      )}
      <Card data-testid="card-portal-proposals">
        <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><FileText className="size-4" /> Proposals</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {!data.proposals.length && <p className="text-muted-foreground">No proposals yet.</p>}
          {data.proposals.map((p) => (
            <Row key={p.id} href={`/portal/${token}/proposals/${p.id}`} title={p.title} sub={`Proposal ${p.number} · version ${p.version} · ${usd(p.totalCents)}`}
              badge={<StatusBadge dot={false} wrap tone={PROPOSAL_STATE[p.state].tone}>{PROPOSAL_STATE[p.state].label}</StatusBadge>} />
          ))}
        </CardContent>
      </Card>

      {data.changeOrders.length > 0 && (
        <Card data-testid="card-portal-change-orders">
          <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><FileSignature className="size-4" /> Change orders</CardTitle></CardHeader>
          <CardContent className="space-y-2 text-sm">
            {data.changeOrders.map((c) => (
              <Row key={c.id} href={`/portal/${token}/change-orders/${c.id}`} title={c.title} sub={`${c.totalCents < 0 ? 'Credit' : 'Change'} ${usd(Math.abs(c.totalCents))}${c.paid ? ' · paid' : ''}`}
                badge={<StatusBadge dot={false} wrap tone={CO_STATE[c.state].tone}>{CO_STATE[c.state].label}</StatusBadge>} />
            ))}
          </CardContent>
        </Card>
      )}

      <Card id="portal-invoices" tabIndex={-1} className="scroll-mt-6" data-testid="card-portal-invoices">
        <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><Receipt className="size-4" /> Invoices</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {!data.invoices.length && <p className="text-muted-foreground">No invoices yet.</p>}
          {payError && <p className="text-destructive" role="alert">{payError}</p>}
          {data.invoices.map((i) => (
            <div key={i.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-background p-3" data-testid={`row-invoice-${i.number}`}>
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-medium">{i.label} <span className="font-mono text-xs text-muted-foreground">{i.number}</span></p>
                <p className="text-xs text-muted-foreground">{usd(i.amountCents)}{i.dueDate && (i.state === 'open' || i.state === 'partial') ? ` · due ${day(i.dueDate)}` : ''}{i.state === 'partial' ? ` · ${usd(i.paidCents)} applied` : ''}</p>
              </div>
              {i.payUrl ? (
                <Button size="row" disabled={paying === i.id} onClick={() => void pay(i.id)} data-testid={`button-pay-invoice-${i.number}`}><CreditCard /> Pay {usd(i.balanceCents)}</Button>
              ) : i.state === 'paid' ? <StatusBadge dot={false} tone="ok">Paid</StatusBadge>
                : i.state === 'void' ? <StatusBadge dot={false} tone="neutral">Cancelled</StatusBadge>
                : i.state === 'processing' ? <StatusBadge dot={false} tone="info">Processing</StatusBadge>
                : i.state === 'review' ? <StatusBadge dot={false} tone="warn">Under review</StatusBadge>
                : <span>{usd(i.balanceCents)} due</span>}
            </div>
          ))}
        </CardContent>
      </Card>

      {data.payments.length > 0 && (
        <Card data-testid="card-portal-payments">
          <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><Wallet className="size-4" /> Payments</CardTitle></CardHeader>
          <CardContent className="space-y-1 text-sm">
            {data.payments.map((p) => (
              <div key={p.id} className="flex flex-wrap justify-between gap-2 border-b py-2 last:border-0">
                <span>
                  {day(p.receivedAt)} · {METHOD[p.method] ?? p.method}{p.invoiceNumber ? ` · ${p.invoiceNumber}` : ''}
                  {p.status === 'pending' ? ' · processing' : p.status === 'refund_pending' ? ' · refund pending' : p.status === 'disputed' ? ' · under review' : ''}
                  {(p.surchargeCents > 0 || (p.refundedCents ?? 0) > 0) && <span className="block text-xs text-muted-foreground">
                    {[p.surchargeCents > 0 && `Includes ${usd(p.surchargeCents)} card fee`, p.refundedCents != null && p.refundedCents > 0 && `${usd(p.refundedCents)} refunded`].filter(Boolean).join(' · ')}
                  </span>}
                </span>
                <span className="font-medium tabular-nums">{usd(p.amountCents)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card data-testid="card-portal-signed">
        <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><FileSignature className="size-4" /> Signed documents</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          {!data.signed.length && <p className="text-muted-foreground">Nothing signed yet.</p>}
          {data.signed.map((s) => (
            <a key={s.id} href={`${base(token)}/signed/${s.id}`} target="_blank" rel="noreferrer" className="flex min-h-12 items-center justify-between gap-3 rounded-lg border bg-background p-3 hover:bg-muted/50" data-testid={`link-signed-${s.id}`}>
              <span className="min-w-0"><span className="block truncate font-medium">{s.title}</span><span className="block text-xs text-muted-foreground">Signed {day(s.signedAt)}</span></span>
              <Download className="size-4 shrink-0 text-muted-foreground" />
            </a>
          ))}
        </CardContent>
      </Card>
      <p className="text-center text-xs text-muted-foreground">Keep this link: it always shows your latest documents. Questions? Reply to our email or call ProTech Audio &amp; Video.</p>
    </LayoutStack>
  );
}
