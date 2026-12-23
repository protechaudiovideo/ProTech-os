import { sql } from 'drizzle-orm';
import { date, index, integer, jsonb, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, projects, users } from './core';
import { changeOrderItems, dailyReports, lifecyclePurchaseRequests } from './lifecycle';
import type { DictatedDraft, ReportIssueKind } from '../daily-reports';

const ts = (name: string) => timestamp(name, { withTimezone: true });
const id = () => uuid('id').primaryKey().default(sql`gen_random_uuid()`);
const job = () => uuid('job_id').notNull().references(() => projects.id, { onDelete: 'cascade' });
const person = (name: string) => uuid(name).references(() => users.id);

export const reportDays = core.table('daily_report_days', {
  jobId: job(), reportDate: date('report_date').notNull(),
  leadId: person('lead_id'), attendeeIds: uuid('attendee_ids').array().notNull().default([]),
  assignedBy: person('assigned_by'), assignedAt: ts('assigned_at'),
  revision: integer('revision').notNull().default(0),
}, t => [primaryKey({ columns: [t.jobId, t.reportDate] }), index('report_days_date_idx').on(t.reportDate)]);

export const reportCrewNotes = core.table('daily_report_notes', {
  id: id(), jobId: job(), reportDate: date('report_date').notNull(),
  authorId: person('author_id').notNull(), authorName: text('author_name').notNull(),
  requestId: uuid('request_id').notNull(), text: text('text').notNull(), createdAt: ts('created_at').notNull().defaultNow(),
}, t => [uniqueIndex('report_note_replay_idx').on(t.authorId, t.requestId), index('report_notes_day_idx').on(t.jobId, t.reportDate)]);

export const reportIssues = core.table('daily_report_issues', {
  id: id(), jobId: job(), reportId: uuid('report_id').notNull().references(() => dailyReports.id, { onDelete: 'cascade' }),
  kind: text('kind').$type<ReportIssueKind>().notNull(), description: text('description').notNull(),
  quantity: integer('quantity').notNull().default(1), note: text('note'),
  ownerId: person('owner_id').notNull(), dueDate: date('due_date').notNull(),
  requestId: uuid('request_id').references(() => lifecyclePurchaseRequests.id),
  changeItemId: uuid('change_item_id').references(() => changeOrderItems.id),
  revision: integer('revision').notNull().default(1), createdAt: ts('created_at').notNull().defaultNow(),
  resolvedAt: ts('resolved_at'), resolvedBy: person('resolved_by'), withdrawnAt: ts('withdrawn_at'),
}, t => [
  index('report_issues_job_idx').on(t.jobId, t.reportId),
  index('report_issues_owner_idx').on(t.ownerId, t.dueDate).where(sql`${t.resolvedAt} is null and ${t.withdrawnAt} is null`),
]);

export const reportDictations = core.table('daily_report_dictations', {
  id: id(), authorId: person('author_id').notNull(), reportDate: date('report_date').notNull(),
  fingerprint: text('fingerprint').notNull(), jobIds: uuid('job_ids').array().notNull(),
  model: text('model').notNull(), status: text('status').notNull().default('reserved'),
  reservedMicros: integer('reserved_micros').notNull(), costMicros: integer('cost_micros'),
  inputTokens: integer('input_tokens'), outputTokens: integer('output_tokens'), cachedTokens: integer('cached_tokens'),
  drafts: jsonb('drafts').$type<DictatedDraft[]>(), createdAt: ts('created_at').notNull().defaultNow(),
}, t => [uniqueIndex('report_dictation_replay_idx').on(t.authorId, t.fingerprint), index('report_dictation_date_idx').on(t.createdAt)]);
