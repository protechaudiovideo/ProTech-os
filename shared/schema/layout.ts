// Layout module (D-49, plan 4a; docs/features/layout.md): floor-plan design plans in their own `layout` schema.
//  - plans: one design plan, tied to a job (core.projects). The drawing (floors, devices, rooms, cables, legend
//    positions, icon size) is one JSON document, as in the standalone app, so the editor saves it whole. `version`
//    goes up on every save; a save names the version it started from, so two people can never overwrite each other.
//  - plan_files: the plan PDFs. Their bytes are in private file storage (server/platform/files.ts) under
//    storage_key; big PDFs go from the browser straight to Blob, so a row starts 'uploading' and becomes 'ready'
//    once the server has checked the stored object. The document's floors point at these rows by id.
// Not re-exported from the schema index (like Rack Builder): import from '@shared/schema/layout'.
import { sql } from 'drizzle-orm';
import { boolean, primaryKey, uniqueIndex, bigint, index, integer, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { projects as coreProjects, users } from './core';
import type { PlanDoc } from '../layout/types';

export const layout = pgSchema('layout');

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const layoutPlans = layout.table(
  'plans',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    coreProjectId: uuid('core_project_id').notNull().references(() => coreProjects.id, { onDelete: 'restrict' }),
    name: text('name').notNull(),
    seriesId: uuid('series_id'),
    status: text('status').$type<'current' | 'draft' | 'previous'>().notNull().default('current'),
    issued: boolean('issued').notNull().default(false),
    folder: text('folder').notNull().default(''),
    copyFingerprint: text('copy_fingerprint'),
    doc: jsonb('doc').$type<PlanDoc>().notNull(),
    version: integer('version').notNull().default(1),
    floorCount: integer('floor_count').notNull().default(0),
    deviceCount: integer('device_count').notNull().default(0),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdByName: text('created_by_name'),
    updatedById: uuid('updated_by_id').references(() => users.id, { onDelete: 'set null' }),
    updatedByName: text('updated_by_name'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
  },
  (t) => [
    uniqueIndex('layout_current_series_idx').on(t.coreProjectId, sql`coalesce(${t.seriesId}, ${t.id})`)
      .where(sql`${t.deletedAt} is null and ${t.status} = 'current'`),
    index('layout_plans_job_idx').on(t.coreProjectId), index('layout_plans_updated_idx').on(t.updatedAt)],
);

export const LAYOUT_FILE_STATUSES = ['uploading', 'ready'] as const;
export type LayoutFileStatus = (typeof LAYOUT_FILE_STATUSES)[number];

export const layoutPlanFiles = layout.table(
  'plan_files',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    planId: uuid('plan_id').notNull().references(() => layoutPlans.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    contentType: text('content_type').notNull().default('application/pdf'),
    size: bigint('size', { mode: 'number' }).notNull(),
    pageCount: integer('page_count').notNull().default(1),
    storageKey: text('storage_key').notNull(),
    status: text('status').$type<LayoutFileStatus>().notNull().default('uploading'),
    uploadedById: uuid('uploaded_by_id').references(() => users.id, { onDelete: 'set null' }),
    uploadedByName: text('uploaded_by_name'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [index('layout_plan_files_plan_idx').on(t.planId)],
);

export type LayoutPlan = typeof layoutPlans.$inferSelect;
export type LayoutPlanFile = typeof layoutPlanFiles.$inferSelect;

export const layoutPlanRevisions = layout.table('plan_revisions', {
  planId: uuid('plan_id').notNull().references(() => layoutPlans.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  doc: jsonb('doc').$type<PlanDoc>().notNull(),
  updatedAt: ts('updated_at').notNull(),
  updatedByName: text('updated_by_name'),
}, t => [primaryKey({ columns: [t.planId, t.version] })]);
