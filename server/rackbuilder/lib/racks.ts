// Racks (D-42, plan 5.10): create from a job, autosave with automatic version history, restore, lock for install.
// Used by the HTTP routes and the bot tools, so both follow the same rules.
//
// Versions: every save goes to the server. A person's saves within 30 minutes update their own latest version in
// place; anything else (another person, a bot, a restore, a version that was ever locked, or later) starts a new
// version. Older versions are read-only history. "Locked for install" is the old approval: a rack is locked when its
// approved version is its current version; the lock's who/when is that version's approved_at / approved_by_id, so
// racks approved in the old app show as locked.
import { randomUUID } from 'node:crypto';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { users } from '@shared/schema';
import {
  autoArrange, DEFAULT_SETTINGS, firstFree, rackChecks, rackTotals, type Check, type DeviceSpec, type RackDoc, type RackSettings, type Totals,
} from '@shared/rackbuilder-rules';
import { db, devices, projects, projectRacks, rackStandards, rackVersions } from '../db';
import { InputError } from './proposal-common';
import { getJob, jobEquipment, jobsByIds, type JobInfo } from './job-link';

export type Actor = { id: string; email: string };
type Device = typeof devices.$inferSelect;
type Rack = typeof projectRacks.$inferSelect;
type Version = typeof rackVersions.$inferSelect;
type Project = typeof projects.$inferSelect;

/** What a version keeps of each device (no prices). Same shape as the snapshots saved by the old app. */
export type Snapshot = Omit<Device, 'createdAt' | 'updatedAt' | 'msrp' | 'dealerCost' | 'aliases' | 'manufacturer' | 'category'> &
  { manufacturer: string | null; category: string | null; missing: boolean };

export const toSnapshot = (d: Device): Snapshot => {
  const { createdAt: _c, updatedAt: _u, msrp: _m, dealerCost: _d, aliases: _a, ...fields } = d;
  return { ...fields, missing: false };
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

export const rackDocSchema = z.object({
  version: z.literal(1),
  isSample: z.boolean().optional(),
  rack: z.object({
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
    uBottom: z.number().int().min(1).max(100),
    side: z.enum(['left', 'right']).optional(),
  }).strict()).max(300),
}).strict();

// ---------- settings (the two simple rack rules) ----------

export const STANDARDS_ID = '00000000-0000-4000-8000-000000000002';
export async function getSettings(): Promise<RackSettings> {
  await db.insert(rackStandards).values({ id: STANDARDS_ID }).onConflictDoNothing();
  const [s] = await db.select().from(rackStandards).where(eq(rackStandards.id, STANDARDS_ID));
  return s ? { ventGapU: s.ventilationGapU, heavyThresholdLb: s.heavyThresholdLb } : DEFAULT_SETTINGS;
}
export const settingsSchema = z.object({
  ventGapU: z.number().int().min(0).max(4),
  heavyThresholdLb: z.number().min(1).max(500),
}).strict();
export async function saveSettings(input: RackSettings): Promise<RackSettings> {
  await getSettings();
  await db.update(rackStandards).set({ ventilationGapU: input.ventGapU, heavyThresholdLb: input.heavyThresholdLb, updatedAt: new Date() })
    .where(eq(rackStandards.id, STANDARDS_ID));
  return getSettings();
}

// ---------- specs ----------

async function liveSnapshots(ids: string[]): Promise<Map<string, Snapshot>> {
  const valid = [...new Set(ids)].filter((id) => z.string().guid().safeParse(id).success);
  const rows = valid.length ? await db.select().from(devices).where(inArray(devices.id, valid)) : [];
  return new Map(rows.map((d) => [d.id, toSnapshot(d)]));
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
  totals: Totals;
  checks: Check[];
  settings: RackSettings;
  locked: LockInfo | null;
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
  return {
    id: rack.id, version: rack.currentVersion, viewingVersion: shown.version, doc, specs,
    totals: rackTotals(doc, map), checks: rackChecks(doc, map, settings), settings,
    locked: lockOf(rack, current, names),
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
    version: v.version, savedAt: v.createdAt.toISOString(), savedBy: names.get(v.actorId) ?? v.actorEmail, byBot: v.source === 'ai',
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
async function projectForJob(job: JobInfo): Promise<Project> {
  const [existing] = await db.select().from(projects)
    .where(and(eq(projects.coreProjectId, job.id), eq(projects.archived, false))).orderBy(projects.createdAt).limit(1);
  if (existing) return existing;
  const [p] = await db.insert(projects).values({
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
  const totals = rackTotals(doc, map);
  const checks = rackChecks(doc, map, settings);
  const findings = checks.flatMap((c) => c.problems.map((p) => ({ severity: c.key === 'fits' ? 'error' : 'warning', code: c.key, message: p.message, placementIds: p.placementIds })));
  return { totals, findings, unverifiedDraft: !checks[0]!.ok };
}

export async function createRack(coreProjectId: string, input: z.infer<typeof newRackSchema>, actor: Actor,
  opts: { devices?: RackDoc['devices']; source?: 'person' | 'ai' } = {}) {
  const job = await getJob(coreProjectId);
  if (!job) throw new InputError('Job not found', 404);
  const project = await projectForJob(job);
  const existing = await racksForJob(job.id);
  const id = randomUUID();
  const doc: RackDoc = {
    version: 1,
    rack: { id, name: input.name ?? `Rack ${existing.length + 1}`, heightU: input.heightU, depthIn: input.depthIn, type: input.type },
    devices: opts.devices ?? [],
  };
  const specs = await specsFor(doc, [], true);
  const saved = persistable(doc, specs, await getSettings());
  await db.transaction(async (tx) => {
    await tx.insert(projectRacks).values({ id, projectId: project.id });
    await tx.insert(rackVersions).values({
      rackId: id, version: 1, doc, deviceSnapshots: specs, ...saved, source: opts.source ?? 'person', actorId: actor.id, actorEmail: actor.email,
    });
    await tx.update(projects).set({ updatedAt: new Date(), revision: project.revision + 1 }).where(eq(projects.id, project.id));
  });
  return getRack(id);
}

// ---------- saving ----------

async function lockedRow(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], id: string) {
  const [rack] = await tx.select().from(projectRacks).where(eq(projectRacks.id, id)).for('update');
  if (!rack) throw missing();
  const [project] = await tx.select().from(projects).where(and(eq(projects.id, rack.projectId), eq(projects.archived, false)));
  if (!project) throw missing();
  const [v] = await tx.select().from(rackVersions).where(and(eq(rackVersions.rackId, rack.id), eq(rackVersions.version, rack.currentVersion)));
  if (!v) throw new Error('Rack head missing');
  return { rack, project, head: v };
}

/** Autosave: a person's save within their 30-minute session updates their latest version; otherwise a new version. */
export async function saveRack(id: string, expectedVersion: number, doc: RackDoc, actor: Actor, source: 'person' | 'ai' = 'person') {
  const settings = await getSettings();
  const specs = await specsFor(doc, [], true);
  const saved = persistable(doc, specs, settings);
  await db.transaction(async (tx) => {
    const { rack, project, head: v } = await lockedRow(tx, id);
    if (isLocked(rack)) throw new InputError(LOCKED, 409);
    if (expectedVersion !== rack.currentVersion) throw new InputError(STALE, 409);
    const sameSession = source === 'person' && v.source === 'person' && v.actorId === actor.id && !v.approvedAt &&
      Date.now() - v.createdAt.getTime() < SESSION_MS;
    if (sameSession) {
      await tx.update(rackVersions).set({ doc, deviceSnapshots: specs, ...saved }).where(eq(rackVersions.id, v.id));
    } else {
      await tx.insert(rackVersions).values({ rackId: rack.id, version: rack.currentVersion + 1, doc, deviceSnapshots: specs, ...saved,
        source, actorId: actor.id, actorEmail: actor.email });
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
  await db.transaction(async (tx) => {
    const { rack, project } = await lockedRow(tx, id);
    if (isLocked(rack)) throw new InputError(LOCKED, 409);
    if (expectedVersion !== rack.currentVersion) throw new InputError(STALE, 409);
    await tx.insert(rackVersions).values({ rackId: rack.id, version: rack.currentVersion + 1, doc, deviceSnapshots: specs, ...saved,
      source: 'person', actorId: actor.id, actorEmail: actor.email });
    await tx.update(projectRacks).set({ currentVersion: rack.currentVersion + 1 }).where(eq(projectRacks.id, rack.id));
    await tx.update(projects).set({ updatedAt: new Date(), revision: project.revision + 1 }).where(eq(projects.id, project.id));
  });
  return getRack(id);
}

/** Lock for install: records who and when on the current version. A rack that does not fit cannot be locked. */
export async function lockRack(id: string, expectedVersion: number, actor: Actor) {
  const view = await getRack(id);
  if (!view.checks[0]!.ok) throw new InputError('Fix what does not fit before locking this rack for install.', 409);
  await db.transaction(async (tx) => {
    const { rack, head: v } = await lockedRow(tx, id);
    if (isLocked(rack)) throw new InputError('This rack is already locked for install.', 409);
    if (expectedVersion !== rack.currentVersion) throw new InputError(STALE, 409);
    // Freeze what is printed: the version keeps today's device facts.
    await tx.update(rackVersions).set({ approvedAt: new Date(), approvedById: actor.id, deviceSnapshots: view.specs })
      .where(eq(rackVersions.id, v.id));
    await tx.update(projectRacks).set({ approvedVersion: rack.currentVersion }).where(eq(projectRacks.id, rack.id));
  });
  return getRack(id);
}

/** Managers only (checked by the caller). The version keeps its "was locked" record in the history. */
export async function unlockRack(id: string) {
  await db.transaction(async (tx) => {
    const { rack } = await lockedRow(tx, id);
    if (!isLocked(rack)) throw new InputError('This rack is not locked.', 409);
    await tx.update(projectRacks).set({ approvedVersion: null }).where(eq(projectRacks.id, rack.id));
  });
  return getRack(id);
}

/** Link an unlinked Rack Builder project (and its racks) to a job. */
export async function linkProject(projectId: string, coreProjectId: string) {
  const job = await getJob(coreProjectId);
  if (!job) throw new InputError('Job not found', 404);
  const [p] = await db.update(projects).set({ coreProjectId, updatedAt: new Date() })
    .where(and(eq(projects.id, projectId), eq(projects.archived, false))).returning();
  if (!p) throw new InputError('Project not found', 404);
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
  const unlinked: { project: { id: string; name: string; clientName: string; jobAddress: string; dtoolsProjectNumber: string | null }; racks: RackSummary[] }[] = [];
  for (const p of projs) {
    const list = racks.get(p.id) ?? [];
    const job = p.coreProjectId ? jobs.get(p.coreProjectId) : undefined;
    const matches = (r: RackSummary) => hit(r.name, p.name, p.clientName, p.jobAddress, p.dtoolsProjectNumber, job?.name, job?.number, job?.customerName);
    if (job) {
      const group = byJob.get(job.id) ?? { job, racks: [], updatedAt: 0 };
      group.racks.push(...list.filter(matches));
      group.updatedAt = Math.max(group.updatedAt, p.updatedAt.getTime());
      byJob.set(job.id, group);
    } else if (list.length && (list.some(matches) || hit(p.name, p.clientName, p.jobAddress, p.dtoolsProjectNumber))) {
      unlinked.push({ project: { id: p.id, name: p.name, clientName: p.clientName, jobAddress: p.jobAddress, dtoolsProjectNumber: p.dtoolsProjectNumber },
        racks: list });
    }
  }
  const groups = [...byJob.values()].filter((g) => g.racks.length).sort((a, b) => b.updatedAt - a.updatedAt)
    .map(({ job, racks: r }) => ({ job, racks: r.sort((a, b) => a.name.localeCompare(b.name)) }));
  return { jobs: groups, unlinked };
}

// ---------- from a job (Add all / bots) ----------

/** Adds every not-yet-placed job line that fits, first free spot from the bottom. Returns what did not fit. */
export async function addJobLines(doc: RackDoc, coreProjectId: string) {
  const { lines } = await jobEquipment(coreProjectId);
  const live = await liveSnapshots(lines.map((l) => l.device!.id));
  const specs = specMap([...live.values()]);
  const next: RackDoc = { ...doc, devices: [...doc.devices] };
  const notPlaced: { name: string; reason: string }[] = [];
  for (const line of lines) {
    const d = specs.get(line.device!.id);
    const already = next.devices.filter((p) => p.modelId === line.device!.id).length;
    for (let i = already; i < line.qty; i++) {
      const spot = d ? firstFree(next, specs, d) : null;
      if (!d || !spot) { notPlaced.push({ name: line.name, reason: !d || d.ru == null ? 'Rack units not set' : 'No room left in the rack' }); continue; }
      next.devices.push({ id: randomUUID(), modelId: d.id, name: `${d.manufacturer ?? ''} ${d.model}`.trim(), uBottom: spot.uBottom, ...(spot.side ? { side: spot.side } : {}) });
    }
  }
  return { doc: next, notPlaced, specs };
}

/** For bots: a new rack on a job with all its rack-mountable lines, auto-arranged. Left unlocked for a person to review. */
export async function createRackFromJob(coreProjectId: string, input: z.infer<typeof newRackSchema>, actor: Actor) {
  const job = await getJob(coreProjectId);
  if (!job) throw new InputError('Job not found', 404);
  const empty: RackDoc = { version: 1, rack: { id: 'new', name: input.name ?? 'Rack', heightU: input.heightU, depthIn: input.depthIn, type: input.type }, devices: [] };
  const added = await addJobLines(empty, job.id);
  const arranged = autoArrange(added.doc, added.specs, await getSettings());
  const view = await createRack(job.id, input, actor, { devices: arranged.devices, source: 'ai' });
  return { rack: view, notPlaced: [...added.notPlaced, ...arranged.unplaced.map((u) => ({ name: u.placement.name, reason: u.reason }))] };
}
