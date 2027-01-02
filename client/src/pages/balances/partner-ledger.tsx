import { Table } from '@/components/ui/table';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { Mail, RefreshCcw } from 'lucide-react';
import type { SiteView } from '@shared/balances/types';
import { useAuth } from '@/hooks/use-auth';
import { formatCentsOrDash, parseMoneyToCents } from '@shared/balances/money';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { ApiError, post } from '@/lib/api';
import { BALANCES_KEY, runSite } from './api';

export type Ledger = NonNullable<SiteView['partnerLedger']> & { openingBalanceDate?: string; rmaCount?: number };

function date(value: string) {
  return format(parseISO(value), 'MMM d, yyyy');
}

/** Reading the stored ledger must never make its email evidence look newer. */
export function LedgerSource({ ledger }: { ledger: Ledger }) {
  return (
    <p className="mt-0.5 flex flex-wrap items-center gap-x-1 text-xs text-ink-muted">
      <Mail className="size-3.5" aria-hidden /> Daily Gmail scan
      <span className="text-balance">{ledger.lastSyncAt ? `· Last synced ${format(parseISO(ledger.lastSyncAt), 'MMM d, h:mm a')}` : '· No completed sync'}</span>
    </p>
  );
}

export function LedgerDetails({ ledger }: { ledger: Ledger }) {
  const stale = ledger.lastSyncAt && Date.now() - Date.parse(ledger.lastSyncAt) > 36 * 3_600_000;
  return (
    <div className="space-y-1.5 text-xs leading-relaxed text-ink-muted" data-testid="partner-ledger-details">
      {(ledger.statementDate || ledger.latestDocumentDate || ledger.openingBalanceDate) && <div>
        {!ledger.statementDate && ledger.openingBalanceDate && <p>Opening balance from {date(ledger.openingBalanceDate)}</p>}
        {ledger.statementDate && <p>Statement dated {date(ledger.statementDate)}</p>}
        {ledger.latestDocumentDate && <p>Latest document dated {date(ledger.latestDocumentDate)}</p>}
      </div>}
      {ledger.portalCheck && <p>Reconciled with the portal on {date(ledger.portalCheck.date)}. {ledger.portalCheck.count} invoices totaling {formatCentsOrDash(ledger.portalCheck.settledCents)} were settled.</p>}
      {ledger.lastSyncAt && (!ledger.portalCheck || ledger.lastPaymentDate) && <p>
        {ledger.lastPaymentDate ? `Last confirmed payment on ${date(ledger.lastPaymentDate)}.` : 'No payment confirmation found.'}
        {' '}Scheduled payments count only when confirmed.
      </p>}
      {!ledger.lastSyncAt && !ledger.syncError && <p>Waiting for the first Gmail scan to build the ledger.</p>}
      {ledger.syncError && <p role="alert" className="break-words text-danger">Gmail sync failed. {ledger.syncError}</p>}
      {stale && !ledger.syncError && <p className="text-warn">Gmail has not synced in over 36 hours.</p>}
      {ledger.warnings.length > 0 && (
        <ul className="space-y-1 break-words rounded-lg bg-warn-soft p-2 text-warn">
          {ledger.warnings.map((warning, i) => <li key={i}>{warning}</li>)}
        </ul>
      )}
    </div>
  );
}

export function OrderConfirmations({ ledger }: { ledger: Ledger }) {
  const orders = [...(ledger.orders ?? [])].sort((a, b) => b.date.localeCompare(a.date));
  return (
    <details className="rounded-xl border border-line bg-surface text-sm" data-testid="order-confirmations">
      <summary className="cursor-pointer select-none px-3.5 py-3 font-medium">Order confirmations ({orders.length})</summary>
      <p className="px-3.5 pb-3 text-xs text-ink-muted">Only invoiced purchases affect the estimated balance. Order confirmations are listed here for reference.</p>
      {orders.length > 0 && (
        <div className="max-h-80 overflow-auto rounded-b-xl">
          <Table layout="embedded" density="responsive" className="text-left" aria-label="Partner Store order confirmations">
            <thead className="sticky top-0 bg-surface-sunk text-ink-muted">
              <tr>
                <th scope="col" className="w-[37%] py-2 pl-3.5 pr-1 max-sm:pl-2.5 font-medium">Order / date</th>
                <th scope="col" className="px-1 py-2 font-medium">Invoice</th>
                <th scope="col" className="w-[31%] py-2 pl-1 pr-3.5 max-sm:pr-2.5 text-right font-medium">Order total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {orders.map(order => (
                <tr key={order.orderNumber} className="align-top">
                  <th scope="row" className="py-2 pl-3.5 pr-1 max-sm:pl-2.5 font-normal">
                    <span className="break-all font-medium">{order.orderNumber}</span>
                    <span className="block text-xs text-ink-muted">{date(order.date)}</span>
                  </th>
                  <td className="px-1 py-2">
                    {order.invoiceNumbers.length ? order.invoiceNumbers.map(number => (
                      <span key={number} className="block break-all">{number}</span>
                    )) : <span className="text-ink-muted">No match</span>}
                    {order.needsReview && <span className="block text-xs font-medium text-warn">Needs review</span>}
                  </td>
                  <td className="whitespace-nowrap py-2 pl-1 pr-3.5 max-sm:pr-2.5 text-right tabular-nums">{formatCentsOrDash(order.totalCents)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      )}
    </details>
  );
}

type Result = { status: string; detail: string };

export function LedgerActions({ canSync, canRefresh, busy, siteId }: { siteId?: SiteView['id']; canSync: boolean; canRefresh: boolean; busy: boolean }) {
  const qc = useQueryClient();
  const [action, setAction] = useState<'sync' | 'refresh' | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function run(next: 'sync' | 'refresh') {
    if (busy || action) return;
    setAction(next);
    setResult(null);
    try {
      const response = next === 'sync'
        ? await post<Result>(siteId ? `/api/balances/mail/${siteId}/sync` : '/api/balances/partner-store/sync')
        : await runSite(siteId ?? 'snapone', 'manual');
      setResult({ status: response.status, detail: response.detail });
    } catch (error) {
      setResult({ status: 'error', detail: error instanceof ApiError ? error.message : 'Could not refresh this ledger. Please try again.' });
    } finally {
      await qc.invalidateQueries({ queryKey: BALANCES_KEY });
      setAction(null);
    }
  }

  return (
    <>
      {canRefresh && <Button size="sm" variant="ghost" disabled={busy || !!action} onClick={() => void run('refresh')} data-testid={`button-run-now-${siteId ?? 'snapone'}`}>
        <RefreshCcw className={action === 'refresh' ? 'animate-spin' : ''} />{action === 'refresh' ? 'Refreshing…' : 'Refresh ledger'}
      </Button>}
      {canSync && <Button size="sm" variant="outline" disabled={busy || !!action} onClick={() => void run('sync')} data-testid={siteId ? `button-sync-gmail-${siteId}` : 'button-sync-gmail'}>
        <Mail />{action === 'sync' ? 'Syncing…' : 'Sync Gmail'}
      </Button>}
      {!siteId && (canSync || canRefresh) && <p className="w-full text-xs text-ink-muted">Refresh reads the saved ledger.{canSync && ' Sync Gmail checks for new emails.'}</p>}
      {result && <p className={`w-full break-words text-xs ${result.status === 'ok' ? 'text-ok' : 'text-danger'}`} role={result.status === 'ok' ? 'status' : 'alert'}>{result.detail}</p>}
    </>
  );
}

/** Only record an independently verified zero balance on every invoice due through the 16th. */
export function PortalReconciliation({ site }: { site: SiteView }) {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [net, setNet] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const ledger = site.partnerLedger;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const cycle = today.slice(0, 7) + '-16';
  const statementDate = ledger?.statementDate;
  if (site.id !== 'snapone' || !user?.isAdmin || !statementDate || !ledger.lastSyncAt || ledger.syncError || ledger.portalCheck ||
      today < cycle || statementDate >= cycle || site.data?.balanceDueCents == null) return null;
  const rows = site.data.invoices.filter(i => i.dueDate && i.dueDate <= cycle);
  if (!rows.length) return null;
  const settledCents = rows.reduce((n, row) => n + (row.balanceCents ?? 0), 0);
  const netCents = site.data.balanceDueCents - settledCents;
  const matches = /^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(net.trim()) && parseMoneyToCents(net) === netCents;
  async function save() {
    if (!matches || saving) return;
    setSaving(true);
    setError('');
    try {
      await post('/api/balances/partner-store/reconcile', {
        statementDate, cycle, invoiceNumbers: rows.map(i => i.invoiceNumber), settledCents, netCents,
      });
      await qc.invalidateQueries({ queryKey: BALANCES_KEY });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Refresh the ledger to verify whether the comparison was saved.');
    } finally { setSaving(false); }
  }
  return (
    <details className="rounded-xl border border-line bg-surface p-3.5 text-sm">
      <summary className="cursor-pointer font-medium">Reconcile with Partner Store</summary>
      <div className="mt-3 space-y-3">
        <p>Confirm a zero balance in the portal for {rows.length === 1 ? 'the invoice' : `all ${rows.length} invoices`} due through {date(cycle)}. This closes {formatCentsOrDash(settledCents)} in the ledger only. No payment will be sent.</p>
        <p className="break-words text-xs text-ink-muted">{rows.map(i => i.invoiceNumber).join(' · ')}</p>
        <FieldStack>
          <Label htmlFor="partner-store-balance">Portal balance after unused credits</Label>
          <Input id="partner-store-balance" inputMode="decimal" className="max-w-xs" placeholder="0.00"
            aria-invalid={!!net && !matches} aria-describedby={net ? 'partner-store-result' : undefined}
            value={net} disabled={saving} onChange={e => setNet(e.target.value)} />
          {net && !matches && <p id="partner-store-result" className="text-warn">The balance does not match the remaining invoices and credits.</p>}
          {matches && <p id="partner-store-result">Reconciled balance {formatCentsOrDash(netCents)}</p>}
        </FieldStack>
        <Button size="sm" disabled={!matches || saving} onClick={() => void save()}>{saving ? 'Saving…' : 'Record settled invoices'}</Button>
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </details>
  );
}
