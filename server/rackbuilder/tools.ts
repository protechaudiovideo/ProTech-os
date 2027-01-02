import { readProjectFlow } from './lib/project-flow';
import { networkConnectors } from '@shared/network-connectors';
import { panelSockets } from '@shared/rack-wiring';
import { portDrawing } from '../../client/src/pages/rackbuilder/port-drawing';
import { signalCable, panelCable, networkCable } from '@shared/wiring-cables';
import { signalWireLabel, wireName, wireTitle } from '@shared/wire-labels';
import { signalRuns, streamLink } from '@shared/signal-wiring';
import { wiringPathSchema } from './lib/path-schema';
import { floorLinksFor } from './lib/floor-links';
import { wiringReview } from '@shared/wiring-review';
import { circuitIssue, circuitSummary } from '@shared/signal-circuit';
import { routeIssue, routeSummary } from '@shared/signal-routing';
import { traceSocket } from '@shared/wiring-paths';
import { powerFields } from '@shared/rack-power';
// Rack Builder tools for GrokBot on the one MCP endpoint (D-42, plan 5.10). Read tools need rackbuilder:read and the
// token user's Rack Builder "view"; write tools need rackbuilder:write and "edit". No prices are ever returned.
// A rack a bot makes is left unlocked: a person reviews it and locks it for install.
import { rackArtwork } from '@shared/rack-art';
import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { HttpError } from '../lib/http';
import { registerTool, type ToolContext } from '../platform/mcp';
import { finishFront, isCover, ventCounts } from '@shared/rack-placement';
import { rackDocSchema, specMap } from './lib/racks';
import { RACK_SIZES, expansionIssue, rackExpansion, rackChecks, rackTotals } from '@shared/rackbuilder-rules';
import { db, devices, favorites } from './db';
import { jobsByNumber, getJob, jobEquipment, searchJobs } from './lib/job-link';
import { addFavorite } from './lib/products';
import { lockNotice } from './lib/lock-notice';
import { signalSchema, profiles } from './lib/signals';
import { lockRack, unlockRack, home, versions, linkProject, getSettings, createRackFromJob, getRack, racksForJob, saveRack, wiringLabelSchema, wiringSwapSchema, networkEditSchema, wiringRevision, type RackView } from './lib/racks';
import { InputError } from './lib/proposal-common';
import { seedStarterDevices } from './lib/seed';
import { users } from '@shared/schema';

async function resolveJob(job: string) {
  if (z.string().guid().safeParse(job).success) {
    const found = await getJob(job);
    if (found) return found;
  }
  const matches = await jobsByNumber(job);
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
    id: view.id, projectId: view.project.id, name: view.doc.rack.name, heightU: view.doc.rack.heightU, depthIn: view.doc.rack.depthIn, type: view.doc.rack.type,
    version: view.version, viewingVersion: view.viewingVersion, lockRevision: view.lockRevision,
    job: view.job ? { id: view.job.id, name: view.job.name, number: view.job.number, customer: view.job.customerName } : null,
    lockedForInstall: view.locked ? { at: view.locked.at, by: view.locked.byName } : null,
    devices: [...view.doc.devices].sort((a, b) => b.uBottom - a.uBottom).map((p) => {
      const s = specs.get(p.modelId);
      return { placementId: p.id, removableCover: isCover(p), groupId: p.groupId, u: p.uBottom, face: p.face ?? 'front', side: p.side ?? null, name: s && !s.missing ? `${s.manufacturer ?? ''} ${s.model}`.trim() : p.name,
        deviceId: p.modelId, supportPlacementId: p.shelfId ?? null,
        rackArtwork: rackArtwork({ ...s, isRackItem: true }), ru: s?.ru ?? null, category: s?.category ?? null, watts: s?.watts ?? null, power: s?.power ?? null, weightLb: s?.weightLb ?? null };
    }),
    ...(includeWiring && {
      wiring: view.wiring,
      ...(view.wiring.signals && {
        ...(!view.locked && view.viewingVersion===view.version && {wiringReview:wiringReview(view.wiring)}),
        runs:signalRuns(view.wiring.signals).map(run=>run.map(l=>({
          from:l.from, to:l.to, cableType:signalCable(view.wiring.signals!,l), wireLabel:signalWireLabel(view.wiring.signals!,l),
          label:l.label, description:l.description, issue:l.issue, stream:streamLink(view.wiring.signals!,l),
        }))),
        circuits:view.wiring.signals.links.filter(l=>l.circuit).map(l=>({
          output:l.from,summary:circuitSummary(view.wiring.signals!,l),issue:circuitIssue(view.wiring.signals!,l)
        })),
        routes:view.wiring.signals.routes?.map(r=>({
          ...r,summary:routeSummary(view.wiring.signals!,r),issue:routeIssue(view.wiring.signals!,r)
        })),
      }),
      networkCables:view.wiring.network?.links.map(({a,b})=>({a,b,cableType:networkCable(view.wiring,a,b)})),
      paths:view.wiring.panels.flatMap(panel=>panelSockets(panel).filter(s=>s.sourceKey).map(s=>({
        deviceId:panel.deviceId,number:s.number,cableType:panelCable(view.wiring,panel,s),
        wireLabel:s.autoLabel != null ? wireTitle(s.label) : wireName(s.label),
        ...(panel.kind==='network' && (s.poeRequired || (s.watts ?? 0)>0) && {poeRequired:true}),
        ...traceSocket(view.wiring,panel,s)
      }))),
      wiringRevision: wiringRevision(view.doc, view.wiring),
    }),
    vents: ventCounts(view.doc.devices, specs), totals: view.totals,
    checks: view.checks.map((c) => ({ check: c.label, ok: c.ok, problems: c.problems.map((p) => p.message) })),
    illustratedPdf: `/api/rackbuilder/racks/${view.id}/print.pdf?version=${view.viewingVersion}&copy=illustrated`,
    technicianPdf: `/api/rackbuilder/racks/${view.id}/print.pdf?version=${view.viewingVersion}&copy=technician`,
    link: `/rack-builder/racks/${view.id}`,
  };
};

registerTool({
  name: 'rackbuilder_rack_list_for_job',
  module: 'rackbuilder',
  access: 'read',
  description: 'Rack Builder: the racks of one job (by job id or exact job number, e.g. P-2001), with size, device count, space used and whether each is locked for install. Set includeEquipment for job lines, rack matches, enclosures, endpoints and review notes. Only linked racks appear. Use rackbuilder_search for unlinked projects.',
  input: { job: z.string().trim().min(1).max(100).describe('Job id (uuid) or exact job number'), includeEquipment: z.boolean().optional() },
  async handler({ job, includeEquipment }) {
    const j = await rackRequest(() => resolveJob(job));
    const racks = await racksForJob(j.id);
    return { job: { id: j.id, name: j.name, number: j.number, customer: j.customerName },
      ...(includeEquipment && { equipment: await jobEquipment(j.id) }),
      racks: racks.map((r) => ({ id: r.id, projectId: r.projectId, name: r.name, heightU: r.heightU, depthIn: r.depthIn, type: r.type, version: r.version,
        devices: r.deviceCount, ruUsed: r.ruUsed, lockedForInstall: r.locked ? { at: r.locked.at, by: r.locked.byName } : null })) };
  },
});

registerTool({
  name: 'rackbuilder_project_flow', module: 'rackbuilder', access: 'read', strictInput: true,
  description: 'Read the current Project Flow diagram across the active racks of one linked job. Start with rackId alone. Use the returned device or cable ID as selected and the returned revision as expectedRevision to trace that connection. Check layer, endpoints, cable type, label and status before describing a run. Plans and suggested wiring do not verify installation. Unlinked and sample racks stay isolated. Use rackbuilder_rack_get for history or port edits.',
  input: {
    rackId: z.string().guid(),
    selected: z.string().min(1).max(2048).optional().describe('Device or cable ID from this flow, not a model ID or a port label.'),
    expectedRevision: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('Required with selected. Read the flow again after any change.'),
  },
  async handler({ rackId, selected, expectedRevision }) {
    return rackRequest(() => readProjectFlow(rackId, selected, expectedRevision));
  },
});

registerTool({
  name: 'rackbuilder_rack_get',
  module: 'rackbuilder',
  access: 'read',
  description: 'For a job-wide diagram or trace, use rackbuilder_project_flow. Read one rack with vent totals (one and two U), removableCover flags, usable expansion, layout, supports, illustration readiness, power evidence, totals and checks. estimatedWattsCount includes base and test-load figures. unknown.watts counts missing AC inputs. Compare totals.expansion.availableU after cooling with requiredU. Physical fit alone cannot confirm expansion space. Check unplaced equipment separately. Use includeWiring=true for exact panel IDs, numbered ports, outlet assignments, labels, wiring.signals.units (including non-rack endpoints and kit parts), wiring.signals.links (both terminals, cable labels and review issues) and a wiringRevision for editing. Inspect peer racks, owners, ordered signal runs, routes, circuits, inspections and network/power paths. Read wireLabel in runs and paths for installer text. Check cableType in runs, paths and networkCables, and poeRequired on paths. A speaker gauge can come from the only project wire type or a per-link speakerWire. Choose Speaker Cable means the specification is unresolved. A stream step is a subscription. Current unlocked views include wiringReview with proposed connections and, with Floor Plans permission, exact floorLinks by wire label. Proposals never mean equipment was connected or tested. Review the current rack and lockRevision before explicitly locking or unlocking. Read wiring.network.devices, links, networkClients, networkSkips and panel sfpSockets for Ethernet, optics and accessory connections. The illustratedPdf (front and rear art) and technicianPdf paths require the same bearer token and contain no prices. Append &labels=1 to opt in to QR job labels.',
  input: {
    rackId: z.string().guid().describe('Rack id'),
    includeWiring: z.boolean().optional(),
    version: z.number().int().min(1).optional().describe('An older version from the history (default: current)'),
  },
  async handler({ rackId, version, includeWiring },ctx) {
    const view = await rackRequest(() => getRack(rackId, version));
    return { ...rackOut(view,includeWiring), ...(includeWiring && {floorLinks:await floorLinksFor(view,ctx.principal)}) };
  },
});

registerTool({
  name: 'rackbuilder_rack_finish', module: 'rackbuilder', access: 'write', strictInput: true,
  description: 'Preview or save removable 1U and 2U front vents on one unlocked rack. Optional moves translate whole assemblies by their anchor placementId and new bottom U. Other equipment stays put. Get the current version and lockRevision from rackbuilder_rack_get. Preview first, then use the same moves and revision with apply=true only for requested changes. No purchase or lock.',
  input: {
    rackId: z.string().guid(), expectedVersion: z.number().int().positive(),
    expectedLockRevision: z.string().regex(/^[a-f0-9]{64}$/),
    moves: z.array(z.object({ placementId: z.string().min(1).max(100), u: z.number().int().min(1).max(100) }).strict()).max(100).optional(),
    apply: z.boolean().default(false),
  },
  async handler({ rackId, expectedVersion, expectedLockRevision, moves, apply }, ctx) {
    return rackRequest(async () => {
      const view = await getRack(rackId);
      if (view.locked || view.version !== expectedVersion || view.lockRevision !== expectedLockRevision)
        throw new InputError('Locked or changed rack. Read the current draft first.', 409);
      const specs = specMap(view.specs);
      const offsets = new Map<string, number>();
      for (const move of moves ?? []) {
        const anchor = view.doc.devices.find(p => p.id === move.placementId && !isCover(p));
        if (!anchor) throw new InputError('Choose an existing device or support.', 400);
        const key = anchor.groupId ?? anchor.shelfId ?? anchor.id;
        const offset = move.u - anchor.uBottom;
        if (offsets.has(key) && offsets.get(key) !== offset) throw new InputError('Move each assembly together.', 400);
        offsets.set(key, offset);
      }
      const moved = view.doc.devices.map(p => ({
        ...p, uBottom: p.uBottom + (offsets.get(p.groupId ?? p.shelfId ?? p.id) ?? 0),
      }));
      const doc = { ...view.doc, devices: finishFront({ ...view.doc, devices: moved }, specs) };
      const checks = rackChecks(doc, specs, view.settings);
      const totals = rackTotals(doc, specs, view.wiring, view.settings);
      const issue = checks.flatMap(c => c.problems)[0]?.message ?? expansionIssue(totals.expansion);
      if (issue || !rackDocSchema.safeParse(doc).success) throw new InputError(issue ?? 'Check the rail positions.', 409);
      if (!apply) return { applied: false, vents: ventCounts(doc.devices, specs), expansion: totals.expansion,
        devices: doc.devices.map(p => ({ placementId: p.id, name: p.name, u: p.uBottom, face: p.face ?? 'front', removableCover: isCover(p) })) };
      const saved = await saveRack(rackId, expectedVersion, doc, await actorFor(ctx), 'ai', undefined, undefined, view);
      return { applied: true, ...rackOut(saved) };
    });
  },
});

const lockInput = {
  rackId: z.string().guid(),
  expectedVersion: z.number().int().positive(),
  expectedLockRevision: z.string().regex(/^[a-f0-9]{64}$/).describe('Current lockRevision from rackbuilder_rack_get. Read again on conflict.'),
  confirmReviewed: z.literal(true).describe('Only after a person has reviewed this exact rack and requested the change.'),
};

registerTool({
  name: 'rackbuilder_rack_lock', module: 'rackbuilder', access: 'write', strictInput: true,
  description: 'Lock a reviewed rack for install only on explicit human instruction. Freezes the reviewed device facts, blocks edits and notifies other Rack Builder editors. Requires edit permission. Check fit, totals.expansion.ok, unplaced equipment and wiring with rackbuilder_rack_get first. Insufficient expansion space prevents a new lock.',
  input: lockInput,
  async handler({ rackId, expectedVersion, expectedLockRevision }, ctx) {
    return rackRequest(async () => {
      const view = await lockRack(rackId, expectedVersion, await actorFor(ctx), { expectedVersion, expectedLockRevision, req: ctx.req });
      await lockNotice(ctx.req, view, true);
      return rackOut(view, true);
    });
  },
});

registerTool({
  name: 'rackbuilder_rack_unlock', module: 'rackbuilder', access: 'write', strictInput: true,
  permitted: p => p.access.rackbuilder === 'manage',
  description: 'Reopen a locked rack for editing only on explicit manager instruction. Requires Rack Builder manage permission. Retains approval history and notifies other editors. Review rackbuilder_rack_get first.',
  input: lockInput,
  async handler({ rackId, expectedVersion, expectedLockRevision }, ctx) {
    return rackRequest(async () => {
      const view = await unlockRack(rackId, { expectedVersion, expectedLockRevision, req: ctx.req });
      await lockNotice(ctx.req, view, false);
      return rackOut(view, true);
    });
  },
});

registerTool({
  name: 'rackbuilder_signal_ports', module: 'rackbuilder', access:'read', strictInput:true,
  description: 'Look up model-specific AV, speaker and control port profiles for rack equipment and room endpoints. Check network for physical Ethernet, WAN, UPS Link and faceplate ports. Inspect drawing names for physical layouts vs connector guides. Where mapped, targets give centered coordinates, sizes and the signal, network, power or reference action. Use roles for alternate jack functions. Includes kit parts, sources, shared channel restrictions and connector notes. An empty list means the port map needs review. Use rackbuilder_rack_get with includeWiring to see actual project connections, network and power.',
  input: { brand:z.string().max(100), model:z.string().max(255), sku:z.string().max(255).optional(), name:z.string().max(255).optional() },
  async handler({brand,model,sku,name}) {
    const items = profiles({brand,model,sku:sku ?? '',name:name ?? '',category:''});
    const network = networkConnectors({brand,model,sku,name});
    return {profiles:items,network:network ?? null,
      drawings:items.map(p=>{
        const unit = {...p,id:'',sourceKey:'',name:p.label};
        const map = portDrawing(unit,network ?? undefined);
        return {label:p.label,part:p.part,drawing:map?.name ?? null,
          ...(map && {width:map.width,height:map.height,targets:map.targets})};
      })};
  },
});

registerTool({
  name: 'rackbuilder_rack_edit_wiring', module: 'rackbuilder', access: 'write', strictInput: true,
  description: 'Edit one unlocked rack connection. First call rackbuilder_rack_get with includeWiring=true and no version. Use the panel deviceId from wiring.panels, not the catalog model ID. Supply change as {deviceId, number, label} to rename a port or outlet (null restores its generated label), or {deviceId, from, to} to move or swap assignments on that panel. For Ethernet, WAN, faceplate or UPS Link use {network:{unit,port},target:{unit,port}} with wiring.network device key and port ID, or switch panel sourceKey and socket-N (including SFP). Choose a free target. A wired Sonos Amp can use its spare Ethernet jack for a compatible player, up to four players without a loop. Use target:null to disconnect. For AV and control, use wiring.signals.units IDs and port IDs with change {terminal:{unit,port},connect:{unit,port},label?,speakerWire?}. Replaces only that terminal’s link. Set a speaker cable on an existing run with {terminal,speakerWire} using its main terminal and AWG/conductor count such as 16/2 or 14/4. Null removes the override. Changing the specification clears the field check. Use connect:null to disconnect. Add a physically confirmed terminal with {unit,fieldPort:{label,kind,direction,face,arc?}} or remove an unused manual port with {unit,fieldPort:null,remove:portId}. Use {deviceId,number,path} for a patch, run, jack, injector, adapter or feed. Use {route:output,input} to confirm a video route, {terminal:output,circuit:{mode,drops,limit?,zone?,role?}} for speakers. Include the first input and every additional drop as {terminal,value?}. Null removes a path, route input or circuit. Use {terminal,inspection:{state,note?}} for planned, landed, tested or review only on actual field evidence. Never guess a route, tap or verification. A replacement clears cable verification. Respect owner and frozenBy. Re-read after conflicts. Returns updated wiring.',
  input: {
    rackId: z.string().guid(),
    expectedVersion: z.number().int().positive(),
    expectedWiringRevision: z.string().regex(/^[0-9a-f]{64}$/),
    change: z.union([wiringLabelSchema, wiringSwapSchema, wiringPathSchema, signalSchema, networkEditSchema]),
  },
  async handler({ rackId, expectedVersion, expectedWiringRevision, change }, ctx) {
    return rackRequest(async () => {
      const current = await getRack(rackId);
      const saved = await saveRack(rackId, expectedVersion, current.doc, await actorFor(ctx), 'ai', change, expectedWiringRevision);
      return { ...rackOut(saved,true), floorLinks:await floorLinksFor(saved,ctx.principal) };
    });
  },
});

registerTool({
  name: 'rackbuilder_rack_create_from_job',
  module: 'rackbuilder',
  access: 'write',
  description: `Create an unlocked draft at the specified size. Check notPlaced and rack.totals.expansion after shelves, panels and cooling. A shortage needs human review before a new install lock. Never substitute a different sold size automatically. Sizes: ${RACK_SIZES.map((s) => s.label).join(', ')}.`,
  input: {
    job: z.string().min(1).max(100).describe('Job id (uuid) or exact job number'),
    size: z.enum(RACK_SIZES.map((s) => s.key) as [string, ...string[]]).describe(`Rack size key: ${RACK_SIZES.map((s) => `${s.key} (${s.label})`).join(', ')}`),
    depthIn: z.number().positive().max(48).optional().describe('Rack depth in inches (default for the size)'),
    name: z.string().trim().min(1).max(200).optional().describe('Rack name, e.g. "Main rack"'),
  },
  async handler({ job, size, depthIn, name }, ctx) {
    const j = await rackRequest(() => resolveJob(job));
    const s = RACK_SIZES.find((x) => x.key === size)!;
    // MCP requests bypass the Rack Builder router's starter-library middleware.
    await seedStarterDevices();
    const { rack, notPlaced } = await createRackFromJob(j.id, { name, heightU: s.heightU, depthIn: depthIn ?? s.depthIn, type: s.type }, await actorFor(ctx));
    const equipment = await jobEquipment(j.id);
    return { rack: rackOut(rack), notPlaced, jobLinesNotInDeviceList: equipment.unmatched,
      note: expansionIssue(rack.totals.expansion) ?? 'Created unlocked for a person to review in Rack Builder and lock for install.' };
  },
});

registerTool({
  name: 'rackbuilder_list_devices',
  module: 'rackbuilder',
  access: 'read',
  description: 'Active device specifications and your favorites. manufacturerSpecs includes public model details, source and lookup status. Filter by exact deviceId, category, favorite or brand/model search. artworkPendingOnly lists unresolved illustrations. powerPendingOnly lists missing operating input. power reports the condition, source and any standby, supply or PoE figure separately from AC watts. Match the exact manufacturer product page and both views before adding artwork. No prices.',
  input: { q: z.string().max(100).optional(), deviceId: z.string().guid().optional(),
    category: z.string().trim().min(1).max(60).optional(), favorite: z.boolean().optional(), artworkPendingOnly: z.boolean().optional(), powerPendingOnly: z.boolean().optional() },
  async handler({ q, deviceId, category, favorite, artworkPendingOnly, powerPendingOnly }, { principal }) {
    const rows = await db.select().from(devices).where(and(eq(devices.archived, false),
      deviceId ? eq(devices.id, deviceId) : undefined, category ? eq(devices.category, category) : undefined));
    const selected = new Set((await db.select({ id: favorites.deviceId }).from(favorites)
      .where(eq(favorites.userId, principal.userId))).map(d => d.id));
    const term = q?.trim().toLowerCase();
    return rows.filter(d => favorite === undefined || selected.has(d.id) === favorite).filter((d) => !term || `${d.manufacturer} ${d.model} ${d.aliases.join(' ')}`.toLowerCase().includes(term))
      .map((d) => ({ id: d.id, favorite: selected.has(d.id), networkPorts: d.networkPorts, rackMountable: d.rackMountable, powerCapacityW: d.powerCapacityW, brand: d.manufacturer, model: d.model, category: d.category, ru: d.ru, width: d.width ?? 'full',
        depthIn: d.depthIn, ...powerFields(d), manufacturerSpecs: d.manufacturerSpecs, weightLb: d.weightLb, poeBudgetW: d.poeBudgetW, poeDrawW: d.poeDrawW, outlets: d.outletCount,
        rackArtwork: rackArtwork({ ...d, isRackItem: true }) }))
      .filter(d => !powerPendingOnly || d.power.needsReview)
      .filter(d => !artworkPendingOnly || d.rackArtwork.status === 'pending');
  },
});

registerTool({
  name: 'rackbuilder_search', module: 'rackbuilder', access: 'read', strictInput: true,
  description: 'Find jobs by customer, name, number or assigned site address and search the latest 500 Rack Builder projects by rack, project, customer or address. Includes unlinked project IDs and revisions. Does not link projects. Page each result group with offset and limit.',
  input: { q: z.string().trim().max(100).optional(), limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).max(100000).optional() },
  async handler({ q, limit = 25, offset = 0 }) {
    const [groups, jobs] = await Promise.all([home(q), searchJobs(q, limit + 1, offset)]);
    const page = <T,>(items: T[], start: number) => ({ items: items.slice(start, start + limit), more: items.length > start + limit });
    const summary = ({ id, name, version, locked }: Awaited<ReturnType<typeof racksForJob>>[number]) =>
      ({ id, name, version, locked: !!locked });
    return {
      jobs: page(jobs, 0),
      linked: page(groups.jobs.map(g => ({ job: g.job, racks: g.racks.map(summary) })), offset),
      unlinked: page(groups.unlinked.map(g => ({ project: g.project, racks: g.racks.map(summary) })), offset),
    };
  },
});

registerTool({
  name: 'rackbuilder_link_project', module: 'rackbuilder', access: 'write', strictInput: true,
  description: 'Link an unlinked Rack Builder project and all its racks to one exact job. Inspect rackbuilder_search first. Pass the unlinked project id, its revision and the job UUID. Never replaces a link. Verify via rackbuilder_rack_list_for_job.',
  input: { projectId: z.string().guid(), expectedRevision: z.number().int().positive(), jobId: z.string().guid() },
  async handler({ projectId, jobId, expectedRevision }) {
    const row = await rackRequest(() => linkProject(projectId, jobId, expectedRevision));
    return { projectId: row.id, jobId: row.coreProjectId, revision: row.revision };
  },
});

registerTool({
  name: 'rackbuilder_rack_history', module: 'rackbuilder', access: 'read', strictInput: true,
  description: 'List saved versions, authors, bot edits and install approvals. To compare two saved versions supply compare with from and to version numbers. Compare placement IDs, schedules and checks. Add includeWiring to compare labels and assignments.',
  input: { rackId: z.string().guid(), compare: z.object({ from: z.number().int().positive(), to: z.number().int().positive(),
    includeWiring: z.boolean().optional() }).strict().optional() },
  async handler({ rackId, compare }) {
    return rackRequest(async () => {
      const history = await versions(rackId);
      if (!compare) return { rackId, history };
      const [before, after] = await Promise.all([getRack(rackId, compare.from), getRack(rackId, compare.to)]);
      return { rackId, history, before: rackOut(before, compare.includeWiring), after: rackOut(after, compare.includeWiring) };
    });
  },
});

registerTool({
  name: 'rackbuilder_settings', module: 'rackbuilder', access: 'read', strictInput: true,
  description: 'Read effective Rack Builder settings including cameraCat6Color, accessPointCat6Color and available sizes. Empty or absent colors mean plain Cat6. Optional preview checks spare space only. Reserve at least 20% of total U rounded up and at least 2U. Stricter settings apply. Check the actual layout, ventilation and physical fit separately.',
  input: {
    preview: z.strictObject({
      heightU: z.number().int().min(1).max(100).describe('Total rack height in U'),
      occupiedU: z.number().int().min(0).max(100).describe('Unique units needed for equipment, shelves, panels and cooling combined'),
    }).optional(),
  },
  async handler({ preview }) {
    const settings = await getSettings();
    return { settings, sizes: RACK_SIZES,
      ...(preview && { expansion: rackExpansion(preview.heightU, preview.occupiedU, settings) }) };
  },
});

registerTool({
  name: 'rackbuilder_add_favorite', module: 'rackbuilder', access: 'write', strictInput: true,
  description: 'Add an active device to the token owner’s Rack Builder favorites. Repeating the same request leaves one favorite. Verify with rackbuilder_list_devices.',
  input: { deviceId: z.string().guid() },
  async handler({ deviceId }, { principal }) {
    await rackRequest(() => addFavorite(principal.userId, deviceId));
    return { deviceId, favorite: true };
  },
});
