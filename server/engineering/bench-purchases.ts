import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { TestOrder } from '@shared/engineering-tests';
import { atLeast } from '@shared/modules';
import { engineeringSettings as settings } from '@shared/schema/engineering';
import { hasScope } from '../access/middleware';
import { getOperationsOwnerId } from '../access/owner';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { HttpError, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { environment } from './settings';

export const testBuyer = (p: Principal) =>
  atLeast(p.access.proposals ?? 'none', 'edit') && atLeast(p.access.purchasing ?? 'none', 'edit');

// Engineering's existing setup is still required. Its allowance approver is
// never the source of authority for a purchase.
export async function testPurchasePolicy(db: Db, p: Principal, configured: boolean) {
  const buyer = testBuyer(p);
  const ownerId = buyer ? await getOperationsOwnerId(db) : null;
  const purchaseHold = !buyer
    ? null
    : !ownerId
      ? 'Test purchase on hold. Ask an administrator to confirm the active company owner, then refresh this test.'
      : !configured
        ? 'Review the Engineering setup with its administrator before ordering test equipment.'
        : null;
  return {
    buyer,
    ownerId,
    purchaseOwner: p.via === 'session' && p.isAdmin && p.userId === ownerId,
    purchaseHold,
  };
}
export type PurchasePolicy = Awaited<ReturnType<typeof testPurchasePolicy>>;

export function testOrderHold(
  policy: Pick<PurchasePolicy, 'ownerId' | 'purchaseHold'>,
  order: Pick<TestOrder, 'status' | 'approvedBy' | 'returnBy'>,
  stale: boolean,
) {
  if (!['requested', 'approved', 'claimed'].includes(order.status)) return null;
  if (policy.purchaseHold) return policy.purchaseHold;
  if (stale)
    return 'The design changed. Review the current equipment with the company owner before replacing this cart.';
  if (order.status !== 'requested' && (!policy.ownerId || order.approvedBy !== policy.ownerId))
    return 'The current company owner did not approve this cart. Check for an existing vendor order before declining it and requesting a new review.';
  if (order.returnBy < new Date().toISOString().slice(0, 10))
    return 'The return deadline has passed. Check the order with the company owner before requesting new terms.';
  return null;
}

async function testPurchaseSummary(db: Db, p: Principal, quoteId: string) {
  const [cfg] = await db
    .select({ approver: settings.approverId })
    .from(settings)
    .where(eq(settings.environment, environment()));
  const policy = await testPurchasePolicy(db, p, Boolean(cfg?.approver));
  const { rows } = await db.execute<{
    status: TestOrder['status'] | null;
    approvedBy: string;
    returnBy: string;
    stale: boolean;
  }>(sql`select o->>'status' as status, o->>'approvedBy' as "approvedBy", o->>'returnBy' as "returnBy",
    t.basis is distinct from core.bench_basis(t.quote_id,t.equipment) as stale
    from proposals.quotes q left join core.engineering_tests t on t.quote_id=q.id
    left join lateral jsonb_array_elements(t.orders) o on true
    where q.tenant_id=${PROTECH_TENANT} and q.id=${quoteId}`);
  if (!rows.length) throw notFound();
  const counts = { requested: 0, approved: 0, claimed: 0, placed: 0, received: 0, declined: 0, closed: 0 };
  const holds: string[] = [];
  for (const row of rows) {
    if (!row.status || !Object.hasOwn(counts, row.status)) continue;
    counts[row.status]++;
    const reason = testOrderHold(policy, { ...row, status: row.status }, row.stale);
    if (reason) holds.push(reason);
  }
  return {
    counts,
    held: holds.length,
    reasons: [...new Set(holds)],
    requestHold: policy.purchaseHold,
    reviewUrl: '/proposals/quotes/' + encodeURIComponent(quoteId) + '?tab=engineering',
    guidance:
      'These counts describe saved carts. Only the signed-in company owner can approve or decline an exact cart in Equipment tests. Recheck availability and approval there before ordering.',
  };
}

registerTool({
  name: 'proposals_test_purchases',
  module: 'proposals',
  access: 'read',
  strictInput: true,
  permitted: (p) =>
    p.via !== 'device' && testBuyer(p) && hasScope(p, 'proposals', 'edit') && hasScope(p, 'purchasing', 'view'),
  input: { quoteId: z.string().regex(/^[A-Za-z0-9_:.-]{1,120}$/) },
  description:
    'Read one proposal’s test equipment cart counts, approval holds and review link. Requires Proposals and Purchasing edit access with proposals:write and purchasing:read. No prices, order details, purchases or approvals. Only the signed-in company owner can decide a cart in Equipment tests.',
  async handler({ quoteId }, { db, principal }) {
    try {
      return await db.transaction((tx) => testPurchaseSummary(tx, principal, quoteId), {
        isolationLevel: 'repeatable read',
        accessMode: 'read only',
      });
    } catch (error) {
      if (error instanceof HttpError && error.status === 404) throw error;
      throw new HttpError(503, 'Test purchase status is unavailable. Check Equipment tests before ordering.');
    }
  },
});
