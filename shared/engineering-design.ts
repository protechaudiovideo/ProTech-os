import type { PlanDoc } from './layout/types';

// Private designer prompts. A missing line is a question about scope or bundled
// equipment. It is never an instruction to change pricing or buy a part.
export type DesignHold = 'test' | 'incompatible' | 'options' | 'missing' | null;
export type DesignFee = {
  scope: 'Whole home' | 'Major renovation' | 'Theater' | 'Simulator';
  centsPerSqFt: number | null;
  area: number | null;
  referenceCents: number | null;
  specialty: boolean;
};
export type SystemCheck = {
  room: string;
  system: string;
  lineIds: string[];
  quantity: number;
  hours: number;
  intent: string | null;
  intentSource: 'Scope of work' | 'Proposal summary' | null;
  missing: string[];
  routes: {
    lineId: string;
    name: string;
    task?: { id: string; critical: boolean; status: 'open' | 'measured'; assignedTo: string | null };
  }[];
};
export type SizingCheck = { name: string; summary: string; questions: string[] };
export type Drawing = {
  label: string;
  url: string;
  plan?: { id: string; jobId: string; version: number };
  summary: string;
  questions: string[];
};
export type LayoutSnapshot = {
  id: string;
  version: number;
  jobId: string;
  doc: Pick<PlanDoc, 'floors' | 'devices' | 'cables' | 'iconScale'>;
};
export type DesignChecks = {
  systems: SystemCheck[];
  hours: number;
  fees: DesignFee[];
  sizing: SizingCheck[];
  plansExpected: boolean;
};
export type DesignReview = DesignChecks & {
  quoteId: string;
  quoteRevision: number;
  editable: boolean;
  stage: 'proposal' | 'accepted' | 'history';
  acceptedChange?: number;
  review: 'unreviewed' | 'stale' | 'local' | 'queued' | 'researching' | 'completed' | 'failed' | 'incomplete';
  hold: DesignHold;
  holdDetails: string[];
  pendingTests: {
    id: string;
    assignedTo: string | null;
    lineIds: string[];
    nextStep: string;
  }[];
  equipmentLessons?: string[];
  layouts: Drawing[] | null;
  racks: Drawing[] | null;
  layoutUrl?: string;
  rackUrl?: string;
};
