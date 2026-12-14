import { PRICING_STATUS_LABELS, PROJECT_STATUS_LABELS, QUOTE_STATUS_LABELS, STAGE_LABELS, type OpportunityStage, type PricingStatus, type ProjectStatus, type QuoteStatus } from '@shared/proposals/constants';
import { Badge } from './ui';

export function QuoteStatusBadge({ status, expired }: { status: QuoteStatus; expired?: boolean }) {
  const tone = status === 'accepted' ? 'success' : status === 'presented' ? 'info' : status === 'declined' ? 'danger' : 'neutral';
  return (
    <span className="row" style={{ gap: 4, display: 'inline-flex' }}>
      <Badge tone={tone}>{QUOTE_STATUS_LABELS[status]}</Badge>
      {expired && status !== 'accepted' && <Badge tone="signal">Expired</Badge>}
    </span>
  );
}

export function StageBadge({ stage }: { stage: OpportunityStage }) {
  const tone = stage === 'won' ? 'success' : stage === 'lost' ? 'danger' : stage === 'on_hold' ? 'signal' : stage === 'proposal' ? 'info' : 'neutral';
  return <Badge tone={tone}>{STAGE_LABELS[stage]}</Badge>;
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  const tone = status === 'complete' ? 'success' : status === 'in_progress' ? 'primary' : 'neutral';
  return <Badge tone={tone}>{PROJECT_STATUS_LABELS[status]}</Badge>;
}

export function PricingBadge({ status }: { status: PricingStatus }) {
  const tone = status === 'verified' ? 'success' : status === 'sample' ? 'test' : 'signal';
  return <Badge tone={tone}>{PRICING_STATUS_LABELS[status]}</Badge>;
}
