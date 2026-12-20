import express from 'express';
import request from 'supertest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { auditLog, photos } from '@shared/schema';
import type { Principal } from '../../server/access/permissions';
import type { Db } from '../../server/db';
import { errorHandler } from '../../server/lib/http';
import { photosRoutes } from '../../server/photos/routes';

// Exercise the real route, permission checks, SQL predicates and audit helper without storage or a DB.
vi.mock('../../server/platform/files', () => ({ MAX_UPLOAD_BYTES: 1024, getStorage: vi.fn(), saveFile: vi.fn() }));
vi.mock('../../server/photos/api', () => ({ removeFiles: vi.fn(), savePhoto: vi.fn() }));

const path = '/api/photos/delete';
const a = 'aaaaaaaa-1111-4111-8111-111111111111';
const b = 'bbbbbbbb-2222-4222-8222-222222222222';
const admin: Principal = {
  userId: 'admin', name: 'Admin', email: 'admin@example.test', roleId: 'admin', roleName: 'Admin',
  isAdmin: true, access: { crm: 'view', photos: 'edit' }, via: 'session',
};

function setup(principal: Principal | null = admin) {
  const returning = vi.fn().mockResolvedValue([{ id: a }, { id: b }]);
  const where = vi.fn((_condition: SQL) => ({ returning }));
  const set = vi.fn(() => ({ where }));
  const values = vi.fn();
  const tx = { update: vi.fn(() => ({ set })), insert: vi.fn(() => ({ values })) };
  const commit = vi.fn();
  const transaction = vi.fn(async (run: (connection: typeof tx) => Promise<unknown>) => {
    const result = await run(tx);
    commit();
    return result;
  });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (principal) req.principal = principal;
    next();
  });
  app.use('/api/photos', photosRoutes({ transaction } as unknown as Db));
  app.use(errorHandler);
  const send = (ids: string[]) => request(app).post(path).send({ ids });
  return { send, transaction, tx, set, where, returning, values, commit };
}

describe('POST /api/photos/delete', () => {
  it('requires sign-in, admin rights, CRM view, Photos edit and token write scope', async () => {
    await setup(null).send([a]).expect(401);
    const denied: Principal[] = [
      { ...admin, isAdmin: false, access: { crm: 'view', photos: 'manage' } },
      { ...admin, access: { photos: 'manage' } },
      { ...admin, access: { crm: 'view', photos: 'view' } },
      { ...admin, via: 'token', scopes: ['photos:read'] },
    ];
    for (const p of denied) {
      const t = setup(p);
      await t.send([a]).expect(403);
      expect(t.transaction).not.toHaveBeenCalled();
    }
  });

  it('rejects empty, malformed and oversized selections before starting a transaction', async () => {
    const t = setup();
    for (const ids of [[], [a, 'invalid'], Array(501).fill(a)]) await t.send(ids).expect(400);
    expect(t.transaction).not.toHaveBeenCalled();
  });

  it('soft-deletes each active ID once and audits the batch in the same transaction', async () => {
    const t = setup();
    await t.send([a, b, a.toUpperCase()]).expect(200, { deleted: 2 });
    expect(t.transaction).toHaveBeenCalledTimes(1);
    expect(t.tx.update).toHaveBeenCalledTimes(1);
    expect(t.tx.update).toHaveBeenCalledWith(photos);
    expect(t.set).toHaveBeenCalledWith({ deletedAt: expect.any(Date), deletedById: admin.userId, updatedAt: expect.any(Date) });
    const query = new PgDialect().sqlToQuery(t.where.mock.calls[0]![0]);
    expect(query.sql).toMatch(/"id" in \(\$1, \$2\).*"deleted_at" is null/i);
    expect(query.params).toEqual([a, b]);
    expect(t.tx.insert).toHaveBeenCalledWith(auditLog);
    expect(t.values).toHaveBeenCalledTimes(1);
    expect(t.values).toHaveBeenCalledWith(expect.objectContaining({
      actorUserId: admin.userId, module: 'photos', action: 'photo.deleted', after: { ids: [a, b] },
    }));
    expect(t.commit).toHaveBeenCalledTimes(1);
  });

  it('aborts without auditing if a selected photo is missing or already deleted', async () => {
    const t = setup();
    t.returning.mockResolvedValueOnce([{ id: a }]);
    await t.send([a, b]).expect(404);
    expect(t.tx.insert).not.toHaveBeenCalled();
    expect(t.commit).not.toHaveBeenCalled();
  });

  it('aborts if the audit write fails', async () => {
    const t = setup();
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      t.values.mockRejectedValueOnce(new Error('Audit unavailable'));
      await t.send([a, b]).expect(500);
      expect(t.commit).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
