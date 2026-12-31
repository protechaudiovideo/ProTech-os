// The modules whose records attach to a job (plan 5.1 "one job record", SPN-001). A job is a CRM project
// (core.projects, from D-Tools); each of these tables has a nullable core_project_id pointing at it.
// Rack Builder links its own projects separately.
export const JOB_LINK_MODULES = ['projects', 'timeclock', 'proposals', 'origin', 'kgear'] as const;
export type JobLinkModule = (typeof JOB_LINK_MODULES)[number];

export const JOB_LINK_LABELS: Record<JobLinkModule, { module: string; record: string }> = {
  projects: { module: 'Projects', record: 'Materials list' },
  timeclock: { module: 'Timeclock', record: 'Timeclock project' },
  proposals: { module: 'Proposals', record: 'Proposal project' },
  origin: { module: 'Speaker & amp calculator (Origin)', record: 'Origin design' },
  kgear: { module: 'Speaker & amp calculator (KGEAR)', record: 'KGEAR design' },
};

export function isJobLinkModule(v: unknown): v is JobLinkModule {
  return typeof v === 'string' && (JOB_LINK_MODULES as readonly string[]).includes(v);
}

/** The review list source key for a module's unlinked records (core.match_reviews.source). */
export const jobLinkReviewSource = (m: JobLinkModule) => `job-link:${m}`;
export const JOB_LINK_REVIEW_PREFIX = 'job-link:';

/** A linked job as shown on a module's project page: "Job: <name> · <customer>". */
export interface JobRef {
  id: string;
  name: string;
  number: string | null;
  customerId: string | null;
  customerName: string | null;
}

/** Review is separate from the equipment, quantities and delivery authority of a job. */
export type MaterialsLinkReview =
  | { kind: 'conflict' | 'ambiguous' | 'held' | 'closed' }
  | {
      kind: 'review';
      listId: string;
      name: string;
      number: string;
      entries: number;
      address: string | null;
      site: 'matches' | 'check';
    };

type ImportedMaterial = { id: string; name: string; status: string };
type Entry = { id: string; number: string; status: string; href: string };
export interface ImportedHistory {
  href: string | null;
  quotes: (Entry & { version: number | null })[];
  changes: (Entry & { title: string; internal: boolean | null })[];
  /** Source matches only. Deliberately separate from the operational lists. */
  materials: ImportedMaterial[];
  invoices: { total: number; unmatched: number; possibleDuplicate: number; needsReconciliation: boolean } | null;
  needsReview: boolean;
}
