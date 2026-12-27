import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  routerDefaults,
  routerModels,
  type RouterModel,
  type RouterRun,
  type RouterSettings,
  type RouterStatus,
} from '@shared/openrouter';
import type { Db } from '../db';
import { evidenceEnvironment } from '../engineering/cache';
import { badRequest } from '../lib/http';
import { seal, unseal } from '../lib/seal';

const limit = z.int().min(0).max(2500);
const assignment = z
  .strictObject({
    model: z.enum(routerModels),
    fallback: z.enum(routerModels).nullable(),
    limitCents: limit,
  })
  .refine((v) => v.model !== v.fallback, 'Choose a different fallback model.');
export const settingsSchema = z.strictObject({
  enabled: z.boolean(),
  zdr: z.boolean(),
  monthlyLimitCents: limit,
  assignments: z.strictObject({ products: assignment, tests: assignment }),
});
export const keySchema = z
  .string()
  .trim()
  .regex(/^sk-or-[a-zA-Z0-9_-]{20,300}$/);
export const environment = evidenceEnvironment;
export const api = 'https://openrouter.ai/api/v1';
type Executor = Pick<Db, 'execute'>;

export async function config(db: Executor, lock = false) {
  const {
    rows: [row],
  } = await db.execute<{
    settings: RouterSettings;
    sealed_key: string | null;
    remaining_cents: string | null;
    credits_cents: string | null;
  }>(sql`select settings,sealed_key,remaining_cents,credits_cents from core.openrouter_settings
      where environment=${environment()} ${lock ? sql`for update` : sql.empty()}`);
  let key = '';
  try {
    key = unseal(row?.sealed_key, '');
  } catch {
    /* unusable until replaced */
  }
  return {
    key,
    sealed: row?.sealed_key ?? null,
    settings: row ? settingsSchema.parse(row.settings) : routerDefaults,
    remainingCents: row?.remaining_cents != null ? Number(row.remaining_cents) : null,
    creditsCents: row?.credits_cents != null ? Number(row.credits_cents) : null,
  };
}

async function info(path: string, key: string) {
  try {
    const response = await fetch(api + path, {
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(7000),
      headers: { Authorization: 'Bearer ' + key },
    });
    if (response.ok) return (await response.json()).data;
  } catch {
    /* no upstream errors or credentials in API messages */
  }
  return null;
}

async function balances(key: string) {
  const data = await info('/key', key);
  if (!data || typeof data.usage !== 'number') throw badRequest('OpenRouter could not verify the API key.');
  if (data.is_management_key === true)
    throw badRequest('Connect a regular API key without account management permissions.');
  // Regular keys may be barred from reading account-wide credits. A per-key
  // spending cap is a separate figure and must never be shown as the balance.
  const credits = await info('/credits', key);
  return {
    remaining: typeof data.limit_remaining === 'number' ? Math.round(data.limit_remaining * 100) : null,
    credits:
      typeof credits?.total_credits === 'number' && typeof credits?.total_usage === 'number'
        ? Math.round((credits.total_credits - credits.total_usage) * 100)
        : null,
  };
}

export async function saveSettings(db: Db, settings: RouterSettings, key?: string) {
  if (key) {
    const amounts = await balances(key);
    await db.execute(sql`insert into core.openrouter_settings
      (environment,settings,sealed_key,remaining_cents,credits_cents)
      values (${environment()},${JSON.stringify(settings)}::jsonb,${seal(key)},${amounts.remaining},${amounts.credits})
      on conflict (environment) do update set settings=excluded.settings,sealed_key=excluded.sealed_key,
      remaining_cents=excluded.remaining_cents,credits_cents=excluded.credits_cents`);
    return;
  }
  await db.transaction(async (tx) => {
    const saved = await config(tx, true);
    if (settings.enabled && !saved.key) throw badRequest('Connect OpenRouter before enabling research.');
    await tx.execute(sql`insert into core.openrouter_settings (environment,settings)
      values (${environment()},${JSON.stringify(settings)}::jsonb)
      on conflict (environment) do update set settings=excluded.settings`);
  });
}

export async function refreshBalances(db: Db) {
  const { key, sealed } = await config(db);
  if (!key) throw badRequest('Connect OpenRouter first.');
  const amounts = await balances(key);
  await db.execute(sql`update core.openrouter_settings set remaining_cents=${amounts.remaining}, credits_cents=${amounts.credits}
     where environment=${environment()} and sealed_key=${sealed}`);
}

export async function removeKey(db: Db) {
  await db.execute(sql`update core.openrouter_settings set sealed_key=null,
     settings=jsonb_set(settings,'{enabled}','false'::jsonb), remaining_cents=null,credits_cents=null
     where environment=${environment()}`);
}

export const runFields = sql`id,task,query,model,
  case when status='running' and started_at<now()-interval '2 minutes' then 'failed' else status end as status,
  cost_micros::float8 as "costMicros", started_at as "startedAt",result,
  case when status='running' and started_at<now()-interval '2 minutes' then 'Timed out. Cost reserved until next month.' else error end as error`;

// A timed-out provider can still bill the account. Retain the reservation
// against this month's cap when a receipt is missing.
export async function usage(db: Executor) {
  const {
    rows: [u],
  } = await db.execute<{
    spent: number;
    reserved: number;
    products: number;
    tests: number;
  }>(sql`select
    coalesce(sum(cost_micros),0)::float8 spent,
    coalesce(sum(reserved_micros) filter(where cost_micros is null),0)::float8 reserved,
    coalesce(sum(coalesce(cost_micros,reserved_micros)) filter(where task='products'),0)::float8 products,
    coalesce(sum(coalesce(cost_micros,reserved_micros)) filter(where task='tests'),0)::float8 tests
    from core.openrouter_runs where environment=${environment()}
      and started_at >= date_trunc('month',now() at time zone 'UTC') at time zone 'UTC'`);
  return {
    spentMicros: u.spent,
    reservedMicros: u.reserved,
    taskSpentMicros: { products: u.products, tests: u.tests },
  };
}

export async function routerStatus(db: Db): Promise<RouterStatus> {
  const { key, settings, remainingCents, creditsCents } = await config(db);
  const { rows } = await db.execute<RouterRun & { comparison: boolean }>(sql`select ${runFields},
      request_key like 'estimate-test:%' as comparison from core.openrouter_runs
    where environment=${environment()} order by started_at desc limit 30`);
  // Keep the cost and status in history. A comparison score is not a product.
  const history = rows.map(({ comparison, ...run }) => comparison ? { ...run, result: null } : run);
  return { settings, connected: Boolean(key), remainingCents, creditsCents, history, ...(await usage(db)) };
}

export function chosenModels(model: RouterModel, fallback: RouterModel | null) {
  return fallback ? [model, fallback] : [model];
}
