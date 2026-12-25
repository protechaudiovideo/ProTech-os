// D-Tools records describe the source only. They never authorize billing or establish bank receipt.
export const dtoolsRecordKinds = [
  'payment', 'project', 'opportunity', 'quote', 'changeOrder', 'service', 'order', 'time', 'client', 'product',
] as const;
export type DToolsRecordKind = (typeof dtoolsRecordKinds)[number];
export interface DToolsRecord {
  kind: DToolsRecordKind;
  key: string;
  parentId: string | null;
  parentTitle?: string;
  parentNumber?: string;
  parentKind?: DToolsRecordKind;
  projectId?: string;
  issue?: 'conflict' | 'unidentified';
  title: string;
  number: string;
  status: string;
  stage: string;
  outcome: string;
  amountCents: number | null;
  date: string | null;
  systemState?: string;
  stageGroup?: string;
  version?: string;
  createdDate?: string | null;
  modifiedDate?: string | null;
  acceptedDate?: string | null;
  completedDate?: string | null;
  isArchived?: boolean;
  clientName?: string;
  integrationNumber?: string;
  paidCents?: number | null;
  dueDate?: string | null;
  paidDate?: string | null;
  subtotalCents?: number | null;
  taxCents?: number | null;
  feeCents?: number | null;
  pricePerMonthCents?: number | null;
  minutes?: number | null;
}

export interface DToolsPaymentOverview {
  count: number;
  totalCents: number;
  paidCents: number;
  unknownPaid: number;
  unknownTotal: number;
  conflicts: number;
  unidentified: number;
}

export interface DToolsRecords {
  runId: number | null;
  runStatus: 'complete' | 'partial' | null;
  total: number;
  nextOffset: number | null;
  rows: DToolsRecord[];
  payments: DToolsPaymentOverview | null;
}
