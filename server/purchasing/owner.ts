import { atLeast } from '@shared/modules';
import { getOperationsOwnerId } from '../access/owner';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { forbidden } from '../lib/http';

const denied = 'Only the signed-in company owner can make this purchase decision.';
const unavailable = 'Identify the active company owner before approving purchases.';

async function ownerStatus(db: Db, userId: string) {
  const owner = await getOperationsOwnerId(db);
  return !owner ? 'unavailable' : owner === userId ? 'owner' : 'other';
}

// This capability is separate from general administrative settings, deposit
// verification and routine purchasing work.
export async function purchaseOwner(db: Db, p: Principal) {
  if (!p.isAdmin || p.via !== 'session' || !atLeast(p.access.purchasing ?? 'none', 'edit')) return 'other';
  return ownerStatus(db, p.userId);
}

export async function requirePurchaseOwner(db: Db, p: Principal) {
  const status = await purchaseOwner(db, p);
  if (status !== 'owner') throw forbidden(status === 'unavailable' ? unavailable : denied);
}

// Inbox, Mission Control and the order screen converge here. Recheck inside
// the order transaction even when a route already verified the session.
export async function requireOwnerActor(db: Db, actor: { kind: string; userId?: string | null }) {
  if (actor.kind !== 'person' || !actor.userId) throw forbidden(denied);
  const status = await ownerStatus(db, actor.userId);
  if (status !== 'owner') throw forbidden(status === 'unavailable' ? unavailable : denied);
}
