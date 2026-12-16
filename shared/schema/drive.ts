// Files (docs/features/files.md, FIL-xxx): a simple Drive-like file area in the `core` schema.
//  - drive_folders: company folders (kind 'folder', parent null = top level), and one automatic folder per
//    customer (kind 'customer') and per job (kind 'job'), made the first time someone opens them. A folder inside
//    a customer's or job's folder points at it with parent_id. A job's folder shows inside its customer's folder,
//    worked out from core.projects.customer_id when read, so it follows the job if the job moves to another customer.
//  - drive_items: the files people add. Their bytes are in private storage (server/platform/files.ts) under
//    storage_key; big files go from the browser straight to Vercel Blob, so a row starts 'uploading' and becomes
//    'ready' once the server has checked the stored object.
// Trash: deleted_at on a folder or file; a trashed folder hides everything inside it. A daily job empties what
// has been in the trash for 30 days (server/drive/trash.ts). Documents other modules already keep for a customer
// or job are not copied here: they are listed from their own tables (server/drive/linked.ts).
import { sql } from 'drizzle-orm';
import { bigint, boolean, index, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { core, customers, projects } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const DRIVE_FOLDER_KINDS = ['folder', 'customer', 'job'] as const;
export type DriveFolderKind = (typeof DRIVE_FOLDER_KINDS)[number];

export const driveFolders = core.table(
  'drive_folders',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    kind: text('kind').$type<DriveFolderKind>().notNull().default('folder'),
    parentId: uuid('parent_id').references((): AnyPgColumn => driveFolders.id, { onDelete: 'cascade' }),
    /** Kind 'customer' only. */
    customerId: uuid('customer_id').references(() => customers.id, { onDelete: 'set null' }),
    /** Kind 'job' only. */
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    /** Only admins see this folder and everything inside it (e.g. "HR"). Company folders only. */
    adminsOnly: boolean('admins_only').notNull().default(false),
    createdById: uuid('created_by_id'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
    deletedById: uuid('deleted_by_id'),
  },
  (t) => [
    index('drive_folders_parent_idx').on(t.parentId),
    uniqueIndex('drive_folders_customer_idx').on(t.customerId).where(sql`kind = 'customer'`),
    uniqueIndex('drive_folders_job_idx').on(t.jobId).where(sql`kind = 'job'`),
    index('drive_folders_deleted_idx').on(t.deletedAt),
  ],
);
export type DriveFolder = typeof driveFolders.$inferSelect;

export const driveItems = core.table(
  'drive_items',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    /** Null = the top level of Files. */
    folderId: uuid('folder_id').references(() => driveFolders.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    contentType: text('content_type').notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    /** Set when the bytes came through the server; direct uploads to Blob have none. */
    sha256: text('sha256'),
    storageKey: text('storage_key').notNull().unique(),
    /** 'uploading' until a direct upload is confirmed, then 'ready'. Only ready files are listed. */
    status: text('status').$type<'uploading' | 'ready'>().notNull().default('ready'),
    uploadedById: uuid('uploaded_by_id'),
    uploadedByName: text('uploaded_by_name'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
    deletedAt: ts('deleted_at'),
    deletedById: uuid('deleted_by_id'),
  },
  (t) => [
    index('drive_items_folder_idx').on(t.folderId),
    index('drive_items_name_idx').on(sql`lower(${t.name})`),
    index('drive_items_deleted_idx').on(t.deletedAt),
  ],
);
export type DriveItem = typeof driveItems.$inferSelect;
