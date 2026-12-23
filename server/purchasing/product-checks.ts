import type { Request } from 'express';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { ProductAction } from '@shared/product-checks';
import { productChecks as checks } from '@shared/schema/product-checks';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict, forbidden } from '../lib/http';
import { getBusinessRules } from '../rules/store';
import { checkNotes } from '../service/operations';
import { loadJob } from './context';
import { canVerifyProduct, warehouseEdit } from './fulfillment';
import { connected, loadMaterials, lockItem, norm } from './fulfillment-data';
import { requirePurchaseOwner } from './owner';
import { checkFields, latestProductChecks, productScope } from './product-check-data';
import { isAllowance } from './shortage';

const changed = () => conflict('The equipment or its review changed. Reopen the item before continuing.', 'stale');

// A flag is a stop on the linked item, never a request to change the approved
// selection. Confirmation requires a person and has no purchasing side effect.
export async function recordProductCheck(db: Db, req: Request, input: ProductAction) {
  const user = currentPrincipal(req);
  if (!warehouseEdit(user)) throw forbidden();
  const { projectId, itemId, eventId, action, proof } = input;
  if (action !== 'flag' && !canVerifyProduct(user))
    throw forbidden('The project manager or an administrator must check the equipment in person.');
  checkNotes(...Object.values(input));
  const digest = sha256(JSON.stringify([user.userId, user.via, user.tokenId, input]));
  return db.transaction(async (tx) => {
    if (!(await connected(tx))) throw conflict('The Projects inventory connection is off.');
    if (action === 'dismiss') await requirePurchaseOwner(tx, user);
    // Deduplicate even when a caller accidentally reuses an ID across two
    // items or uses the same ID for a later verification.
    await tx.execute(sql`select pg_advisory_xact_lock(18721, hashtext(${eventId}))`);
    const [applied] = await tx
      .select()
      .from(checks)
      .where(or(eq(checks.id, eventId), eq(checks.resolutionId, eventId)));
    if (applied) {
      if ((applied.id === eventId ? applied.inputHash : applied.resolutionHash) !== digest)
        throw conflict('Use a new event ID for each product review action.');
      return { checkId: applied.id, eventId, replayed: true };
    }
    // Match the purchase and custody lock order before reading fresh evidence.
    const [link] = (
      await tx.execute<{ job: string | null }>(sql`
      select core_project_id as job from projects.projects where id=${projectId} for share`)
    ).rows;
    if (!link) throw changed();
    if (link.job) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'visits:' + link.job}))`);
      await tx.execute(sql`select id from core.projects where id=${link.job} for share`);
    }
    await lockItem(tx, itemId);
    const [item] = await loadMaterials(tx, { itemIds: [itemId] }, true);
    const job = await loadJob(tx, projectId);
    if (!item || item.projectId !== projectId || !job?.open || !job.accepted || item.jobId !== job.coreProjectId)
      throw changed();
    if (item.quantity < 1 || item.status === 'returned' || isAllowance(item.item, await getBusinessRules(tx)))
      throw conflict('Select an active equipment line.');
    const last = (await latestProductChecks(tx, [itemId])).get(itemId);
    const { checkVersion, productCheck } = checkFields(job, item, last);
    if (checkVersion !== input.version) throw changed();

    const checkId = action === 'flag' ? eventId : input.checkId;
    if (action === 'flag') {
      if (last && !last.resolvedAt) throw conflict('This item already has an open check. Review it first.');
      await tx.insert(checks).values({
        id: eventId,
        projectId,
        itemId,
        scope: productScope(job, item),
        kind: input.kind,
        expected: input.expected,
        observed: input.observed,
        proof,
        dueOn: input.dueOn,
        actorId: user.userId,
        inputHash: digest,
      });
    } else {
      if (!last || last.id !== checkId || last.resolvedAt || !productCheck) throw changed();
      if (action === 'verify') {
        if (productCheck.scopeChanged) throw changed();
        if (last.expected && norm(last.expected) !== norm(input.confirmed))
          throw conflict('The observed value still differs from the approved selection. Keep this item separate.');
      }
      const [closed] = await tx
        .update(checks)
        .set({
          resolutionId: eventId,
          resolution: action,
          resolutionHash: digest,
          confirmed: action === 'verify' ? input.confirmed : null,
          evidence: proof,
          resolvedAt: new Date(),
          resolvedBy: user.userId,
        })
        .where(and(eq(checks.id, checkId), isNull(checks.resolvedAt)))
        .returning({ id: checks.id });
      if (!closed) throw changed();
    }
    await audit(tx, req, {
      module: 'inventory',
      action: 'product_check.' + action,
      entity: 'product_check',
      entityId: checkId,
      after: { eventId, projectId, itemId },
    });
    return { checkId, eventId, replayed: false };
  });
}
