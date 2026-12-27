import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { EngineeringUsage } from '@shared/engineering';
import { auditLog, engineeringRuns as runs } from '@shared/schema';
import type { Db } from '../db';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { environment } from './settings';
import type { TokenUsage } from './response-meter';

type Meter = TokenUsage & { searches: number };

// Standard Responses pricing, https://developers.openai.com/api/docs/pricing (2026-12-27).
// One dollar per million tokens is one microdollar per token. Select the tier for
// each request separately, then add its cost to the review. Search contents are
// already counted in input. No organization discounts or prepaid credits assumed.
const pricedModel = 'gpt-6.3-astra';
function validMeter(u: Meter) {
  return Object.values(u).every((n) => Number.isSafeInteger(n) && n >= 0) &&
    u.cachedTokens + (u.writes30m ?? 0) + (u.writes12h ?? 0) <= u.inputTokens;
}
export function micros(u: Meter) {
  const long = u.inputTokens > 272000;
  // Input has disjoint rates for ordinary, read and written tokens.
  const { writes30m = 0, writes12h = 0 } = u;
  const input = (u.inputTokens - u.cachedTokens - writes30m - writes12h) * (long ? 16 : 8);
  const writes = writes30m * (long ? 20 : 10) + writes12h * (long ? 40 : 20);
  const cached = u.cachedTokens * (long ? 0.8 : 0.4);
  return Math.round(input + cached + writes + u.outputTokens * (long ? 60 : 40) + u.searches * 10000);
}

// A provider can charge for a response even when its answer fails validation.
// Record each receipt immediately. The worker clears incomplete only on success.
export async function recordUsage(db: Db, id: string, usage: Meter): Promise<void> {
  if (!validMeter(usage)) throw new Error('Invalid Engineering usage counts.');
  const amount = micros(usage);
  const [updated] = await db
    .update(runs)
    .set({
      inputTokens: sql`coalesce(${runs.inputTokens}, 0) + ${usage.inputTokens}`,
      cachedTokens: sql`coalesce(${runs.cachedTokens}, 0) + ${usage.cachedTokens}`,
      outputTokens: sql`coalesce(${runs.outputTokens}, 0) + ${usage.outputTokens}`,
      searches: sql`coalesce(${runs.searches}, 0) + ${usage.searches}`,
      costMicros: sql`case when ${runs.model} = ${pricedModel} then coalesce(${runs.costMicros}, 0) + ${amount} end`,
    })
    .where(and(eq(runs.id, id), eq(runs.environment, environment()), eq(runs.outcome, 'started')))
    .returning({ id: runs.id });
  if (!updated) throw new Error('Engineering usage could not be recorded.');
}

const month = sql`date_trunc('month', now() at time zone 'UTC')`;
const from = sql`${month} at time zone 'UTC'`;
const until = sql`(${month} + interval '1 month') at time zone 'UTC'`;

async function monthlyRuns(db: Db) {
  const rows = await db
    .select({
      date: runs.startedAt,
      title: sql<string | null>`case when exists(select from core.engineering_field f where f.id=${runs.id}) then 'Field question' else (select q.number || ' v' || q.version from proposals.quotes q
      where q.id=${runs.quoteId} and q.tenant_id=${PROTECH_TENANT}) end`,
      model: runs.model,
      outcome: runs.outcome,
      inputTokens: runs.inputTokens,
      cachedTokens: runs.cachedTokens,
      outputTokens: runs.outputTokens,
      searches: runs.searches,
      reused: runs.reused,
      costMicros: runs.costMicros,
      incomplete: runs.incomplete,
      extra: runs.extra,
    })
    .from(runs)
    .where(and(eq(runs.environment, environment()), gte(runs.startedAt, from), lt(runs.startedAt, until)))
    .orderBy(desc(runs.startedAt), desc(runs.id));
  return rows.map((r) => {
    const meter = {
      inputTokens: r.inputTokens ?? 0,
      cachedTokens: r.cachedTokens ?? 0,
      outputTokens: r.outputTokens ?? 0,
      searches: r.searches ?? 0,
    };
    // Earlier runs only retained totals. Do not silently reprice a saved receipt
    // or assume that a future model has the same prices.
    const known = r.inputTokens != null && r.outputTokens != null && r.searches != null;
    const cost = r.costMicros ?? (known && validMeter(meter) && r.model === pricedModel ? micros(meter) : null);
    return {
      ...meter,
      date: r.date,
      title: (r.title || 'Proposal review') + (r.extra ? ' · Extra run' : ''),
      outcome: r.outcome,
      reused: r.reused,
      cost,
      incomplete: r.incomplete || cost == null,
    };
  });
}

async function monthlySamples(db: Db) {
  const done = alias(auditLog, 'done');
  // A test belongs to the month in which the request was started. Take just
  // its counters from the receipt, never the answer, actor or private metadata.
  const rows = await db
    .select({
      date: auditLog.at,
      model: sql<string | null>`${auditLog.after}->>'model'`,
      outcome: sql<string | null>`${done.after}->>'status'`,
      input: sql<string | null>`${done.after}->>'inputCount'`,
      cached: sql<string | null>`${done.after}->>'cachedCount'`,
      output: sql<string | null>`${done.after}->>'outputCount'`,
      web: sql<string | null>`${done.after}->>'searches'`,
    })
    .from(auditLog)
    .leftJoin(
      done,
      and(
        eq(done.entity, 'engineering_sample'),
        eq(done.entityId, auditLog.entityId),
        eq(done.action, 'engineering.sample.finished'),
      ),
    )
    .where(
      and(
        eq(auditLog.entity, 'engineering_sample'),
        eq(auditLog.action, 'engineering.sample.started'),
        gte(auditLog.at, from),
        lt(auditLog.at, until),
        // The original one-off tests predate environment tags. Demo and live
        // use isolated databases. Only display untagged legacy history in live.
        sql`coalesce(${auditLog.after}->>'environment', 'production') = ${environment()}`,
      ),
    );
  return rows.map((r) => {
    const raw = {
      inputTokens: Number(r.input),
      cachedTokens: Number(r.cached),
      outputTokens: Number(r.output),
      searches: Number(r.web),
    };
    const meter = validMeter(raw) ? raw : { inputTokens: 0, cachedTokens: 0, outputTokens: 0, searches: 0 };
    // Missing receipts and interrupted tests defaulted to zero counts, which
    // does not establish that the provider charged nothing.
    const known = meter.inputTokens > 0 && r.output != null && r.web != null;
    const cost = known && r.model === pricedModel ? micros(meter) : null;
    return {
      ...meter,
      date: r.date,
      title: 'Episode Lynk test',
      outcome: r.outcome ?? 'started',
      reused: 0,
      cost,
      incomplete: cost == null,
    };
  });
}

export async function engineeringUsage(db: Db): Promise<EngineeringUsage> {
  const [runs, samples] = await Promise.all([monthlyRuns(db), monthlySamples(db)]);
  const all = [...runs, ...samples].sort((a, b) => b.date.getTime() - a.date.getTime());
  const dollars = (rows: typeof all) => rows.reduce((sum, r) => sum + (r.cost ?? 0), 0) / 1e6;
  const total = (field: 'inputTokens' | 'cachedTokens' | 'outputTokens' | 'searches' | 'reused') => all.reduce((sum, r) => sum + r[field], 0);
  return {
    estimatedUsd: dollars(all),
    sampleUsd: dollars(samples),
    sampleCount: samples.length,
    incomplete: all.filter((r) => r.incomplete).length,
    searches: total('searches'),
    reused: total('reused'),
    inputTokens: total('inputTokens'),
    cachedTokens: total('cachedTokens'),
    outputTokens: total('outputTokens'),
    recent: all.slice(0, 10).map((r) => ({
      date: r.date.toISOString(),
      title: r.title,
      outcome: r.outcome,
      estimatedUsd: r.cost == null ? null : r.cost / 1e6,
      incomplete: r.incomplete,
      searches: r.searches,
      reused: r.reused,
    })),
  };
}
