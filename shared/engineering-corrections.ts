import type { ReplacementPreview } from './engineering-replacements';
export type TestOutcome = 'passed' | 'failed' | 'partial' | 'unable';
export interface DraftCorrectionsState {
  token: string;
  status: 'internal' | 'protected' | 'uncertain' | 'accepted';
  reasons: string[];
  owner: boolean;
  canRecordPresentation: boolean;
  canTest: boolean;
  suggestions: (ReplacementPreview & { action: 'apply' | 'request' | 'pending' | 'preview'; hold?: string })[];
  undo?: { id: string; preview: ReplacementPreview };
  history: {
    id: string;
    date: string;
    actor: string;
    action: 'presented' | 'apply' | 'undo' | 'request' | 'decline' | 'dismiss' | 'manual-test';
    summary: string;
    preview?: ReplacementPreview;
    test?: { findingId: string; outcome: TestOutcome; evidence: string; current: boolean };
  }[];
}
