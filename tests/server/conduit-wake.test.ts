import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../server/db';
import { wakeConduitReview } from '../../server/conduit/wake';

const mock = vi.hoisted(() => ({
  execute: vi.fn(), mayDeliver: vi.fn(), env: vi.fn(), outbound: vi.fn(), fetch: vi.fn(),
}));
vi.mock('../../server/db', () => ({ getDb: () => db }));
vi.mock('../../server/env', () => ({ env: mock.env, outboundEnabled: mock.outbound }));
vi.mock('../../server/platform/delivery-controls', () => ({ mayDeliver: mock.mayDeliver }));

const db = { execute: mock.execute } as unknown as Db;
const config = { VERCEL_ENV: 'production', GROK_WEBHOOK_URL: 'https://bot.invalid/review', GROK_WEBHOOK_KEY: 'fake' };
const wake = () => wakeConduitReview(db, 'project-id', 3);

describe('Post-commit conduit review notification', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('fetch', mock.fetch);
    mock.fetch.mockResolvedValue(new Response(null, { status: 202 }));
    mock.env.mockReturnValue(config);
    mock.outbound.mockReturnValue(true);
    mock.mayDeliver.mockResolvedValue(true);
    mock.execute.mockResolvedValue({ rows: [{ name: 'private' }] });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses the authenticated bot channel and sends a single review reference with no client or order data', async () => {
    expect(await wake()).toBe('sent');
    expect(mock.mayDeliver).toHaveBeenCalledWith(db, 'bot', config.GROK_WEBHOOK_URL);
    expect(mock.fetch).toHaveBeenCalledTimes(1);
    const [url, request] = mock.fetch.mock.calls[0]!;
    expect(url).toBe(config.GROK_WEBHOOK_URL);
    expect(request).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer fake' }, redirect: 'error' });
    expect(JSON.parse(request.body)).toEqual({
      type: 'conduit_review_requested', source: 'protech-os', project_id: 'project-id', version: 3,
      idempotency_key: 'conduit-review:project-id:3',
      text: expect.stringMatching(/Review only.*projects_conduit_queue.*not an order approval.*No purchase/),
    });
    expect(request.body).not.toContain('private');
  });

  it('checks for a still-queued revision and unchanged project just before delivery', async () => {
    mock.execute.mockResolvedValue({ rows: [] });
    expect(await wake()).toBe('stale');
    const check = new PgDialect().sqlToQuery(mock.execute.mock.calls[0]![0]);
    expect(check.params).toEqual(['project-id', 3]);
    expect(check.sql).toMatch(/project_id = \$1 and c.version = \$2 and c.queued_at is not null/);
    expect(check.sql).toContain('core_project_id is not distinct from c.job_id');
    expect(mock.fetch).not.toHaveBeenCalled();
  });

  it('holds in preview, with outbound disabled, with unsafe settings or when the bot destination is blocked', async () => {
    mock.env.mockReturnValue({ ...config, VERCEL_ENV: 'preview' });
    expect(await wake()).toBe('held');
    mock.env.mockReturnValue(config);
    mock.outbound.mockReturnValueOnce(false);
    expect(await wake()).toBe('held');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mock.env.mockReturnValue({ ...config, GROK_WEBHOOK_URL: 'http://bot.invalid' });
    expect(await wake()).toBe('held');
    expect(mock.mayDeliver).not.toHaveBeenCalled();
    mock.env.mockReturnValue(config);
    mock.mayDeliver.mockResolvedValue(false);
    expect(await wake()).toBe('held');
    expect(mock.fetch).not.toHaveBeenCalled();
  });

  it('leaves the queued plan alone on a database failure or rejected delivery, without retrying', async () => {
    mock.execute.mockRejectedValueOnce(new Error('unavailable'));
    expect(await wake()).toBe('failed');
    expect(mock.fetch).not.toHaveBeenCalled();
    mock.fetch.mockResolvedValue(new Response(null, { status: 503 }));
    expect(await wake()).toBe('failed');
    expect(mock.fetch).toHaveBeenCalledTimes(1);
  });
});
