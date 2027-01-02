import { networkPeer, networkReservations, connectNetwork, editNetwork, type NetworkEdit } from '@shared/network-ports';
import { panelSockets } from '@shared/rack-wiring';
import { circuitIssue } from '@shared/signal-circuit';
import { routeIssue } from '@shared/signal-routing';
import { changeSignals } from './signals';
import { rackPortEvidence } from './signal-evidence';
import { localSignals, ownedSignals, projectSignals, protectConnections, type PeerSignals } from './project-signals';
import { editWiringPath, pathProblem, type WiringPathEdit } from '@shared/wiring-paths';
import type { SignalChange } from '@shared/signal-types';
import { powerFields } from '@shared/rack-power';
// Racks (D-42, plan 5.10): create from a job, autosave with automatic version history, restore, lock for install.
// Used by the HTTP routes and the bot tools, so both follow the same rules.
//
// Versions: every save goes to the server. A person's saves within 30 minutes update their own latest version in
// place; anything else (another person, a bot, a restore, a version that was ever locked, or later) starts a new
// version. Older versions are read-only history. "Locked for install" is the old approval: a rack is locked when its
// approved version is its current version; the lock's who/when is that version's approved_at / approved_by_id, so
// racks approved in the old app show as locked.
import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { rackArtwork } from '@shared/rack-art';
import { z } from 'zod';
import { users } from '@shared/schema';
import type { Request } from 'express';
import { audit } from '../../core/audit';
import {
  autoArrange, expansionIssue, DEFAULT_SETTINGS, CAT6_COLORS, RACK_GROUPS, BUILTIN_ACCESSORIES, recommendRackSize, RACK_SIZES, rackChecks, rackTotals, type Check, type DeviceSpec, type RackDoc, type RackSettings, type Totals,
} from '@shared/rackbuilder-rules';
import { MIN_RESERVE_PERCENT, MIN_RESERVE_U, placementSettings, ventCounts } from '@shared/rack-placement';
import { db, devices, projects, projectRacks, rackStandards, rackVersions } from '../db';
import { WIRING_LABEL_MAX, editWiringLabel, planWiring, swapWiring, type WiringLabelEdit, type WiringPlan, type WiringSwap } from '@shared/rack-wiring';
import { reconcileInventory } from '@shared/rack-inventory';
import { catalogProducts } from './products';
import { InputError } from './proposal-common';
import { equipmentInRoom, rackLocations, getJob, jobEquipment, jobsByIds, type JobInfo, type JobEquipment } from './job-link';

export type Actor = { id: string; email: string };
type Device = typeof devices.$inferSelect;
type Rack = typeof projectRacks.$inferSelect;
type Version = typeof rackVersions.$inferSelect;
type Project = typeof projects.$inferSelect;

/** What a version keeps of each device (no prices). Same shape as the snapshots saved by the old app. */
export type Snapshot = Omit<Device, 'manufacturerSpecs' | 'createdAt' | 'updatedAt' | 'msrp' | 'dealerCost' | 'aliases' | 'manufacturer' | 'category'> &
  { manufacturer: string | null; category: string | null; power?: DeviceSpec['power']; portEvidence?: import('@shared/signal-types').PortEvidence; missing: boolean };

export const toSnapshot = (d: Device): Snapshot => {
  const { manufacturerSpecs: _spec, createdAt: _c, updatedAt: _u, msrp: _m, dealerCost: _d, aliases: _a, ...fields } = d;
  return { ...fields, ...powerFields(d), ...rackPortEvidence(d.manufacturerSpecs), missing: false };
};
const missingSnapshot = (id: string, name: string): Snapshot => ({
  id, manufacturer: null, model: name, category: null, missing: true, ru: null, width: null, depthIn: null, weightLb: null, watts: null,
  btuOverride: null, poeDrawW: null, poeBudgetW: null, networkPorts: null, powerCapacityW: null, outletCount: null, rackMountable: null,
  requiredRackKit: null, productUrl: null, artworkUrl: null, artworkProvenance: null, notes: null, verified: false, archived: true,
});

const LOCKED = 'This rack is locked for install. Ask a manager to unlock it before changing it.';
const STALE = 'Someone else changed this rack. The latest version has been loaded.';
const SESSION_MS = 30 * 60 * 1000;
const missing = () => new InputError('Rack not found', 404);

const networkEnd = z.object({unit:z.string().min(1).max(384), port:z.string().min(1).max(64)}).strict();
export const networkEditSchema = z.object({network:networkEnd, target:networkEnd.nullable()}).strict();
export const wiringSwapSchema = z.object({ deviceId: z.string().min(1).max(100), from: z.number().int().positive(), to: z.number().int().positive() }).strict();
export const wiringLabelSchema = z.object({
  deviceId: z.string().min(1).max(100),
  number: z.number().int().positive(),
  label: z.string().trim().min(1).max(WIRING_LABEL_MAX).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u, 'Use one line of text').nullable(),
}).strict();

// A human autosave can change the document and connections without advancing the version.
// Compare the reviewed wiring and rack under the same row lock used by the editor.
export function wiringRevision(doc: RackDoc, wiring: WiringPlan) {
  return createHash('sha256').update(JSON.stringify([doc, wiring.panels, wiring.signals, wiring.network, wiring.networkClients, wiring.cat6Colors])).digest('hex');
}

export const rackDocSchema = z.object({
  version: z.literal(1),
  isSample: z.boolean().optional(),
  rack: z.object({
    location: z.string().trim().min(1).max(200).optional(),
    primary: z.boolean().optional(),
    wattBoxDisplay: z.boolean().optional(),
    id: z.string().min(1).max(100),
    name: z.string().trim().min(1).max(200),
    heightU: z.number().int().min(1).max(100),
    depthIn: z.number().positive().max(100),
    type: z.enum(['wall', 'floor', 'swing']),
  }).strict(),
  devices: z.array(z.object({
    id: z.string().min(1).max(100),
    modelId: z.string().min(1).max(100),
    name: z.string().min(1).max(200),
    spareVent: z.literal(true).optional(),
    uBottom: z.number().int().min(1).max(100),
    side: z.enum(['left', 'right']).optional(),
    face: z.enum(['front', 'rear']).optional(),
    groupId: z.string().min(1).max(100).optional(),
    shelfId: z.string().min(1).max(100).optional(),
    sourceKey: z.string().min(1).max(255).refine(key => !key.startsWith('placement:')).optional(),
  }).strict()).max(300).refine(items => {
    const keys = items.flatMap(d => d.sourceKey ? [d.sourceKey] : []);
    return new Set(items.map(p => p.id)).size === items.length && new Set(keys).size === keys.length;
  }, 'Duplicate device or project unit'),
}).strict();

// ---------- settings (the two simple rack rules) ----------

export const STANDARDS_ID = '00000000-0000-4000-8000-000000000002';
export async function getSettings(): Promise<RackSettings> {
  const [s] = await db.select().from(rackStandards).where(eq(rackStandards.id, STANDARDS_ID));
  const configured = s ? { ...s.placementRules, ventGapU: s.ventilationGapU, heavyThresholdLb: s.heavyThresholdLb } : DEFAULT_SETTINGS;
  const { reservePercent, reserveMinU } = placementSettings(configured);
  return { ...configured, reservePercent, reserveMinU };
}
export const settingsSchema = z.object({
  ventGapU: z.number().int().min(0).max(4),
  heavyThresholdLb: z.number().min(1).max(500),
  reservePercent: z.number().int().min(MIN_RESERVE_PERCENT).max(30).optional(),
  reserveMinU: z.number().int().min(MIN_RESERVE_U).max(12).optional(),
  cameraCat6Color: z.enum(CAT6_COLORS).optional(),
  accessPointCat6Color: z.enum(CAT6_COLORS).optional(),
  spacingU: z.number().int().min(0).max(2).optional(),
  receiverShelfU: z.number().int().min(1).max(2).optional(),
  brandPanel: z.boolean().optional(),
  wattBoxDisplay: z.boolean().optional(),
  groupOrder: z.array(z.enum(RACK_GROUPS)).length(RACK_GROUPS.length).refine(v => new Set(v).size === RACK_GROUPS.length).optional(),
}).strict();
export async function saveSettings(input: RackSettings): Promise<RackSettings> {
  await db.insert(rackStandards).values({ id: STANDARDS_ID }).onConflictDoNothing();
  const { ventGapU, heavyThresholdLb, ...placementRules } = { ...await getSettings(), ...input };
  await db.update(rackStandards).set({ placementRules, ventilationGapU: ventGapU, heavyThresholdLb, updatedAt: new Date() })
    .where(eq(rackStandards.id, STANDARDS_ID));
  return getSettings();
}

// ---------- specs ----------

export async function liveSnapshots(ids: string[]): Promise<Map<string, Snapshot>> {
  const valid = [...new Set(ids)].filter((id) => z.string().guid().safeParse(id).success);
  const rows = valid.length ? await db.select().from(devices).where(inArray(devices.id, valid)) : [];
  const result = new Map(rows.map((d) => [d.id, toSnapshot(d)]));
  for (const d of BUILTIN_ACCESSORIES) if (valid.includes(d.id)) {
    result.set(d.id, { ...missingSnapshot(d.id, d.model), ...d, ...powerFields(d), missing: false, archived: false });
  }
  const products = await catalogProducts(valid.filter(id => !result.has(id)));
  for (const d of products) result.set(d.id, { ...missingSnapshot(d.id, d.model), ...d, missing: false });
  return result;
}

/**
 * The device facts for a rack: an unlocked current rack uses today's device list (a corrected size fixes every
 * rack still being designed); a locked or older version uses what was captured when it was saved.
 */
async function specsFor(doc: RackDoc, captured: Snapshot[], useLive: boolean): Promise<Snapshot[]> {
  const ids = [...new Set(doc.devices.map((d) => d.modelId))];
  const old = new Map(captured.map((s) => [s.id, s]));
  const live = useLive || ids.some((id) => !old.has(id)) ? await liveSnapshots(ids) : new Map<string, Snapshot>();
  return ids.map((id) => (useLive ? live.get(id) ?? old.get(id) : old.get(id) ?? live.get(id))
    ?? missingSnapshot(id, doc.devices.find((d) => d.modelId === id)!.name));
}
export const specMap = (specs: Snapshot[]) =>
  new Map<string, DeviceSpec>(specs.filter((s) => !s.missing).map((s) => [s.id, { ...s, model: s.model }]));

// ---------- reading ----------

export interface LockInfo { at: string; byId: string | null; byName: string | null; version: number }
export interface RackSummary {
  id: string; projectId: string; name: string; heightU: number; depthIn: number; type: string; version: number;
  deviceCount: number; ruUsed: number; locked: LockInfo | null; savedAt: string; savedBy: string;
}
export interface RackView {
  id: string;
  version: number;
  viewingVersion: number;
  doc: RackDoc;
  specs: Snapshot[];
  wiring: WiringPlan;
  wiringRevision: string;
  equipment?: JobEquipment;
  totals: Totals;
  checks: Check[];
  settings: RackSettings;
  locked: LockInfo | null;
  lockRevision?: string;
  job: JobInfo | null;
  project: { id: string; name: string; clientName: string; jobAddress: string; dtoolsProjectNumber: string | null; coreProjectId: string | null };
  savedAt: string;
  savedBy: string;
}

async function userNames(ids: (string | null)[]) {
  const unique = [...new Set(ids.filter((v): v is string => !!v))];
  const rows = unique.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, unique)) : [];
  return new Map(rows.map((r) => [r.id, r.name]));
}
const isLocked = (rack: Rack) => rack.approvedVersion != null && rack.approvedVersion === rack.currentVersion;
function lockOf(rack: Rack, head: Version, names: Map<string, string>): LockInfo | null {
  if (!isLocked(rack)) return null;
  return { at: (head.approvedAt ?? head.createdAt).toISOString(), byId: head.approvedById, byName: head.approvedById ? names.get(head.approvedById) ?? null : null, version: head.version };
}
function ruUsed(totals: unknown) {
  const t = (totals ?? {}) as { ruUsed?: number; knownRu?: number };
  return t.ruUsed ?? t.knownRu ?? 0;
}

async function head(rack: Rack) {
  const [v] = await db.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
  if (!v) throw new Error('Rack head missing');
  return v;
}

export async function summaries(projectIds: string[]): Promise<Map<string, RackSummary[]>> {
  const out = new Map<string, RackSummary[]>();
  if (!projectIds.length) return out;
  const rows = await db.select({ rack: projectRacks, head: rackVersions }).from(projectRacks)
    .innerJoin(rackVersions, and(eq(rackVersions.rackId, projectRacks.id), eq(rackVersions.version, projectRacks.currentVersion)))
    .where(inArray(projectRacks.projectId, projectIds));
  const names = await userNames(rows.map((r) => r.head.approvedById));
  for (const { rack, head: v } of rows) {
    const doc = v.doc as RackDoc;
    const list = out.get(rack.projectId) ?? [];
    list.push({
      id: rack.id, projectId: rack.projectId, name: doc.rack.name, heightU: doc.rack.heightU, depthIn: doc.rack.depthIn, type: doc.rack.type,
      version: rack.currentVersion, deviceCount: doc.devices.length, ruUsed: ruUsed(v.totals), locked: lockOf(rack, v, names),
      savedAt: v.createdAt.toISOString(), savedBy: v.actorEmail,
    });
    out.set(rack.projectId, list);
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return out;
}

async function activeRack(id: string) {
  const [row] = await db.select({ rack: projectRacks, project: projects }).from(projectRacks)
    .innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .where(and(eq(projectRacks.id, id), eq(projects.archived, false)));
  return row;
}

// Autosave may edit in place. The last approval stays on the version even after unlocking,
// so a stale request cannot re-lock an intentionally reopened rack or undo a later approval.
function lockRevision(rack: Rack, project: Project, head: Version, specs: Snapshot[], wiring: WiringPlan, settings: RackSettings) {
  return createHash('sha256').update(JSON.stringify([
    rack.id, rack.currentVersion, project.id, project.coreProjectId, rack.approvedVersion, head.approvedAt,
    head.approvedById, head.doc, head.wiring, specs, wiring, settings,
  ])).digest('hex');
}

export async function getRack(id: string, version?: number): Promise<RackView> {
  const row = await activeRack(id);
  if (!row) throw missing();
  const { rack, project } = row;
  const current = await head(rack);
  let shown = current;
  if (version !== undefined && version !== rack.currentVersion) {
    const [v] = await db.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, version)));
    if (!v) throw new InputError('Version not found', 404);
    shown = v;
  }
  const doc = shown.doc as RackDoc;
  const locked = isLocked(rack);
  const specs = await specsFor(doc, shown.deviceSnapshots as Snapshot[], shown === current && !locked);
  const settings = await getSettings();
  const map = specMap(specs);
  const names = await userNames([current.approvedById]);
  const job = project.coreProjectId ? await jobEquipment(project.coreProjectId) : undefined;
  const equipment = job && equipmentInRoom(job, doc.rack);
  const frozen = shown !== current || locked;
  const wiring = frozen ? shown.wiring ?? planWiring(doc, map, []) :
    wiringFor(settings, doc, map, equipment, shown.wiring, id, await peerSignals(id, project.coreProjectId, job));
  return {
    id: rack.id, version: rack.currentVersion, viewingVersion: shown.version, doc, specs, wiring, equipment, wiringRevision:wiringRevision(doc,wiring),
    totals: rackTotals(doc, map, wiring, settings), checks: rackChecks(doc, map, settings), settings,
    locked: lockOf(rack, current, names),
    ...(shown === current && { lockRevision: lockRevision(rack, project, current, specs, wiring, settings) }),
    job: project.coreProjectId ? await getJob(project.coreProjectId) : null,
    project: { id: project.id, name: project.name, clientName: project.clientName, jobAddress: project.jobAddress,
      dtoolsProjectNumber: project.dtoolsProjectNumber, coreProjectId: project.coreProjectId },
    savedAt: shown.createdAt.toISOString(), savedBy: shown.actorEmail,
  };
}

export async function versions(id: string) {
  const row = await activeRack(id);
  if (!row) throw missing();
  const rows = await db.select().from(rackVersions).where(eq(rackVersions.rackId, id)).orderBy(desc(rackVersions.version));
  const names = await userNames([...rows.map((v) => v.approvedById), ...rows.map((v) => v.actorId)]);
  return rows.map((v) => ({
    version: v.version, savedAt: v.createdAt.toISOString(), savedBy: (v.actorId && names.get(v.actorId)) || v.actorEmail, byBot: v.source === 'ai',
    deviceCount: (v.doc as RackDoc).devices.length, name: (v.doc as RackDoc).rack.name, current: v.version === row.rack.currentVersion,
    lockedForInstall: v.approvedAt ? { at: v.approvedAt.toISOString(), byName: v.approvedById ? names.get(v.approvedById) ?? null : null } : null,
  }));
}

// ---------- jobs ----------

export async function racksForJob(coreProjectId: string) {
  const projs = await db.select().from(projects).where(and(eq(projects.coreProjectId, coreProjectId), eq(projects.archived, false)));
  const byProject = await summaries(projs.map((p) => p.id));
  return projs.flatMap((p) => byProject.get(p.id) ?? []).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The job's Rack Builder project (made on first rack, named after the job). */
async function projectForJob(job: JobInfo, tx: Parameters<Parameters<typeof db.transaction>[0]>[0]): Promise<Project> {
  const [existing] = await tx.select().from(projects)
    .where(and(eq(projects.coreProjectId, job.id), eq(projects.archived, false))).orderBy(projects.createdAt).limit(1);
  if (existing) return existing;
  const [p] = await tx.insert(projects).values({
    name: job.name, clientName: job.customerName ?? job.name, jobAddress: job.address ?? '', dtoolsProjectNumber: job.number,
    coreProjectId: job.id,
  }).returning();
  return p!;
}

export const newRackSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  heightU: z.number().int().min(1).max(60),
  depthIn: z.number().positive().max(48),
  type: z.enum(['wall', 'floor', 'swing']),
}).strict();

function persistable(doc: RackDoc, specs: Snapshot[], settings: RackSettings) {
  const map = specMap(specs);
  const totals = rackTotals(doc, map, undefined, settings);
  const checks = rackChecks(doc, map, settings);
  const findings = checks.flatMap((c) => c.problems.map((p) => ({ severity: c.key === 'fits' ? 'error' : 'warning', code: c.key, message: p.message, placementIds: p.placementIds })));
  const shortage = expansionIssue(totals.expansion);
  return {
    totals, unverifiedDraft: !checks[0]!.ok || !totals.expansion.ok,
    findings: shortage ? [...findings, { code: 'expansion', severity: 'error', message: shortage, placementIds: [] }] : findings,
  };
}

export function wiringInventory(doc: RackDoc, job?: JobEquipment) {
  const lines = job?.lines ?? [];
  const { placements, remaining } = reconcileInventory(lines, doc.devices);
  const missing = new Set([...remaining.values()].flat());
  const endpoints = job?.endpoints.filter(e => !missing.has(e.sourceKey)) ?? [];
  return { lines, placements, remaining, endpoints };
}

// Only current heads of explicitly linked, active racks in THIS job can contribute
// terminals. Read live facts once for all editable racks. Locked copies stay frozen.
type LoadedPeer = PeerSignals & { stamp: string; runs: string[] };
const runKey = (label: string) => label.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const explicitRuns = (wiring?: WiringPlan | null) => wiring?.panels.flatMap(p =>
  panelSockets(p).flatMap(s => s.path?.run ? [runKey(s.path.run)] : [])) ?? [];
function checkRuns(peers: LoadedPeer[], plan: WiringPlan) {
  const runs = new Set(explicitRuns(plan));
  const conflict = peers.find(p => p.runs.some(r => runs.has(r)));
  if (conflict) throw new InputError('That cable run is already recorded on ' + conflict.rack.name + '. Check the run label.', 409);
}

const stamp = sql<string>`${projectRacks}.xmin::text || ':' || ${rackVersions}.xmin::text`;
const activePeers = (rackId: string, jobId: string) =>
  and(eq(projects.coreProjectId, jobId), eq(projects.archived, false), ne(projectRacks.id, rackId));
const currentHead = and(eq(rackVersions.rackId, projectRacks.id), eq(rackVersions.version, projectRacks.currentVersion));

async function peerSignals(rackId: string, jobId: string | null, job?: JobEquipment): Promise<LoadedPeer[]> {
  if (!jobId) return [];
  const rows = await db.select({ rack: projectRacks, stamp, doc: rackVersions.doc, specs: rackVersions.deviceSnapshots,
    wiring: rackVersions.wiring }).from(projectRacks)
    .innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .innerJoin(rackVersions, currentHead)
    .where(activePeers(rackId, jobId)).orderBy(projectRacks.id);
  if (!rows.length) return [];
  const live = await liveSnapshots(rows.flatMap(row => isLocked(row.rack) ? [] : (row.doc as RackDoc).devices.map(d => d.modelId)));
  return rows.map(row => {
    const doc = row.doc as RackDoc;
    const rack = { id: row.rack.id, name: doc.rack.name, locked: isLocked(row.rack) };
    const previous = row.wiring?.signals;
    const runs = explicitRuns(row.wiring);
    if (rack.locked) return { rack, runs, stamp: row.stamp, signals: ownedSignals(rack.id, previous) };
    const { placements, endpoints } = wiringInventory(doc, job && equipmentInRoom(job, doc.rack));
    const specs = specMap((row.specs as Snapshot[]).map(s => live.get(s.id) ?? s));
    for (const d of placements) {
      const spec = live.get(d.modelId);
      if (spec) specs.set(d.modelId, spec);
    }
    return { rack, runs, stamp: row.stamp, signals: localSignals(rack.id, placements, specs, endpoints, previous) };
  });
}

// Read catalog facts before entering the write transaction. A blocking job lock
// must never occupy the last connection while waiting for another one. Verify the
// exact rows, including in-place autosaves, after acquiring that lock.
async function assertPeers(tx: Pick<typeof db, 'select'>, id: string, jobId: string | null, peers: LoadedPeer[]) {
  if (!jobId) return;
  const heads = await tx.select({ id: projectRacks.id, stamp }).from(projectRacks)
    .innerJoin(projects, eq(projects.id, projectRacks.projectId))
    .innerJoin(rackVersions, currentHead)
    .where(activePeers(id, jobId)).orderBy(projectRacks.id);
  if (heads.length !== peers.length || heads.some((h, i) => peers[i]?.rack.id !== h.id || peers[i]?.stamp !== h.stamp))
    throw new InputError('Another rack on this job changed. Review the latest wiring before editing.', 409);
}

export function wiringFor(settings: RackSettings, doc: RackDoc, specs: Map<string, DeviceSpec>, job?: JobEquipment, previous?: WiringPlan | null,
                   rackId = doc.rack.id, peers: PeerSignals[] = []) {
  const { lines, placements, remaining, endpoints } = wiringInventory(doc, job);
  const inventory = { ...doc, devices: placements };
  const plan = planWiring(inventory, specs, endpoints, previous ?? undefined, networkReservations(previous));
  connectNetwork(plan,inventory,specs,endpoints,previous);
  const review = [...(job?.review ?? [])];
  plan.signals = projectSignals(localSignals(rackId, placements, specs, endpoints, previous?.signals), peers, review);
  const signals = plan.signals;
  if (job?.speakerWires?.length) signals.speakerWires = job.speakerWires;
  if (settings.cameraCat6Color || settings.accessPointCat6Color) {
    plan.cat6Colors = {
      ...(settings.cameraCat6Color && {camera:settings.cameraCat6Color}),
      ...(settings.accessPointCat6Color && {accessPoint:settings.accessPointCat6Color}),
    };
  }
  const broken = signals.links.filter(l => l.issue || l.inspection?.state === 'review' || circuitIssue(signals,l)).length;
  const stale = signals.routes?.filter(r => routeIssue(signals,r)).length;
  if (stale) review.push('Check video routing in Schematic before installation.');
  if (broken) review.push('Check ' + broken + ' signal connections in Schematic before installation.');
  for (const id of new Set(placements.map(p => p.modelId))) {
    const d = specs.get(id);
    if (d && rackArtwork({ ...d, isRackItem: true }).status === 'pending')
      review.push('Illustration pending for ' + [d.manufacturer, d.model].filter(Boolean).join(' ') + '. Check the model and product photos.');
  }
  const positions = new Map(placements.map(p => [p.id, p.uBottom]));
  for (const p of placements) if (p.shelfId && positions.get(p.shelfId) !== p.uBottom) {
    review.push('U' + p.uBottom + ' – verify independent support and cooling for upper shelf devices before installation.');
  }
  const accessories = new Map<string, number>();
  for (const p of placements) if (!p.sourceKey && p.id.startsWith('accessory-'))
    accessories.set(p.name, (accessories.get(p.name) ?? 0) + 1);
  const frame = job?.enclosures.length === 1 ? job.enclosures[0] : undefined;
  if (frame?.included && frame.heightU === doc.rack.heightU && frame.type === doc.rack.type) {
    for (const name of ['Strong SR-VENT-2U', 'Strong SR-SHELF-FIXED-2U']) {
      const net = (accessories.get(name) ?? 0) - frame.included;
      if (net > 0) accessories.set(name, net);
      else accessories.delete(name);
    }
  }
  if (accessories.size) review.push('Confirm additional hardware — ' +
    [...accessories].map(([name, n]) => n + ' × ' + name).join(', '));
  if (lines.length) for (const l of lines) {
    const n = remaining.get(l.itemId)?.length;
    if (n) review.push(n + ' × ' + l.name + (l.location ? ' – ' + l.location : '') + (l.device?.ru ? ' not placed' : ' needs a rack height'));
  }
  if (job) {
    const active = new Set(job.endpoints.map(e => e.sourceKey));
    for (const p of placements) if (p.sourceKey && !active.has(p.sourceKey)) review.push(p.name + ' is no longer on this job.');
  }
  if (job?.enclosures.length === 1 && job.enclosures[0]!.heightU !== doc.rack.heightU)
    review.push('Job specifies a ' + job.enclosures[0]!.heightU + 'U rack. Confirm the proposed size.');
  return { ...plan, warnings: [...new Set([...review, ...plan.warnings])] };
}

export async function createRack(coreProjectId: string, input: z.infer<typeof newRackSchema>, actor: Actor | null,
  opts: { devices?: RackDoc['devices']; source?: 'person' | 'ai' } = {}) {
  const equipment = await jobEquipment(coreProjectId);
  const [doc] = await prepareRacks(coreProjectId, [{ rack: input, devices: opts.devices ?? [], equipment }]);
  const id = await insertRacks(coreProjectId, [doc!], actor, opts.source ?? 'person');
  return getRack(id);
}

type RackPlan = { rack: z.infer<typeof newRackSchema> & { location?: string; primary?: boolean }; devices: RackDoc['devices']; equipment: JobEquipment };
async function prepareRacks(coreProjectId: string, plans: RackPlan[]) {
  const settings = await getSettings();
  const existing = await racksForJob(coreProjectId);
  const rows = [];
  for (const { rack, devices, equipment } of plans) {
    const doc: RackDoc = {
      version: 1,
      rack: { wattBoxDisplay: false, ...rack, id: randomUUID(), name: rack.name ?? `Rack ${existing.length + rows.length + 1}` },
      devices,
    };
    const specs = await specsFor(doc, [], true);
    const wiring = wiringFor(settings, doc, specMap(specs), equipment);
    rows.push({ doc, deviceSnapshots: specs, ...persistable(doc, specs, settings), wiring });
  }
  return rows;
}

async function insertRacks(coreProjectId: string, rows: Awaited<ReturnType<typeof prepareRacks>>, actor: Actor | null, source: 'ai' | 'person') {
  const job = await getJob(coreProjectId);
  if (!job) throw new InputError('Job not found', 404);
  const createdId = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${coreProjectId}, 27))`);
    if (!actor) {
      const [prior] = await tx.select({ id: projectRacks.id }).from(projectRacks)
        .innerJoin(projects, eq(projectRacks.projectId, projects.id))
        .where(and(eq(projects.coreProjectId, job.id), eq(projects.archived, false))).limit(1);
      if (prior) return prior.id;
    }
    const project = await projectForJob(job, tx);
    for (const row of rows) {
      const id = row.doc.rack.id;
      await tx.insert(projectRacks).values({ id, projectId: project.id });
      await tx.insert(rackVersions).values({
        rackId: id, version: 1, ...row, source, actorId: actor?.id ?? null, actorEmail: actor?.email ?? 'Rack automation',
      });
    }
    await tx.update(projects).set({ updatedAt: new Date(), revision: project.revision + 1 }).where(eq(projects.id, project.id));
    return rows[0]!.doc.rack.id;
  });
  return createdId;
}

// ---------- saving ----------

async function lockedRow(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: string) {
  const [rack] = await tx.select().from(projectRacks).where(eq(projectRacks.id, id)).for('update');
  if (!rack) throw missing();
  const [linked] = await tx.select({ jobId: projects.coreProjectId }).from(projects).where(eq(projects.id, rack.projectId));
  // Two separate rack rows may target one physical room socket. Serialize the
  // read/validate/write cycle by job, using the same lock as rack creation.
  if (linked?.jobId) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${linked.jobId}, 27))`);
  const [project] = await tx.select().from(projects).where(and(eq(projects.id, rack.projectId), eq(projects.archived, false))).for('update');
  if (!project) throw missing();
  if (project.coreProjectId !== linked?.jobId) throw new InputError(STALE, 409);
  const [v] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
  if (!v) throw new Error('Rack head missing');
  return { rack, project, head: v };
}

/** Autosave: a person's save within their 30-minute session updates their latest version; otherwise a new version. */
export async function saveRack(id: string, expectedVersion: number, doc: RackDoc, actor: Actor, source: 'person' | 'ai' = 'person', change?: WiringSwap | WiringLabelEdit | WiringPathEdit | SignalChange | NetworkEdit, expectedWiringRevision?: string, reviewed?: RackView) {
  const settings = await getSettings();
  const current = await activeRack(id);
  if (!current) throw missing();
  const job = current.project.coreProjectId ? await jobEquipment(current.project.coreProjectId) : undefined;
  const equipment = job && equipmentInRoom(job, doc.rack);
  const specs = await specsFor(doc, [], true);
  const saved = persistable(doc, specs, settings);
  const peers = await peerSignals(id, current.project.coreProjectId, job);
  await db.transaction(async (tx) => {
    const { rack, project, head: v } = await lockedRow(tx, id);
    if (isLocked(rack)) throw new InputError(LOCKED, 409);
    if (expectedVersion !== rack.currentVersion) throw new InputError(STALE, 409);
    if (current.project.coreProjectId !== project.coreProjectId) throw new InputError(STALE, 409);
    await assertPeers(tx, id, project.coreProjectId, peers);
    if (reviewed && reviewed.lockRevision !== lockRevision(rack, project, v, reviewed.specs, reviewed.wiring, settings))
      throw new InputError(STALE, 409);
    const generated = wiringFor(settings, doc, specMap(specs), equipment, v.wiring, id, peers);
    if (expectedWiringRevision !== undefined &&
        (JSON.stringify(rackDocSchema.parse(v.doc)) !== JSON.stringify(rackDocSchema.parse(doc)) ||
          wiringRevision(v.doc as RackDoc, generated) !== expectedWiringRevision)) {
      throw new InputError('The rack or wiring changed. Read the current wiring before editing.', 409);
    }
    let wiring: WiringPlan | null = generated;
    if (change && 'network' in change) {
      if (!expectedWiringRevision) throw new InputError('Reopen wiring before editing.',409);
      const edited = editNetwork(generated,change);
      if (!edited) throw new InputError('Check port availability, cable type and PoE requirements.',409);
      wiring = wiringFor(settings, doc,specMap(specs),equipment,edited,id,peers);
      const peer = networkPeer(wiring,change.network);
      if (peer?.unit!==change.target?.unit || peer?.port!==change.target?.port)
        throw new InputError('This cable conflicts with the current plan. Review both ends.',409);
      checkRuns(peers,wiring);
    } else if (change && 'path' in change) {
      if (!expectedWiringRevision) throw new InputError('Reopen wiring before editing.',409);
      wiring = editWiringPath(generated, change);
      if (!wiring) throw new InputError(pathProblem(generated, change) ?? 'Check the wiring path and occupied patch positions.', 409);
      checkRuns(peers, wiring);
    } else if (change && ('terminal' in change || 'fieldPort' in change || 'route' in change)) {
      if (!expectedWiringRevision) throw new InputError('Reopen wiring before editing.',409);
      const signals = generated.signals && changeSignals(generated.signals, change, actor);
      if (!signals) throw new InputError('Check the port label, direction, available channels and existing connections.',409);
      wiring = wiringFor(settings, doc, specMap(specs), equipment, { ...generated, signals }, id, peers);
    } else if (change) wiring = 'label' in change ? editWiringLabel(generated, change) : swapWiring(generated, change);
    if (!wiring) throw new InputError(change && 'label' in change
      ? 'That outlet or port is no longer available.'
      : 'That connection cannot be moved to the selected socket.', 409);
    if (peers.some(p => p.rack.locked)) {
      const before = v.doc as RackDoc;
      const previous = wiringFor(settings, before, specMap(v.deviceSnapshots as Snapshot[]), job && equipmentInRoom(job, before.rack), v.wiring, id, peers);
      protectConnections(previous.signals!, wiring.signals!);
    }
    const sameSession = source === 'person' && v.source === 'person' && v.actorId === actor.id && !v.approvedAt &&
      Date.now() - v.createdAt.getTime() < SESSION_MS;
    if (sameSession) {
      await tx.update(rackVersions).set({ doc, deviceSnapshots: specs, ...saved, wiring }).where(eq(rackVersions.id, v.id));
    } else {
      await tx.insert(rackVersions).values({ rackId: rack.id, version: rack.currentVersion + 1, doc, deviceSnapshots: specs, ...saved,
        wiring, source, actorId: actor.id, actorEmail: actor.email });
      await tx.update(projectRacks).set({ currentVersion: rack.currentVersion + 1 }).where(eq(projectRacks.id, rack.id));
    }
    await tx.update(projects).set({ updatedAt: new Date(), revision: project.revision + 1 }).where(eq(projects.id, project.id));
  });
  return getRack(id);
}

/** Restore an older version: it becomes a new current version (the history stays). */
export async function restoreRack(id: string, version: number, expectedVersion: number, actor: Actor) {
  const [old] = await db.select().from(rackVersions).where(and(eq(rackVersions.rackId, id), eq(rackVersions.version, version)));
  if (!old) throw new InputError('Version not found', 404);
  const doc = rackDocSchema.parse(old.doc) as RackDoc;
  const settings = await getSettings();
  const specs = await specsFor(doc, old.deviceSnapshots as Snapshot[], true);
  const saved = persistable(doc, specs, settings);
  const row = await activeRack(id);
  if (!row) throw missing();
  const jobId = row.project.coreProjectId;
  const job = jobId ? await jobEquipment(jobId) : undefined;
  const peers = await peerSignals(id, jobId, job);
  await db.transaction(async (tx) => {
    const { rack, project, head: current } = await lockedRow(tx, id);
    if (isLocked(rack)) throw new InputError(LOCKED, 409);
    if (expectedVersion !== rack.currentVersion) throw new InputError(STALE, 409);
    if (jobId !== project.coreProjectId) throw new InputError(STALE, 409);
    await assertPeers(tx, id, project.coreProjectId, peers);
    const wiring = wiringFor(settings, doc, specMap(specs), job && equipmentInRoom(job, doc.rack), old.wiring, id, peers);
    if (peers.length) {
      checkRuns(peers, wiring);
      const before = current.doc as RackDoc;
      const previous = wiringFor(settings, before, specMap(current.deviceSnapshots as Snapshot[]), job && equipmentInRoom(job, before.rack), current.wiring, id, peers);
      protectConnections(previous.signals!, wiring.signals!);
    }
    await tx.insert(rackVersions).values({ rackId: rack.id, version: rack.currentVersion + 1, doc, deviceSnapshots: specs, ...saved,
      wiring, source: 'person', actorId: actor.id, actorEmail: actor.email });
    await tx.update(projectRacks).set({ currentVersion: rack.currentVersion + 1 }).where(eq(projectRacks.id, rack.id));
    await tx.update(projects).set({ updatedAt: new Date(), revision: project.revision + 1 }).where(eq(projects.id, project.id));
  });
  return getRack(id);
}

type LockReview = { expectedVersion: number; expectedLockRevision: string; req: Request };

/** Lock for install: records who and when on the current version. A rack that does not fit cannot be locked. */
export async function lockRack(id: string, expectedVersion: number, actor: Actor, review?: LockReview) {
  return changeLock(id, expectedVersion, actor, review);
}

/** Managers only (checked by the caller). Keep the approval in history when reopening the rack. */
export async function unlockRack(id: string, review?: LockReview) {
  return changeLock(id, review?.expectedVersion, null, review);
}

async function changeLock(id: string, expectedVersion: number | undefined, actor: Actor | null, review?: LockReview) {
  const view = actor || review ? await getRack(id) : null;
  const jobId = view?.project.coreProjectId;
  const job = actor && jobId ? await jobEquipment(jobId) : undefined;
  const peers = actor && jobId ? await peerSignals(id, jobId, job) : [];
  await db.transaction(async (tx) => {
    const { rack, project, head: v } = await lockedRow(tx, id);
    if (expectedVersion !== undefined && expectedVersion !== rack.currentVersion) throw new InputError(STALE, 409);
    if (actor && isLocked(rack)) throw new InputError('This rack is already locked for install.', 409);
    if (!actor && !isLocked(rack)) throw new InputError('This rack is not locked.', 409);
    if (view) {
      if (actor) await assertPeers(tx, id, project.coreProjectId, peers);
      const wiring = actor ? wiringFor(view.settings, view.doc, specMap(view.specs), job && equipmentInRoom(job, view.doc.rack),
        v.wiring, id, peers) : view.wiring;
      const revision = lockRevision(rack, project, v, view.specs, wiring, view.settings);
      if (view.lockRevision !== revision || (review && review.expectedLockRevision !== revision)) {
        throw new InputError('The rack or its approval changed. Review the current rack before continuing.', 409);
      }
      if (actor) {
        if (!view.checks[0]!.ok) throw new InputError('Fix what does not fit before locking this rack for install.', 409);
        const shortage = expansionIssue(view.totals.expansion);
        if (shortage) throw new InputError(shortage, 409);
        // Freeze the reviewed facts. Even a same-millisecond reapproval has its own revision.
        const approvedAt = new Date(Math.max(Date.now(), (v.approvedAt?.getTime() ?? 0) + 1));
        await tx.update(rackVersions).set({ approvedAt, approvedById: actor.id, deviceSnapshots: view.specs, wiring: view.wiring })
          .where(eq(rackVersions.id, v.id));
      }
    }
    await tx.update(projectRacks).set({ approvedVersion: actor ? rack.currentVersion : null }).where(eq(projectRacks.id, rack.id));
    if (review) {
      await audit(tx, review.req, {
        module: 'rackbuilder', action: actor ? 'rack.lock' : 'rack.unlock', entity: 'rack', entityId: rack.id,
        before: { version: rack.currentVersion, locked: !actor, lockRevision: review.expectedLockRevision },
        after: { version: rack.currentVersion, locked: !!actor },
      });
    }
  });
  return getRack(id);
}

/** Link an unlinked Rack Builder project (and its racks) to a job. */
export async function linkProject(projectId: string, coreProjectId: string, expectedUnlinkedRevision?: number) {
  const job = await getJob(coreProjectId);
  if (!job) throw new InputError('Job not found', 404);
  // A bot may attach an explicitly reviewed, unlinked project only. Never replace a link on retry.
  const reviewed = expectedUnlinkedRevision === undefined ? undefined : eq(projects.revision, expectedUnlinkedRevision);
  // Never move a rack and its saved project wiring to a different customer's job.
  const [p] = await db.transaction(async tx => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${coreProjectId}, 27))`);
    return tx.update(projects).set({ coreProjectId, updatedAt: new Date(), revision: sql`${projects.revision} + 1` })
      .where(and(eq(projects.id, projectId), eq(projects.archived, false), isNull(projects.coreProjectId), reviewed)).returning();
  });
  if (!p) throw new InputError('Project missing, changed or already linked. Search again to verify its job.', 409);
  return p;
}

// ---------- home ----------

export async function home(q?: string) {
  const projs = await db.select().from(projects).where(eq(projects.archived, false)).orderBy(desc(projects.updatedAt)).limit(500);
  const racks = await summaries(projs.map((p) => p.id));
  const jobs = await jobsByIds(projs.map((p) => p.coreProjectId).filter((v): v is string => !!v));
  const term = q?.trim().toLowerCase();
  const hit = (...values: (string | null | undefined)[]) => !term || values.some((v) => v?.toLowerCase().includes(term));
  const byJob = new Map<string, { job: JobInfo; racks: RackSummary[]; updatedAt: number }>();
  const unlinked: { project: { id: string; revision: number; name: string; clientName: string; jobAddress: string; dtoolsProjectNumber: string | null }; racks: RackSummary[] }[] = [];
  for (const p of projs) {
    const list = racks.get(p.id) ?? [];
    const job = p.coreProjectId ? jobs.get(p.coreProjectId) : undefined;
    const matches = (r: RackSummary) => hit(r.name, p.name, p.clientName, p.jobAddress, p.dtoolsProjectNumber, job?.name, job?.number, job?.customerName, job?.address);
    if (job) {
      const group = byJob.get(job.id) ?? { job, racks: [], updatedAt: 0 };
      group.racks.push(...list.filter(matches));
      group.updatedAt = Math.max(group.updatedAt, p.updatedAt.getTime());
      byJob.set(job.id, group);
    } else if (list.length && (list.some(matches) || hit(p.name, p.clientName, p.jobAddress, p.dtoolsProjectNumber))) {
      unlinked.push({ project: { id: p.id, revision: p.revision, name: p.name, clientName: p.clientName, jobAddress: p.jobAddress, dtoolsProjectNumber: p.dtoolsProjectNumber },
        racks: list });
    }
  }
  const groups = [...byJob.values()].filter((g) => g.racks.length).sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ job, racks: r }) => ({ job, racks: r.sort((a, b) => a.name.localeCompare(b.name)) }));
  return { jobs: groups, unlinked };
}

// ---------- from a job (Add all / bots) ----------


/** Build the entire inventory before sizing. A first-fit draft can otherwise lose devices. */
export async function draftForJob(coreProjectId: string, input?: z.infer<typeof newRackSchema>) {
  return planEquipment(await jobEquipment(coreProjectId), input);
}

export async function planEquipment(equipment: JobEquipment, input?: z.infer<typeof newRackSchema>) {
  const settings = await getSettings();
  const live = await liveSnapshots(equipment.lines.map(l => l.device!.id));
  const specs = specMap([...live.values()]);
  const { remaining } = reconcileInventory(equipment.lines, []);
  const items = equipment.lines.flatMap(line => (remaining.get(line.itemId) ?? []).map(sourceKey => ({
    id: randomUUID(), sourceKey, modelId: line.device!.id, name: (line.device!.manufacturer + ' ' + line.device!.model).trim().slice(0, 200), uBottom: 1,
  })));
  const doc: RackDoc = { version: 1, rack: { id: 'new', wattBoxDisplay: false, name: input?.name ?? 'Main rack', heightU: 42, depthIn: 18.25, type: 'floor' }, devices: items };
  const specified = equipment.enclosures[0];
  const requested = specified && { type: specified.type, heightU: specified.heightU, depthIn: specified.type === 'wall' ? 14 : 18.25 };
  // Keep a specified enclosure as a reviewable draft, even when it needs a scope change.
  // The final layout is checked again on save and before every new install lock.
  const size = input ?? requested ?? recommendRackSize(doc, specs, settings) ?? RACK_SIZES[RACK_SIZES.length - 1]!;
  const rack = { heightU: size.heightU, type: size.type, depthIn: size.depthIn, name: input?.name ?? 'Main rack' };
  const layout = { ...doc, rack: { ...doc.rack, ...rack } };
  const result = autoArrange(layout, specs, settings);
  const { expansion } = rackTotals({ ...layout, devices: result.devices }, specs, undefined, settings);
  const checks = rackChecks({ ...layout, devices: result.devices }, specs, settings);
  const vents = ventCounts(result.devices, specs);
  const generated = result.devices.filter(p => !p.sourceKey && p.id.startsWith('accessory-')).map(p => p.name);
  const recommended = !expansion.ok || result.unplaced.length || checks.some(c => !c.ok)
    ? recommendRackSize(doc, specs, settings)?.label : undefined;
  return { rack, devices: result.devices, equipment, expansion, vents, generated, recommended, checks, notPlaced: result.unplaced.map(u => ({ name: u.placement.name, reason: u.reason })) };
}

export async function createRackFromJob(coreProjectId: string, input: z.infer<typeof newRackSchema>, actor: Actor) {
  const draft = await draftForJob(coreProjectId, input);
  const rack = await createRack(coreProjectId, input, actor, { devices: draft.devices, source: 'ai' });
  return { rack, notPlaced: draft.notPlaced };
}


// Save the complete set in one transaction so a retry never leaves a partial job.
export async function saveAutomaticDraft(jobId: string, draft: Awaited<ReturnType<typeof draftForJob>>) {
  const locations = rackLocations(draft.equipment);
  const plans: RackPlan[] = [];
  for (const location of locations) {
    const scope = { location, primary: !plans.length };
    const plan = await planEquipment(equipmentInRoom(draft.equipment, scope));
    plans.push({ ...plan, rack: { ...plan.rack, ...scope, name: (location + ' rack').slice(0, 200) } });
  }
  const rows = await prepareRacks(jobId, plans.length ? plans : [draft]);
  await insertRacks(jobId, rows, null, 'ai');
}
