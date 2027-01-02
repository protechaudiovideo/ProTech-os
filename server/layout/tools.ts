import './configuration';
// Use the same project picker, live plans and versioned save as the editor.
// PDF transfer and page alignment remain in the editor.
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { appendRoomOutlines, roomAssignments, roomOutline } from './roomOutlines';
import { automaticLegend } from '@shared/layout/geometry';
import { defaultPlate } from '@shared/layout/plate';
import { canSeePhotos } from './photos';
import { canSeeEquipment } from './equipment';
import { fileFields, issueFields, saveAsFields } from './versions';
import { DEVICES } from '@shared/layout/devices';
import { parsePlanDoc, wireLabelSchema } from '@shared/layout/doc';
import { assignWireLabels, WIRE_STANDARD } from '@shared/layout/wireLabels';
import type { Device, PlanDoc } from '@shared/layout/types';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { searchJobs } from '../rackbuilder/lib/job-link';
import { filePlan, makeCurrent, revisions, deletePlan, duplicatePlan, home, inspectPlan, livePlan, movePlan, plansForJob, preparePlanCreation, renamePlan, savePlan, StaleSaveError } from './service';

const q = z.string().trim().min(1).max(100).optional();
const planId = z.string().uuid();
const itemId = z.string().min(1).max(64).regex(/^[\w-]+$/);
const paging = {
  offset: z.number().int().min(0).optional(),
  limit: z.number().int().min(1).max(100).optional(),
};
function page<T>(items: T[], { offset = 0, limit = 25 }: { offset?: number; limit?: number }) {
  return { items: items.slice(offset, offset + limit), total: items.length, nextOffset: offset + limit < items.length ? offset + limit : null };
}

registerTool({
  name: 'layout_find_jobs', module: 'layout', access: 'read', strictInput: true,
  description: 'Find up to 25 jobs by name, project number or customer, including jobs without floor plans. Use the exact job id as coreProjectId.',
  input: { q },
  handler: async ({ q }) => searchJobs(q),
});

registerTool({
  name: 'layout_list_plans', module: 'layout', access: 'read', strictInput: true,
  description: 'List current, draft and previous plans with folder, seriesId and issued status by coreProjectId, or search the latest 1,000 plans by plan, job, customer or address with q. Choose a plan id for layout_get_plan.',
  input: { coreProjectId: z.string().uuid().optional(), q, ...paging },
  async handler(args, { db }) {
    if (args.coreProjectId && args.q) throw badRequest('Use coreProjectId or q, not both.');
    const groups = args.coreProjectId ? [await plansForJob(db, args.coreProjectId)] : (await home(db, args.q)).jobs;
    return page(groups.flatMap(({ job, plans }) => plans.map(plan => ({ ...plan, job }))), args);
  },
});

registerTool({
  name: 'layout_wire_standard', module: 'layout', access: 'read', strictInput: true,
  description: 'Read the proposal naming standard for full device names and separate wire codes, including room abbreviations, device codes and speaker channels. Omit the trailing 1 for a single wire of its kind in a room, e.g. GYM-AP. Use layout_get_plan with section=devices to check saved labels.',
  input: {},
  handler: async () => WIRE_STANDARD,
});

registerTool({
  name: 'layout_get_plan', module: 'layout', access: 'read', strictInput: true,
  description: 'Read a plan, job, version, status, folder, seriesId, title block, section counts and one page of floors (default), devices (full label and saved wireLabel when present), rooms, cables or ready PDF metadata. Devices include a separate roomAssignments list for this page based on the current outlines. Rooms without points need an outline. Room names remain available here even when too large to display inside their outline. Floor legendPlacement is automatic, manual or hidden. Automatic coordinates are stored defaults. The editor and export find clear space on the PDF. Device filters are local to the editor. Counts and results include hidden types. Use itemId for exact readback within a section. Issued plans are protected. Use layout_save_as to edit a draft. Photo and equipment links require source access. No PDF content or storage keys.',
  input: { planId, section: z.enum(['floors', 'devices', 'rooms', 'cables', 'files']).optional(), itemId: itemId.optional(), ...paging },
  async handler(args, { db, principal }) {
    const { doc, files, ...header } = await inspectPlan(db, args.planId);
    const { floors, devices, rooms, cables, ...title } = doc;
    if (!canSeePhotos(principal)) for (const d of devices) delete d.photoIds;
    if (!canSeeEquipment(principal)) for (const d of devices) delete d.equipment;
    const section = args.section ?? 'floors';
    const rows: { id: string }[] = { floors: floors.map(f => ({ ...f, legendPlacement: !f.legend.visible ? 'hidden' : automaticLegend(f) ? 'automatic' : 'manual' })), devices, rooms, cables, files }[section];
    const result = page(args.itemId ? rows.filter(row => row.id === args.itemId) : rows, args);
    return {
      ...header, title, section,
      counts: { floors: floors.length, devices: devices.length, rooms: rooms.length, cables: cables.length, files: files.length },
      ...result, roomAssignments: section === 'devices' ? roomAssignments(result.items as Device[], rooms) : undefined,
    };
  },
});

const edit = z.discriminatedUnion('field', [
  z.strictObject({ field: z.literal('floorName'), value: z.string().trim().min(1).max(120) }),
  z.strictObject({ field: z.literal('roomName'), value: z.string().trim().min(1).max(120) }),
  z.strictObject({ field: z.literal('cableLabel'), value: z.string().trim().max(120) }),
  z.strictObject({ field: z.literal('deviceLabel'), value: z.string().trim().max(80) }),
  z.strictObject({ field: z.literal('deviceNote'), value: z.string().trim().max(2000) }),
  z.strictObject({ field: z.literal('deviceStatus'), value: z.enum(['planned', 'done']) }),
  z.strictObject({ field: z.literal('deviceFlagged'), value: z.boolean() }),
]);

function changeItem(doc: PlanDoc, id: string, change: z.infer<typeof edit>) {
  function find<T extends { id: string }>(items: T[]): T {
    const item = items.find(row => row.id === id);
    if (!item) throw notFound('That item was not found in this plan and section.');
    return item;
  }
  function set<T, K extends keyof T>(item: T, key: K, value: T[K]) {
    const before = item[key] ?? null;
    item[key] = value;
    return { before: { value: before }, after: { value } };
  }
  switch (change.field) {
    case 'floorName': return set(find(doc.floors), 'name', change.value);
    case 'roomName': return set(find(doc.rooms), 'name', change.value);
    case 'cableLabel': return set(find(doc.cables), 'label', change.value);
    case 'deviceLabel': {
      const device = find(doc.devices);
      // Legacy AP wire fields mirrored the full name. Clear only that obsolete copy on rename.
      if (device.label !== change.value && device.wireLabel?.startsWith('AP - ')) {
        const before = { value: device.label ?? null, wireLabel: device.wireLabel };
        device.label = change.value;
        delete device.wireLabel;
        return { before, after: { value: change.value, wireLabel: null } };
      }
      return set(device, 'label', change.value);
    }
    case 'deviceNote': return set(find(doc.devices), 'note', change.value);
    case 'deviceStatus': return set(find(doc.devices), 'status', change.value);
    case 'deviceFlagged': return set(find(doc.devices), 'flagged', change.value);
  }
}

async function editableDoc(db: Db, planId: string, expectedVersion: number, expectedCoreProjectId?: string) {
  const plan = await livePlan(db, planId);
  if (expectedCoreProjectId && plan.coreProjectId !== expectedCoreProjectId) {
    throw conflict('The plan belongs to a different job. Check the job before editing the plan.');
  }
  if (plan.version !== expectedVersion) {
    throw new StaleSaveError({ version: plan.version, updatedAt: plan.updatedAt.toISOString(), updatedByName: plan.updatedByName });
  }
  if (plan.issued) throw conflict('This drawing is issued. Edit a copy instead.', 'issued');
  // A newer editor may have stored fields this server does not know how to round-trip.
  const doc = parsePlanDoc(plan.doc);
  if (!isDeepStrictEqual(doc, plan.doc)) throw conflict('Unsupported drawing fields. Review this plan in the editor.');
  return doc;
}

registerTool({
  name: 'layout_apply_rooms', module: 'layout', access: 'write', strictInput: true,
  description: 'Preview or append 1–100 verified room outlines. Read job.id, version, floors and rooms via layout_get_plan. Supply each perimeter as [x,y] pairs in displayed PDF points from top left, without repeating the first point. Use preview=true to inspect proposed roomAssignments (temporary new IDs), then preview=false to save. Preserves existing rooms, devices, labels and wire codes. Skips matching outlines. Read back after saving or on conflict. Scan PDFs in the editor.',
  input: {
    planId, expectedVersion: z.number().int().min(1), expectedCoreProjectId: z.string().uuid().toLowerCase(),
    preview: z.boolean(), rooms: z.array(roomOutline).min(1).max(100),
  },
  async handler({ planId, expectedVersion, expectedCoreProjectId, rooms, preview }, { db, principal, req }) {
    return db.transaction(async tx => {
      const doc = await editableDoc(tx, planId, expectedVersion, expectedCoreProjectId);
      const count = doc.rooms.length;
      const createdIds = appendRoomOutlines(doc, rooms);
      const result = {
        planId, preview, createdIds, skipped: rooms.length - createdIds.length,
        roomAssignments: roomAssignments(doc.devices, doc.rooms),
      };
      if (preview || !createdIds.length) return { ...result, version: expectedVersion };
      const saved = await savePlan(tx, principal, planId, expectedVersion, doc);
      await audit(tx, req, {
        module: 'layout', action: 'layout.rooms_added', entity: 'layout_plan', entityId: planId,
        before: { version: expectedVersion, count },
        after: { version: saved.version, jobId: expectedCoreProjectId, count: doc.rooms.length, createdIds },
      });
      return { ...result, ...saved };
    });
  },
});

const placement = z.strictObject({
  floorId: itemId,
  type: z.enum(DEVICES.map(device => device.type)),
  x: z.number().nonnegative(),
  y: z.number().nonnegative(),
  label: z.string().trim().min(1).max(80),
  area: z.string().trim().min(1).max(120).optional(),
  size: z.number().positive().max(10).optional(),
  rot: z.number().min(0).lt(360).optional(),
  note: z.string().trim().max(2000).optional(),
});

registerTool({
  name: 'layout_add_devices', module: 'layout', access: 'write', strictInput: true,
  description: 'Add 1–25 planned devices. Pass the proposal room as area and the device name with any position in parentheses as label. Group matching devices by room in one batch when possible. The app uses layout_wire_standard to omit the number for a single wire of its kind in a room and number repeats from 1. Existing codes stay unchanged. Verify job, version, floors and existing devices with layout_get_plan. Use the displayed floor’s PDF points from top left (x right, y down), clockwise rot in degrees and size multiplier. Returns createdIds in order. Read back before retrying after a conflict or uncertain result.',
  input: {
    planId, expectedVersion: z.number().int().min(1), expectedCoreProjectId: z.string().uuid().toLowerCase(),
    devices: z.array(placement).min(1).max(25),
  },
  async handler({ planId, expectedVersion, expectedCoreProjectId, devices }, { db, principal, req }) {
    return db.transaction(async tx => {
      const doc = await editableDoc(tx, planId, expectedVersion, expectedCoreProjectId);
      const previousCount = doc.devices.length;
      const createdIds = devices.map(({ area: _area, size = 1, rot = 0, ...device }) => {
        const floor = doc.floors.find(f => f.id === device.floorId);
        if (!floor) throw badRequest('Choose a floor from this plan.');
        if (device.x > floor.widthPt || device.y > floor.heightPt) throw badRequest('The device center must be on the floor sheet.');
        const id = randomUUID();
        doc.devices.push({ ...device, id, size, rot, status: 'planned', ...(device.type === 'outlet' && { plate: defaultPlate() }) });
        return id;
      });
      assignWireLabels(doc, new Map(createdIds.map((id, i) => [id, devices[i]!.area ?? ''])), true);
      const saved = await savePlan(tx, principal, planId, expectedVersion, doc);
      await audit(tx, req, {
        module: 'layout', action: 'layout.devices_added', entity: 'layout_plan', entityId: planId,
        before: { version: expectedVersion, count: previousCount },
        after: { version: saved.version, count: doc.devices.length, jobId: expectedCoreProjectId, createdIds },
      });
      return { planId, ...saved, createdIds };
    });
  },
});

registerTool({
  name: 'layout_set_wire_labels', module: 'layout', access: 'write', strictInput: true,
  description: 'Set wire codes and optional display names on 1–200 devices in one revision. Each assignment needs itemId and wireLabel. Use GYM-AP for one access point or GYM-AP1 and GYM-AP2 for a pair. Explicit assignments are saved as supplied. Include label to change the full name or omit it to keep the name. Check layout_wire_standard and layout_get_plan (section=devices) first. Pass job.id and version as expectedCoreProjectId and expectedVersion. Read back after saving or on conflict.',
  input: {
    planId, expectedVersion: z.number().int().min(1), expectedCoreProjectId: z.string().uuid().toLowerCase(),
    assignments: z.array(z.strictObject({
      itemId, wireLabel: wireLabelSchema, label: z.string().trim().min(1).max(80).optional(),
    })).min(1).max(200),
  },
  async handler({ planId, expectedVersion, expectedCoreProjectId, assignments }, { db, principal, req }) {
    return db.transaction(async tx => {
      const doc = await editableDoc(tx, planId, expectedVersion, expectedCoreProjectId);
      if (new Set(assignments.map(a => a.itemId)).size !== assignments.length) {
        throw badRequest('Choose each device only once.');
      }
      const devices = new Map(doc.devices.map(device => [device.id, device]));
      const snapshot = (d: Device) => ({
        itemId: d.id, label: d.label ?? null, wireLabel: d.wireLabel ?? null,
      });
      const before = [];
      for (const { itemId, wireLabel, label } of assignments) {
        const device = devices.get(itemId);
        if (!device) throw notFound('Choose a device from this plan.');
        if (device.wireLabel === wireLabel && (label === undefined || device.label === label)) continue;
        before.push(snapshot(device));
        device.wireLabel = wireLabel;
        if (label !== undefined) device.label = label;
      }
      const changed = before.length;
      if (!changed) return { planId, version: expectedVersion, changed };
      // Validate uniqueness on the final drawing so a batch can swap two labels.
      const saved = await savePlan(tx, principal, planId, expectedVersion, doc);
      await audit(tx, req, {
        module: 'layout', action: 'layout.wire_labels_updated', entity: 'layout_plan', entityId: planId,
        before: { version: expectedVersion, assignments: before },
        after: { version: saved.version, jobId: expectedCoreProjectId,
          assignments: before.map(({ itemId }) => snapshot(devices.get(itemId)!)) },
      });
      return { planId, ...saved, changed };
    });
  },
});

registerTool({
  name: 'layout_edit_item', module: 'layout', access: 'write', strictInput: true,
  description: 'Change one floor or room name, cable label, or device full label, note, status or flag. Changing deviceLabel preserves wire codes and clears obsolete AP name copies. Use layout_set_wire_labels for device codes. Use itemId and expectedVersion from layout_get_plan. On stale version, read back before deciding whether to retry. Cannot alter geometry or files.',
  input: { planId, itemId, expectedVersion: z.number().int().min(1), edit },
  async handler({ planId, itemId, expectedVersion, edit }, { db, principal, req }) {
    return db.transaction(async tx => {
      const doc = await editableDoc(tx, planId, expectedVersion);
      const { before, after } = changeItem(doc, itemId, edit);
      const target = { itemId, field: edit.field };
      if (isDeepStrictEqual(before, after)) return { planId, ...target, version: expectedVersion, ...after, changed: false };
      const saved = await savePlan(tx, principal, planId, expectedVersion, doc);
      await audit(tx, req, {
        module: 'layout', action: 'layout.item_updated', entity: 'layout_plan', entityId: planId,
        before: { ...target, version: expectedVersion, ...before },
        after: { ...target, version: saved.version, ...after },
      });
      return { planId, ...target, ...saved, ...after, changed: true };
    });
  },
});

registerTool({
  name: 'layout_move_plan', module: 'layout', access: 'write', strictInput: true,
  permitted: p => p.isAdmin,
  description: 'Admin only. Move one plan to a different job on explicit request. Verify the PDF and both jobs first. Use job.id and version from layout_get_plan as expectedCoreProjectId and expectedVersion, and the destination job ID as coreProjectId. Keeps the plan ID, drawing, title block and files. Read back both jobs after moving or on conflict.',
  input: {
    planId, expectedVersion: z.number().int().min(1),
    expectedCoreProjectId: z.string().uuid().toLowerCase(), coreProjectId: z.string().uuid().toLowerCase(),
  },
  async handler(args, { db, principal, req }) {
    return db.transaction(async tx => {
      const plan = await movePlan(tx, principal, args);
      await audit(tx, req, {
        module: 'layout', action: 'layout.plan_moved', entity: 'layout_plan', entityId: plan.id,
        before: { jobId: args.expectedCoreProjectId, version: args.expectedVersion },
        after: { jobId: plan.coreProjectId, version: plan.version },
      });
      return plan;
    });
  },
});

const planName = z.string().trim().min(1).max(120);

registerTool({
  name: 'layout_create_plan', module: 'layout', access: 'write', strictInput: true,
  description: 'Create an empty floor plan on an exact job. Generate one requestId UUID per intended plan and reuse it on retries. A replay returns created=false or a conflict if the plan has changed. Read back with layout_get_plan.',
  input: { coreProjectId: z.string().uuid(), name: planName, requestId: z.string().uuid() },
  async handler({ coreProjectId, name, requestId }, { db, principal, req }) {
    const create = await preparePlanCreation(db, principal, coreProjectId, name, requestId);
    return db.transaction(async tx => {
      const plan = await create(tx);
      if (plan.created) await audit(tx, req, {
        module: 'layout', action: 'layout.plan_created', entity: 'layout_plan', entityId: plan.id,
        after: { name: plan.name, jobId: plan.coreProjectId },
      });
      return plan;
    });
  },
});

registerTool({
  name: 'layout_rename_plan', module: 'layout', access: 'write', strictInput: true,
  description: 'Rename a plan using its exact current name and version from layout_get_plan. The version advances once. Read back after a conflict or an uncertain response.',
  input: { planId, expectedVersion: z.number().int().min(1), expectedName: z.string().min(1).max(120), name: planName },
  async handler({ planId, expectedVersion, expectedName, name }, { db, principal, req }) {
    if (name === expectedName) throw badRequest('Choose a different name.');
    return db.transaction(async tx => {
      const plan = await renamePlan(tx, principal, planId, name, { version: expectedVersion, name: expectedName });
      await audit(tx, req, {
        module: 'layout', action: 'layout.plan_renamed', entity: 'layout_plan', entityId: planId,
        before: { name: expectedName, version: expectedVersion }, after: { name: plan.name, version: plan.version },
      });
      return plan;
    });
  },
});

const expectedPlan = {
  planId, expectedVersion: z.number().int().min(1), expectedCoreProjectId: z.string().uuid().toLowerCase(),
  expectedName: z.string().min(1).max(120),
};

registerTool({
  name: 'layout_duplicate_plan', module: 'layout', access: 'write', strictInput: true,
  description: 'Duplicate a saved floor plan as a draft in the same series on the same job, including its drawing and floor PDFs. Verify name, version and job.id with layout_get_plan. Use one requestId UUID per intended copy and reuse it on retries. Check the returned id with layout_get_plan.',
  input: { ...expectedPlan, requestId: z.string().uuid() },
  handler: (args, { db, req, principal }) => duplicatePlan(db, req, principal, args.planId, args),
});

registerTool({
  name: 'layout_delete_plan', module: 'layout', access: 'write', strictInput: true,
  permitted: p => p.access.layout === 'manage',
  description: 'Manage only. On explicit request, remove one plan from the active list. Verify its exact name, version and job.id with layout_get_plan before confirming. This soft delete retains its drawing and PDFs. Check layout_list_plans afterward.',
  input: { ...expectedPlan, confirmDelete: z.literal(true) },
  handler: (args, { db, req }) => deletePlan(db, req, args.planId, args),
});

registerTool({
  name: 'layout_plan_revisions', module: 'layout', access: 'read', strictInput: true,
  description: 'Get up to 100 recent opening revisions with timestamps and authors. Recover only to a new draft with layout_save_as.',
  input: { planId },
  handler: ({ planId }, { db }) => revisions(db, planId),
});

registerTool({
  name: 'layout_save_as', module: 'layout', access: 'write', strictInput: true,
  description: 'Copy a saved plan or recoverVersion into a named, independent draft in the same job and series. Use an empty folder for the job root. Reuse one requestId UUID for exact retries. Verify the new plan with layout_get_plan.',
  input: { planId, ...saveAsFields },
  handler: (args, { db, principal, req }) => duplicatePlan(db, req, principal, args.planId, args),
});

registerTool({
  name: 'layout_file_plan', module: 'layout', access: 'write', strictInput: true,
  description: 'File one drawing under a custom folder on the same job. Send expectedFolder for concurrency checks. Use an empty folder for the root. Does not change issue status or drawing revision. Read back with layout_get_plan.',
  input: { planId, ...fileFields },
  handler: (args, { db, req }) => filePlan(db, req, args.planId, args.expectedVersion, args.folder, args.expectedFolder),
});

registerTool({
  name: 'layout_make_current', module: 'layout', access: 'write', strictInput: true,
  description: 'Preview with preview=true before issuing or rolling back a drawing. Verify the job, series, target and current plan. With explicit instructions, submit preview=false and the unchanged token. Protects both drawings and switches live counts for this series only. Verify using layout_list_plans.',
  input: { planId, ...issueFields },
  handler: (args, { db, req, principal }) => makeCurrent(db, req, principal, args.planId, args),
});
