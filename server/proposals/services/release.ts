import { getOperationsOwnerId } from '../../access/owner';
import { getDb } from '../../db';
import type { Principal } from '../context';
import { forbidden } from '../http/errors';
import { PROTECH_TENANT } from './tenants';

// The legacy Fieldline owner scope opens its workspace routes to editors.
// In the OS workspace an actual signed-in owner makes release decisions.
export async function canRelease(principal: Principal) {
  if (principal.via !== 'session' || !principal.scopes.includes('owner') || principal.userId === 'system') return false;
  return principal.tenantId !== PROTECH_TENANT || (await getOperationsOwnerId(getDb())) === principal.userId;
}

export async function requireRelease(principal: Principal) {
  if (!await canRelease(principal)) throw forbidden('Only the signed-in owner can release a proposal or record a client decision.');
}
