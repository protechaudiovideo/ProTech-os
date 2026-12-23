// Shared plumbing for the ProTech OS additions to Proposals (plan 5.9): the Fieldline context and tenant, and the
// Fieldline principal for a ProTech OS person or for the system (a client's e-signature).
import type { Principal as CorePrincipal } from '../../access/permissions';
import type { AppContext, Principal } from '../context';
import { proposalsContext, proposalsTenant } from '../index';

export async function os(): Promise<{ ctx: AppContext; tenantId: string }> {
  return { ctx: proposalsContext(), tenantId: await proposalsTenant() };
}

export function fieldlinePrincipal(p: CorePrincipal, tenantId: string): Principal {
  return { userId: p.userId, tenantId, displayName: p.name, email: p.email, via: p.via === 'session' ? 'session' : 'token', scopes: ['owner', 'agent'] };
}

/** Writes made for the client (their e-signature) or by ProTech OS itself. */
export function systemPrincipal(tenantId: string, displayName: string): Principal {
  return { userId: 'system', tenantId, displayName, email: '', via: 'session', scopes: ['owner'] };
}
