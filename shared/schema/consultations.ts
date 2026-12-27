// Consultations (wave 4B, D-43; docs/features/consultations.md). Tables live in the `proposals` schema next to
// Fieldline's, written by hand in migrations/0031_consultations.sql (drizzle-kit does not manage the proposals
// schema; this file only gives the server typed queries). Not re-exported from ./index for that reason.
import { sql } from 'drizzle-orm';
import { bigint, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const proposals = pgSchema('proposals');

export const CONSULTATION_SOURCES = ['zapier', 'plaud', 'upload', 'paste', 'bot'] as const;
export type ConsultationSource = (typeof CONSULTATION_SOURCES)[number];

export const CONSULTATION_STATUSES = ['received', 'transcribing', 'drafting', 'draft_ready', 'needs_person', 'failed'] as const;
export type ConsultationStatus = (typeof CONSULTATION_STATUSES)[number];

export interface TranscriptSegmentRow {
  speaker: string;
  /** Seconds from the start of the recording (null when the source had no times). */
  start: number | null;
  end: number | null;
  text: string;
}

export interface CustomerSuggestion {
  customerId: string;
  name: string;
  /** Plain words: "Phone number in the call", "Consultation on the calendar at 10:00". */
  why: string;
}

/** Route evidence is internal to the consultation. Never include transcript quotes in the proposal. */
export interface PrewireRoute {
  /** Server-inferred minimum for a confirmed pull. Requires review before quoting. */
  provisional?: boolean;
  room: string;
  endpoint: 'ap' | 'camera' | 'display' | 'touchscreen' | 'speaker' | 'data' | 'other';
  status: 'new' | 'reuse' | 'others' | 'unknown';
  locations: number | null;
  cablesPerLocation: number | null;
  path: string;
  access: 'open' | 'attic' | 'basement' | 'finished' | 'blocked' | 'unknown';
  /** Verified site detail within the below-floor labor tier. Never accepted from a model. */
  accessDetail?: 'open_joists' | 'crawl_space';
  transition: boolean;
  cuts: boolean;
  evidence: string;
}

/** Kept on the consultation so a draft can be made into a proposal once a customer is picked. */
export interface DraftPlan {
  pendingProducts?: import('../estimating').PendingProduct[];
  constructionType?: 'existing' | 'new_construction';
  /** Optional offer for review only. Older drafts did not evaluate monitoring. */
  monitoringOffer?: 'intrusion' | 'intrusion_fire' | 'none';
  prewire?: PrewireRoute[];
  /** Server-verified LAN connections for optional wired equipment. Never copied into the quote. */
  wiredEquipment?: { lineKey: string; sku: string; room: string; routeDigest?: string }[];
  estimateTaxBps?:number;
  /** Calendar-only site window. Never contributes to billing or payroll. */
  schedulingReserveHours?: number;
  /** Separate, server-verified price for an additional AP on retained wiring. Excluded from base work. */
  laborOption?: { room:string; hours:number };
  title: string;
  summary: string;
  scope: string;
  assumptions: string[];
  rooms: string[];
  lines: DraftLine[];
  labor: DraftLabor[];
  openQuestions: string[];
  finished: boolean;
  /** The drafting run that built it (its writes to Proposals use this run's request ids). */
  runId?: string;
  /** The proposal it became, once a customer was known. */
  materializedQuoteId?: string | null;
  /** Why the run ended early, when it did. */
  stoppedReason?: string | null;
}

export interface DraftLine {
  key: string;
  /** Explicitly identified client equipment to install, even when the same SKU is also sold. */
  clientSupplied?: true;
  /** 'catalog' = the ProTech OS catalog (core.products); 'pricelist' = a priced product in the Proposals price list. */
  source: 'catalog' | 'pricelist';
  productId: string;
  name: string;
  manufacturer: string;
  model: string;
  sku: string;
  category: string;
  quantity: number;
  room: string;
  system: string;
  note: string;
  priceCents: number;
  costCents: number;
  msrpCents: number | null;
  laborHoursPerUnit: number;
  /** Frozen at estimation. Earlier draft versions retain their original rates. */
  deviceLabor?: { installMinutes: number; programmingMinutes: number; catalogVersion?: 2 };
  taxable: boolean;
  imageUrl: string;
}

export interface DraftLabor {
  programming?: true;
  key: string;
  description: string;
  hours: number;
  room: string;
  note: string;
}

export const consultations = proposals.table('consultations', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  source: text('source').$type<ConsultationSource>().notNull(),
  externalId: text('external_id'),
  title: text('title').notNull(),
  recordedAt: timestamp('recorded_at', { withTimezone: true }),
  durationSeconds: integer('duration_seconds'),
  audioUrl: text('audio_url'),
  audioFileKey: text('audio_file_key'),
  audioContentType: text('audio_content_type'),
  transcript: text('transcript'),
  segments: jsonb('segments').$type<TranscriptSegmentRow[]>().notNull().default([]),
  summary: text('summary'),
  status: text('status').$type<ConsultationStatus>().notNull().default('received'),
  statusReason: text('status_reason'),
  customerId: uuid('customer_id'),
  customerSource: text('customer_source').$type<'matched' | 'calendar' | 'picked' | null>(),
  customerSuggestions: jsonb('customer_suggestions').$type<CustomerSuggestion[]>().notNull().default([]),
  draft: jsonb('draft').$type<DraftPlan | null>(),
  quoteId: text('quote_id'),
  opportunityId: text('opportunity_id'),
  openQuestions: jsonb('open_questions').$type<string[]>().notNull().default([]),
  operatorNotes: text('operator_notes'),
  attempts: integer('attempts').notNull().default(0),
  leaseOwner: text('lease_owner'),
  leaseUntil: timestamp('lease_until', { withTimezone: true }),
  createdById: uuid('created_by_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
export type Consultation = typeof consultations.$inferSelect;

export const consultationRuns = proposals.table('consultation_runs', {
  id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
  consultationId: uuid('consultation_id').notNull(),
  kind: text('kind').$type<'transcribe' | 'draft'>().notNull(),
  status: text('status').$type<'running' | 'ok' | 'needs_person' | 'failed'>().notNull().default('running'),
  model: text('model'),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  ms: integer('ms'),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  cacheReadTokens: integer('cache_read_tokens').notNull().default(0),
  cacheWriteTokens: integer('cache_write_tokens').notNull().default(0),
  costMicroCents: bigint('cost_micro_cents', { mode: 'number' }).notNull().default(0),
  toolCalls: integer('tool_calls').notNull().default(0),
  rejectedCalls: integer('rejected_calls').notNull().default(0),
  quoteId: text('quote_id'),
  error: text('error'),
  log: jsonb('log').$type<Array<{ tool: string; ok: boolean; note: string }>>().notNull().default([]),
});
export type ConsultationRun = typeof consultationRuns.$inferSelect;

export const consultationSecrets = proposals.table('consultation_secrets', {
  key: text('key').primaryKey(),
  hash: text('hash'),
  sealed: text('sealed'),
  hint: text('hint'),
  updatedById: uuid('updated_by_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
