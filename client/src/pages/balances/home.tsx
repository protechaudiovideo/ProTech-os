// The dashboard (web/pages/home.tsx): header with last-updated time and Refresh All, the total balance due, one card
// per distributor. Same layout; ProTech colours and the shell are the intended changes. What changed to make it
// work (D-33), all on the cards:
//  - a failed site keeps its last good numbers, with the failure and the time of those numbers next to them (A-BAL-09);
//  - the failure is one clear reason from a fixed list, with what to do about it;
//  - Refresh All starts each site separately and the cards show per-site progress;
//  - people with manage get Run now and the last run's diagnostic (step, page, missing element, screenshot).
// The "Bank & credit accounts" section (Plaid) and the Rocket Money badge are not built (D-33).
import { useAuth } from '@/hooks/use-auth';
import { LoadError } from '@/components/load-error';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CircleDashed, FileText, Loader2, PauseCircle, Play, RefreshCcw } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { formatCents, formatCentsOrDash } from '@shared/balances/money';
import { SITE_IDS, type SiteView } from '@shared/balances/types';
import { BALANCES_KEY, TimeAgo, queueAll, runSite, useBalances, useBalancesLevel } from './api';
import { PageHeader } from '@/components/page-chrome';
import { LedgerActions, LedgerDetails, LedgerSource } from './partner-ledger';

// Thin top-of-page progress bar during a refresh: crawls to ~85% over CRAWL_MS, then completes (BAL-004).
const CRAWL_MS = 18_000;

function RefreshProgressBar({ isActive }: { isActive: boolean }) {
  const [width, setWidth] = useState(0);
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    if (isActive) {
      setVisible(true);
      setWidth(0);
      requestAnimationFrame(() => requestAnimationFrame(() => setWidth(85)));
    } else if (visible) {
      setWidth(100);
      timer.current = setTimeout(() => setVisible(false), 600);
    }
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [isActive]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!visible) return null;
  return (
    <div className="fixed left-0 right-0 top-0 z-50 h-[3px] bg-transparent" data-testid="refresh-progress">
      <div
        className="h-full bg-primary"
        style={{
          width: `${width}%`,
          transition: width === 85 ? `width ${CRAWL_MS}ms cubic-bezier(0.1, 0.35, 0.2, 1)` : width === 100 ? 'width 300ms ease-out' : 'none',
          opacity: !isActive && width === 100 ? 0 : 1,
        }}
      />
    </div>
  );
}

/** The reason box: what went wrong, in one line from the fixed list, the site's short message and what to do. */
function ReasonBox({ site, compact }: { site: SiteView; compact: boolean }) {
  const paused = site.hold !== null;
  const tone = site.reason === 'not_configured' || site.reason === 'login_limit' ? 'amber' : 'red';
  return (
    <div
      className={cn(
        'mt-1.5 flex flex-col gap-1 rounded-lg p-3',
        tone === 'red' ? 'bg-destructive/10' : 'bg-amber-500/10',
        !compact && 'items-center justify-center py-6 text-center',
      )}
      data-testid={`reason-${site.id}`}
    >
      {!compact && <AlertCircle className={cn('h-5 w-5', tone === 'red' ? 'text-destructive' : 'text-amber-600')} />}
      <p className={cn('text-sm font-medium', tone === 'red' ? 'text-destructive' : 'text-amber-700 dark:text-amber-300')} data-testid={`reason-label-${site.id}`}>
        {site.reasonLabel ?? 'Failed to load data'}
      </p>
      {site.reason !== 'not_configured' && site.message && <p className="break-words text-xs text-foreground/80" data-testid={`reason-message-${site.id}`}>{site.message}</p>}
      {site.reasonHelp && <p className="text-xs text-muted-foreground">{site.reasonHelp}</p>}
      {paused && site.hold !== site.reason && (
        <p className="inline-flex items-center gap-1 text-xs text-muted-foreground"><PauseCircle className="h-3 w-3" /> Automatic refreshes are paused.</p>
      )}
    </div>
  );
}

function LastRun({ site }: { site: SiteView }) {
  const run = site.lastRun;
  if (!run) return null;
  const d = run.diagnostic;
  return (
    <details className="text-xs text-muted-foreground" data-testid={`last-run-${site.id}`}>
      <summary className="cursor-pointer select-none">
        Last run: {run.outcome}{run.reason && run.reason !== 'ok' ? ` (${run.reason.replace(/_/g, ' ')})` : ''} · <TimeAgo date={run.finishedAt ?? run.startedAt} />
        {run.durationMs !== null ? ` · ${Math.round(run.durationMs / 1000)} s` : ''}
      </summary>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        <dt>Started by</dt><dd>{run.trigger === 'schedule' ? 'schedule' : run.trigger === 'retry' ? 'automatic retry' : run.trigger === 'refresh' ? 'Refresh All' : 'Run now'}</dd>
        <dt>Login</dt><dd>{run.loggedIn ? 'logged in' : run.usedSavedSession ? 'saved login' : '—'}</dd>
        {run.step && (<><dt>Step reached</dt><dd data-testid={`diag-step-${site.id}`}>{run.step}</dd></>)}
        {d?.urlPath && (<><dt>Page</dt><dd className="break-all font-mono">{d.urlPath}</dd></>)}
        {d?.selector && (<><dt>Missing</dt><dd className="break-all font-mono" data-testid={`diag-selector-${site.id}`}>{d.selector}</dd></>)}
        {d?.screenshotKey && (<><dt>Screenshot</dt><dd><a className="underline" href={`/api/balances/runs/${run.id}/screenshot`} target="_blank" rel="noreferrer">open</a></dd></>)}
      </dl>
    </details>
  );
}

function Numbers({ site, dim }: { site: SiteView; dim: boolean }) {
  const d = site.data!;
  return (
    // Label at the left, the figure at the right, hairlines between: the iOS Settings look.
    <div className={cn('flex flex-col divide-y divide-line', dim && 'opacity-70')}>
      <div className="flex items-baseline justify-between gap-3 py-2">
        <span className="text-small text-ink-muted">{site.partnerLedger ? 'Estimated balance' : 'Balance due'}</span>
        <span className="font-mono text-[17px] font-semibold tabular-nums text-ink" data-testid={`balance-${site.id}`}>{formatCentsOrDash(d.balanceDueCents)}</span>
      </div>
      <div className="flex items-baseline justify-between gap-3 py-2">
        <span className="text-small text-ink-muted">{site.partnerLedger ? 'Est. available credit' : 'Available credit'}</span>
        <span className="font-mono text-[15px] tabular-nums text-primary" data-testid={`available-${site.id}`}>{formatCentsOrDash(d.availableCreditCents)}</span>
      </div>
      {d.creditMemos.length > 0 && (
        // BAL-003: Origin draws its credit memos down before charging the card.
        <div className="flex flex-col gap-1 py-2" data-testid={`memos-${site.id}`}>
          <span className="text-small text-ink-muted">Credit memos ({d.creditMemos.length})</span>
          <ul className="flex flex-col gap-1">
            {d.creditMemos.map((m) => (
              <li key={m.memoNumber} className="flex items-baseline justify-between gap-2 text-sm">
                <span className="truncate font-mono text-foreground/90">#{m.memoNumber}</span>
                <span className="font-mono tabular-nums text-primary">{formatCentsOrDash(m.remainingCents)}</span>
              </li>
            ))}
          </ul>
          {!site.partnerLedger && <span className="text-xs italic text-muted-foreground">Applied before your card is charged.</span>}
        </div>
      )}
      <div className="flex items-baseline justify-between gap-3 py-2">
        <span className="text-small text-ink-muted">Credit limit</span>
        <span className="font-mono text-[15px] tabular-nums text-ink-muted" data-testid={`limit-${site.id}`}>{formatCentsOrDash(d.creditLimitCents)}</span>
      </div>
    </div>
  );
}

/** D-41: a site that has never been read says so, instead of loading bars that never finish. */
function NotChecked({ site, canManage, canRefresh }: { site: SiteView; canManage: boolean; canRefresh: boolean }) {
  const hint = !site.configured ? 'An admin needs to add the vendor login.' : canManage ? 'Press Run now to check this account.' : canRefresh ? 'Press Refresh All to check this account.' : 'It will be checked on the next scheduled refresh.';
  return (
    <div className="flex flex-col items-center justify-center gap-1 py-4 text-center" data-testid={`not-checked-${site.id}`}>
      <CircleDashed className="h-4 w-4 text-muted-foreground" />
      <p className="text-sm font-medium text-foreground">Not checked yet</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function SiteCard({ site, refreshing, canManage, canRefresh, onRunNow, flash }: { site: SiteView; refreshing: boolean; canManage: boolean; canRefresh: boolean; onRunNow: () => void; flash: boolean }) {
  const { user } = useAuth();
  const ledger = site.partnerLedger;
  const busy = site.running || site.queued || refreshing;
  const failed = site.status === 'error';
  const invoices = site.data?.invoices.length ?? 0;
  return (
    <section className="min-w-0" data-testid={`card-site-${site.id}`}>
      <div className="mb-1.5 px-1">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-ink">{site.name}</h2>
          {(busy || site.paying) && (
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" data-testid={`progress-${site.id}`}>
              <Loader2 className="h-3 w-3 animate-spin" />
              {site.paying ? 'Paying…' : site.running ? 'Reading…' : 'Waiting…'}
            </span>
          )}
        </div>
        {ledger ? <LedgerSource ledger={ledger} /> : <p className="text-xs text-ink-muted" data-testid={`fetched-${site.id}`}>
          {site.fetchedAt ? <TimeAgo date={site.fetchedAt} /> : site.status === 'pending' ? (busy ? 'Pending' : 'Not checked yet') : 'Never loaded'}
        </p>}
      </div>
      <div className={cn('relative flex flex-col gap-2 overflow-hidden rounded-xl border border-line bg-surface px-3.5 py-1.5 shadow-card transition-all duration-500', flash && 'before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-primary')}>
        {!ledger && failed && <ReasonBox site={site} compact={Boolean(site.data)} />}
        {!ledger && failed && site.data && site.fetchedAt && (
          <p className="text-xs text-muted-foreground" data-testid={`stale-${site.id}`}>
            Showing the last good numbers, from <TimeAgo date={site.fetchedAt} />.
          </p>
        )}
        {site.data ? (
          <Numbers site={site} dim={failed} />
        ) : ledger ? (
          <p className="pt-2 text-sm font-medium">No balance estimate yet</p>
        ) : site.status === 'pending' && !busy ? (
          <NotChecked site={site} canManage={canManage} canRefresh={canRefresh} />
        ) : site.status === 'pending' ? (
          <div className="flex flex-col divide-y divide-line">
            <div className="flex items-center justify-between gap-3 py-2"><span className="text-small text-ink-muted">Balance due</span><Skeleton className="h-5 w-24" /></div>
            <div className="flex items-center justify-between gap-3 py-2"><span className="text-small text-ink-muted">Available credit</span><Skeleton className="h-5 w-20" /></div>
            <div className="flex items-center justify-between gap-3 py-2"><span className="text-small text-ink-muted">Credit limit</span><Skeleton className="h-5 w-20" /></div>
          </div>
        ) : null}
        {ledger && <LedgerDetails ledger={ledger} />}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-line pb-1 pt-2">
          {!ledger && user?.isAdmin && (!site.configured || site.reason === 'login_refused') && (
            <Button asChild variant="secondary" size="sm">
              <Link href={`~/admin/vendor-credentials?section=${site.id}`} data-testid={`link-credentials-${site.id}`}>Vendor Credentials</Link>
            </Button>
          )}
          <Link href={`/invoices/${site.id}`}>
            <Button variant="secondary" size="sm" data-testid={`link-invoices-${site.id}`}>
              <FileText />
              {ledger ? `${invoices} invoice${invoices === 1 ? '' : 's'} · ${ledger.orders?.length ?? 0} order${ledger.orders?.length === 1 ? '' : 's'}` : `View invoices (${invoices} open)`}
            </Button>
          </Link>
          {ledger ? <LedgerActions canSync={!!user?.isAdmin} canRefresh={canManage} busy={busy} /> : canManage && (
            <Button variant="ghost" size="sm" inset="compact" tone="brand" onClick={onRunNow} disabled={busy || site.paying} data-testid={`button-run-now-${site.id}`}>
              <Play />
              Run now
            </Button>
          )}
        </div>
        {!ledger && canManage && <div className="pb-1.5"><LastRun site={site} /></div>}
      </div>
    </section>
  );
}

export default function Home() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [refreshed, setRefreshed] = useState(false);
  const [running, setRunning] = useState<Record<string, boolean>>({});
  const { data: view, isLoading, error, refetch } = useBalances({ poll: refreshing });
  const { canRefresh, canManage } = useBalancesLevel();

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      // BAL-004: queue all three, then start each site as its own run; the cards follow each one.
      qc.setQueryData(BALANCES_KEY, await queueAll());
      await Promise.allSettled(SITE_IDS.map((id) => runSite(id, 'refresh').finally(() => void qc.invalidateQueries({ queryKey: BALANCES_KEY }))));
      setRefreshed(true);
    } finally {
      setRefreshing(false);
      void qc.invalidateQueries({ queryKey: BALANCES_KEY });
    }
  };

  const handleRunNow = async (id: string) => {
    setRunning((r) => ({ ...r, [id]: true }));
    try {
      const p = runSite(id as never, 'manual');
      setTimeout(() => void qc.invalidateQueries({ queryKey: BALANCES_KEY }), 500);
      await p.catch(() => undefined);
    } finally {
      setRunning((r) => ({ ...r, [id]: false }));
      void qc.invalidateQueries({ queryKey: BALANCES_KEY });
    }
  };

  if (error) return <LoadError label="account balances" error={error} retry={() => void refetch()} />;
  const sites = view?.sites ?? [];
  // BAL-001: the total of every site with numbers. Sites whose latest refresh failed still count with their last
  // good numbers, and the label says so; "N of M accounts loaded" counts sites whose latest refresh worked.
  const withData = sites.filter((s) => s.data && s.data.balanceDueCents !== null);
  const includesEstimate = withData.some(s => !!s.partnerLedger);
  const okSites = sites.filter((s) => s.status === 'ok' && (!s.partnerLedger || s.data?.balanceDueCents != null));
  const totalCents = withData.reduce((sum, s) => sum + (s.data!.balanceDueCents ?? 0), 0);
  // D-41: "see card errors" only when a card has one; sites never checked are named as such.
  const hasErrors = sites.some((s) => s.status === 'error');
  const label = sites.length > 0 && okSites.length === sites.length ? '(all accounts)'
    : withData.length === 0 ? (hasErrors ? '(none loaded — see card errors)' : '')
      : hasErrors ? (withData.length === sites.length ? '(includes last good numbers — see card errors)' : '(partial — see card errors)')
        : '(partial — some accounts not checked yet)';
  const showSkeletons = isLoading && sites.length === 0;
  const nothingChecked = !showSkeletons && withData.length === 0 && !hasErrors;

  return (
    <>
      <RefreshProgressBar isActive={refreshing} />
      <div className="flex flex-col items-center">
        <div className="flex w-full max-w-7xl flex-col gap-4 max-md:px-4">
          <div>
            <PageHeader
              className="mb-0"
              title="Account Balances"
              description={<span data-testid="text-last-updated">Last updated: {view?.lastUpdated ? <TimeAgo date={view.lastUpdated} /> : 'Never'}</span>}
              actions={canRefresh ? (
                <Button size="sm" onClick={handleRefresh} disabled={refreshing} className={cn(refreshing && 'animate-pulse')} data-testid="button-refresh-all">
                  <RefreshCcw className={cn(refreshing && 'animate-spin')} />
                  {refreshing ? 'Refreshing…' : 'Refresh all'}
                </Button>
              ) : null}
            />
            {view && !view.sessionsSaved && (
              <p className="mt-1.5 text-xs text-amber-700 dark:text-amber-300" data-testid="text-sessions-off">
                Portal sessions are not saved. Each portal refresh signs in again, up to eight times per site daily.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1 rounded-xl border border-line bg-surface px-3.5 py-3 shadow-card" data-testid="card-total">
            <div className="min-w-0">
              <p className="text-small text-ink-muted" data-testid="text-total-label">{label ? `Total balance due ${label}` : 'Total balance due'}</p>
              <div className={cn('mt-0.5 font-semibold tracking-tight', nothingChecked ? 'text-[17px] text-ink-muted' : 'text-[26px] leading-8 tabular-nums', refreshing && 'opacity-60')} data-testid="text-total">
                {showSkeletons ? <Skeleton className="h-12 w-48" /> : withData.length ? formatCents(totalCents) : nothingChecked ? 'No accounts checked yet' : '—'}
              </div>
              {includesEstimate && <p className="mt-1 text-xs text-ink-muted">Includes the Partner Store email estimate.</p>}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              {canManage && user?.isAdmin && <Button size="sm" variant="secondary" asChild><Link href="~/purchasing/payment-run" data-testid="monthly-payment-run">Monthly payment run</Link></Button>}
              <p className="text-xs text-ink-muted md:text-right" data-testid="text-loaded-count">
                {okSites.length} of {sites.length || 3} accounts loaded
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {sites.map((s) => (
              <SiteCard key={s.id} site={{ ...s, running: s.running || Boolean(running[s.id]) }} refreshing={refreshing && s.queued} canManage={canManage} canRefresh={canRefresh} onRunNow={() => void handleRunNow(s.id)} flash={refreshed} />
            ))}
            {showSkeletons && Array.from({ length: 3 }).map((_, i) => (
              <Card key={`skel-${i}`}>
                <CardHeader><Skeleton className="mb-2 h-7 w-48" /><Skeleton className="h-4 w-24" /></CardHeader>
                <CardContent className="flex flex-col gap-6"><Skeleton className="h-10 w-32" /><Skeleton className="h-8 w-28" /><Skeleton className="h-6 w-24" /></CardContent>
              </Card>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
