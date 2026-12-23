export const topics = ['kickoff', 'equipment', 'daily_report'] as const;
export type ProcedureTopic = typeof topics[number];
export const procedureTitles: Record<ProcedureTopic, string> = {
  kickoff: 'Start a job',
  equipment: 'Prepare equipment',
  daily_report: 'Finish the day',
};

export type Procedure = {
  topic: ProcedureTopic;
  title: string;
  source: 'Notion';
  checkedAt: string;
} & (
  | { status: 'approved'; steps: string[]; revision: string; editedAt: string; approvedAt: string }
  | { status: 'missing' | 'unapproved' | 'stale'; reason: string }
);

export type ProcedurePreview = {
  procedure: Procedure;
  // Only for the signed-in owner. Never part of a normal handbook read.
  review?: {
    decisionId: string | null;
    canWithdraw: boolean;
    candidate?: { steps: string[]; revision: string; editedAt: string };
  };
};
