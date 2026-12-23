import type { ReplacementPreview } from './engineering-replacements';
import type { EngineeringReview, Finding } from './engineering';

export function riskScope(review: EngineeringReview, finding: Finding) {
  const room = review.result.requirements.find(r => r.id === finding.requirementId)?.room;
  const items = review.context.lines.filter(l => finding.lineIds.includes(l.id))
    .map(l => l.quantity + ' × ' + [l.manufacturer, l.model || l.sku || l.name].filter(Boolean).join(' '));
  return [room, ...items].filter(Boolean).join(' · ');
}

export type TestOutcome = 'passed' | 'failed' | 'partial' | 'unable';
export interface DraftCorrectionsState {
  token: string;
  status: 'internal' | 'protected' | 'uncertain' | 'accepted';
  reasons: string[];
  owner: boolean;
  canRecordPresentation: boolean;
  canTest: boolean;
  eligibleRisks?: string[];
  suggestions: (ReplacementPreview & { action: 'apply' | 'request' | 'pending' | 'preview'; hold?: string })[];
  undo?: { id: string; preview: ReplacementPreview };
  history: {
    id: string;
    date: string;
    actor: string;
    risk?: { findingId: string; reason: string; evidence: string; reviewRevision: string; current: boolean };
    action: 'accept-risk' | 'presented' | 'apply' | 'undo' | 'request' | 'decline' | 'dismiss' | 'manual-test';
    summary: string;
    preview?: ReplacementPreview;
    test?: { findingId: string; outcome: TestOutcome; evidence: string; current: boolean };
  }[];
}
