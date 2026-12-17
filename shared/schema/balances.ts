// Account Balances module (Phase 5, rebuilt to work: decision D-33). The Replit app kept everything in files on
// its disk (snapshot.json, sessions/*.json, balance-history.json, periodic-slack-report.json), which vanished on
// every restart (audit A-BAL-03/04). Here all state is in Postgres under the `balances` schema:
//  - sites: one row per distributor: the last GOOD numbers (kept when a run fails, A-BAL-09), the latest run's
//    outcome and reason, the lease that keeps reader runs and payments from overlapping (A-BAL-06), the login
//    counters that keep an account from being locked, and the saved browser session, sealed with
//    DATA_ENCRYPTION_KEY (A-BAL-02)
//  - runs: run history (start, end, outcome, reason, the step reached and a short redacted diagnostic)
//  - payments: every Pay / Validate attempt, with the idempotency key per (site, invoice set) (A-BAL-06)
//  - balance_history: last seen balance per site, for the change notifications (BAL-044)
//  - state: small key/value settings (when the 3-day summary was last sent, BAL-045)
// Plaid banks and Rocket Money are not built (D-33), so they have no tables.
import { boolean, index, integer, jsonb, pgSchema, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { users } from './core';

export const balances = pgSchema('balances');

export const balanceSites = balances.table('sites', {
  /** snapav | snapone | origin */
  id: text('id').primaryKey(),
  /** The last good numbers (SiteData in shared/balances/types.ts); null until a run succeeds. */
  data: jsonb('data'),
  /** When `data` was read. */
  fetchedAt: timestamp('fetched_at', { withTimezone: true }),
  /** Outcome of the latest finished run: ok | error. Null before the first run. */
  lastStatus: text('last_status'),
  /** One of SITE_REASONS (shared/balances/types.ts). */
  lastReason: text('last_reason'),
  /** Short, redacted message for the card. */
  lastMessage: text('last_message'),
  lastRunId: uuid('last_run_id'),
  lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
  /** Start of the last scheduled run; the next one is due 3 hours later, ± up to 10 minutes (BAL-008). */
  lastScheduledAt: timestamp('last_scheduled_at', { withTimezone: true }),
  nextDueAt: timestamp('next_due_at', { withTimezone: true }),
  /** Retries already made in the current 3-hour slot (BAL-009). */
  retriesInSlot: integer('retries_in_slot').notNull().default(0),
  /** Refresh All asked for a run (the page polls until it is picked up). */
  queuedAt: timestamp('queued_at', { withTimezone: true }),
  /** Lease shared by reader runs and payments: one browser job per site at a time. */
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  lockedBy: text('locked_by'),
  /** run | payment */
  lockKind: text('lock_kind'),
  lockStartedAt: timestamp('lock_started_at', { withTimezone: true }),
  /** Login counters for the current day (America/New_York date, yyyy-mm-dd). */
  loginDay: text('login_day'),
  loginAttempts: integer('login_attempts').notNull().default(0),
  failedLogins: integer('failed_logins').notNull().default(0),
  /** Automatic runs stop while a hold is set: login_refused | verification_needed | login_limit. */
  hold: text('hold'),
  /** When a login_limit hold ends (next local midnight); null = until a manual run. */
  holdUntil: timestamp('hold_until', { withTimezone: true }),
  /** sha256 of the username and password in use when login was refused, so new credentials lift the hold. */
  holdCredentials: text('hold_credentials'),
  /** The saved browser session (cookies and local storage), sealed with DATA_ENCRYPTION_KEY. Never logged. */
  sessionSealed: text('session_sealed'),
  sessionSavedAt: timestamp('session_saved_at', { withTimezone: true }),
  /** Bumped on every save or clear, so a stale run can't clear a newer session (A-BAL-05). */
  sessionVersion: integer('session_version').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const balanceRuns = balances.table(
  'runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    siteId: text('site_id').notNull(),
    /** schedule | retry | refresh | manual */
    trigger: text('trigger').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** running | ok | error | skipped */
    outcome: text('outcome').notNull().default('running'),
    reason: text('reason'),
    message: text('message'),
    /** The last step the reader reached (e.g. "login: submit"). */
    step: text('step'),
    /** { step, urlPath, selector, detail, screenshotKey } — never page text, passwords, cookies or card data. */
    diagnostic: jsonb('diagnostic'),
    usedSavedSession: boolean('used_saved_session').notNull().default(false),
    loggedIn: boolean('logged_in').notNull().default(false),
    durationMs: integer('duration_ms'),
    startedBy: uuid('started_by').references(() => users.id, { onDelete: 'set null' }),
  },
  (t) => [index('idx_balance_runs_site').on(t.siteId, t.startedAt)],
);

export const balancePayments = balances.table(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    siteId: text('site_id').notNull(),
    /** sha256 of site + sorted invoice numbers (A-BAL-06). */
    idempotencyKey: text('idempotency_key').notNull(),
    invoiceNumbers: jsonb('invoice_numbers').$type<string[]>().notNull(),
    totalCents: integer('total_cents').notNull(),
    dryRun: boolean('dry_run').notNull(),
    /** running | ok | failed | ambiguous | already_paid */
    status: text('status').notNull().default('running'),
    /** True once the final submit was clicked (a live payment only). */
    submitted: boolean('submitted').notNull().default(false),
    /** The driver's answer (amounts, confirmation number, message). No CVV, ever. */
    result: jsonb('result'),
    cardLabel: text('card_label'),
    overLimitConfirmed: boolean('over_limit_confirmed').notNull().default(false),
    createdBy: uuid('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** Release after reconciliation. Refreshing an account alone cannot resolve an uncertain charge. */
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_balance_payments_site').on(t.siteId, t.createdAt),
    // Two live payments for the same invoice set can never run at once.
    uniqueIndex('uq_balance_payments_running').on(t.idempotencyKey).where(sql`status = 'running' and dry_run = false`),
  ],
);

export const balanceHistory = balances.table('balance_history', {
  /** portal:<siteId> */
  key: text('key').primaryKey(),
  displayName: text('display_name').notNull(),
  valueCents: integer('value_cents'),
  observedAt: timestamp('observed_at', { withTimezone: true }).notNull().defaultNow(),
});

export const balanceState = balances.table('state', {
  key: text('key').primaryKey(),
  value: jsonb('value'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type BalanceSiteRow = typeof balanceSites.$inferSelect;
export type BalanceRunRow = typeof balanceRuns.$inferSelect;
export type BalancePaymentRow = typeof balancePayments.$inferSelect;
