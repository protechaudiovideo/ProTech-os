import { DisclosureSummary } from '@/components/ui/disclosure';
import { rowTitle } from '@/components/ui/collection-styles';
import { Table } from '@/components/ui/table';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ChevronRight } from 'lucide-react';
import type { OperationsMetric, OperationsReview } from '@shared/operations-review';
import type { AiUsage } from '@shared/ai-usage';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { get } from '@/lib/api';

const formatCost = (n: number) =>
  n > 0 && n < 1000
    ? 'Under $0.001'
    : (n / 1_000_000).toLocaleString('en-US', {
        style: 'currency',
        currency: 'USD',
        minimumFractionDigits: 2,
        maximumFractionDigits: 3,
      });
const elapsed = (ms: number) =>
  ms < 1_000 ? '<1 sec' : ms < 60_000 ? Math.round(ms / 1000) + ' sec' : (ms / 60_000).toFixed(1) + ' min';

function Metrics({ rows, close }: { rows: OperationsMetric[]; close: () => void }) {
  return (
    <ul className="divide-y divide-line">
      {rows.map((row) => (
        <li key={row.key}>
          <Link
            href={row.href}
            onClick={close}
            className="flex min-h-control-row items-center gap-2 py-2 text-sm hover:bg-surface-sunk/60 focus-visible:outline-2 focus-visible:outline-brand [overflow-wrap:anywhere]"
          >
            <div className="min-w-0 flex-1">
              <div className={rowTitle}>{row.label}</div>
              <div className="text-small text-ink-muted">{row.detail}</div>
            </div>
            <span className="max-w-[40%] text-right text-heading tabular-nums">{row.count ?? 'Unknown'}</span>
            <ChevronRight className="size-4 shrink-0 text-ink-muted" aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function Counts({ title, rows, detail }: { title: string; rows: OperationsReview['decisions']; detail: string }) {
  return (
    <section className="space-y-2">
      <h3 className="text-heading">{title}</h3>
      <p className="text-small text-ink-muted">{detail}</p>
      {!rows.length ? (
        <p className="text-sm">None recorded.</p>
      ) : (
        <dl className="divide-y divide-line text-sm">
          {rows.map((row) => (
            <div key={row.label} className="flex justify-between gap-4 py-2">
              <dt>{row.label}</dt>
              <dd className="tabular-nums">{row.count}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function Usage({ usage }: { usage: AiUsage | null }) {
  if (!usage) return <p role="status">AI usage is unavailable. Check the receipts before relying on a total.</p>;
  const t = usage.totals;
  const spend = t.metered ? formatCost(t.incurredMicros) : 'No metered amount';
  return (
    <section className="space-y-2">
      <h3 className="text-heading">AI usage</h3>
      <p className="text-small text-ink-muted">
        Estimated from saved receipts. Reservations and missing charges are shown separately.
      </p>
      <p className="break-words text-sm font-medium tabular-nums">
        {spend} · {formatCost(t.reservedMicros)} reserved
      </p>
      <p className="text-small text-ink-muted">
        {t.attempts} attempts · {t.unknownCost} incomplete charges
      </p>
      <ul className="divide-y divide-line text-sm">
        {usage.tasks
          .filter((x) => x.attempts > 0)
          .map((x) => (
            <li key={x.id} className="space-y-1 py-2">
              <div className="flex flex-wrap justify-between gap-2">
                <span className={rowTitle}>{x.task}</span>
                <span className="text-right tabular-nums">{x.metered ? formatCost(x.incurredMicros) : 'Unknown'}</span>
              </div>
              <p className="text-small text-ink-muted">
                {x.provider} · {x.attempts} attempts ·{' '}
                {x.timed ? elapsed(x.durationMs) + ' across ' + x.timed + ' timed' : 'Time unavailable'}
              </p>
              {x.reservedMicros > 0 && <p className="text-small">{formatCost(x.reservedMicros)} reserved</p>}
              {!!x.unknownCost && <p className="text-small">{x.unknownCost} incomplete charges</p>}
              {x.gap && <p className="text-small text-ink-muted">{x.gap}</p>}
            </li>
          ))}
      </ul>
      {usage.gaps.length > 0 && (
        <details>
          <DisclosureSummary density="row" className="text-brand">
            What the receipts cover
          </DisclosureSummary>
          <ul className="list-disc space-y-1 pl-4 text-small text-ink-muted">
            {usage.gaps.map((gap) => (
              <li key={gap}>{gap}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

function CallDecisions({ rows }: { rows: OperationsReview['callFit'] }) {
  return (
    <details>
      <DisclosureSummary density="row" className="text-brand">
        Compare call decisions
      </DisclosureSummary>
      {!rows ? (
        <p className="text-small text-ink-muted">Call comparison unavailable.</p>
      ) : !rows.length ? (
        <p className="text-small text-ink-muted">No bookings or passes recorded by you for this month.</p>
      ) : (
        <>
          <p className="text-small text-ink-muted">
            Compare the suggestion saved at the time with the bookings and passes you recorded in Calls to make.
          </p>
          <Table layout="embedded" density="compact" className="mt-2 text-left tabular-nums">
            <thead>
              <tr>
                <th scope="col" className="py-2 font-medium">Suggested fit</th>
                <th scope="col" className="pl-3 text-right font-medium">Booked</th>
                <th scope="col" className="pl-3 text-right font-medium">Passed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line border-t border-line">
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="py-2 font-normal">{row.label}</th>
                  <td className="pl-3 text-right">{row.booked}</td>
                  <td className="pl-3 text-right">{row.passed}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </>
      )}
    </details>
  );
}

export function ReviewOperations() {
  const [open, setOpen] = useState(false);
  const [period, setPeriod] = useState<'current' | 'previous'>('current');
  const { data, error, isFetching, refetch } = useQuery<OperationsReview>({
    queryKey: ['/api/today/operations', period],
    enabled: open,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: () => get('/api/today/operations?period=' + period),
  });
  const close = () => setOpen(false);
  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) setPeriod('current');
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" data-testid="review-operations">
          Owner review
        </Button>
      </DialogTrigger>
      <DialogContent viewport="compact">
        <DialogHeader>
          <DialogTitle>Owner review</DialogTitle>
          <DialogDescription>
            Current work that needs attention and the decisions that reached you.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <div role="alert" className="space-y-3 text-sm">
            <p>Unable to verify these records. No counts are available.</p>
            <Button variant="outline" onClick={() => void refetch()}>
              Try again
            </Button>
          </div>
        ) : !data || isFetching ? (
          <p role="status">Checking the source records…</p>
        ) : (
          <div className="min-w-0 space-y-4 [overflow-wrap:anywhere]">
            <section>
              <h3 className="text-heading">Open today</h3>
              <Metrics
                rows={data.current.filter((r) => r.count !== 0 || r.key === 'review' || r.key === 'calls')}
                close={close}
              />
              {data.current.some((r) => r.count === 0 && !['review', 'calls'].includes(r.key)) && (
                <details>
                  <DisclosureSummary density="row" className="text-brand">
                    Show checks with no open records
                  </DisclosureSummary>
                  <Metrics
                    rows={data.current.filter((r) => r.count === 0 && !['review', 'calls'].includes(r.key))}
                    close={close}
                  />
                </details>
              )}
            </section>
            <section>
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-4">
                <h3 className="text-heading">
                  {new Date(data.month + '-01T12:00Z').toLocaleDateString('en-US', {
                    month: 'long',
                    year: 'numeric',
                    timeZone: 'America/New_York',
                  })}
                </h3>
                <Button
                  variant="outline"
                  onClick={() => setPeriod(period === 'current' ? 'previous' : 'current')}
                >
                  {period === 'current' ? 'Last month' : 'This month'}
                </Button>
              </div>
              <Metrics rows={data.monthTotals} close={close} />
              <CallDecisions rows={data.callFit} />
            </section>
            <Counts
              title="Decisions you handled"
              detail="Counts only the items you answered in Inbox. Conversations outside ProTech OS may be missing."
              rows={data.decisions}
            />
            <Counts
              title="Field checks needing another look"
              detail="Counts a failed or pending check once per visit, including checks later resolved. Several checks may share one trip."
              rows={data.recovery}
            />
            <Usage usage={data.usage} />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
