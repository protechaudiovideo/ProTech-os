import { eq } from 'drizzle-orm';
import { consultationSecrets } from '@shared/schema/consultations';
import type { Db } from '../db';
import { env } from '../env';
import { conflict } from '../lib/http';
import { seal, unseal } from '../lib/seal';

const names = ['JUSTCALL_WEBHOOK_SECRET', 'FIREFLIES_WEBHOOK_SECRET', 'FIREFLIES_API_KEY'] as const;
type Name = typeof names[number];
export const isStoredCredential = (key: string): key is Name => names.some(name => name === key);

export async function credential(db: Db, name: Name) {
  const supplied = env()[name]?.trim();
  if (supplied) return supplied;
  const [row] = await db.select({ sealed: consultationSecrets.sealed }).from(consultationSecrets)
    .where(eq(consultationSecrets.key, name.toLowerCase()));
  if (!row) return null;
  try {
    const value = unseal<unknown>(row.sealed, null);
    return typeof value === 'string' && value.trim() ? value : null;
  } catch {
    return null;
  }
}

export async function saveCredential(db: Db, name: Name, value: string, updatedById: string | null) {
  if (env()[name]?.trim()) throw conflict('This credential is managed by the deployment.');
  const values = { sealed: seal(value), updatedById, updatedAt: new Date() };
  const insert = db.insert(consultationSecrets).values({ key: name.toLowerCase(), ...values });
  if (name === 'JUSTCALL_WEBHOOK_SECRET') {
    const [created] = await insert.onConflictDoNothing().returning({ key: consultationSecrets.key });
    if (!created) throw conflict('The JustCall secret has already been created.');
  } else {
    await insert.onConflictDoUpdate({ target: consultationSecrets.key, set: values });
  }
}
