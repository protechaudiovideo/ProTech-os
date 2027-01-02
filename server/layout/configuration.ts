import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { parsePlanDoc } from '@shared/layout/doc';
import { plateSchema } from '@shared/layout/plate';
import { audit } from '../core/audit';
import { badRequest, conflict } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { livePlan, savePlan } from './service';

const factor = z.number().min(0.1).max(10);
registerTool({
  name: 'layout_configure_device', module: 'layout', access: 'write', strictInput: true,
  description: 'Change drawing proportions, replace the ordered gangs of one outlet plate, or pin a same-job media box version to its media_box marker. Use layout_get_plan first. Preserve gang IDs to keep assignments. Stretch affects drawing only. Set box to null to unlink. Recheck the marker after saving.',
  input: {
    planId: z.string().uuid(), deviceId: z.string().min(1).max(64), expectedVersion: z.number().int().positive(),
    expectedCoreProjectId: z.string().uuid(),
    stretchX: factor.optional(), stretchY: factor.optional(), plate: plateSchema.optional(),
    box: z.strictObject({ id: z.string().uuid(), version: z.number().int().positive() }).nullable().optional(),
  },
  async handler(args, { db, principal, req }) {
    return db.transaction(async tx => {
      const { planId, expectedCoreProjectId, expectedVersion, deviceId, plate, box, stretchX, stretchY } = args;
      const plan = await livePlan(tx, planId);
      if (plan.coreProjectId !== expectedCoreProjectId || plan.version !== expectedVersion || plan.issued)
        throw conflict('Check the job, current version and issue status before editing.');
      const doc = parsePlanDoc(plan.doc);
      if (!isDeepStrictEqual(doc, plan.doc)) throw conflict('Unsupported drawing fields. Review in the editor.');
      const d = doc.devices.find(item => item.id === deviceId);
      if (!d) throw badRequest('Choose a device in this version.');
      if (plate) d.plate = plate;
      if (stretchX !== undefined) d.stretchX = stretchX;
      if (stretchY !== undefined) d.stretchY = stretchY;
      if (box) { d.mediaBoxId = box.id; d.mediaBoxVersion = box.version; }
      if (box === null) { delete d.mediaBoxId; delete d.mediaBoxVersion; }
      if (isDeepStrictEqual(doc, plan.doc)) return { planId, deviceId, version: expectedVersion, changed: false };
      const saved = await savePlan(tx, principal, planId, expectedVersion, doc);
      await audit(tx, req, { module: 'layout', entity: 'layout_plan', entityId: planId, action: 'layout.device_configured',
        before: { version: expectedVersion, deviceId }, after: { version: saved.version, deviceId, jobId: expectedCoreProjectId,
          fields: Object.keys(args).filter(k => ['plate', 'stretchX', 'stretchY', 'box'].includes(k)) } });
      return { planId, deviceId, ...saved, changed: true };
    });
  },
});
