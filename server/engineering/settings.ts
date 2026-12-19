import { and, count, eq, gte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { engineeringSettings as settings, engineeringRuns as runs } from '@shared/schema/engineering';
import type { Db } from '../db';
import { badRequest } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { MODEL } from './research';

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

export async function credentials(db: Db) {
  const [row] = await db.select().from(settings).where(eq(settings.environment, environment()));
  let apiKey = '';
  try {
    apiKey = unseal<string>(row?.sealedKey, '');
  } catch {
    /* rotations pause research */
  }
  return { apiKey, enabled: row?.enabled ?? false, auto: row?.auto ?? false, monthlyLimit: row?.monthlyLimit ?? 0 };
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
    notionConfigured: !!(process.env.ENGINEERING_NOTION_TOKEN && process.env.ENGINEERING_NOTION_PAGE_IDS),
  };
}
export async function configure(db: Db, input: z.infer<typeof settingsBody>) {
  const { apiKey, ...values } = input;
  if (values.enabled && (!values.monthlyLimit || !(apiKey || (await credentials(db)).apiKey))) {
    throw badRequest('Set a dedicated Engineering API key and a monthly review limit before enabling research.');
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
    if (!row?.enabled || !row.sealedKey || (await usage(tx)) >= row.monthlyLimit) return null;
    const [run] = await tx
      .insert(runs)
      .values({ id, model: MODEL, environment: row.environment })
      .onConflictDoNothing()
      .returning({ id: runs.id });
    return run ? unseal<string>(row.sealedKey, '') : null;
  });
}
