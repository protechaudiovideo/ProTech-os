import { randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { isClientSupplied } from '@shared/projects/equipment-status';
import { productCheckHold } from '@shared/product-checks';
import { isActiveLot, isUsable, type WarehouseEvent } from '@shared/fulfillment';
import { custody, custodyEvents, requirements, type Lot, type Requirement } from '@shared/schema/fulfillment';
import { items as inventory, auditLogs } from '@shared/schema/inventory';
import type { Db } from '../db';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { activateMaterials } from '../engineering/bench-sync';
import { getBusinessRules } from '../rules/store';
import { loadJob } from './context';
import { attestInstallation, warehouseEdit } from './fulfillment';
import {
  accountedFor,
  availableFor,
  connected,
  getContext,
  fullyInstalled,
  inventorySource,
  isOriginalStock,
  loadMaterials,
  lockItem,
  matchedStock,
  matchesStock,
  materialBasis,
  norm,
  roomRecords,
  roomVisit,
  suppliers,
  type Room,
} from './fulfillment-data';
import { isAllowance } from './shortage';
import { openProductChecks } from './product-check-data';

const stale = () => conflict('This record changed. Refresh the room before continuing.', 'stale');
const unavailable = () =>
  conflict('There are not enough free units. Refresh stock and review the shortage.', 'stock_short');
const nextRevision = () => ({ revision: randomUUID(), updatedAt: new Date() });
const live = (r: Room) => r.lots.filter((l) => isActiveLot(l.state));
const physical = new Set([
  'pickup',
  'checkin',
  'receive',
  'pull',
  'inspect',
  'bench',
  'stage',
  'load',
  'install',
  'restock',
  'damage',
  'return',
  'credit',
  'cleanup',
  'transfer',
]);
const execution = new Set(['pull', 'bench', 'stage', 'load', 'install']);

async function targetItem(db: Db, change: WarehouseEvent['change']) {
  if (change.action === 'plan') return change.itemId;
  const [record] =
    'requirementId' in change
      ? await db
          .select({ item: requirements.itemId })
          .from(requirements)
          .where(eq(requirements.id, change.requirementId))
      : await db
          .select({ item: requirements.itemId })
          .from(custody)
          .innerJoin(requirements, eq(requirements.id, custody.requirementId))
          .where(eq(custody.id, change.custodyId));
  if (!record) throw notFound('Choose a current room allocation.');
  return record.item;
}

export async function recordCustody(db: Db, req: Request, event: WarehouseEvent) {
  const actor = currentPrincipal(req);
  const { change, eventId } = event;
  if (!warehouseEdit(actor)) throw forbidden();
  if (actor.via !== 'session' && physical.has(change.action))
    throw forbidden('A signed-in team member records physical custody.');
  if (change.action === 'credit' && !actor.isAdmin) throw forbidden('An administrator confirms the vendor credit.');
  const inputHash = sha256(JSON.stringify([actor.userId, actor.tokenId, change]));
  return db
    .transaction(async (tx) => {
      if (!(await connected(tx))) throw conflict('The Projects inventory connection is off.');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${eventId})::bigint)`);
      const [old] = await tx.select().from(custodyEvents).where(eq(custodyEvents.id, eventId));
      if (old) {
        if (old.inputHash !== inputHash) throw conflict('Use a new event ID for a different action.');
        return { eventId, requirementId: old.requirementId, custodyId: old.custodyId, replayed: true };
      }
      const itemId = await targetItem(tx, change);
      await lockItem(tx, itemId);
      const [m] = await loadMaterials(tx, { itemIds: [itemId] }, true);
      if (!m) throw notFound('The source item is no longer available.');
      const job = await loadJob(tx, m.projectId);
      const corrections = ['return', 'damage', 'credit', 'restock', 'release', 'archive', 'cleanup'];
      if (
        !job ||
        ((!job.open ||
          !job.accepted ||
          m.status === 'returned' ||
          m.quantity < 1 ||
          isAllowance(m.item, await getBusinessRules(tx))) &&
          !corrections.includes(change.action))
      )
        throw conflict('Choose a current line on an active, accepted project.');
      const rooms = await roomRecords(tx, [itemId]);
      const { review, visits } = await getContext(tx, m.jobId);
      const basis = materialBasis(m, review);
      const owner = actor.via === 'token' ? (actor.tokenName || actor.name) + ' (bot)' : actor.name;
      let saved: Requirement | undefined;
      let unit: Lot | undefined;
      let other: Lot | undefined;
      if (change.action === 'plan') {
        const { action, itemId, existing, ...plan } = change;
        const prior = existing
          ? rooms.find((r) => r.id === existing.requirementId && r.projectId === m.projectId)
          : null;
        if (existing && (!prior || prior.revision !== existing.revision)) throw stale();
        const quantity = rooms.filter((r) => r.id !== prior?.id).reduce((n, r) => n + r.quantity, 0) + plan.quantity;
        if (quantity > m.quantity) throw conflict('Room quantities cannot exceed the materials list.');
        if (
          rooms.some(
            (r) =>
              r.id !== prior?.id &&
              norm(r.room) === norm(plan.room) &&
              r.phase === plan.phase &&
              r.visitId === (plan.visitId ?? null),
          )
        )
          throw conflict('Edit the existing allocation for this room and phase.');
        if (plan.courier && plan.eta && plan.courier.eta !== plan.eta)
          throw badRequest('Use the same arrival date for a site courier.');
        if (plan.visitId && !roomVisit({ ...plan, itemId, visitId: plan.visitId }, visits))
          throw conflict('The visit must still include this item, room and phase.');
        if (review && !review.rooms.some((r) => r.itemIds.includes(itemId) && norm(r.room) === norm(plan.room)))
          throw conflict('This location does not match the accepted plan. Review the room first.');
        if (prior && live(prior).length) {
          if (live(prior).reduce((n, l) => n + l.quantity, 0) > plan.quantity)
            throw conflict('Release or restock surplus units first.');
          if (
            prior.basis !== basis.fingerprint ||
            prior.phase !== plan.phase ||
            norm(prior.room) !== norm(plan.room) ||
            prior.benchRequired !== plan.benchRequired
          )
            throw conflict('Return allocated equipment to stock before changing the room, scope or test requirement.');
        }
        const data = {
          ...plan,
          itemId,
          projectId: m.projectId,
          visitId: plan.visitId ?? null,
          basis: basis.fingerprint,
          ...nextRevision(),
        };
        [saved] = prior
          ? await tx.update(requirements).set(data).where(eq(requirements.id, prior.id)).returning()
          : await tx.insert(requirements).values(data).returning();
      } else {
        const room =
          'requirementId' in change
            ? rooms.find((r) => r.id === change.requirementId)
            : rooms.find((r) => r.lots.some((l) => l.id === change.custodyId));
        if (!room || room.projectId !== m.projectId) throw stale();
        const current = 'custodyId' in change ? room.lots.find((l) => l.id === change.custodyId) : undefined;
        if ((current ?? room).revision !== change.revision) throw stale();
        const needsRelease = execution.has(change.action) || change.action === 'reserve';
        // The item lock also serializes opening and resolving a check. Receiving
        // an item remains possible while confirming its suitability is on hold.
        if ((needsRelease || change.action === 'inspect') && (await openProductChecks(tx, [itemId])).has(itemId))
          throw conflict(productCheckHold, 'product_check');
        if (needsRelease) {
          if (basis.hold || room.basis !== basis.fingerprint || (room.visitId && !roomVisit(room, visits)))
            throw conflict('Recheck the current equipment, room and visit against the reviewed plan.');
          if (!job.depositCleared)
            throw conflict('Wait for project work release before reserving, staging or checking out equipment.');
          if (m.quantity < rooms.reduce((n, r) => n + r.quantity, 0))
            throw conflict('The materials quantity changed. Reconcile allocations first.');
        }
        const stagingStock = change.action === 'stage' && current?.inventoryId && !current.stockDeducted;
        if (change.action === 'reserve' || change.action === 'pull' || stagingStock) {
          // The caller must select Inventory in Projects. A matching model,
          // vendor route or existing legacy reservation never selects it.
          if (!inventorySource(m)) throw conflict('Mark this line as Inventory in Projects before using stock.');
          if (fullyInstalled(m)) throw conflict('Review the existing installation before using stock.');
          const prior = await tx.execute(sql`select 1 from inventory.project_inventory_deductions where project_item_id=${itemId}
            and result='applied' and restored_at is null union all select 1 from inventory.items where source_item_id=${itemId} limit 1`);
          if (prior.rows.length || m.locker > 0 || (m.stagedUnits ?? 0) > 0)
            throw conflict('Reconcile existing project stock, staging or locker counts before using room stock.');
        }
        const inventoryRow = async (id: string) => {
          const stock = await matchedStock(tx, [m.item, m.model ?? ''], true);
          const source = stock.find((s) => s.id === id);
          if (!source || (!matchesStock(m, source) &&
              !(change.action === 'restock' && current && isOriginalStock(m, source, current.inventoryId))))
            throw conflict('Check the model or barcode and choose a matching counted warehouse item.');
          return { ...source, available: availableFor(source, m.itemId) };
        };
        const moveStock = async (id: string, delta: number) => {
          const source = await inventoryRow(id);
          // A room reservation already has priority over unallocated project
          // promises. The database also guards every other undeducted room lot.
          if (source.quantity + delta < 0) throw unavailable();
          const after = source.quantity + delta;
          await tx.update(inventory).set({ quantity: after, updatedAt: new Date() }).where(eq(inventory.id, id));
          await tx
            .insert(auditLogs)
            .values({
              action: 'room_' + change.action,
              userId: actor.userId,
              entityType: 'item',
              entityId: id,
              entityName: source.name,
              locationPath: source.location + ' / ' + source.folder,
              beforeValues: { quantity: source.quantity },
              afterValues: { quantity: after, eventId, itemId },
            });
        };
        if (change.action === 'archive') {
          if (live(room).length || room.lots.some((l) => l.state === 'damaged' || l.creditPending))
            throw conflict('Resolve custody and credits first.');
        } else if (change.action === 'reserve') {
          const stock = await inventoryRow(change.inventoryId);
          if (stock.available < change.quantity) throw unavailable();
          const covered = Math.max(accountedFor(m, rooms), m.installedUnits ?? 0);
          if (change.quantity > room.remaining || covered + change.quantity > m.quantity)
            throw conflict('Reserve only the remaining room shortage.');
          const activeOrder =
            await tx.execute(sql`select 1 from purchasing.order_lines l join purchasing.orders o on o.id=l.order_id
          where l.project_item_id=${itemId} and o.status='claimed' limit 1`);
          if (activeOrder.rows.length) throw conflict('Reconcile the pending vendor checkout first.');
          [unit] = await tx
            .insert(custody)
            .values({
              requirementId: room.id,
              inventoryId: stock.id,
              quantity: change.quantity,
              holder: stock.location + ' / ' + stock.folder,
              state: 'reserved',
            })
            .returning();
        } else if (change.action === 'receive' || change.action === 'pickup') {
          if (change.quantity > room.remaining) throw conflict('Record only the units still needed in this room.');
          const replaced = change.replacesId ? room.lots.find((l) => l.id === change.replacesId) : null;
          if (
            change.replacesId &&
            (!replaced ||
              !['damaged', 'returned'].includes(replaced.state) ||
              room.lots.filter((l) => l.replacesId === replaced.id).reduce((n, l) => n + l.quantity, 0) +
                change.quantity >
                replaced.quantity)
          )
            throw conflict('Select an unreplaced damaged or returned unit in this room.');
          const orders = await suppliers(tx, [itemId]);
          const line = orders.find((o) => o.id === change.orderLineId);
          if (change.orderLineId && (!line || line.checked + change.quantity > line.placed || replaced))
            throw conflict('Check the order line and its remaining delivery quantity.');
          if (!replaced && orders.length && !line) throw conflict('Match this delivery to the order or damaged unit.');
          if (change.serial && change.quantity !== 1) throw badRequest('Scan one serialized unit at a time.');
          [unit] = await tx
            .insert(custody)
            .values({
              requirementId: room.id,
              state: change.action === 'pickup' ? 'picked_up' : 'received',
              quantity: change.quantity,
              reference: change.proof,
              holder: change.holder,
              keepBox: change.keepBox,
              serial: change.serial,
              orderLineId: line?.id ?? replaced?.orderLineId,
              replacesId: replaced?.id,
            })
            .returning();
        } else {
          if (!current) throw stale();
          const expect = (...states: Lot['state'][]) => {
            if (!states.includes(current.state))
              throw conflict('This action does not match the current custody record.');
          };
          if (
            (change.action === 'install' || (current.state === 'installed' && change.action === 'damage')) &&
            !attestInstallation(actor)
          )
            throw forbidden('A Projects editor must record the installation or remove installed equipment.');
          const patch: Partial<typeof custody.$inferInsert> = nextRevision();
          switch (change.action) {
            case 'split': {
              expect('reserved', 'picked_up', 'received', 'usable', 'staged', 'loaded');
              if (current.serial || change.quantity >= current.quantity)
                throw badRequest('Split off fewer units than the current quantity.');
              patch.quantity = current.quantity - change.quantity;
              const { id, createdAt, updatedAt, revision, ...copy } = current;
              [other] = await tx
                .insert(custody)
                .values({ ...copy, quantity: change.quantity })
                .returning();
              break;
            }
            case 'release':
              expect('reserved');
              patch.state = 'released';
              break;
            case 'pull': {
              expect('reserved');
              if (!current.inventoryId || current.stockDeducted) throw stale();
              // Revalidate the exact shelf, retaining its hold through inspection.
              const source = await inventoryRow(current.inventoryId);
              if (source.quantity < current.quantity) throw unavailable();
              patch.state = 'received';
              patch.holder = change.holder;
              patch.serial = change.serial;
              break;
            }
            case 'checkin':
              expect('picked_up');
              patch.state = 'received';
              patch.holder = change.holder;
              break;
            case 'inspect':
              expect('received');
              if (current.serial && change.serial && current.serial !== change.serial)
                throw conflict('The serial number does not match the received unit.');
              patch.state = 'usable';
              patch.keepBox = change.keepBox;
              patch.serial = current.serial ?? change.serial;
              break;
            case 'bench':
              expect('usable');
              patch.benchPassed = change.passed;
              break;
            case 'stage':
              expect('usable');
              if (current.benchPassed === false || (room.benchRequired && !current.benchPassed))
                throw conflict('Pass the required bench test first.');
              if (stagingStock) patch.stockDeducted = true;
              patch.state = 'staged';
              patch.bin = change.bin;
              patch.holder = change.holder;
              break;
            case 'load':
              expect('staged');
              if (!current.bin) throw conflict('Label the room bin before loading.');
              patch.state = 'loaded';
              patch.van = change.van;
              patch.holder = change.holder;
              break;
            case 'install':
              expect('loaded');
              patch.state = 'installed';
              break;
            case 'damage':
              expect('picked_up', 'received', 'usable', 'staged', 'loaded', 'installed');
              patch.state = 'damaged';
              patch.creditPending = !current.inventoryId;
              patch.holder = change.holder;
              break;
            case 'return':
              expect('picked_up', 'received', 'usable', 'damaged', 'staged', 'loaded');
              patch.state = 'returned';
              patch.creditPending = current.state === 'damaged' ? current.creditPending : !current.inventoryId;
              break;
            case 'credit':
              expect('damaged', 'returned');
              if (!current.creditPending) throw conflict('This unit has no open vendor credit.');
              patch.creditPending = false;
              break;
            case 'cleanup':
              expect('installed', 'returned', 'restocked');
              if (current.cleanupDone) throw conflict('Cleanup was already recorded.');
              patch.cleanupDone = true;
              break;
            case 'transfer':
              expect('picked_up', 'received', 'usable', 'staged', 'loaded', 'damaged');
              patch.holder = change.holder;
              break;
            case 'restock':
              expect('usable', 'staged', 'loaded');
              if (current.benchPassed === false || isClientSupplied(m.status, m.supplier))
                throw conflict('Quarantine failed units and keep client equipment separate from company stock.');
              if (current.inventoryId && change.inventoryId !== current.inventoryId)
                throw conflict('Return room stock to its original inventory item.');
              // Supplier receipts add new stock. A pre-stage shelf return only
              // releases the hold, since it never reduced the physical count.
              if (!current.inventoryId || current.stockDeducted) await moveStock(change.inventoryId, current.quantity);
              patch.state = 'restocked';
              break;
          }
          if (patch.serial && current.quantity !== 1)
            throw badRequest('Split off one unit before scanning the serial number.');
          [unit] = await tx
            .update(custody)
            .set(patch)
            .where(and(eq(custody.id, current.id), eq(custody.revision, current.revision)))
            .returning();
          if (!unit) throw stale();
          // A split copies the marker. Replays, concurrent stale revisions and
          // pre-migration lots charged at pull cannot charge a second time.
          if (stagingStock) await moveStock(current.inventoryId!, -current.quantity);
        }
        [saved] = await tx
          .update(requirements)
          .set({ ...nextRevision(), ...(change.action === 'archive' ? { archivedAt: new Date() } : {}) })
          .where(and(eq(requirements.id, room.id), isNull(requirements.archivedAt)))
          .returning();
      }
      if (!saved) throw stale();
      await tx
        .insert(custodyEvents)
        .values({
          id: eventId,
          itemId,
          requirementId: saved.id,
          custodyId: unit?.id,
          action: change.action,
          actorId: actor.userId,
          actorName: owner,
          source: actor.via,
          inputHash,
          proof: 'proof' in change ? change.proof : null,
          snapshot: { room: saved, unit, other },
        });
      await audit(tx, req, {
        module: 'inventory',
        action: 'custody.' + change.action,
        entity: 'room_requirement',
        entityId: saved.id,
        after: { eventId, itemId, custodyId: unit?.id, quantity: unit?.quantity ?? saved.quantity },
      });
      if (unit && isUsable(unit.state)) await activateMaterials(tx, [itemId]);
      return { eventId, requirementId: saved.id, custodyId: unit?.id ?? null, splitId: other?.id, replayed: false };
    })
    .catch((error: unknown) => {
      const cause = (error as { cause?: { code?: string } })?.cause;
      if (cause?.code === '23505')
        throw conflict('This serial number or allocation already exists. Check the room history.');
      throw error;
    });
}
