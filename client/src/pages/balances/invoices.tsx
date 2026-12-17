// Open invoices for one distributor (web/pages/invoices.tsx, BAL-034/035): total open, count, Pay invoices
// (Snap AV and Origin), a sortable table on tablet/desktop and stacked cards with sort pills on phones, past-due
// rows highlighted. Same layout. Changed to make it work (D-33): when the latest refresh failed, the last good list
// is still shown, under a note saying why and from when (A-BAL-09); money is integer cents (A-BAL-10).
import { LoadError } from '@/components/load-error';
import { useMemo, useState } from 'react';
import { Link, useParams, useSearch } from 'wouter';
import { AlertCircle, ArrowLeft, ArrowUpDown } from 'lucide-react';
import { format, isBefore, isValid, parseISO, startOfDay } from 'date-fns';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { formatCents, formatCentsOrDash } from '@shared/balances/money';
import { PAYABLE_SITES, type SiteInvoice } from '@shared/balances/types';
import { TimeAgo, useBalances, useBalancesLevel } from './api';
import { useRunReview, type ApprovedCheckout } from './payment-run';
import PayInvoicesDialog from './PayInvoicesDialog';
import { LedgerSource, LedgerDetails, OrderConfirmations, PortalReconciliation } from './partner-ledger';

type SortKey = 'dueDate' | 'issueDate' | 'balance' | 'invoiceNumber';
type SortDir = 'asc' | 'desc';

function formatDate(iso: string | null): string {
  if (!iso) return '—';
  const d = parseISO(iso);
  return isValid(d) ? format(d, 'MMM d, yyyy') : iso;
}

/** Local midnight, so "today" is never shown as past due in the US (date-fns parseISO reads dates as local). */
export function isPastDue(dueIso: string | null): boolean {
  if (!dueIso) return false;
  const d = parseISO(dueIso);
  return isValid(d) && isBefore(d, startOfDay(new Date()));
}

function compareInvoices(a: SiteInvoice, b: SiteInvoice, key: SortKey, dir: SortDir): number {
  const direction = dir === 'asc' ? 1 : -1;
  switch (key) {
    case 'dueDate':
    case 'issueDate': {
      const av = a[key];
      const bv = b[key];
      if (!av && !bv) return 0;
      if (!av) return 1; // missing dates last, either direction
      if (!bv) return -1;
      return av.localeCompare(bv) * direction;
    }
    case 'balance':
      return ((a.balanceCents ?? 0) - (b.balanceCents ?? 0)) * direction;
    case 'invoiceNumber':
      return a.invoiceNumber.localeCompare(b.invoiceNumber, undefined, { numeric: true }) * direction;
  }
}

function MobileSortBar({ sortKey, sortDir, onSort }: { sortKey: SortKey; sortDir: SortDir; onSort: (k: SortKey) => void }) {
  const options: { key: SortKey; label: string }[] = [
    { key: 'dueDate', label: 'Due' },
    { key: 'issueDate', label: 'Issued' },
    { key: 'balance', label: 'Balance' },
    { key: 'invoiceNumber', label: 'Invoice #' },
  ];
  return (
    <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
      <span className="shrink-0 text-xs font-medium text-ink-muted">Sort</span>
      <div className="flex shrink-0 gap-0.5 rounded-lg bg-surface-sunk p-0.5">
      {options.map((opt) => {
        const active = sortKey === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => onSort(opt.key)}
            data-testid={`mobile-sort-${opt.key}`}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
              active ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink',
            )}
          >
            {opt.label}
            {active && <span aria-hidden className="text-[10px]">{sortDir === 'asc' ? '↑' : '↓'}</span>}
          </button>
        );
      })}
      </div>
    </div>
  );
}

function SortHeader({ label, active, dir, onClick, className, testId }: { label: string; active: boolean; dir: SortDir; onClick: () => void; className?: string; testId: string }) {
  return (
    <th className={cn('px-3 py-2 text-left text-xs font-semibold text-muted-foreground', className)}>
      <button type="button" onClick={onClick} data-testid={testId} className={cn('inline-flex items-center gap-1 transition-colors hover:text-foreground', active && 'text-foreground')}>
        {label}
        <ArrowUpDown className={cn('h-3 w-3', active ? 'opacity-100' : 'opacity-40')} />
        {active && <span className="text-[10px]">{dir === 'asc' ? '↑' : '↓'}</span>}
      </button>
    </th>
  );
}

const PastDueTag = ({ className }: { className?: string }) => (
  <span className={cn('inline-block rounded bg-destructive/15 px-1.5 py-0.5 text-xs text-destructive font-medium', className)}>Past due</span>
);

export default function InvoicesPage() {
  const { siteId } = useParams<{ siteId: string }>();
  const runId = new URLSearchParams(useSearch()).get('run');
  const { data: view, isLoading, error, isFetching, refetch } = useBalances({ recheck: runId !== null });
  const { canManage } = useBalancesLevel();
  const site = view?.sites.find((s) => s.id === siteId);
  const ledger = site?.partnerLedger;
  const invoices = site?.data?.invoices ?? [];
  const paymentMethods = site?.data?.paymentMethods ?? [];
  const supportsPay = Boolean(site && PAYABLE_SITES.includes(site.id) && canManage);
  const review = useRunReview(runId, site, isFetching);
  const canPay = supportsPay && (review ? !!review.checkout : invoices.length > 0 && paymentMethods.length > 0);
  const [dialog, setDialog] = useState<{ siteId: string; run?: ApprovedCheckout } | null>(null);
  const [sortKey, setSortKey] = useState<SortKey>('dueDate');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const sorted = useMemo(() => [...invoices].sort((a, b) => compareInvoices(a, b, sortKey, sortDir)), [invoices, sortKey, sortDir]);
  const totalCents = useMemo(() => invoices.reduce((s, i) => s + (i.balanceCents ?? 0), 0), [invoices]);
  const creditCents = site?.data?.creditMemos?.reduce((sum, memo) => sum + (memo.originalCents ?? 0), 0) ?? 0;
  const onSort = (key: SortKey) => {
    if (key === sortKey) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  return (
    <div className="flex flex-col items-center">
      <div className="flex w-full max-w-7xl flex-col gap-4 max-md:px-4">
        <header className="flex flex-col gap-2">
          <Link href="/" className="inline-flex w-fit items-center gap-1 text-small font-medium text-brand">
            <ArrowLeft className="h-4 w-4" />
            Back to dashboard
          </Link>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs text-ink-muted">{ledger ? 'Invoices in the email ledger' : 'Open invoices'}</p>
              <h1 className="text-title text-ink" data-testid="text-site-name">{site?.name ?? siteId}</h1>
            </div>
            <div className="flex flex-col items-end gap-2">
              {site?.data && !error && <div className="text-right">
                <p className="text-xs text-ink-muted">{ledger ? 'Estimated balance' : 'Total open'}</p>
                <p className="font-mono text-[22px] font-semibold leading-7 tabular-nums text-ink" data-testid="text-total-open">{ledger ? formatCentsOrDash(site.data.balanceDueCents) : formatCents(totalCents)}</p>
                <p className="text-xs text-ink-muted" data-testid="text-invoice-count">{invoices.length} invoice{invoices.length === 1 ? '' : 's'}</p>
              </div>}
              {supportsPay && !error && (
                <Button
                  size="sm"
                  onClick={() => setDialog({ siteId, run: review?.checkout })}
                  disabled={!canPay}
                  data-testid="open-pay-dialog"
                  title={review?.reason ?? (canPay ? `Review invoices on ${site?.name}` : invoices.length === 0 ? 'No open invoices to pay' : `No saved cards on file at ${site?.name}`)}
                >
                  {review ? 'Review payment' : 'Pay invoices'}
                </Button>
              )}
              {supportsPay && !review && !error && !canPay && <p className="max-w-40 text-right text-xs text-ink-muted">{invoices.length ? 'No saved cards on file.' : 'No open invoices to pay.'}</p>}
            </div>
          </div>
        </header>

        {review && !error && (
          <section className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface p-4 text-sm" data-testid="payment-run-review">
            <div role="status">
              {review.checkout ? (
                <>
                  <p className="font-semibold">Approved payment · {formatCents(review.checkout.plan.totalCents)}</p>
                  <p className="text-ink-muted">
                    {review.checkout.plan.invoiceNumbers.length} {review.checkout.plan.invoiceNumbers.length === 1 ? 'invoice matches' : 'invoices match'} the latest refresh.
                    {review.checkout.plan.suggestedCard ? ` Verify card •••• ${review.checkout.plan.suggestedCard} before paying.` : ' Account credit covers the full amount.'}
                  </p>
                </>
              ) : review.reason}
            </div>
            <Link href="~/purchasing/payment-run" className="font-medium text-brand">View payment run</Link>
          </section>
        )}
        {error && <LoadError label="account invoices" error={error} retry={() => void refetch()} />}
        {!error && !site && !isLoading && (
          <Card>
            <CardHeader>
              <CardTitle>Account not found</CardTitle>
              <CardDescription>No portal with id "{siteId}".</CardDescription>
            </CardHeader>
          </Card>
        )}

        {ledger && !error && (
          <div className="space-y-1.5 rounded-xl border border-line bg-surface p-3.5">
            <LedgerSource ledger={ledger} />
            <LedgerDetails ledger={ledger} />
            {site?.data && site.data.balanceDueCents !== null && site.data.balanceDueCents !== totalCents && (
              creditCents > 0 && totalCents - creditCents === site.data.balanceDueCents ?
              <p className="text-xs text-ink-muted">{formatCents(totalCents)} in invoices less {formatCents(creditCents)} in credits gives an estimated balance of {formatCents(site.data.balanceDueCents)}.</p> :
              <p className="text-xs text-ink-muted">The itemized invoices do not add up to the ledger estimate. Check the vendor statement for payments, credits or missing invoices.</p>
            )}
          </div>
        )}

        {ledger && site && !error && <PortalReconciliation site={site} />}
        {ledger && !error && <OrderConfirmations ledger={ledger} />}

        {!ledger && site && site.status === 'error' && (
          <div className="flex items-start gap-2.5 rounded-xl bg-destructive/10 p-3" data-testid="invoices-error">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
            <div>
              <p className="text-sm font-medium text-destructive">
                {site.data ? 'The latest refresh of this account failed.' : "Couldn't load invoices because the account itself failed to load."}
              </p>
              <p className="mt-1 text-xs text-destructive/80">{site.reasonLabel}{site.message ? `: ${site.message}` : ''}</p>
              {site.data && site.fetchedAt ? (
                <p className="mt-2 text-xs text-muted-foreground">Showing the last good list, from <TimeAgo date={site.fetchedAt} />.</p>
              ) : (
                <p className="mt-2 text-xs text-muted-foreground">Try clicking "Refresh All" on the dashboard. If the error persists, the site may have changed and the reader needs an update.</p>
              )}
            </div>
          </div>
        )}

        {site && site.data && invoices.length === 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">{ledger ? 'No itemized invoices' : 'No open invoices found'}</CardTitle>
              <CardDescription>{ledger ? 'The email ledger has no invoice details to show.' : 'There are no outstanding invoices on this account at the last refresh.'}</CardDescription>
            </CardHeader>
          </Card>
        )}

        {site && invoices.length > 0 && (
          <>
            <div className="flex flex-col gap-2 sm:hidden">
              <MobileSortBar sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface shadow-card" data-testid="invoice-card-list">
                {sorted.map((inv) => {
                  const overdue = !ledger && isPastDue(inv.dueDate);
                  return (
                    <li key={inv.invoiceNumber} className={cn('flex flex-col gap-1 px-3.5 py-2.5', overdue && 'bg-destructive/5')} data-testid={`invoice-card-${inv.invoiceNumber}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-[11px] leading-[14px] text-ink-muted">P.O. name</p>
                          <p className="break-words text-[14px] font-medium leading-[19px] text-ink">{inv.reference ?? '—'}</p>
                          <p className={cn('text-xs', overdue ? 'font-medium text-destructive' : 'text-ink-muted')}>
                            Due {formatDate(inv.dueDate)}{overdue && <PastDueTag className="ml-1.5 px-1 py-0 text-[11px]" />}
                          </p>
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="text-[11px] leading-[14px] text-ink-muted">Balance</p>
                          <p className="font-mono text-[15px] font-semibold leading-5 tabular-nums text-ink">{formatCentsOrDash(inv.balanceCents)}</p>
                        </div>
                      </div>
                      <p className="text-[11px] text-ink-muted">
                        Invoice # <span className="break-all font-mono">{inv.invoiceNumber}</span> · Issued {formatDate(inv.issueDate)} · Amount <span className="font-mono tabular-nums">{formatCentsOrDash(inv.amountCents)}</span>
                      </p>
                    </li>
                  );
                })}
              </ul>
              <div className="flex items-center justify-between px-3.5">
                <span className="text-small font-semibold text-ink-muted">{ledger ? 'Itemized total' : 'Total'}</span>
                <span className="font-mono text-[15px] font-semibold tabular-nums text-foreground">{formatCents(totalCents)}</span>
              </div>
            </div>

            <div className="hidden overflow-hidden rounded-xl border border-line bg-surface shadow-card sm:block">
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="invoice-table">
                  <thead className="border-b border-border/50 bg-muted/30">
                    <tr>
                      <SortHeader label="Invoice #" active={sortKey === 'invoiceNumber'} dir={sortDir} onClick={() => onSort('invoiceNumber')} testId="sort-invoiceNumber" />
                      <th className="px-3 py-2 text-left text-xs font-semibold text-muted-foreground">P.O. name</th>
                      <SortHeader label="Issued" active={sortKey === 'issueDate'} dir={sortDir} onClick={() => onSort('issueDate')} testId="sort-issueDate" />
                      <SortHeader label="Due" active={sortKey === 'dueDate'} dir={sortDir} onClick={() => onSort('dueDate')} testId="sort-dueDate" />
                      <th className="px-3 py-2 text-right text-xs font-semibold text-muted-foreground">Amount</th>
                      <SortHeader label="Balance" active={sortKey === 'balance'} dir={sortDir} onClick={() => onSort('balance')} className="text-right [&>button]:ml-auto" testId="sort-balance" />
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map((inv) => {
                      const overdue = !ledger && isPastDue(inv.dueDate);
                      return (
                        <tr key={inv.invoiceNumber} className={cn('border-b border-border/30 transition-colors last:border-0 hover:bg-muted/20', overdue && 'bg-destructive/5')} data-testid={`invoice-row-${inv.invoiceNumber}`}>
                          <td className="px-3 py-3 font-mono text-xs text-muted-foreground">{inv.invoiceNumber}</td>
                          <td className="break-words px-3 py-3 font-medium text-foreground">{inv.reference ?? '—'}</td>
                          <td className="px-3 py-3 text-xs text-muted-foreground">{formatDate(inv.issueDate)}</td>
                          <td className={cn('px-3 py-3 font-semibold', overdue ? 'text-destructive' : 'text-foreground')}>
                            {formatDate(inv.dueDate)}
                            {overdue && <PastDueTag className="ml-2" />}
                          </td>
                          <td className="px-3 py-3 text-right font-mono text-xs tabular-nums text-muted-foreground">{formatCentsOrDash(inv.amountCents)}</td>
                          <td className="px-3 py-3 text-right font-mono text-base font-bold tabular-nums text-foreground">{formatCentsOrDash(inv.balanceCents)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="border-t border-border/50 bg-muted/30">
                    <tr>
                      <td colSpan={5} className="px-3 py-2 text-right text-xs font-semibold text-muted-foreground">{ledger ? 'Itemized total' : 'Total'}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-foreground">{formatCents(totalCents)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          </>
        )}

        {isLoading && !site && (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        )}

        <div>
          <Link href="/">
            <Button variant="outline" size="sm">
              <ArrowLeft className="mr-2 h-4 w-4" />
              Back to dashboard
            </Button>
          </Link>
        </div>
      </div>

      {supportsPay && site && view && dialog && dialog.siteId === siteId && (dialog.run?.id ?? null) === runId && (
        <PayInvoicesDialog onClose={() => setDialog(null)} site={site} paymentsLive={view.paymentsLive} confirmOverCents={view.confirmOverCents}
          run={dialog.run} blockedReason={error ? 'Could not verify account balances. Reload before paying.' : review?.reason} />
      )}
    </div>
  );
}
