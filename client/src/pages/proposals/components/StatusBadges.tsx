// Proposals' status badges on the shared StatusBadge (D-45 redesign, docs/design-system/component-Badge.md): each
// tone keeps its one meaning across the app. D-Tools' words and meanings (shared/proposals/constants.ts): a Draft has
// not been sent (neutral), a Presented proposal is waiting on the client (warn), Accepted is done (ok), Declined is a
// problem (danger). An expired, unaccepted proposal is late (danger).
import { PRICING_STATUS_LABELS, PROJECT_STATUS_LABELS, QUOTE_STATUS_LABELS, STAGE_LABELS, type OpportunityStage, type PricingStatus, type ProjectStatus, type QuoteStatus } from '@shared/proposals/constants';
import { StatusBadge, type StatusTone } from '@/components/ds';
import { Badge } from './ui';

export const QUOTE_STATUS_TONE: Record<QuoteStatus, StatusTone> = { open: 'neutral', presented: 'warn', accepted: 'ok', declined: 'danger' };

export function QuoteStatusBadge({ status, expired }: { status: QuoteStatus; expired?: boolean }) {
  return (
    <span className="row" style={{ gap: 4, display: 'inline-flex' }}>
      <StatusBadge tone={QUOTE_STATUS_TONE[status]}>{QUOTE_STATUS_LABELS[status]}</StatusBadge>
      {expired && status !== 'accepted' && <StatusBadge tone="danger">Expired</StatusBadge>}
    </span>
  );
}

/** D-Tools' opportunity stages: not started (New lead, On Hold) neutral, being worked on info, Proposals Sent waiting. */
export const STAGE_TONE: Record<OpportunityStage, StatusTone> = {
  new: 'neutral',
  discovery: 'info',
  estimating: 'info',
  proposal: 'warn',
  revisions: 'info',
  on_hold: 'neutral',
  won: 'ok',
  lost: 'danger',
};

export function StageBadge({ stage }: { stage: OpportunityStage }) {
  return <StatusBadge tone={STAGE_TONE[stage]}>{STAGE_LABELS[stage]}</StatusBadge>;
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  const tone: StatusTone = status === 'complete' ? 'ok' : status === 'in_progress' ? 'info' : 'neutral';
  return <StatusBadge tone={tone}>{PROJECT_STATUS_LABELS[status]}</StatusBadge>;
}

export function PricingBadge({ status }: { status: PricingStatus }) {
  // A sample (fictional) price keeps the TEST badge: the design system has no colour for fictional data.
  if (status === 'sample') return <Badge tone="test">{PRICING_STATUS_LABELS[status]}</Badge>;
  return <StatusBadge tone={status === 'verified' ? 'ok' : 'warn'}>{PRICING_STATUS_LABELS[status]}</StatusBadge>;
}
