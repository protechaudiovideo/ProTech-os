import { and, eq } from 'drizzle-orm';
import { originSavedConfigs as configs } from '@shared/schema';
import type { Db } from '../db';
import { notFound } from '../lib/http';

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
