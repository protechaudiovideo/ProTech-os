import { and, count, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { engineeringSettings as settings, engineeringRuns as runs } from '@shared/schema/engineering';
import type { Db } from '../db';
import { badRequest } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { MODEL } from './research';
import { salesKey } from '../proposals/consultations/settings';
import { addReferences, notionSource } from './notion';
import type { EngineeringSource } from '@shared/engineering';

export const environment = () => process.env.VERCEL_ENV || process.env.NODE_ENV || 'local';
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

const month = () => sql`date_trunc('month', now() at time zone 'UTC') at time zone 'UTC'`;
async function usage(db: Pick<Db, 'select'>) {
  const [row] = await db
    .select({ used: count() })
    .from(runs)
    .where(and(eq(runs.environment, environment()), gte(runs.startedAt, month())));
  return row.used;
}
export async function publicSettings(db: Db) {
  const { apiKey, ...s } = await credentials(db);
  return {
    ...s,
    keyConfigured: !!apiKey,
    used: await usage(db),
    notionSource: await notionSource(db),
  };
}
export async function configure(db: Db, input: z.infer<typeof settingsBody>) {
  const { apiKey, ...values } = input;
  if (values.enabled && (!values.monthlyLimit || !(apiKey || (await credentials(db)).apiKey))) {
    throw badRequest('Use a tested Sales key or an Engineering key and set a monthly review limit before enabling research.');
  }
  const patch = apiKey ? { ...values, sealedKey: seal(apiKey) } : values;
  await db
    .insert(settings)
    .values({ environment: environment(), ...patch })
    .onConflictDoUpdate({ target: settings.environment, set: patch });
  return publicSettings(db);
}
// A row lock serializes reservations across workers. Failed or interrupted calls still
// consume a slot so deleting a review, retrying, or losing a response cannot bypass it.
export async function reserve(db: Db, id: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(settings).where(eq(settings.environment, environment())).for('update');
    if (!row?.enabled || (await usage(tx)) >= row.monthlyLimit) return null;
    const apiKey = await activeKey(tx, row.sealedKey);
    if (!apiKey) return null;
    const [run] = await tx
      .insert(runs)
      .values({ id, model: MODEL, environment: row.environment })
      .onConflictDoNothing()
      .returning({ id: runs.id });
    return run ? apiKey : null;
  });
}
