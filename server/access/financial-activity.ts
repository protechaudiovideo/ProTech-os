import { seesMoney } from '@shared/lifecycle';
import { seesFinances } from '@shared/money';
import { atLeast } from '@shared/modules';
import { hasScope } from './middleware';
import type { Principal } from './permissions';

/** A CRM grant does not grant ledger access, even on an administrator's token. */
export function canReadFinances(p: Principal): boolean {
  return p.via !== 'device' && seesFinances(p) && hasScope(p, 'balances', 'view');
}

/** Prices need one complete grant. Do not combine a Proposals role with a Balances-only scope. */
export function canReadScopePrices(p: Principal): boolean {
  return p.via !== 'device' && seesMoney(p) && (canReadFinances(p) ||
    ((p.isAdmin || atLeast(p.access.proposals ?? 'none', 'view')) && hasScope(p, 'proposals', 'view')));
}
