import type { Device } from './devices';
import type { materialList, Run } from './engine';

/** The private calculator can work without a project. This response is only for linked plans. */
export type ConduitPlan = {
  projectId: string;
  name: string;
  version: number;
  runs: Run[];
  materials: ReturnType<typeof materialList>;
  devices: Device[];
  canEdit: boolean;
  canHandoff: boolean;
  queued: boolean;
  needsReview?: boolean;
  /** Only on a newly queued handoff, independent of saved review status. */
  wake?: 'sent' | 'held' | 'failed' | 'stale';
  handoffBlockers: string[];
};
