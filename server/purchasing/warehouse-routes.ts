import { Router } from 'express';
import { z } from 'zod';
import { flagProduct, productAction } from '@shared/product-checks';
import { recordProductCheck } from './product-checks';
import { warehouseAction, warehouseInput } from '@shared/fulfillment';
import { currentPrincipal, requireModule } from '../access/middleware';
import { getDb } from '../db';
import { forbidden, parseBody } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { recordCustody } from './custody';
import { projectAccess, warehouseBoard, warehouseEdit } from './fulfillment';

const project = { projectId: z.string().trim().min(1).max(200).optional() };
export function warehouseRoutes() {
  const r = Router();
  // @mcp inventory_staging
  r.get('/staging', requireModule('inventory', 'view'), async (req, res) => {
    const p = currentPrincipal(req);
    if (!projectAccess(p)) throw forbidden('Projects read access is required.');
    const { projectId } = z.strictObject(project).parse(req.query);
    res.set('Cache-Control', 'private, no-store').json(await warehouseBoard(getDb(), p, projectId));
  });
  // @mcp inventory_allocate_room
  r.post('/staging', requireModule('inventory', 'edit'), async (req, res) => {
    res.json(await recordCustody(getDb(), req, parseBody(z.strictObject(warehouseInput), req)));
  });
  // @mcp inventory_flag_product
  // Only a signed-in PM or administrator verifies the item. Dismissing an
  // incorrect flag requires the signed-in owner.
  r.post('/staging/check', requireModule('inventory', 'edit'), async (req, res) => {
    res.json(await recordProductCheck(getDb(), req, parseBody(productAction, req)));
  });
  return r;
}
registerTool({
  name: 'inventory_staging',
  module: 'inventory',
  access: 'read',
  strictInput: true,
  permitted: projectAccess,
  description:
    'Read daily warehouse tasks and active projects. Supplier estimates use the Eastern business day. An ETA or delivery scan alone cannot clear a room. Use stockCheck for stock-only items, fully covered requirements and ambiguous models. Only inventorySource=true means the item was marked Inventory in Projects. Reserve verified matches before pulling. Pull and inspection keep the hold. Only human staging deducts on-hand stock, once per lot. stockDeducted includes historical pulls. Supplier receipts do not deduct stock. Installed lines block new pulls. For pullHold verify the reserved part or release the hold. For no_match or conflict, ask the warehouse to verify the exact part and count. Never substitute or order it. Pass a materials projectId for items, rooms, stock options, revisions, visits, supplier counts, custody, damage, credits and history. autoAssigned marks a room derived from a visit. Review any hold and edit that allocation by revision before splitting it. Use checkVersion and productCheck on the exact item. An unresolved check holds linked purchasing and staging until a person verifies the choice. Requires Projects read and the inventory connection. No prices or purchases.',
  input: project,
  handler: ({ projectId }, { db, principal }) => warehouseBoard(db, principal, projectId),
});
// The pre-existing delivery rule is unchanged. Bots may plan and reserve
// counted stock, never attest to a scan, delivery, test, credit or installation.
const [plan, archive, reserve] = warehouseAction.options;
const release = warehouseAction.options.find((option) => option.shape.action.value === 'release')!;
registerTool({
  name: 'inventory_allocate_room',
  module: 'inventory',
  access: 'write',
  strictInput: true,
  permitted: warehouseEdit,
  description:
    'Plan a job item by room and phase or reserve/release counted stock. Read inventory_staging first. Resolve any product check with the PM first. Reserve only verified matches with inventorySource=true and available stock. A matching name or vendor route cannot select Inventory in Projects. Releasing a room allocation leaves the Projects source unchanged. Availability is checked again when reserving. Send a unique eventId per action and reuse it only for the same retry. Provide the current revision to edit. Only signed-in people attest to physical custody or tests. Never places an order.',
  input: {
    eventId: warehouseInput.eventId,
    change: z.discriminatedUnion('action', [plan, archive, reserve, release]),
  },
  handler: (event, { db, req }) => recordCustody(db, req, event),
});
registerTool({
  name: 'inventory_flag_product',
  module: 'inventory',
  access: 'write',
  strictInput: true,
  permitted: warehouseEdit,
  description:
    'Flag an unresolved model, fit or finish on one accepted materials line. Holds pause linked orders and staging. From inventory_staging pass the exact projectId, itemId and current checkVersion as version, due date and short proof. Include only known product values. No messages, credentials, prices or private details. Reuse an eventId only for identical retries. Reread after any custody change. A conflicting carton requires linked replacement receipt before in-person verification. Only the signed-in owner may dismiss an incorrect flag with evidence. Never approves a substitution, changes an order or records delivery.',
  input: flagProduct.shape,
  handler: (input, { db, req }) => recordProductCheck(db, req, input),
});
