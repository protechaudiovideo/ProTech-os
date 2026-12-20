// Rack Builder tools for GrokBot on the one MCP endpoint (D-42, plan 5.10). Read tools need rackbuilder:read and the
// token user's Rack Builder "view"; write tools need rackbuilder:write and "edit". No prices are ever returned.
// A rack a bot makes is left unlocked: a person reviews it and locks it for install.
import { z } from 'zod';
import { eq } from 'drizzle-orm';
import { HttpError } from '../lib/http';
import { registerTool, type ToolContext } from '../platform/mcp';
import { RACK_SIZES } from '@shared/rackbuilder-rules';
import { db, devices } from './db';
import { autoLinkProjects, getJob, jobEquipment, searchJobs } from './lib/job-link';
import { createRackFromJob, getRack, racksForJob, saveRack, wiringLabelSchema, wiringSwapSchema, wiringRevision, type RackView } from './lib/racks';
import { InputError } from './lib/proposal-common';
import { seedStarterDevices } from './lib/seed';
import { users } from '@shared/schema';

async function resolveJob(job: string) {
  if (z.string().guid().safeParse(job).success) {
    const found = await getJob(job);
    if (found) return found;
  }
  const matches = (await searchJobs(job, 5)).filter((j) => j.number?.toLowerCase() === job.trim().toLowerCase());
  if (matches.length === 1) return matches[0]!;
  throw new InputError(`No single job matches "${job}". Pass the job id or its exact number.`, 404);
}

async function actorFor(ctx: ToolContext) {
  const [u] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, ctx.principal.userId));
  return u ?? { id: ctx.principal.userId, email: ctx.principal.email };
}

// The Rack Builder router handles InputError itself. Preserve the same errors on the REST mirror.
async function rackRequest<T>(run: () => Promise<T>) {
  try { return await run(); }
  catch (err) {
    if (err instanceof InputError) throw new HttpError(err.status, err.message);
    throw err;
  }
}

const rackOut = (view: RackView, includeWiring = false) => {
  const specs = new Map(view.specs.map((s) => [s.id, s]));
  return {
    id: view.id, name: view.doc.rack.name, heightU: view.doc.rack.heightU, depthIn: view.doc.rack.depthIn, type: view.doc.rack.type,
    version: view.version, viewingVersion: view.viewingVersion,
    job: view.job ? { id: view.job.id, name: view.job.name, number: view.job.number, customer: view.job.customerName } : null,
    lockedForInstall: view.locked ? { at: view.locked.at, by: view.locked.byName } : null,
    devices: [...view.doc.devices].sort((a, b) => b.uBottom - a.uBottom).map((p) => {
      const s = specs.get(p.modelId);
      return { u: p.uBottom, face: p.face ?? 'front', side: p.side ?? null, name: s && !s.missing ? `${s.manufacturer ?? ''} ${s.model}`.trim() : p.name,
        deviceId: p.modelId, ru: s?.ru ?? null, category: s?.category ?? null, watts: s?.watts ?? null, weightLb: s?.weightLb ?? null };
    }),
    ...(includeWiring && {
      wiring: view.wiring,
      wiringRevision: wiringRevision(view.doc, view.wiring),
    }),
    totals: view.totals,
    checks: view.checks.map((c) => ({ check: c.label, ok: c.ok, problems: c.problems.map((p) => p.message) })),
    link: `/rack-builder/racks/${view.id}`,
  };
};

registerTool({
  name: 'rackbuilder_rack_list_for_job',
  module: 'rackbuilder',
  access: 'read',
  description: 'Rack Builder: the racks of one job (by job id or exact job number, e.g. P-2001), with size, device count, space used and whether each is locked for install.',
  input: { job: z.string().min(1).max(100).describe('Job id (uuid) or exact job number') },
  async handler({ job }) {
    await autoLinkProjects();
    const j = await resolveJob(job);
    const racks = await racksForJob(j.id);
    return { job: { id: j.id, name: j.name, number: j.number, customer: j.customerName },
      racks: racks.map((r) => ({ id: r.id, name: r.name, heightU: r.heightU, depthIn: r.depthIn, type: r.type, version: r.version,
        devices: r.deviceCount, ruUsed: r.ruUsed, lockedForInstall: r.locked ? { at: r.locked.at, by: r.locked.byName } : null })) };
  },
});

registerTool({
  name: 'rackbuilder_rack_get',
  module: 'rackbuilder',
  access: 'read',
  description: 'Rack Builder: one rack with its devices top to bottom (U position, size, power, weight), totals (RU used/free, watts, BTU/h, weight, PoE, outlets) and the three checks (fits, vent above amps, heavy gear low). Use includeWiring=true for exact panel IDs, numbered ports, outlet assignments, labels and a wiringRevision for editing. No prices.',
  input: {
    rackId: z.string().guid().describe('Rack id'),
    includeWiring: z.boolean().optional(),
    version: z.number().int().min(1).optional().describe('An older version from the history (default: current)'),
  },
  async handler({ rackId, version, includeWiring }) {
    return rackOut(await rackRequest(() => getRack(rackId, version)), includeWiring);
  },
});

registerTool({
  name: 'rackbuilder_rack_edit_wiring', module: 'rackbuilder', access: 'write', strictInput: true,
  description: 'Edit one unlocked rack connection. First call rackbuilder_rack_get with includeWiring=true and no version. Use the panel deviceId from wiring.panels, not the catalog model ID. Supply change as {deviceId, number, label} to rename a port or outlet (null restores its generated label), or {deviceId, from, to} to move or swap assignments on that panel. Re-read after conflicts. Returns the updated rack and wiring.',
  input: {
    rackId: z.string().guid(),
    expectedVersion: z.number().int().positive(),
    expectedWiringRevision: z.string().regex(/^[0-9a-f]{64}$/),
    change: z.union([wiringLabelSchema, wiringSwapSchema]),
  },
  async handler({ rackId, expectedVersion, expectedWiringRevision, change }, ctx) {
    return rackRequest(async () => {
      const current = await getRack(rackId);
      const saved = await saveRack(rackId, expectedVersion, current.doc, await actorFor(ctx), 'ai', change, expectedWiringRevision);
      return rackOut(saved, true);
    });
  },
});

registerTool({
  name: 'rackbuilder_rack_create_from_job',
  module: 'rackbuilder',
  access: 'write',
  description: `Rack Builder: make a new rack on a job from the job's rack-mountable equipment lines (matched to the device list), auto-arranged (rear WattBox, shelf groups, cooling panels and the job’s current placement rules). The rack is NOT locked: a person reviews and locks it. Sizes: ${RACK_SIZES.map((s) => s.label).join(', ')}.`,
  input: {
    job: z.string().min(1).max(100).describe('Job id (uuid) or exact job number'),
    size: z.enum(RACK_SIZES.map((s) => s.key) as [string, ...string[]]).describe(`Rack size key: ${RACK_SIZES.map((s) => `${s.key} (${s.label})`).join(', ')}`),
    depthIn: z.number().positive().max(48).optional().describe('Rack depth in inches (default for the size)'),
    name: z.string().trim().min(1).max(200).optional().describe('Rack name, e.g. "Main rack"'),
  },
  async handler({ job, size, depthIn, name }, ctx) {
    const j = await resolveJob(job);
    const s = RACK_SIZES.find((x) => x.key === size)!;
    // MCP requests bypass the Rack Builder router's starter-library middleware.
    await seedStarterDevices();
    const { rack, notPlaced } = await createRackFromJob(j.id, { name, heightU: s.heightU, depthIn: depthIn ?? s.depthIn, type: s.type }, await actorFor(ctx));
    const equipment = await jobEquipment(j.id);
    return { rack: rackOut(rack), notPlaced, jobLinesNotInDeviceList: equipment.unmatched,
      note: 'Created unlocked for a person to review in Rack Builder and lock for install.' };
  },
});

registerTool({
  name: 'rackbuilder_list_devices',
  module: 'rackbuilder',
  access: 'read',
  description: 'Rack Builder: the device list (brand, model, category, rack units, depth, watts, weight, PoE, outlets). No prices.',
  input: { q: z.string().max(100).optional().describe('Search brand or model') },
  async handler({ q }) {
    const rows = await db.select().from(devices).where(eq(devices.archived, false));
    const term = q?.trim().toLowerCase();
    return rows.filter((d) => !term || `${d.manufacturer} ${d.model} ${d.aliases.join(' ')}`.toLowerCase().includes(term))
      .map((d) => ({ id: d.id, brand: d.manufacturer, model: d.model, category: d.category, ru: d.ru, width: d.width ?? 'full',
        depthIn: d.depthIn, watts: d.watts, weightLb: d.weightLb, poeBudgetW: d.poeBudgetW, poeDrawW: d.poeDrawW, outlets: d.outletCount }));
  },
});
