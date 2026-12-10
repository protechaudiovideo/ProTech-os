// Mission Control module (Phase 4): the Replit "Mission Control" app's tables (protech-mission-control
// `lib/db/src/schema/mission-control.ts` and `tasks.ts`) with the same table and column names, so Phase 6 can copy
// rows across. Changes for ProTech OS:
//  - the app's own `sessions` and `users` tables are gone: people sign in with ProTech OS (D-30a, A-MC-02, A-MC-08)
//  - answer_attempts.status gains "held": an answer Ben gave while ProTech OS sending is off (OUTBOUND_ENABLED);
//    `payload` keeps the exact webhook body so it goes to Grok unchanged once sending is switched on
//  - `state` keeps what the app held in server memory (last push times, the sync rate limit; A-MC-01)
//  - `sending` is the one-send-at-a-time claim per question (the app used a session advisory lock, which needs one
//    database connection held for the whole webhook call; that does not work through a serverless pooler)
//  - `device_links` are the TV / wall-screen logins that replace the app's secret `/k/<token>` link (D-30b)
import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgSchema, serial, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const missioncontrol = pgSchema('missioncontrol');

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const mcQuestions = missioncontrol.table(
  'questions',
  {
    id: serial('id').primaryKey(),
    questionId: text('question_id').notNull().unique(),
    section: text('section').notNull(),
    client: text('client').notNull(),
    name: text('name').notNull(),
    q: text('q').notNull(),
    opts: jsonb('opts').$type<string[]>().notNull(),
    sortOrder: integer('sort_order').notNull(),
    createdAt: ts('created_at').defaultNow().notNull(),
  },
  (t) => [check('questions_section', sql`${t.section} in ('open', 'older')`)],
);

export const mcAnswered = missioncontrol.table('answered', {
  questionId: text('question_id').primaryKey(),
  answer: text('answer').notNull(),
  answeredAt: ts('answered_at').defaultNow().notNull(),
});

export const MC_ATTEMPT_STATUSES = ['sent', 'failed', 'pending', 'held'] as const;

export const mcAnswerAttempts = missioncontrol.table(
  'answer_attempts',
  {
    id: serial('id').primaryKey(),
    questionId: text('question_id').notNull(),
    client: text('client').notNull(),
    name: text('name').notNull(),
    answer: text('answer').notNull(),
    text: text('text').notNull(),
    attemptNo: integer('attempt_no').notNull(),
    status: text('status').notNull(),
    httpStatus: integer('http_status'),
    error: text('error'),
    /** Held answers only: the webhook body exactly as it will be sent. */
    payload: jsonb('payload').$type<Record<string, unknown>>(),
    createdAt: ts('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('attempt_question_idx').on(t.questionId, t.id),
    index('attempt_held_idx').on(t.id).where(sql`${t.status} = 'held'`),
    check('attempt_status', sql`${t.status} in ('sent', 'failed', 'pending', 'held')`),
  ],
);

export const mcTasks = missioncontrol.table(
  'tasks',
  {
    id: text('id').primaryKey(),
    title: text('title').notNull(),
    client: text('client'),
    priority: integer('priority').notNull(),
    due: ts('due'),
    note: text('note'),
    sortOrder: integer('sort_order').notNull(),
    createdAt: ts('created_at').defaultNow(),
  },
  (t) => [check('tasks_priority_range', sql`${t.priority} BETWEEN 1 AND 99`)],
);

/** Small key → time store for what the app kept in memory (A-MC-01). */
export const mcState = missioncontrol.table('state', {
  key: text('key').primaryKey(),
  at: ts('at').notNull(),
});

/** One row while an answer for this question is being delivered (MC-028). */
export const mcSending = missioncontrol.table('sending', {
  questionId: text('question_id').primaryKey(),
  claimedAt: ts('claimed_at').notNull(),
});

/**
 * A TV or wall-screen login (D-30b). An admin creates it; the link token is shown once and opened on the screen,
 * which then gets its own long-lived session (400 days, rolling) that can open Mission Control and nothing else.
 * Only SHA-256 hashes of the link token and the session token are stored.
 */
export const mcDeviceLinks = missioncontrol.table(
  'device_links',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    name: text('name').notNull(),
    linkHash: text('link_hash').notNull().unique(),
    linkExpiresAt: ts('link_expires_at').notNull(),
    redeemedAt: ts('redeemed_at'),
    sessionHash: text('session_hash').unique(),
    sessionExpiresAt: ts('session_expires_at'),
    sessionRenewedAt: ts('session_renewed_at'),
    lastUsedAt: ts('last_used_at'),
    userAgent: text('user_agent'),
    revokedAt: ts('revoked_at'),
    createdById: uuid('created_by_id'),
    createdAt: ts('created_at').defaultNow().notNull(),
  },
  (t) => [index('device_links_created_idx').on(t.createdAt)],
);

export type McQuestion = typeof mcQuestions.$inferSelect;
export type McTask = typeof mcTasks.$inferSelect;
export type McDeviceLink = typeof mcDeviceLinks.$inferSelect;
