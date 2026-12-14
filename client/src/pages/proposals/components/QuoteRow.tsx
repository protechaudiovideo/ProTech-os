// One proposal as a design-system list row (D-45 redesign, docs/design-system/component-ListRow.md), used by the
// Proposals list and the Overview on phones: the proposal's name; customer · number and version · date in the meta
// line; the total as a figure over its one status badge (D-Tools' meanings, StatusBadges.tsx).
import { QUOTE_STATUS_LABELS } from '@shared/proposals/constants';
import { formatDateOnly, formatInstant } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import type { Quote } from '@shared/proposals/schemas';
import { Figure, ListRow, StatusBadge } from '@/components/ds';
import { osHref } from '../lib/paths';
import { QUOTE_STATUS_TONE } from './StatusBadges';

export function quoteDateLabel(quote: Quote, expired: boolean): string {
  if (quote.status === 'accepted') return quote.acceptanceSnapshot ? `Accepted ${formatInstant(quote.acceptanceSnapshot.acceptedAt, { month: 'short', day: 'numeric' })}` : 'Accepted';
  if (!quote.expiresOn) return '';
  return expired ? `Expired ${formatDateOnly(quote.expiresOn)}` : `Valid until ${formatDateOnly(quote.expiresOn)}`;
}

export function QuoteRow({ quote, clientName, total, expired, extra }: { quote: Quote; clientName?: string | null; total: number; expired: boolean; extra?: string }) {
  const meta = [clientName || 'No client', `${quote.number} v${quote.version}`, quoteDateLabel(quote, expired), extra].filter(Boolean).join(' · ');
  return (
    <ListRow
      title={quote.title || quote.number}
      meta={meta}
      href={osHref(`/quotes/${quote.id}`)}
      testId={`row-quote-${quote.id}`}
      end={
        <span className="flex flex-col items-end gap-1">
          <Figure>{formatCents(total, { whole: true })}</Figure>
          <StatusBadge tone={QUOTE_STATUS_TONE[quote.status]}>{QUOTE_STATUS_LABELS[quote.status]}</StatusBadge>
        </span>
      }
    />
  );
}
