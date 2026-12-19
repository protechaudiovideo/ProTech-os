// CompanyCam move (docs/features/companycam-move.md, CCM-xxx): the bookkeeping for copying every CompanyCam photo
// into ProTech OS so the CompanyCam subscription can be cancelled. CompanyCam is only read. The photos themselves go
// into the Photos module through server/photos/api.ts (savePhoto / photoExists); nothing here holds image data.
// Runs continue across many short calls (a cursor per phase, a cursor per project), every photo is keyed by its
// CompanyCam id, and nothing is ever deleted.
import { sql } from 'drizzle-orm';
import { bigint, boolean, index, integer, jsonb, serial, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { customers, projects, users } from './core';
import { datamove } from './datamove';

/**
 * The CompanyCam access token Ben pasted on Admin → Integrations (one row, id 'companycam'), sealed with
 * DATA_ENCRYPTION_KEY and never returned. The company and user names come from the test call made when it was saved.
 */
export const companycamConnection = datamove.table('companycam_connection', {
  id: text('id').primaryKey(),
  sealedToken: text('sealed_token'),
  /** Last four characters, so Ben can tell which token is saved. */
  hint: text('hint'),
  companyId: text('company_id'),
  companyName: text('company_name'),
  /** The CompanyCam user the token belongs to (a name, for "Connected as"). */
  userName: text('user_name'),
  checkedAt: timestamp('checked_at', { withTimezone: true }),
  connectedById: uuid('connected_by_id').references(() => users.id, { onDelete: 'set null' }),
  connectedByName: text('connected_by_name'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const COMPANYCAM_MODES = ['dry_run', 'import', 'verify'] as const;
export type CompanyCamMode = (typeof COMPANYCAM_MODES)[number];
export const COMPANYCAM_PHASES = ['company', 'users', 'projects', 'count', 'tags', 'photos', 'retry', 'verify'] as const;
export type CompanyCamPhase = (typeof COMPANYCAM_PHASES)[number];

/** Run-level options chosen when the run starts. */
export interface CompanyCamRunOptions {
  /** Parallel photo downloads (1–8, default 6). */
  concurrency: number;
  /** Read each photo's comments (one extra CompanyCam call per photo). */
  comments: boolean;
  archiveUnmatched?: boolean;
}

/** Counts a run keeps (all optional; absent = 0). */
export interface CompanyCamCounts {
  projectsListed?: number;
  projectsMatched?: number;
  projectsReview?: number;
  projectsDone?: number;
  photosListed?: number;
  copied?: number;
  /** Already in ProTech OS (stored earlier): not downloaded again. */
  alreadyHere?: number;
  /** Deleted in CompanyCam, or marked a duplicate there. */
  skipped?: number;
  failed?: number;
  retried?: number;
  bytes?: number;
  apiCalls?: number;
  downloads?: number;
  rateLimited?: number;
  md5Mismatch?: number;
  /** Time spent copying photos (for the rate and the ETA). */
  activeMs?: number;
  verifiedProjects?: number;
  verifyMissing?: number;
}

/** What a dry run found. Counts only; names stay in the projects table. */
export interface CompanyCamDryRunReport {
  company: string | null;
  projects: number;
  archivedProjects: number;
  photos: number;
  users: number;
  tags: number | null;
  /** Average original size from a sample of downloads' sizes (HEAD / Range), and the estimate for every photo. */
  sampledPhotos: number;
  averageBytes: number | null;
  estimatedBytes: number | null;
  match: { matched: number; needsReview: number; resolved: number; skipped: number };
  notes: string[];
  errors: string[];
}

/** One run. mode: dry_run | import | verify; status: running → done | failed | stopped. */
export const companycamRuns = datamove.table(
  'companycam_runs',
  {
    id: serial('id').primaryKey(),
    mode: text('mode').notNull(),
    status: text('status').notNull().default('running'),
    phase: text('phase'),
    /** Where the current phase stopped (list page, cursor, last record id). */
    cursor: jsonb('cursor').$type<Record<string, unknown>>().notNull().default({}),
    /** Run-level things later phases need (CompanyCam user → ProTech OS user, the tag list, tag mode). */
    state: jsonb('state').$type<Record<string, unknown>>().notNull().default({}),
    options: jsonb('options').$type<CompanyCamRunOptions>().notNull().default({ concurrency: 6, comments: true }),
    counts: jsonb('counts').$type<CompanyCamCounts>().notNull().default({}),
    report: jsonb('report').$type<CompanyCamDryRunReport>(),
    error: text('error'),
    ticks: integer('ticks').notNull().default(0),
    startedById: uuid('started_by_id').references(() => users.id, { onDelete: 'set null' }),
    startedByName: text('started_by_name'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('companycam_runs_started_idx').on(t.startedAt)],
);

/**
 * One CompanyCam project: where its photos go (a customer, and a job when one is clear) and how far its copy got.
 *   decision: matched | needs_review | resolved | new_customer | unassigned | skipped
 *   importState: pending | done (photos listed to the end; failures are retried by photo)
 */
export const companycamProjects = datamove.table(
  'companycam_projects',
  {
    id: serial('id').primaryKey(),
    ccId: text('cc_id').notNull(),
    name: text('name').notNull().default(''),
    photoFolder: jsonb('photo_folder').$type<{ title: string; site: string; company: boolean }>(),
    address: jsonb('address').$type<Record<string, string | null>>(),
    contact: jsonb('contact').$type<{ name?: string | null; email?: string | null; phone?: string | null }>(),
    archived: boolean('archived').notNull().default(false),
    ccUpdatedAt: timestamp('cc_updated_at', { withTimezone: true }),
    decision: text('decision').notNull().default('needs_review'),
    /** How the match was made: address | job_name | name | contact | picked | new_customer. */
    method: text('method'),
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    /** Possible customers (and jobs) when the match was not clear. */
    candidates: jsonb('candidates').$type<Array<{ customerId: string; jobId?: string | null }>>().notNull().default([]),
    note: text('note'),
    resolvedByName: text('resolved_by_name'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    /** CompanyCam's photo count for the project (dry run, then the verify pass). */
    ccPhotoCount: integer('cc_photo_count'),
    importState: text('import_state').notNull().default('pending'),
    /** The X-Next-Cursor to read next (null = from the start). */
    photoCursor: text('photo_cursor'),
    pagesDone: integer('pages_done').notNull().default(0),
    photosSeen: integer('photos_seen').notNull().default(0),
    verifyState: text('verify_state'),
    verifyCursor: text('verify_cursor'),
    verifySeen: integer('verify_seen').notNull().default(0),
    verifiedCcCount: integer('verified_cc_count'),
    verifiedLocalCount: integer('verified_local_count'),
    verifiedAt: timestamp('verified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('companycam_projects_cc_idx').on(t.ccId), index('companycam_projects_decision_idx').on(t.decision)],
);

/**
 * One CompanyCam photo: copied, skipped (deleted or a duplicate in CompanyCam), or failed (retried later).
 * Tags read before the photo itself (by tag) wait here as `tags`.
 */
export const companycamPhotos = datamove.table(
  'companycam_photos',
  {
    id: serial('id').primaryKey(),
    ccId: text('cc_id').notNull(),
    ccProjectId: text('cc_project_id'),
    status: text('status').notNull().default('pending'),
    /** The Photos module's id (savePhoto). */
    photoId: text('photo_id'),
    bytes: bigint('bytes', { mode: 'number' }).notNull().default(0),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    md5Ok: boolean('md5_ok'),
    lastRunId: integer('last_run_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('companycam_photos_cc_idx').on(t.ccId),
    index('companycam_photos_project_idx').on(t.ccProjectId, t.status),
    index('companycam_photos_failed_idx').on(t.status).where(sql`status = 'failed'`),
  ],
);

export type CompanyCamRun = typeof companycamRuns.$inferSelect;
export type CompanyCamProjectRow = typeof companycamProjects.$inferSelect;
export type CompanyCamPhotoRow = typeof companycamPhotos.$inferSelect;
