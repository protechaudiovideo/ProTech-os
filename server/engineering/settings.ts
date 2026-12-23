import { and, count, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  engineeringSettings as settings,
  engineeringRuns as runs,
  engineeringReviews as reviews,
} from '@shared/schema/engineering';
import type { Db } from '../db';
import { badRequest, forbidden } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { MODEL } from './research';
import { salesKey } from '../proposals/consultations/settings';
import { addReferences, notionSource } from './notion';
import type { EngineeringSource } from '@shared/engineering';
import { evidenceEnvironment } from './cache';

export const environment = evidenceEnvironment;
export const settingsBody = z
  .object({
    enabled: z.boolean(),
    monthlyLimit: z.number().int().min(0).max(500),
    auto: z.boolean(),
    apiKey: z
      .string()
      .trim()
      .max(512)
      .regex(/^sk-[a-zA-Z0-9_-]{16,}$/)
      .optional(),
  })
  .strict();

// Keep one source of truth. Only a previously tested Sales key is eligible.
// Never silently switch projects if a dedicated key cannot be decrypted.
async function activeKey(db: Pick<Db, 'select'>, sealed?: string | null) {
  if (sealed == null) return (await salesKey(db)) || '';
  try {
    return unseal<string>(sealed, '');
  } catch {
    return '';
  }
}

export async function credentials(db: Db) {
  const [row] = await db.select().from(settings).where(eq(settings.environment, environment()));
  const apiKey = await activeKey(db, row?.sealedKey);
  return {
    apiKey,
    keySource: row?.sealedKey != null ? 'dedicated' : apiKey ? 'sales' : 'none',
    enabled: row?.enabled ?? false,
    auto: row?.auto ?? false,
    monthlyLimit: row?.monthlyLimit ?? 0,
  };
}

// Read model metadata only. No generation, tools, proposal context or budget reservation.
async function checkModel(apiKey: string) {
  if (!apiKey) return 'missing';
  try {
    const res = await fetch('https://api.openai.com/v1/models/' + encodeURIComponent(MODEL), {
      method: 'GET',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(7000),
      headers: { Authorization: 'Bearer ' + apiKey },
    });
    if (res.status === 403) return 'restricted';
    if (res.ok && ((await res.json()) as { id?: string }).id === MODEL) return 'available';
  } catch {
    /* Never forward provider errors. */
  }
  return 'unconfirmed';
}

export async function checkConnections(db: Db) {
  const ctx: { sources: EngineeringSource[]; warnings: string[] } = { sources: [], warnings: [] };
  const [openai] = await Promise.all([credentials(db).then((c) => checkModel(c.apiKey)), addReferences(db, ctx)]);
  return {
    openai,
    preferences: ctx.sources.some((s) => s.id === 'notion:preferences'),
    technical: ctx.sources.some((s) => s.title === 'Approved engineering rules'),
    notionWarning: ctx.warnings.length > 0,
  };
}

export const month = () => sql`date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'`;
async function usage(db: Pick<Db, 'select'>) {
  const [row] = await db
    .select({ used: count() })
    .from(runs)
    .where(
      and(
        eq(runs.environment, environment()),
        eq(runs.extra, false),
        sql`${runs.model} <> 'local-cache'`,
        gte(runs.startedAt, month()),
      ),
    );
  return row.used;
}
// Keep the reservation counter and local connection check shared with the
// owner's status read. No provider check or external reference lookup here.
export async function researchSettings(db: Db) {
  const { apiKey, ...s } = await credentials(db);
  return { ...s, keyConfigured: !!apiKey, used: await usage(db) };
}
export async function publicSettings(db: Db) {
  return {
    ...(await researchSettings(db)),
    notionSource: await notionSource(db),
  };
}
export async function configure(db: Db, input: z.infer<typeof settingsBody>, owner?: string) {
  const { apiKey, ...values } = input;
  if (values.enabled && (!values.monthlyLimit || !(apiKey || (await credentials(db)).apiKey))) {
    throw badRequest(
      'Use a tested Sales key or an Engineering key and set a monthly review limit before enabling research.',
    );
  }
  const patch = { ...values, ...(apiKey ? { sealedKey: seal(apiKey) } : {}), ...(owner ? { approverId: owner } : {}) };
  const [saved] = await db
    .insert(settings)
    .values({ environment: environment(), ...patch })
    .onConflictDoUpdate({
      target: settings.environment,
      set: patch,
      setWhere: sql`(${settings.approverId} is null or ${settings.approverId} = ${owner ?? null})`,
    })
    .returning({ environment: settings.environment });
  if (!saved) throw forbidden('Only the research allowance owner can change these settings.');
  return publicSettings(db);
}
export const currentMonth = sql`to_char(now() at time zone 'UTC', 'YYYY-MM')`;
export const utcMonth = () => new Date().toISOString().slice(0, 7);
export type SavedReview = typeof reviews.$inferSelect;

// Reserve against the live settings and revision under the same lock. An approval
// cannot be spent by another proposal, another version, or a later month.
export async function reserveReview(db: Db, id: string, review?: SavedReview, reused = 0, automatic = false) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(settings).where(eq(settings.environment, environment())).for('update');
    if (!row?.enabled || ((automatic || review?.automaticRun) && !row.auto)) return null;
    const apiKey = await activeKey(tx, row.sealedKey);
    if (!apiKey) return null;
    const [current] = review
      ? await tx
          .select()
          .from(reviews)
          .where(and(eq(reviews.id, review.id), eq(reviews.revision, id), eq(reviews.status, 'researching')))
          .for('update')
      : [];
    if (review && !current) return null;
    const approved = current?.allowanceStatus === 'approved';
    if (
      approved &&
      (!row.approverId || current.allowanceMonth !== utcMonth() || current.allowanceEnvironment !== environment())
    )
      return null;
    const extra = (await usage(tx)) >= row.monthlyLimit;
    if (extra && !approved) {
      if (!current || !row.approverId) return null;
      await tx
        .update(reviews)
        .set({
          status: 'local',
          allowanceStatus: 'pending',
          allowanceEnvironment: environment(),
          allowanceMonth: currentMonth,
          allowanceRequestedAt: sql`now()`,
          nextCheck: new Date(Date.now() + 3600000),
        })
        .where(eq(reviews.id, current.id));
      return { pending: row.approverId } as const;
    }
    const [run] = await tx
      .insert(runs)
      .values({ id, model: MODEL, environment: row.environment, quoteId: current?.quoteId, extra, reused })
      .onConflictDoNothing()
      .returning({ id: runs.id });
    return run ? ({ apiKey } as const) : null;
  });
}

export async function reserve(db: Db, id: string) {
  return (await reserveReview(db, id))?.apiKey ?? null;
}
