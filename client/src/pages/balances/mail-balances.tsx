import { useState } from 'react';
import { Link, useParams } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { format, parseISO } from 'date-fns';
import { FileSpreadsheet, RefreshCcw } from 'lucide-react';
import { SITE_IDS, type SiteView } from '@shared/balances/types';
import { formatCentsOrDash as money } from '@shared/balances/money';
import { useAuth } from '@/hooks/use-auth';
import { LoadError } from '@/components/load-error';
import { PageHeader } from '@/components/page-chrome';
import { GroupSection } from '@/components/ds/list';
import { Segmented } from '@/components/ds/segmented';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { BALANCES_KEY, queueAll, runSite, useBalances, useBalancesLevel } from './api';
import { LedgerActions, LedgerDetails, LedgerSource, type Ledger } from './partner-ledger';
import PortalHome from './home';
import PortalInvoices, { isPastDue } from './invoices';

function Distributor({ site, ledger, busy }: { site: SiteView; ledger: Ledger; busy: boolean }) {
  const { user } = useAuth();
  const { canManage } = useBalancesLevel();
  const data = site.data;
  return (
    <section data-testid={`card-site-${site.id}`} className="p-3">
      <LayoutStack space="related">
        <LayoutRow className="justify-between">
          <h2 className="font-semibold">{site.name}</h2>
          <span className="text-lg font-semibold tabular-nums">{money(data?.balanceDueCents ?? null)}</span>
        </LayoutRow>
        <LayoutRow className="justify-between">
          <div className="min-w-0">
            <LayoutRow className="text-sm">
              <Link className="inline-flex items-center font-medium text-primary hover:underline" href={`/invoices/${site.id}`} data-testid={`link-invoices-${site.id}`}>
                Open invoices{data ? ` (${data.invoices.length})` : ''}
              </Link>
              {ledger.rmaCount != null && <span className="text-ink-muted">{ledger.rmaCount} {ledger.rmaCount === 1 ? 'RMA' : 'RMAs'}</span>}
              {data?.availableCreditCents != null && <span className="text-ink-muted">{money(data.availableCreditCents)} available</span>}
            </LayoutRow>
            <LedgerSource ledger={ledger} />
          </div>
          <LayoutRow>
            <LedgerActions siteId={site.id} canSync={!!user?.isAdmin} canRefresh={canManage} busy={busy || !!site.queued || !!site.running} />
          </LayoutRow>
        </LayoutRow>
        {(!ledger.lastSyncAt || ledger.syncError || ledger.warnings.length > 0 || Date.now() - Date.parse(ledger.lastSyncAt) > 36 * 3600000) &&
          <LedgerDetails ledger={ledger} />}
      </LayoutStack>
    </section>
  );
}

export function Home() {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const qc = useQueryClient();
  const { canRefresh } = useBalancesLevel();
  const { data, error, refetch } = useBalances({ poll: busy });
  if (error) return <LoadError label="account balances" error={error} retry={() => void refetch()} />;
  if (!data) return <p role="status">Loading balances…</p>;
  if (data.sites.some(site => !site.partnerLedger)) return <PortalHome />;
  const amounts = data.sites.flatMap(site => site.data?.balanceDueCents ?? []);

  async function refresh() {
    setBusy(true);
    setFailed(false);
    try {
      qc.setQueryData(BALANCES_KEY, await queueAll());
      const outcomes = await Promise.allSettled(SITE_IDS.map(id => runSite(id, 'refresh')));
      setFailed(outcomes.some(r => r.status === 'rejected' || r.value.status !== 'ok'));
    } catch {
      setFailed(true);
    } finally {
      await qc.invalidateQueries({ queryKey: BALANCES_KEY });
      setBusy(false);
    }
  }

  return (
    <LayoutStack className="mx-auto w-full max-w-5xl">
      <PageHeader title="Account Balances" actions={canRefresh && (
        <Button size="sm" onClick={refresh} disabled={busy} data-testid="button-refresh-all">
          <RefreshCcw />{busy ? 'Refreshing…' : 'Refresh all'}
        </Button>
      )} />
      <LayoutRow className="justify-between">
        <div>
          <p className="text-sm text-ink-muted">Estimated balance{amounts.length < data.sites.length && ` · ${amounts.length} of ${data.sites.length} distributors`}</p>
          <p className="text-2xl font-semibold tabular-nums">{money(amounts.length ? amounts.reduce((sum, value) => sum + value, 0) : null)}</p>
        </div>
        <Button size="sm" variant="secondary" asChild>
          <a download href="/api/balances/distributors.xlsx"><FileSpreadsheet />Download Excel</a>
        </Button>
      </LayoutRow>
      <p className="text-sm text-ink-muted">Gmail updates purchases, RMAs, credits and payments daily. Refresh reads the saved ledgers.</p>
      {failed && <p role="alert" className="text-sm text-danger">Some ledgers failed to refresh. Try refreshing them individually.</p>}
      <GroupSection divided>
        {data.sites.map(site => site.partnerLedger && <Distributor key={site.id} site={site} ledger={site.partnerLedger} busy={busy} />)}
      </GroupSection>
    </LayoutStack>
  );
}

const sortFields = { dueDate: 'Due', issueDate: 'Issued', balanceCents: 'Balance', invoiceNumber: 'Invoice #' };
type Sort = keyof typeof sortFields;
const date = (iso: string | null) => iso ? format(parseISO(iso), 'MMM d, yyyy') : '—';

export function InvoicesPage() {
  const { siteId } = useParams<{ siteId: string }>();
  const { data, error, refetch } = useBalances();
  const [sort, setSort] = useState<Sort>('dueDate');
  const [desc, setDesc] = useState(false);
  if (error) return <LoadError label="invoices" error={error} retry={() => void refetch()} />;
  if (!data) return <p role="status">Loading invoices…</p>;
  const site = data.sites.find(s => s.id === siteId);
  if (!site?.partnerLedger || site.id === 'snapone') return <PortalInvoices />;
  const memos = site.data?.creditMemos ?? [];
  const invoices = [...(site.data?.invoices ?? [])].sort((a, b) => {
    const x = a[sort], y = b[sort];
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    const order = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
    return desc ? -order : order;
  });
  return (
    <LayoutStack className="mx-auto w-full max-w-4xl">
      <LayoutRow className="justify-between">
        <div className="min-w-min flex-1">
          <h1 className="text-lg font-semibold" data-testid="text-site-name">{site.name}</h1>
          <LedgerSource ledger={site.partnerLedger} />
        </div>
        <div className="text-right">
          <p className="text-xs text-ink-muted">Estimated balance</p>
          <p className="text-xl font-semibold tabular-nums" data-testid="text-total-open">{money(site.data?.balanceDueCents ?? null)}</p>
        </div>
      </LayoutRow>
      <LedgerDetails ledger={site.partnerLedger} />
      {site.data && <LayoutRow className="justify-between">
        <h2 className="font-medium">Open invoices ({invoices.length})</h2>
        {invoices.length > 1 && <Segmented aria-label="Sort invoices" size="compact" value={sort}
          onChange={(key: Sort) => { setDesc(sort === key && !desc); setSort(key); }}
          options={(Object.keys(sortFields) as Sort[]).map(key => ({
            value: key, label: sortFields[key] + (key === sort ? desc ? ' ↓' : ' ↑' : ''),
          }))} />}
      </LayoutRow>}
      {!!invoices.length && <GroupSection bodyAs="ul" divided>
        {invoices.map(inv => <li key={inv.invoiceNumber} data-testid={`invoice-row-${inv.invoiceNumber}`} className="p-3 text-sm">
          <LayoutRow className="justify-between">
            <span className="break-all font-semibold">{inv.invoiceNumber}</span>
            <span className="font-semibold tabular-nums">{money(inv.balanceCents)}</span>
          </LayoutRow>
          <LayoutRow className="justify-between text-xs text-ink-muted">
            <span className="min-w-0 break-words">{inv.reference && inv.reference + ' · '}Issued {date(inv.issueDate)}</span>
            <span className={isPastDue(inv.dueDate) ? 'text-danger' : undefined}>Due {date(inv.dueDate)}</span>
          </LayoutRow>
          {inv.amountCents !== inv.balanceCents && <p className="text-xs text-ink-muted">Original amount {money(inv.amountCents)}</p>}
        </li>)}
      </GroupSection>}
      {!!memos.length && <GroupSection title="Credit memos" bodyAs="ul" divided>
        {memos.map(memo => <li key={memo.memoNumber} className="p-3 text-sm">
          <LayoutRow className="justify-between"><span>{memo.memoNumber}</span><span>{money(memo.originalCents)}</span></LayoutRow>
        </li>)}
      </GroupSection>}
    </LayoutStack>
  );
}
