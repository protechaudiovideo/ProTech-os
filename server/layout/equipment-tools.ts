import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { parsePlanDoc } from '@shared/layout/doc';
import { equipmentLinkSchema } from '@shared/layout/equipment';
import { badRequest, conflict, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { canSeeEquipment, equipmentForPlan, equipmentLocations } from './equipment';
import { livePlan, savePlan } from './service';

const planId = z.string().uuid();
const itemId = equipmentLinkSchema.shape.itemId;

registerTool({
  name: 'layout_project_equipment', module: 'layout', access: 'read', permitted: canSeeEquipment, strictInput: true,
  description: 'Find equipment on this plan’s exact Projects job. Check remaining units before linking. Reserved units belong to other current plans, assigned units to this drawing. Return revision with a link. Requires Projects read access.',
  input: { planId, q: z.string().trim().max(150).optional(), itemId: itemId.optional(), offset: z.number().int().nonnegative().optional() },
  async handler({ planId, q, itemId, offset = 0 }, { db }) {
    const plan = await livePlan(db, planId);
    const lines = (await equipmentForPlan(db, plan)).filter(l => (!itemId || l.itemId === itemId) &&
      (!q || [l.project, l.name, l.model, l.location, l.brand, l.system].join(' ').toLowerCase().includes(q.toLowerCase())));
    const links = plan.doc.devices.flatMap(d => (d.equipment ?? []).map(link => ({ ...link, deviceId: d.id })));
    return { planId, jobId: plan.coreProjectId, version: plan.version, total: lines.length,
      items: lines.slice(offset, offset + 50).map(line => ({ ...line, assigned: links.filter(l => l.itemId === line.itemId) })),
      nextOffset: offset + 50 < lines.length ? offset + 50 : null };
  },
});

registerTool({
  name: 'layout_equipment_locations', module: 'layout', access: 'read', permitted: canSeeEquipment, strictInput: true,
  description: 'Locate a Projects item by unit on current floor plans. Excludes drafts and earlier versions. Requires Projects read access.',
  input: { itemId },
  async handler({ itemId }, { db }) { return equipmentLocations(db, itemId); },
});

registerTool({
  name: 'layout_link_equipment', module: 'layout', access: 'write', permitted: canSeeEquipment, strictInput: true,
  description: 'Link or unlink one exact Projects unit on a marker or gang. Get itemId and revision from layout_project_equipment and use the same job and version. Unlink with the saved link from layout_get_plan. Never changes the label, inventory, orders or installation status. Requires Projects read access.',
  input: { planId, expectedCoreProjectId: z.string().uuid(), expectedVersion: z.number().int().positive(),
    deviceId: z.string().min(1).max(64), action: z.enum(['link', 'unlink']), link: equipmentLinkSchema },
  async handler({ planId, expectedCoreProjectId, expectedVersion, deviceId, action, link }, { db, principal }) {
    const plan = await livePlan(db, planId);
    if (plan.coreProjectId !== expectedCoreProjectId || plan.version !== expectedVersion) throw conflict('Check the job and plan version again.');
    const doc = parsePlanDoc(plan.doc);
    if (!isDeepStrictEqual(doc, plan.doc)) throw conflict('Unsupported drawing fields. Review in the editor.');
    const device = doc.devices.find(d => d.id === deviceId);
    if (!device) throw notFound('Device not found.');
    const links = device.equipment ?? [];
    if (action === 'link') links.push(link);
    else {
      const index = links.findIndex(l => isDeepStrictEqual(l, link));
      if (index === -1) throw badRequest('Check the saved equipment link.');
      links.splice(index, 1);
    }
    if (links.length) device.equipment = links;
    else delete device.equipment;
    const saved = await savePlan(db, principal, planId, expectedVersion, doc);
    return { planId, deviceId, ...saved, equipment: links };
  },
});
