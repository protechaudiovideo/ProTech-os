import { Archive } from 'lucide-react';
import type { JobHistoryReview } from '@shared/job-invoice-history';
import { Figure } from '@/components/ds/list';
import { StatusBadge } from '@/components/ds/status-badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { longDay, usd } from './common';

export function JobHistory({ history }: { history: JobHistoryReview }) {
  const { rows, warning, needsReconciliation } = history;
  return <Card density="compact" data-testid="job-invoice-history" className="text-sm [overflow-wrap:anywhere]">
    <CardHeader>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2"><Archive className="size-4" />D-Tools invoice history</CardTitle>
        <StatusBadge tone={needsReconciliation ? 'warn' : 'neutral'}>{needsReconciliation ? 'Reconcile' : 'On schedule'}</StatusBadge>
      </div>
      <p>{warning}</p>
    </CardHeader>
    <CardContent>
      {!!rows.length && <ul className="mb-3 divide-y divide-line border-y border-line">
        {rows.map((row, index) => <li key={index} className="flex flex-wrap items-center justify-between gap-3 py-2.5">
          <div className="min-w-0">
            <div className="font-medium">{row.number ?? 'Check invoice number'}</div>
            <div className="text-small text-ink-muted">
              {row.date ? longDay(row.date) : 'Check date'} · {row.match === 'external' ? 'On schedule'
                : row.match === 'possible_duplicate' ? 'Possible duplicate' : 'Unmatched'}
            </div>
          </div>
          <Figure className="text-sm">{row.amountCents == null ? 'Check amount' : usd(row.amountCents)}</Figure>
        </li>)}
      </ul>}
      <p className="text-small text-ink-muted">Read only. These records stay separate from ProTech OS totals and do not confirm payment.</p>
    </CardContent>
  </Card>;
}

export function ReviewCharge({ history, cents, checked, onChange }: {
  history: JobHistoryReview; cents: number; checked: boolean; onChange: (checked: boolean) => void;
}) {
  const possible = history.rows.find(row => row.amountCents === cents);
  return <div className="space-y-2 rounded-lg bg-surface-sunk p-3 text-sm">
    <p className="font-medium">{possible
      ? 'Possible duplicate · ' + (possible.number ?? 'Archived invoice') + ' for ' + usd(cents)
      : 'Check prior billing, including D-Tools history.'}</p>
    <label className="flex min-h-11 cursor-pointer items-center gap-3">
      <Checkbox data-testid="confirm-distinct-charge" checked={checked} onCheckedChange={v => onChange(v === true)} />
      <span>I checked the original records and confirmed this work has not been billed.</span>
    </label>
  </div>;
}
