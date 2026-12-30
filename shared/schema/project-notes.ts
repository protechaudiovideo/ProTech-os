import { sql } from 'drizzle-orm';
import { check, index, primaryKey, smallint, text, timestamp, unique, uuid, varchar } from 'drizzle-orm/pg-core';
import { files, projects as jobs, users } from './core';
import { photos } from './photos';
import { projects, projectsSchema } from './projects';

export const projectNotes = projectsSchema.table('project_notes', {
  id: uuid('id').primaryKey().defaultRandom(),
  projectId: varchar('project_id').references(() => projects.id, { onDelete: 'set null' }),
  authorId: uuid('author_id').references(() => users.id, { onDelete: 'set null' }),
  author: text('author_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  body: text('body').notNull(),
  voiceId: uuid('voice_id').unique().references(() => files.id),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash').notNull(),
}, t => [
  unique().on(t.authorId, t.requestId),
  check('project_notes_body_check', sql`char_length(${t.body}) <= 16000`),
  index('project_notes_feed_idx').on(t.projectId, t.createdAt.desc(), t.id.desc()),
]);

export const projectNotePhotos = projectsSchema.table('project_note_photos', {
  noteId: uuid('note_id').notNull().references(() => projectNotes.id, { onDelete: 'cascade' }),
  photoId: uuid('photo_id').notNull().references(() => photos.id, { onDelete: 'cascade' }),
  jobId: uuid('job_id').notNull().references(() => jobs.id, { onDelete: 'cascade' }),
  position: smallint('position').notNull(),
}, t => [
  primaryKey({ columns: [t.noteId, t.photoId] }),
  unique().on(t.noteId, t.position),
  check('project_note_photos_position_check', sql`${t.position} between 0 and 11`),
  index('project_note_photo_idx').on(t.photoId),
  index('project_note_job_idx').on(t.jobId),
]);
