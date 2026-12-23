import type { AiUsage } from './ai-usage';

export interface OperationsMetric {
  key: string;
  label: string;
  count: number | null;
  detail: string;
  href: string;
}

export interface OperationsReview {
  asOf: string;
  month: string;
  current: OperationsMetric[];
  monthTotals: OperationsMetric[];
  // System categories only. Never include free text, prompts, notes or recipients.
  callFit: Array<{ label: string; booked: number; passed: number }> | null;
  decisions: Array<{ label: string; count: number }>;
  recovery: Array<{ label: string; count: number }>;
  usage: AiUsage | null;
}
