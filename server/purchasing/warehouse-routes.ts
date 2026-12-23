import { Router } from 'express';
import { z } from 'zod';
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
  return r;
}
registerTool({
  name: 'inventory_staging',
  module: 'inventory',
  access: 'read',
  strictInput: true,
  permitted: projectAccess,
  description:
    'Get the daily warehouse list and active projects, or pass a materials projectId for item IDs, room quantities, stock options, current revisions, visits, supplier counts, bin and van custody, damaged replacements, pending credits and history. Requires Projects read and the inventory connection. No prices or purchases.',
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
    'Plan a job item by room and phase or reserve/release counted stock. Read inventory_staging first. Send a unique eventId per action and reuse it only for the same retry. Provide the current revision to edit. Only signed-in people attest to physical custody or tests. Never places an order.',
  input: { eventId: warehouseInput.eventId, change: z.discriminatedUnion('action', [plan, archive, reserve, release]) },
  handler: (event, { db, req }) => recordCustody(db, req, event),
});
