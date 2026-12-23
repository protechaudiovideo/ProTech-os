// Small shared pieces of the job lifecycle: the job's lifecycle row, its settings, the job reference and
// "today" in ProTech's time zone.
import { unsafeJobMessage } from '@shared/job-messages';
import { eq, sql } from 'drizzle-orm';
import { jobLifecycle, lifecycleSettings, type JobLifecycle } from '@shared/schema';
import { commSettingsSchema, DEFAULT_COMM_SETTINGS, DEFAULT_SUNDRIES, sundriesTemplateSchema, type CommSettings } from '@shared/lifecycle';
import { zonedMidnight, zonedParts } from '@shared/autosms/format';
import type { Db } from '../db';
import { notFound } from '../lib/http';
import { BUSINESS_FROM_EMAIL } from '@shared/money';

export const TIME_ZONE = 'America/New_York';

/** YYYY-MM-DD of an instant in ProTech's time zone. */
export function localDate(d: Date = new Date()): string {
  const p = zonedParts(d, TIME_ZONE);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** The instant of hh:mm on a local date in ProTech's time zone. */
export function localTime(date: string, hour: number, minute = 0): Date {
  const midnight = zonedMidnight(date, TIME_ZONE);
  // Add the wall-clock time; correct once for a daylight-saving change during the day.
  const guess = new Date(midnight.getTime() + (hour * 60 + minute) * 60_000);
  const p = zonedParts(guess, TIME_ZONE);
  const drift = (p.hour * 60 + p.minute) - (hour * 60 + minute);
  return new Date(guess.getTime() - drift * 60_000);
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const prettyDate = (date: string | null | undefined) =>
  date ? new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }) : null;

type Row = Record<string, unknown>;

export interface JobRef { id: string; name: string; number: string | null; customerId: string | null; customerName: string | null; firstName: string | null; email: string | null; phone: string | null; status: string; completedAt: Date | null; dtoolsId: string | null; dtoolsStageGroup: string | null; dtoolsStage: string | null; leadId: string | null }

export async function jobRef(db: Db, id: string): Promise<JobRef | null> {
  const [r] = (await db.execute(sql`select p.id, p.name, p.number, p.customer_id, p.status, p.completed_at, p.dtools_id, p.dtools_stage_group, p.dtools_stage, p.lead_id,
    c.display_name, c.first_name, c.email, coalesce(c.mobile, c.phone) as phone
    from core.projects p left join core.customers c on c.id = p.customer_id where p.id = ${id}`)).rows as Row[];
  if (!r) return null;
  const s = (v: unknown) => (v == null ? null : String(v));
  return {
    id: String(r.id), name: String(r.name), number: s(r.number), customerId: s(r.customer_id), customerName: s(r.display_name), firstName: s(r.first_name),
    email: s(r.email), phone: s(r.phone), status: String(r.status), completedAt: r.completed_at ? new Date(String(r.completed_at)) : null,
    dtoolsId: s(r.dtools_id), dtoolsStageGroup: s(r.dtools_stage_group), dtoolsStage: s(r.dtools_stage), leadId: s(r.lead_id),
  };
}

export async function jobOr404(db: Db, id: string): Promise<JobRef> {
  const j = await jobRef(db, id);
  if (!j) throw notFound('No such job.');
  return j;
}

export async function getLifecycle(db: Db, jobId: string): Promise<JobLifecycle> {
  const [row] = await db.select().from(jobLifecycle).where(eq(jobLifecycle.jobId, jobId));
  return row ?? {
    jobId, installStart: null, installDateCleared: false, installEnd: null, crewUserIds: [], stageConfirmations: {}, kickoff: {}, sundries: {},
    updatedById: null, createdAt: new Date(0), updatedAt: new Date(0),
  };
}

/** Changes the job's lifecycle row (made on first change), in a row lock so two taps never lose one. */
export async function updateLifecycle(db: Db, jobId: string, userId: string | null, change: (row: JobLifecycle) => Partial<typeof jobLifecycle.$inferInsert>) {
  return db.transaction(async (tx) => {
    await tx.insert(jobLifecycle).values({ jobId }).onConflictDoNothing();
    const [row] = await tx.select().from(jobLifecycle).where(eq(jobLifecycle.jobId, jobId)).for('update');
    const set = change(row!);
    const [after] = await tx.update(jobLifecycle).set({ ...set, updatedById: userId, updatedAt: new Date() }).where(eq(jobLifecycle.jobId, jobId)).returning();
    return { before: row!, after: after! };
  });
}

// ---------- Settings ----------

async function setting(db: Db, key: string): Promise<unknown> {
  const [row] = await db.select().from(lifecycleSettings).where(eq(lifecycleSettings.key, key));
  return row?.value;
}

export async function saveSetting(db: Db, key: string, value: unknown, userId: string | null) {
  await db.insert(lifecycleSettings).values({ key, value, updatedById: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: lifecycleSettings.key, set: { value, updatedById: userId, updatedAt: new Date() } });
}

/** Client message settings; every kind is off unless an admin turned it on. A bad stored value falls back. */
export async function getCommSettings(db: Db): Promise<CommSettings> {
  const raw = await setting(db, 'comms');
  if (!raw) return { ...DEFAULT_COMM_SETTINGS, fromEmail: BUSINESS_FROM_EMAIL };
  const merged = { ...DEFAULT_COMM_SETTINGS, ...(raw as object), kinds: { ...DEFAULT_COMM_SETTINGS.kinds, ...((raw as { kinds?: object }).kinds ?? {}) } };
  const parsed = commSettingsSchema.safeParse(merged);
  const out = parsed.success ? parsed.data : DEFAULT_COMM_SETTINGS;
  const kinds = { ...out.kinds };
  for (const key of Object.keys(kinds) as Array<keyof typeof kinds>) {
    const entry = kinds[key];
    // Older saved Wi-Fi requests must not survive a settings merge, even when enabled.
    if (unsafeJobMessage(entry.subject + ' ' + entry.body)) kinds[key] = { ...DEFAULT_COMM_SETTINGS.kinds[key], enabled: false };
  }
  return { ...out, kinds, fromEmail: out.fromEmail || BUSINESS_FROM_EMAIL };
}

export async function getSundriesTemplate(db: Db): Promise<string[]> {
  const parsed = sundriesTemplateSchema.safeParse(await setting(db, 'sundries'));
  return parsed.success ? parsed.data.items : DEFAULT_SUNDRIES;
}
