// Phase 6 file move (docs/phase-6-plan.md "Files", docs/datamove.md "Files"): each Replit app's stored files
// (photos, signed PDFs, manuals, uploads) are sent to ProTech OS by a reviewed export script that a person runs
// once in the app's Replit Shell, with a one-time import code. These tables hold the codes (hashed), what
// each export reported, every file received (path, size, SHA-256, the storage key ProTech OS chose), and the
// pieces of a large file while it arrives (Vercel caps a request at about 4.5 MB).
import { customType, index, integer, jsonb, primaryKey, serial, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './core';
import { datamove } from './datamove';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => 'bytea' });

export interface FileManifestEntry {
  path: string;
  size: number;
}

export interface FileExportResult {
  stored: number;
  skipped: number;
  failed: number;
  bytes: number;
  failures: Array<{ path: string; reason: string }>;
}

/**
 * One import code: a single app, 24 hours, shown once (only its SHA-256 is kept), revocable. Creating a new
 * code for an app revokes the app's older open code; the code is used up when its export reports it is done.
 */
export const datamoveFileCodes = datamove.table(
  'file_codes',
  {
    id: serial('id').primaryKey(),
    app: text('app').notNull(),
    codeHash: text('code_hash').notNull(),
    /** Last 4 characters, so the page can tell codes apart without showing them. */
    hint: text('hint').notNull(),
    environment: text('environment').notNull(),
    createdById: uuid('created_by_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedById: uuid('revoked_by_id').references(() => users.id, { onDelete: 'set null' }),
    scriptFetchedAt: timestamp('script_fetched_at', { withTimezone: true }),
    /** When the export sent its list of files (start) and its final summary (finish: the code is then used up). */
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** Every file the export found in the app's storage under the expected folders: path and size. */
    manifest: jsonb('manifest').$type<FileManifestEntry[]>(),
    /** Objects the export saw outside the expected folders, counted by first folder (not moved). */
    notMoved: jsonb('not_moved').$type<Record<string, number>>(),
    /** The export's own final summary. */
    result: jsonb('result').$type<FileExportResult>(),
    /** Requests ProTech OS refused (bad path, too big, different file under a known path), the latest 100. */
    rejected: integer('rejected').notNull().default(0),
    rejections: jsonb('rejections').$type<Array<{ path: string; reason: string; at: string }>>().notNull().default([]),
  },
  (t) => [uniqueIndex('file_codes_hash_idx').on(t.codeHash), index('file_codes_app_idx').on(t.app, t.id)],
);

/** Every file received: one row per app and original path. A second copy with the same SHA-256 is skipped. */
export const datamoveFiles = datamove.table(
  'files',
  {
    app: text('app').notNull(),
    /** The file's path in the app's storage, relative to the app's storage folder (e.g. uploads/<id>). */
    path: text('path').notNull(),
    size: integer('size').notNull(),
    sha256: text('sha256').notNull(),
    /** Where ProTech OS stored it (getStorage()), worked out by the server from the path, never sent by the client. */
    storageKey: text('storage_key').notNull(),
    codeId: integer('code_id').references(() => datamoveFileCodes.id, { onDelete: 'set null' }),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    /** The last export that sent the same file again (skipped). */
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.app, t.path] }), uniqueIndex('files_storage_key_idx').on(t.storageKey)],
);

/** Pieces of a file larger than one request, kept until the last piece arrives and the file is stored. */
export const datamoveFileChunks = datamove.table(
  'file_chunks',
  {
    codeId: integer('code_id').notNull().references(() => datamoveFileCodes.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    idx: integer('idx').notNull(),
    sha256: text('sha256').notNull(),
    data: bytea('data').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.codeId, t.path, t.idx] })],
);

export type DatamoveFileCode = typeof datamoveFileCodes.$inferSelect;
export type DatamoveFile = typeof datamoveFiles.$inferSelect;
