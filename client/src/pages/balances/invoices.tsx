// Open invoices for one distributor (web/pages/invoices.tsx, BAL-034/035): total open, count, Pay invoices
// (Snap AV and Origin), a sortable table on tablet/desktop and stacked cards with sort pills on phones, past-due
// rows highlighted. Same layout. Changed to make it work (D-33): when the latest refresh failed, the last good list
// is still shown, under a note saying why and from when (A-BAL-09); money is integer cents (A-BAL-10).
import { useMemo, useState } from 'react';
import { Link, useParams } from 'wouter';
import { AlertCircle, ArrowLeft, ArrowUpDown } from 'lucide-react';
import { format, isBefore, isValid, parseISO, startOfDay } from 'date-fns';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { formatCents, formatCentsOrDash } from '@shared/balances/money';
import { PAYABLE_SITES, type SiteInvoice } from '@shared/balances/types';
import { TimeAgo, useBalances, useBalancesLevel } from './api';
import PayInvoicesDialog from './PayInvoicesDialog';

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
    <div className="-mx-1 flex items-center gap-2 overflow-x-auto px-1 pb-1">
      <span className="shrink-0 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Sort</span>
      {options.map((opt) => {
        const active = sortKey === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => onSort(opt.key)}
            data-testid={`mobile-sort-${opt.key}`}
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs transition-colors',
              active ? 'border-foreground/40 bg-muted text-foreground' : 'border-border/50 text-muted-foreground hover:text-foreground',
            )}
          >
            {opt.label}
            {active && <span aria-hidden className="text-[10px]">{sortDir === 'asc' ? '↑' : '↓'}</span>}
          </button>
        );
      })}
    </div>
  );
}

function SortHeader({ label, active, dir, onClick, className, testId }: { label: string; active: boolean; dir: SortDir; onClick: () => void; className?: string; testId: string }) {
  return (
    <th className={cn('px-3 py-2 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground', className)}>
      <button type="button" onClick={onClick} data-testid={testId} className={cn('inline-flex items-center gap-1 transition-colors hover:text-foreground', active && 'text-foreground')}>
        {label}
        <ArrowUpDown className={cn('h-3 w-3', active ? 'opacity-100' : 'opacity-40')} />
        {active && <span className="text-[10px]">{dir === 'asc' ? '↑' : '↓'}</span>}
      </button>
    </th>
  );
}

const PastDueTag = ({ className }: { className?: string }) => (
  <span className={cn('inline-block rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wider text-destructive', className)}>Past due</span>
);

export default function InvoicesPage() {
  const { siteId } = useParams<{ siteId: string }>();
  const { data: view, isLoading } = useBalances();
  const { canManage } = useBalancesLevel();
  const site = view?.sites.find((s) => s.id === siteId);
  const invoices = site?.data?.invoices ?? [];
  const paymentMethods = site?.data?.paymentMethods ?? [];
  const supportsPay = Boolean(site && PAYABLE_SITES.includes(site.id) && canManage);
  const canPay = supportsPay && invoices.length > 0 && paymentMethods.length > 0;
  const [payOpen, setPayOpen] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>('dueDate');
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const sorted = useMemo(() => [...invoices].sort((a, b) => compareInvoices(a, b, sortKey, sortDir)), [invoices, sortKey, sortDir]);
  const totalCents = useMemo(() => invoices.reduce((s, i) => s + (i.balanceCents ?? 0), 0), [invoices]);
  const onSort = (key: SortKey) => {
    if (key === sortKey) setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  return (
    <div className="flex min-h-screen flex-col items-center p-4 md:p-8">
      <div className="flex w-full max-w-7xl flex-col gap-8">
        <header className="flex flex-col gap-4 border-b border-border/50 pb-6">
          <Link href="/" className="inline-flex w-fit items-center gap-2 text-sm text-muted-foreground transition-colors hover:text-foreground">
            <ArrowLeft className="h-4 w-4" />
            Back to dashboard
          </Link>
          <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div>
              <p className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Open invoices</p>
              <h1 className="mt-1 text-3xl font-bold tracking-tight text-foreground md:text-4xl" data-testid="text-site-name">{site?.name ?? siteId}</h1>
            </div>
            <div className="flex flex-col items-end gap-3">
              <div className="text-right">
                <p className="font-mono text-xs uppercase tracking-wider text-muted-foreground">Total open</p>
                <p className="mt-1 font-mono text-3xl font-bold tabular-nums text-foreground" data-testid="text-total-open">{formatCents(totalCents)}</p>
                <p className="mt-1 font-mono text-xs text-muted-foreground" data-testid="text-invoice-count">{invoices.length} invoice{invoices.length === 1 ? '' : 's'}</p>
              </div>
              {supportsPay && (
                <Button
                  onClick={() => setPayOpen(true)}
                  disabled={!canPay}
                  data-testid="open-pay-dialog"
                  title={canPay ? `Pay one or more open invoices on ${site?.name}` : invoices.length === 0 ? 'No open invoices to pay' : `No saved cards on file at ${site?.name}`}
                >
                  Pay invoices
                </Button>
              )}
            </div>
          </div>
        </header>

        {!site && !isLoading && (
          <Card>
            <CardHeader>
              <CardTitle>Account not found</CardTitle>
              <CardDescription>No portal with id "{siteId}".</CardDescription>
            </CardHeader>
          </Card>
        )}

        {site && site.status === 'error' && (
          <div className="flex items-start gap-3 rounded-md border border-destructive/20 bg-destructive/10 p-4" data-testid="invoices-error">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-destructive" />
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
              <CardTitle className="text-lg">No open invoices found</CardTitle>
              <CardDescription>There are no outstanding invoices on this account at the last refresh.</CardDescription>
            </CardHeader>
          </Card>
        )}

        {site && invoices.length > 0 && (
          <>
            <div className="flex flex-col gap-3 sm:hidden">
              <MobileSortBar sortKey={sortKey} sortDir={sortDir} onSort={onSort} />
              <ul className="flex flex-col gap-3" data-testid="invoice-card-list">
                {sorted.map((inv) => {
                  const overdue = isPastDue(inv.dueDate);
                  return (
                    <li key={inv.invoiceNumber} className={cn('flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm', overdue && 'border-destructive/40 bg-destructive/5')} data-testid={`invoice-card-${inv.invoiceNumber}`}>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Due</p>
                          <p className={cn('text-lg font-semibold leading-tight', overdue ? 'text-destructive' : 'text-foreground')}>{formatDate(inv.dueDate)}</p>
                          {overdue && <PastDueTag className="mt-1" />}
                        </div>
                        <div className="shrink-0 text-right">
                          <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Balance</p>
                          <p className="font-mono text-2xl font-bold leading-tight tabular-nums text-foreground">{formatCentsOrDash(inv.balanceCents)}</p>
                        </div>
                      </div>
                      <div className="border-t border-border/30 pt-3">
                        <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">P.O. Name</p>
                        <p className="break-words font-medium text-foreground">{inv.reference ?? '—'}</p>
                      </div>
                      <div className="grid grid-cols-3 gap-2 border-t border-border/30 pt-2 text-xs">
                        <div className="min-w-0">
                          <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Invoice #</p>
                          <p className="break-all font-mono text-xs text-muted-foreground">{inv.invoiceNumber}</p>
                        </div>
                        <div>
                          <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Issued</p>
                          <p className="text-xs text-muted-foreground">{formatDate(inv.issueDate)}</p>
                        </div>
                        <div className="text-right">
                          <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">Amount</p>
                          <p className="font-mono text-xs tabular-nums text-muted-foreground">{formatCentsOrDash(inv.amountCents)}</p>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className="flex items-center justify-between rounded-xl border bg-muted/30 p-4">
                <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Total</span>
                <span className="font-mono text-base font-semibold tabular-nums text-foreground">{formatCents(totalCents)}</span>
              </div>
            </div>

            <div className="hidden overflow-hidden rounded-xl border bg-card shadow-md sm:block">
              <div className="overflow-x-auto">
                <table className="w-full text-sm" data-testid="invoice-table">
                  <thead className="border-b border-border/50 bg-muted/30">
                    <tr>
                      <SortHeader label="Invoice #" active={sortKey === 'invoiceNumber'} dir={sortDir} onClick={() => onSort('invoiceNumber')} testId="sort-invoiceNumber" />
                      <th className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-wider text-muted-foreground">P.O. Name</th>
                      <SortHeader label="Issued" active={sortKey === 'issueDate'} dir={sortDir} onClick={() => onSort('issueDate')} testId="sort-issueDate" />
                      <SortHeader label="Due" active={sortKey === 'dueDate'} dir={sortDir} onClick={() => onSort('dueDate')} testId="sort-dueDate" />
                      <th className="px-3 py-2 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">Amount</th>
                      <SortHeader label="Balance" active={sortKey === 'balance'} dir={sortDir} onClick={() => onSort('balance')} className="text-right [&>button]:ml-auto" testId="sort-balance" />
                    </tr>
                  </thead>
                  <tbody>
                    {sorted.map((inv) => {
                      const overdue = isPastDue(inv.dueDate);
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
                      <td colSpan={5} className="px-3 py-2 text-right text-xs font-semibold uppercase tracking-wider text-muted-foreground">Total</td>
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

      {supportsPay && site && view && (
        <PayInvoicesDialog open={payOpen} onClose={() => setPayOpen(false)} site={site} paymentsLive={view.paymentsLive} confirmOverCents={view.confirmOverCents} />
      )}
    </div>
  );
}
