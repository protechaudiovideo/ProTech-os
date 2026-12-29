export type DToolsCount = {
  total: number;
  processed: number;
  created: number;
  updated: number;
  unchanged: number;
  review: number;
  failed: number;
  amountCents: number | null;
};
export type DToolsIssue = { kind: string; id: string; message: string };
export type DToolsRun = {
  id: number;
  status: 'running' | 'complete' | 'partial' | 'failed';
  phase: string;
  startedAt: string;
  finishedAt: string | null;
  message: string;
  counts: Record<string, DToolsCount>;
  issues: DToolsIssue[];
};
export type DToolsSyncStatus = {
  equipmentSince?: string | null;
  configured: boolean;
  automatic: boolean;
  scheduler: boolean;
  run: DToolsRun | null;
  archive: Record<string, number>;
};
