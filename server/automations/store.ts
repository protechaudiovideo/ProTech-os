// Automations store (AUT-001..AUT-005): the switches, the record of what each rule did, and who hears about it.
//
//   isRuleOn(db, key)                         switch position (the rule's default until an admin changes it)
//   claimFiring(db, rule, key, …)             the dedupe: returns a row to work on, or null when this already happened
//   finishFiring(db, id, status, summary)     records what happened
//   runSafely(db, rule, key, …, fn)           claim → fn → done/skipped/error; never throws into the caller
//
// A firing that failed (status error) or was left half-done by a crash (running for over 10 minutes) can be claimed
// again, so the next event or scheduled run retries it; anything else (done, held, sent, skipped) is never redone.
import { and, desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { automationFirings, automationRules, projects, roles, users, type AutomationFiring } from '@shared/schema';
import { automationRule, type AutomationRuleKey } from '@shared/automations';
import type { Db } from '../db';
import { usersWithAccess } from '../access/recipients';

export async function isRuleOn(db: Db, key: AutomationRuleKey): Promise<boolean> {
  const [row] = await db.select({ enabled: automationRules.enabled }).from(automationRules).where(eq(automationRules.key, key));
  return row?.enabled ?? automationRule(key).defaultEnabled;
}

export async function setRuleSwitch(db: Db, key: AutomationRuleKey, enabled: boolean, by: { id: string | null; name: string }) {
  const before = await isRuleOn(db, key);
  const values = { enabled, updatedById: by.id, updatedByName: by.name, updatedAt: new Date() };
  await db.insert(automationRules).values({ key, ...values }).onConflictDoUpdate({ target: automationRules.key, set: values });
  if (before !== enabled) {
    await db.insert(automationFirings).values({
      rule: key, dedupeKey: `switch:${Date.now()}:${Math.random().toString(36).slice(2, 10)}`, status: 'switched',
      summary: `Turned ${enabled ? 'on' : 'off'} by ${by.name}.`, detail: { enabled },
    });
  }
  return { before, after: enabled };
}

export async function markRuleRun(db: Db, key: AutomationRuleKey, summary: string) {
  const values = { lastRunAt: new Date(), lastRunSummary: summary.slice(0, 500) };
  await db.insert(automationRules).values({ key, ...values }).onConflictDoUpdate({ target: automationRules.key, set: values });
}

const STALE_MS = 10 * 60_000;

/**
 * Claims (rule, dedupeKey): a new row (status running), or an earlier failed / stale one. Null when it already
 * happened, so a repeated webhook, cron run or click does nothing.
 */
export async function claimFiring(db: Db, rule: AutomationRuleKey, dedupeKey: string, job: { id: string | null; name: string | null } = { id: null, name: null }, detail: Record<string, unknown> = {}): Promise<AutomationFiring | null> {
  const [created] = await db.insert(automationFirings).values({
    rule, dedupeKey, jobId: job.id, jobName: job.name, status: 'running', detail, attempts: 1, lastAttemptAt: new Date(),
  }).onConflictDoNothing().returning();
  if (created) return created;
  const [retry] = await db.update(automationFirings)
    .set({ status: 'running', attempts: sql`${automationFirings.attempts} + 1`, lastAttemptAt: new Date(), updatedAt: new Date(), error: null })
    .where(and(eq(automationFirings.rule, rule), eq(automationFirings.dedupeKey, dedupeKey),
      or(eq(automationFirings.status, 'error'), and(eq(automationFirings.status, 'running'), lt(automationFirings.updatedAt, new Date(Date.now() - STALE_MS))))))
    .returning();
  return retry ?? null;
}

export async function finishFiring(db: Db, id: string, status: 'done' | 'held' | 'queued' | 'sent' | 'skipped' | 'error', summary: string, patch: Partial<typeof automationFirings.$inferInsert> = {}) {
  const [row] = await db.update(automationFirings).set({ status, summary: summary.slice(0, 2000), updatedAt: new Date(), ...patch }).where(eq(automationFirings.id, id)).returning();
  return row!;
}

export async function hasFired(db: Db, rule: AutomationRuleKey, dedupeKey: string): Promise<AutomationFiring | null> {
  const [row] = await db.select().from(automationFirings).where(and(eq(automationFirings.rule, rule), eq(automationFirings.dedupeKey, dedupeKey)));
  return row ?? null;
}

/**
 * A short reason for the Automations page: a database error's own message (its cause), never the query or its
 * parameters (which could carry amounts project managers must not see).
 */
export function errorText(err: unknown): string {
  const cause = (err as { cause?: unknown })?.cause;
  const base = cause instanceof Error && cause.message ? cause.message : err instanceof Error ? err.message : String(err);
  return (/^Failed query:/.test(base) ? 'A database write failed.' : base).split('\nparams:')[0]!.slice(0, 500);
}

export interface FiringOutcome { status: 'done' | 'held' | 'queued' | 'sent' | 'skipped'; summary: string; patch?: Partial<typeof automationFirings.$inferInsert> }

/**
 * Claims the firing and runs fn. Whatever fn throws is recorded as a failed firing (shown on the Automations page and
 * retried on the next run) and logged, never thrown: the code path that triggered the rule (an acceptance, an
 * approval, a cron run) always carries on.
 */
export async function runSafely(db: Db, rule: AutomationRuleKey, dedupeKey: string, job: { id: string | null; name: string | null }, fn: (firing: AutomationFiring) => Promise<FiringOutcome>, detail: Record<string, unknown> = {}): Promise<AutomationFiring | null> {
  let firing: AutomationFiring | null = null;
  try {
    firing = await claimFiring(db, rule, dedupeKey, job, detail);
    if (!firing) return null;
    const out = await fn(firing);
    return await finishFiring(db, firing.id, out.status, out.summary, out.patch);
  } catch (err) {
    const message = errorText(err);
    console.error(`[automations] ${rule} ${dedupeKey} failed:`, message);
    if (firing) return finishFiring(db, firing.id, 'error', `Failed: ${message}`.slice(0, 500), { error: message.slice(0, 2000) }).catch(() => null);
    return null;
  }
}

/** Ben (admins) and the project managers (Projects manage): who hears about the job automations. */
export async function benAndManagers(db: Db): Promise<string[]> {
  const admins = (await db.select({ id: users.id }).from(users).innerJoin(roles, eq(users.roleId, roles.id)).where(and(eq(roles.isAdmin, true), eq(users.isActive, true)))).map((r) => r.id);
  const managers = await usersWithAccess(db, 'projects', 'manage');
  return [...new Set([...admins, ...managers])];
}

export async function jobName(db: Db, jobId: string): Promise<string | null> {
  const [j] = await db.select({ name: projects.name }).from(projects).where(eq(projects.id, jobId));
  return j?.name ?? null;
}

export async function recentFirings(db: Db, rules: readonly string[], perRule = 8): Promise<Map<string, AutomationFiring[]>> {
  const out = new Map<string, AutomationFiring[]>();
  if (!rules.length) return out;
  const rows = await db.execute<{ id: string }>(sql`select id from (
      select id, row_number() over (partition by rule order by updated_at desc, created_at desc) as n
      from core.automation_firings where rule in (${sql.join(rules.map((r) => sql`${r}`), sql`, `)})
    ) x where n <= ${perRule}`);
  const ids = rows.rows.map((r) => r.id);
  if (!ids.length) return out;
  const firings = await db.select().from(automationFirings).where(inArray(automationFirings.id, ids)).orderBy(desc(automationFirings.updatedAt));
  for (const f of firings) out.set(f.rule, [...(out.get(f.rule) ?? []), f]);
  return out;
}
