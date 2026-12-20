import { eq, inArray } from 'drizzle-orm';
import { accountingRecords } from '@shared/schema';
import { seesFinances } from '@shared/money';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';

export const finances = (p: Principal) => seesFinances(p) && hasScope(p, 'balances', 'view');

// Pending bank clearance belongs to the Waiting queue in both the page and the status counts.
export function queueFilter(status: string) {
  return status === 'waiting' ? inArray(accountingRecords.status, ['waiting', 'pending']) : eq(accountingRecords.status, status);
}
