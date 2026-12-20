import { and, eq } from 'drizzle-orm';
import { originSavedConfigs as configs } from '@shared/schema';
import type { Db } from '../db';
import type { Request } from 'express';
import type { OriginSavedConfig } from '@shared/schema';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import { sha256 } from '../lib/crypto';
import { conflict, notFound } from '../lib/http';

export const ownedConfig = (userId: string, id: number) => and(eq(configs.userId, userId), eq(configs.id, id));

export async function insertConfig(db: Db, userId: string, name: string, config: unknown) {
  const [row] = await db.insert(configs).values({ name, config, userId }).returning();
  return row!;
}

export async function updateConfig(db: Db, userId: string, id: number, changes: { name?: string; config?: unknown }) {
  const [row] = await db.update(configs).set({ ...changes, updatedAt: new Date() }).where(ownedConfig(userId, id)).returning();
  if (!row) throw notFound('Config not found');
  return row;
}

export function configMetadata(row: OriginSavedConfig) {
  return {
    id: row.id, name: row.name, coreProjectId: row.coreProjectId,
    shared: !!row.shareToken, updatedAt: row.updatedAt,
    version: sha256(JSON.stringify([row.id, row.name, row.updatedAt, row.config, row.coreProjectId, row.shareToken])),
  };
}

// Bind the version to the specific link so a stale request cannot revoke a replacement.
export async function revokeShare(db: Db, req: Request, id: number, expectedVersion?: string) {
  const owner = currentPrincipal(req).userId;
  return db.transaction(async tx => {
    const [row] = await tx.select().from(configs).where(ownedConfig(owner, id)).for('update');
    if (!row) throw notFound('Config not found');
    const before = configMetadata(row);
    if (!before.shared) return { ...before, revoked: false };
    if (expectedVersion && expectedVersion !== before.version) throw conflict('Design or sharing changed. Read origin_configs again.');
    const [updated] = await tx.update(configs).set({ shareToken: null }).where(ownedConfig(owner, id)).returning();
    if (!updated) throw notFound('Config not found');
    await audit(tx, req, { module: 'origin', action: 'config.share_revoked', entity: 'config', entityId: String(id),
      before: { shared: true }, after: { shared: false } });
    return { ...configMetadata(updated), revoked: true };
  });
}
