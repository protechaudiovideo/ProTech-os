// Automations (Ben, Dec 13; docs/features/automations.md, AUT-xxx). ProTech OS is the brain and the clock: these
// rules watch for an event or a date and act inside the app (or, for the GrokBot push, queue a message that is held
// unless its switch is on and OUTBOUND_ENABLED=true). Kept in the `core` schema next to core.projects (the job):
//  - automation_rules: one row per rule an admin switched (a rule with no row uses its default from
//    shared/automations.ts), plus when its scheduled check last ran.
//  - automation_firings: one row per thing a rule did (job, rule, what happened). The (rule, dedupe key) pair is
//    unique, so a repeated webhook, cron run or click never does the same thing twice. Switch changes are recorded
//    here too, so the Automations page shows them in the rule's recent activity.
import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, projects } from './core';

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const automationRules = core.table('automation_rules', {
  /** Rule key (shared/automations.ts AUTOMATION_RULES). */
  key: text('key').primaryKey(),
  /** Null: never switched, the rule's default applies. */
  enabled: boolean('enabled'),
  updatedById: uuid('updated_by_id'),
  updatedByName: text('updated_by_name'),
  updatedAt: ts('updated_at'),
  /** The rule's scheduled check last ran (event rules: unused). */
  lastRunAt: ts('last_run_at'),
  /** Plain-language result of that run ("Checked 4 jobs: 1 reminder"). */
  lastRunSummary: text('last_run_summary'),
});

export const automationFirings = core.table(
  'automation_firings',
  {
    id: uuid('id').primaryKey().default(sql`gen_random_uuid()`),
    rule: text('rule').notNull(),
    /** What makes this firing unique within its rule (e.g. "quote:<id>", "<job>:<install date>"). */
    dedupeKey: text('dedupe_key').notNull(),
    jobId: uuid('job_id').references(() => projects.id, { onDelete: 'set null' }),
    /** The job's name when it fired (kept if the job is renamed or removed). */
    jobName: text('job_name'),
    /** running | done | held | queued | sent | skipped | error | switched */
    status: text('status').notNull(),
    /** Plain language: what the rule did. Never prices, costs or pay (project managers read this). */
    summary: text('summary').notNull().default(''),
    /** Small facts for the rule (quote id, order id, threshold…). Never secrets. */
    detail: jsonb('detail').$type<Record<string, unknown>>().notNull().default({}),
    /** Outbound only: the exact body for GrokBot's webhook, sent later when it was held. */
    payload: jsonb('payload').$type<Record<string, unknown> | null>(),
    attempts: integer('attempts').notNull().default(0),
    lastAttemptAt: ts('last_attempt_at'),
    sentAt: ts('sent_at'),
    error: text('error'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('automation_firings_rule_key_idx').on(t.rule, t.dedupeKey),
    index('automation_firings_rule_created_idx').on(t.rule, t.createdAt),
    index('automation_firings_status_idx').on(t.status),
    index('automation_firings_job_idx').on(t.jobId),
  ],
);

export type AutomationRuleRow = typeof automationRules.$inferSelect;
export type AutomationFiring = typeof automationFirings.$inferSelect;
