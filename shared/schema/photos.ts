// Photos (CompanyCam-lite, docs/features/photos.md, PHO-xxx). One row per photo, in the `core` schema next to the
// jobs (core.projects) and customers they belong to. The image files themselves are core.files rows (module
// `photos`): the original, a display copy (~1600 px), a thumbnail (~400 px) and, once marked up, a flattened
// render. All copies are made in the browser (or supplied by the CompanyCam importer); the server never resizes.
// The markup is kept as vector JSON so it can be edited again; the original file is never changed.
import { sql } from 'drizzle-orm';
import { doublePrecision, index, integer, jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, customers, files, projects, users } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

// Admin-reviewed work history applies to the whole client, independent of photo filing.
export const photoWorkConfirmations = core.table('photo_work_confirmations', {
  customerId: uuid('customer_id').primaryKey().references(() => customers.id, { onDelete: 'cascade' }),
  basis: text('basis').$type<'confirmed' | 'invoice_review'>().notNull(),
  confirmedBy: uuid('confirmed_by').references(() => users.id, { onDelete: 'set null' }),
  confirmedAt: ts('confirmed_at').notNull().defaultNow(),
});

export const photos = core.table(
  'photos',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** The job (CRM project) the photo belongs to; null for a customer photo with no job. */
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    /** Always set when the job has a customer (filled from the job). */
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    /** EXIF time when the photo has one, else when it was uploaded. */
    takenAt: ts('taken_at').notNull(),
    takenById: uuid('taken_by_id'),
    takenByName: text('taken_by_name'),
    caption: text('caption'),
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    lat: doublePrecision('lat'),
    lng: doublePrecision('lng'),
    /** 'app' (taken in ProTech OS) or 'companycam' (moved from CompanyCam). */
    source: text('source').notNull(),
    /** Idempotency key within the source, e.g. 'companycam:photo:123' or 'app:upload:<uuid>'. */
    sourceRef: text('source_ref'),
    /** NULL inherits the original filing. A null archiveId explicitly leaves the imported folder. */
    folderOverride: jsonb('folder_override').$type<{ archiveId: string | null; name?: string }>(),
    extra: jsonb('extra').$type<Record<string, unknown>>().notNull().default({}),
    originalFileId: uuid('original_file_id').notNull().references(() => files.id),
    displayFileId: uuid('display_file_id').references(() => files.id),
    thumbFileId: uuid('thumb_file_id').references(() => files.id),
    annotatedFileId: uuid('annotated_file_id').references(() => files.id),
    width: integer('width'),
    height: integer('height'),
    /** The drawing as vector shapes (shared/photos.ts `Markup`), so it can be edited again. */
    markup: jsonb('markup'),
    markupUpdatedAt: ts('markup_updated_at'),
    markupById: uuid('markup_by_id'),
    /** Soft delete: hidden from everyone but admins, who can restore it. */
    deletedAt: ts('deleted_at'),
    deletedById: uuid('deleted_by_id'),
    updatedById: uuid('updated_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('photos_source_ref_idx').on(t.source, t.sourceRef),
    index('photos_job_idx').on(t.jobId, t.takenAt),
    index('photos_customer_idx').on(t.customerId, t.takenAt),
    index('photos_taken_at_idx').on(t.takenAt),
    index('photos_tags_idx').using('gin', t.tags),
  ],
);

export type PhotoRow = typeof photos.$inferSelect;
