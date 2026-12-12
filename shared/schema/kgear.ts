// KGEAR Calculator module (Phase 4): the saved Project Builder inputs, ported from the KGEAR app's
// `projects` table (same table and column names, so Phase 6 can copy rows across). The app's own
// `users` and `password_reset_tokens` tables are replaced by ProTech OS login (D-07): a project now
// belongs to a ProTech OS user. The speaker and amplifier catalog stays in code (server/kgear/engine.ts).
import { index, jsonb, pgSchema, serial, timestamp, uuid, varchar } from 'drizzle-orm/pg-core';
import { projects as coreProjects, users } from './core';

export const kgear = pgSchema('kgear');

export const kgearProjects = kgear.table(
  'projects',
  {
    id: serial('id').primaryKey(),
    userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 255 }).notNull(),
    /** The Project Builder inputs: { zones: [{ name, appType, speakers: [{ speakerId, count }] }] }, count kept as typed (text). */
    data: jsonb('data').notNull().default({}),
    /** The job (CRM project) this design is for (plan 5.1, SPN-001). */
    coreProjectId: uuid('core_project_id').references(() => coreProjects.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow(),
  },
  (t) => [index('idx_projects_user_id').on(t.userId), index('kgear_projects_core_project_idx').on(t.coreProjectId)],
);

export type KgearProject = typeof kgearProjects.$inferSelect;
