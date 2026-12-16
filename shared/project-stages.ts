// Project stages as Ben runs them in D-Tools (read from his account, Dec 13): Deposit Paid → Project Scheduled →
// Prewire → Installation → Programming → Finishing Touches → Completed. Stored on the job (core.projects.dtools_stage,
// which the D-Tools sync fills until the cut over); after that a project manager moves the job from the job page.
import type { StageKey } from './lifecycle';

export const PROJECT_STAGES = ['Deposit Paid', 'Project Scheduled', 'Prewire', 'Installation', 'Programming', 'Finishing Touches', 'Completed'] as const;
export type ProjectStage = (typeof PROJECT_STAGES)[number];

/** D-Tools order; unknown or empty stages sort last. */
export function projectStageOrder(stage: string | null | undefined): number {
  const i = PROJECT_STAGES.findIndex((s) => s.toLowerCase() === (stage ?? '').trim().toLowerCase());
  return i === -1 ? PROJECT_STAGES.length : i;
}

/** The last ProTech OS lifecycle step each project stage stands for, so a job D-Tools has moved on shows as done. */
export const STAGE_REACHES: Record<ProjectStage, StageKey> = {
  'Deposit Paid': 'deposit_cleared',
  'Project Scheduled': 'scheduled',
  Prewire: 'scheduled',
  Installation: 'scheduled',
  Programming: 'scheduled',
  'Finishing Touches': 'installing',
  Completed: 'final_invoice',
};
