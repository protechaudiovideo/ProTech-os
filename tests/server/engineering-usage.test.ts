import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { auditLog, engineeringRuns as runs } from '@shared/schema';
import { environment } from '../../server/engineering/settings';
import { engineeringUsage, recordUsage } from '../../server/engineering/usage';
import { db, resetDb } from './helpers';

const model = 'gpt-6.3-astra';
beforeEach(async () => {
  await resetDb();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

async function sample(env: string | undefined, status: string, inputCount: number, outputCount: number, searches: number) {
  const id = randomUUID();
  const common = { module: 'proposals', entity: 'engineering_sample', entityId: id, actorKind: 'user' };
  await db.insert(auditLog).values([
    { ...common, id, action: 'engineering.sample.started', after: { model, environment: env } },
    {
      ...common,
      action: 'engineering.sample.finished',
      after: {
        inputCount,
        outputCount,
        searches,
        status,
        citations: [{ detail: 'Do not include in usage' }],
      },
    },
  ]);
}

it('adds receipts with cached input, searches and per-request context tiers, then freezes closed runs', async () => {
  const id = randomUUID();
  await db.insert(runs).values({ id, model, environment: environment(), reused: 2 });
  const first = { inputTokens: 200000, cachedTokens: 25000, outputTokens: 1000, searches: 0 };
  const second = { inputTokens: 100000, cachedTokens: 0, outputTokens: 1000, searches: 3 };
  await Promise.all([recordUsage(db, id, first), recordUsage(db, id, second)]);
  // Two separate short requests. Aggregating before pricing would double-charge some tokens.
  expect(await engineeringUsage(db)).toMatchObject({
    inputTokens: 300000,
    outputTokens: 2000,
    searches: 3,
    cachedTokens: 25000,
    incomplete: 1,
    reused: 2,
    estimatedUsd: 2.32,
    recent: [{ outcome: 'started', estimatedUsd: 2.32, incomplete: true }],
  });
  const [closed] = await db.update(runs).set({ outcome: 'completed', incomplete: false }).where(eq(runs.id, id)).returning();
  expect(closed.costMicros).toBe(2320000);
  await expect(recordUsage(db, id, first)).rejects.toThrow();
  const other = randomUUID();
  await db.insert(runs).values({ id: other, model, environment: environment() });
  await recordUsage(db, other, { inputTokens: 300000, cachedTokens: 50000, outputTokens: 1000, searches: 2 });
  await db.update(runs).set({ outcome: 'failed' }).where(eq(runs.id, other));
  const summary = await engineeringUsage(db);
  expect(summary.estimatedUsd).toBe(6.44);
  expect(summary.incomplete).toBe(1);
  expect(summary.recent).toContainEqual(
    expect.objectContaining({ outcome: 'failed', estimatedUsd: 4.12, incomplete: true }),
  );
});

it('includes one-off tests with known usage even after validation failure, isolated by environment and UTC month', async () => {
  vi.stubEnv('VERCEL_ENV', 'production');
  await sample(undefined, 'failed', 38242, 2251, 4);
  await sample('production', 'cited', 29461, 1695, 3);
  await sample('preview', 'cited', 30000, 1000, 3);
  await db.insert(runs).values([
    { id: randomUUID(), model, environment: 'production', startedAt: new Date(0), costMicros: 9000000 },
    { id: randomUUID(), model, environment: 'production', startedAt: new Date('2099-01-01'), costMicros: 9000000 },
    { id: randomUUID(), model, environment: 'preview', costMicros: 8000000 },
  ]);
  const totals = await engineeringUsage(db);
  expect(totals).toMatchObject({
    estimatedUsd: 0.769464,
    sampleUsd: 0.769464,
    sampleCount: 2,
    searches: 7,
    inputTokens: 67703,
    outputTokens: 3946,
    incomplete: 0,
  });
  expect(JSON.stringify(totals)).not.toContain('Do not include in usage');
  expect(totals.recent).toHaveLength(2);
  expect(totals.recent).toContainEqual(expect.objectContaining({ outcome: 'failed', estimatedUsd: 0.435976 }));
});

it('distinguishes unknown usage from free cache hits and leaves recorded estimates intact', async () => {
  const run = { model, environment: environment(), inputTokens: 1000, outputTokens: 50, searches: 1, incomplete: false };
  await db.insert(runs).values([
    { ...run, id: randomUUID(), outcome: 'completed' },
    { ...run, id: randomUUID(), outcome: 'completed', costMicros: 123456 },
    { ...run, id: randomUUID(), outcome: 'completed', model: 'unpriced' },
    { id: randomUUID(), model, environment: environment(), outcome: 'failed' },
    {
      id: randomUUID(),
      model: 'local-cache',
      environment: environment(),
      outcome: 'reused',
      reused: 3,
      costMicros: 0,
      incomplete: false,
    },
  ]);
  await sample(environment(), 'failed', 0, 0, 0);
  const totals = await engineeringUsage(db);
  expect(totals).toMatchObject({ estimatedUsd: 0.143456, incomplete: 3, reused: 3, sampleCount: 1 });
  expect(totals.recent.filter((r) => r.estimatedUsd === null)).toHaveLength(3);
  expect(totals.recent).toContainEqual(expect.objectContaining({ outcome: 'reused', estimatedUsd: 0, incomplete: false }));
});

it('caps recent history without truncating monthly totals', async () => {
  await db.insert(runs).values(
    Array.from({ length: 13 }, () => ({
      id: randomUUID(),
      model,
      environment: environment(),
      outcome: 'completed',
      costMicros: 100000,
      incomplete: false,
    })),
  );
  const totals = await engineeringUsage(db);
  expect(totals.estimatedUsd).toBe(1.3);
  expect(totals.recent).toHaveLength(10);
});
