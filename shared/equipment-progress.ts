export const equipmentSteps = ['accounted', 'ordered', 'processed', 'staged'] as const;
export type EquipmentStep = typeof equipmentSteps[number];
export const stepLabels = { accounted: 'Accounted for', ordered: 'Ordered', processed: 'Processed', staged: 'Staged' };
export type EquipmentDates = Record<EquipmentStep, string | null>;
export type EquipmentState = 'complete' | 'waiting' | 'due' | 'overdue' | 'unknown' | 'exempt';
export interface EquipmentProgress {
  jobId?: string;
  projectId?: string;
  date: string;
  lists: { id: string; name: string }[];
  canStage: boolean;
  canEdit: boolean;
  revision: number;
  overrides: EquipmentDates;
  status: EquipmentState;
  note: string | null;
  steps: {
    key: EquipmentStep;
    state: EquipmentState;
    complete: number;
    total: number;
    automatic: string;
    deadline: string;
    remaining: string[];
  }[];
}
