// CompanyCam move (docs/features/companycam-move.md CCM-xxx): copies every CompanyCam photo into ProTech OS so the
// CompanyCam subscription can be cancelled. Read-only on CompanyCam (GET only, paced under its 240-a-minute limit,
// 429/Retry-After honoured). Modelled on the D-Tools move-out: runs that continue across many short calls (the
// every-minute job, or the admin page while it is open), a cursor per phase and per project, one lease so two
// calls never overlap, a record per photo, and nothing deleted anywhere.
//
//   dry run: company → users → projects (+ matching) → count (photos per project, a size sample)
//   import:  users → projects (+ matching) → tags (read by tag, so not one call per photo) → photos → retry → verify
//   verify:  verify (CompanyCam's photos per project against what is here; missing ones are copied)
//
// Photos are written only through server/photos/api.ts (savePhoto / photoExists). Each photo is downloaded once, in
// CompanyCam's own sizes (original, web, thumbnail, and a marked-up version when listed), one photo at a time per
// worker, a few workers in parallel. No image is resized or looked at on the server.
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lte, or, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import {
  companycamPhotos, companycamProjects, companycamRuns, customers, projects as coreProjects, properties, users,
  type CompanyCamCounts, type CompanyCamDryRunReport, type CompanyCamMode, type CompanyCamPhase, type CompanyCamProjectRow, type CompanyCamRun,
  type CompanyCamRunOptions,
} from '@shared/schema';
import type { Db } from '../../db';
import { badRequest, conflict, notFound } from '../../lib/http';
import { audit } from '../../core/audit';
import { normEmail } from '../../crm/matching';
import { addTimeline } from '../../crm/timeline';
import { photoExists, savePhoto, type PhotoBlob } from '../../photos/api';
import {
  CompanyCamAuthError, CompanyCamClient, CompanyCamError, CompanyCamRateLimited, PER_PAGE, renditions, tuning,
  type CcPhoto, type CcProject,
} from './client';
import { companyCamToken, connectionState, noteCompany } from './connection';
import { MatchIndex } from './match';

export const PHASE_LABELS: Record<CompanyCamPhase, string> = {
  company: 'Checking the connection', users: 'People', projects: 'Projects and matching', count: 'Counting photos', tags: 'Tags',
  photos: 'Copying photos', retry: 'Trying failed photos again', verify: 'Checking counts against CompanyCam',
};
const PHASES: Record<CompanyCamMode, CompanyCamPhase[]> = {
  dry_run: ['company', 'users', 'projects', 'count'],
  import: ['users', 'projects', 'tags', 'photos', 'retry', 'verify'],
  verify: ['users', 'verify'],
};
/** Projects whose photos are copied: a customer (and maybe a job) is settled. */
export const IMPORTABLE = ['matched', 'resolved', 'new_customer'] as const;
/** Each call works this long (the every-minute job); the page uses a shorter one. Vercel allows 300 s. */
export const TICK_BUDGET_MS = 45_000;
export const PAGE_BUDGET_MS = 20_000;
const STALE_MS = 10 * 60_000;
export const MAX_ATTEMPTS = 5;
const LEASE = 'companycam-move';
const SAMPLE_SIZES = 30;

export const photoRef = (id: string | number) => `companycam:photo:${id}`;
const unix = (n?: number | null) => (typeof n === 'number' && n > 0 ? new Date(n * 1000) : null);
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 500);
const fatal = (err: unknown) => err instanceof CompanyCamRateLimited || err instanceof CompanyCamAuthError;

// ---------------------------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------------------------

export async function latestRun(db: Db, mode?: CompanyCamMode): Promise<CompanyCamRun | null> {
  const [row] = await db.select().from(companycamRuns).where(mode ? eq(companycamRuns.mode, mode) : undefined).orderBy(desc(companycamRuns.id)).limit(1);
  return row ?? null;
}

async function activeRun(db: Db): Promise<CompanyCamRun | null> {
  const [row] = await db.select().from(companycamRuns).where(eq(companycamRuns.status, 'running')).orderBy(desc(companycamRuns.id)).limit(1);
  return row ?? null;
}

type RunOptions = CompanyCamRunOptions;
export function runOptions(o: Partial<RunOptions> = {}): RunOptions {
  return { concurrency: Math.min(8, Math.max(1, Math.round(o.concurrency ?? 6))), comments: o.comments ?? true, ...(o.archiveUnmatched === true ? { archiveUnmatched: true } : {}) };
}

/** Starts a dry run, an import or a verify. Refused without a token or while a run is going. */
export async function startRun(db: Db, mode: CompanyCamMode, by: { id: string | null; name: string }, opts: Partial<RunOptions> = {}): Promise<CompanyCamRun> {
  if (opts.archiveUnmatched && (mode !== 'import' || !by.id)) {
    throw badRequest('Saving unassigned projects requires an explicit admin import.', 'archive_import_only');
  }
  if (!(await companyCamToken(db))) throw badRequest('Connect CompanyCam first: paste an access token on Admin → Integrations → CompanyCam.', 'not_connected');
  const running = await activeRun(db);
  if (running) {
    if (Date.now() - running.updatedAt.getTime() < STALE_MS) throw conflict('A CompanyCam run is already going. It continues by itself.', 'already_running');
    await db.update(companycamRuns).set({ status: 'failed', error: 'Stopped: no progress for 10 minutes. A new run picks up where the copy is.', finishedAt: new Date(), updatedAt: new Date() })
      .where(eq(companycamRuns.id, running.id));
  }
  if (mode !== 'dry_run') {
    // The verify pass runs again at the end of every import (photos added in CompanyCam since are caught there).
    await db.update(companycamProjects).set({ verifyState: null, verifyCursor: null, verifySeen: 0 });
  }
  if (mode === 'import') {
    // Importing again tries every photo that failed before.
    await db.update(companycamPhotos).set({ attempts: 0, nextAttemptAt: null }).where(eq(companycamPhotos.status, 'failed'));
  }
  const [run] = await db.insert(companycamRuns).values({
    mode, status: 'running', phase: PHASES[mode][0], options: runOptions(opts), startedById: by.id, startedByName: by.name,
  }).returning();
  return run!;
}

/** Stops the running run; Import again carries on where it stopped (the cursors stay). */
export async function stopRun(db: Db, by: { name: string }): Promise<CompanyCamRun | null> {
  const run = await activeRun(db);
  if (!run) return null;
  const [row] = await db.update(companycamRuns).set({ status: 'stopped', error: `Stopped by ${by.name}. Import again carries on where it stopped.`, finishedAt: new Date(), updatedAt: new Date() })
    .where(eq(companycamRuns.id, run.id)).returning();
  return row ?? null;
}

interface Ctx {
  db: Db;
  run: CompanyCamRun;
  client: CompanyCamClient;
  cursor: Record<string, unknown>;
  state: Record<string, unknown>;
  counts: CompanyCamCounts;
  options: RunOptions;
  outOfTime: () => boolean;
  bump: (k: keyof CompanyCamCounts, n?: number) => void;
  save: () => Promise<void>;
  matchIndex?: MatchIndex;
  projectCache: Map<string, CompanyCamProjectRow | null>;
}
type PhaseResult = 'done' | 'more';

/**
 * Continues the running run for about `budgetMs`. The every-minute job and the admin page call it; the lease keeps
 * two calls from overlapping. In-flight downloads finish after the budget (each has its own time limit).
 */
export async function tick(db: Db, opts: { budgetMs?: number } = {}): Promise<{ message: string; run: CompanyCamRun | null }> {
  const found = await activeRun(db);
  if (!found) return { message: 'No CompanyCam run is going.', run: null };
  let run = found;
  const token = await companyCamToken(db);
  if (!token) {
    [run] = await db.update(companycamRuns).set({ status: 'failed', error: 'CompanyCam was disconnected. Connect it again, then start again.', finishedAt: new Date(), updatedAt: new Date() })
      .where(eq(companycamRuns.id, run.id)).returning() as [CompanyCamRun];
    return { message: 'Stopped: CompanyCam is not connected.', run };
  }
  // CompanyCam asked for a pause longer than the last call had: nothing is sent until it is over.
  const notBefore = Number((run.state as { notBefore?: number } | null)?.notBefore ?? 0);
  if (notBefore > Date.now()) return { message: `CompanyCam asked to slow down; continuing in ${Math.ceil((notBefore - Date.now()) / 1000)} s.`, run };
  const deadline = Date.now() + (opts.budgetMs ?? TICK_BUDGET_MS);
  const client = new CompanyCamClient(token, { deadline });
  const counts: CompanyCamCounts = { ...(run.counts ?? {}) };
  const base = { apiCalls: counts.apiCalls ?? 0, downloads: counts.downloads ?? 0, rateLimited: counts.rateLimited ?? 0 };
  let phase = run.phase as CompanyCamPhase | null;
  const ctx: Ctx = {
    db, run, client, counts, cursor: { ...(run.cursor ?? {}) }, state: { ...(run.state ?? {}) }, options: runOptions(run.options),
    outOfTime: () => Date.now() > deadline,
    bump: (k, n = 1) => { counts[k] = (counts[k] ?? 0) + n; },
    save: async () => save(),
    projectCache: new Map(),
  };
  const save = async (extra: Partial<typeof companycamRuns.$inferInsert> = {}) => {
    counts.apiCalls = base.apiCalls + client.calls;
    counts.downloads = base.downloads + client.downloads;
    counts.rateLimited = base.rateLimited + client.rateLimited;
    // A stop pressed meanwhile wins: only a running run is moved on.
    const [row] = await db.update(companycamRuns).set({ phase, cursor: ctx.cursor, state: ctx.state, counts, updatedAt: new Date(), ...extra })
      .where(and(eq(companycamRuns.id, run.id), eq(companycamRuns.status, 'running'))).returning();
    if (row) run = row;
    else {
      const [now] = await db.select().from(companycamRuns).where(eq(companycamRuns.id, run.id));
      run = now ?? run;
      throw new StoppedMeanwhile();
    }
  };
  await db.update(companycamRuns).set({ ticks: sql`${companycamRuns.ticks} + 1`, updatedAt: new Date() }).where(eq(companycamRuns.id, run.id));
  try {
    while (phase) {
      const result = await PHASE_FNS[phase](ctx);
      if (result === 'more') {
        await save();
        return { message: `${PHASE_LABELS[phase]}: continuing on the next call.${ctx.cursor.waitingUntil ? ' Waiting to try failed photos again.' : ''}`, run };
      }
      const list = PHASES[run.mode as CompanyCamMode];
      phase = list[list.indexOf(phase) + 1] ?? null;
      ctx.cursor = {};
      await save({ error: null });
      if (phase && ctx.outOfTime()) return { message: `${PHASE_LABELS[phase]}: starts on the next call.`, run };
    }
    const report = run.mode === 'dry_run' ? await dryRunReport(ctx) : run.report;
    await save({ status: 'done', report, finishedAt: new Date(), phase: null });
    await audit(db, null, { module: 'admin', action: `companycam_move.${run.mode}_finished`, entity: 'companycam_run', entityId: String(run.id), after: counts });
    return { message: run.mode === 'dry_run' ? 'Dry run finished.' : run.mode === 'verify' ? 'Check finished.' : 'CompanyCam import finished.', run };
  } catch (err) {
    if (err instanceof StoppedMeanwhile) return { message: 'Stopped.', run };
    if (err instanceof CompanyCamRateLimited) {
      ctx.state.notBefore = Date.now() + err.waitMs;
      await save({ error: 'CompanyCam asked to slow down; the run continues on the next call.' }).catch(() => {});
      return { message: 'CompanyCam asked to slow down; continuing on the next call.', run };
    }
    const text = message(err);
    await save({ status: 'failed', error: text, finishedAt: new Date() }).catch(() => {});
    await audit(db, null, { module: 'admin', action: 'companycam_move.failed', entity: 'companycam_run', entityId: String(run.id), after: { error: text, phase } });
    return { message: `Stopped: ${text}`, run };
  }
}

class StoppedMeanwhile extends Error {}

// ---------------------------------------------------------------------------------------------------------------
// One caller at a time: the every-minute job, the open admin page and the preview build share one lease.
// ---------------------------------------------------------------------------------------------------------------

export async function tickWithLease(db: Db, opts: { budgetMs?: number } = {}): Promise<{ message: string; run: CompanyCamRun | null }> {
  const holder = createHash('sha256').update(`${process.pid}:${Date.now()}:${Math.random()}`).digest('hex').slice(0, 16);
  // In-flight downloads may finish after the budget, so the lease outlives it by two minutes.
  const until = new Date(Date.now() + (opts.budgetMs ?? TICK_BUDGET_MS) + 120_000);
  const got = await db.execute(sql`insert into datamove.lease (name, holder, expires_at) values (${LEASE}, ${holder}, ${until})
    on conflict (name) do update set holder = excluded.holder, expires_at = excluded.expires_at
    where datamove.lease.expires_at < now() returning name`);
  if (!got.rows.length) return { message: 'Another call is copying CompanyCam photos right now.', run: await activeRun(db) };
  try {
    return await tick(db, opts);
  } finally {
    await db.execute(sql`delete from datamove.lease where name = ${LEASE} and holder = ${holder}`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// company, users
// ---------------------------------------------------------------------------------------------------------------

async function companyPhase(ctx: Ctx): Promise<PhaseResult> {
  const c = await ctx.client.company();
  const name = (c?.name ?? '').trim() || null;
  ctx.state.companyName = name;
  await noteCompany(ctx.db, { companyId: c?.id != null ? String(c.id) : null, companyName: name ?? 'your CompanyCam company' });
  return 'done';
}

/** CompanyCam's people, matched to ProTech OS accounts by email (who took each photo). */
async function usersPhase(ctx: Ctx): Promise<PhaseResult> {
  const people = new Map((await ctx.db.select({ id: users.id, email: users.email }).from(users)).map((u) => [normEmail(u.email)!, u.id]));
  const map = (ctx.state.userMap ?? {}) as Record<string, { name: string; userId: string | null }>;
  let page = Number(ctx.cursor.page ?? 1);
  for (;;) {
    const list = await ctx.client.users(page);
    for (const u of list) {
      map[String(u.id)] = { name: [u.first_name, u.last_name].filter(Boolean).join(' ').trim(), userId: people.get(normEmail(u.email_address) ?? '') ?? null };
    }
    ctx.state.userMap = map;
    ctx.state.userCount = Object.keys(map).length;
    if (list.length < PER_PAGE) return 'done';
    page++;
    ctx.cursor.page = page;
    if (ctx.outOfTime()) return 'more';
  }
}

// ---------------------------------------------------------------------------------------------------------------
// projects: list every active project, keep its facts, match new and unsettled ones
// ---------------------------------------------------------------------------------------------------------------

const projectFacts = (p: CcProject) => ({
  name: (p.name ?? '').trim().slice(0, 300),
  address: p.address ? {
    street_address_1: p.address.street_address_1 ?? null, street_address_2: p.address.street_address_2 ?? null, city: p.address.city ?? null,
    state: p.address.state ?? null, postal_code: p.address.postal_code ?? null, country: p.address.country ?? null,
  } : null,
  contact: p.primary_contact ? { name: p.primary_contact.name ?? null, email: p.primary_contact.email ?? null, phone: p.primary_contact.phone_number ?? null } : null,
});

export async function upsertProject(ctx: Pick<Ctx, 'db' | 'matchIndex'>, p: CcProject, archiveUnmatched = false) {
  const facts = projectFacts(p);
  const ccId = String(p.id);
  const base = { ...facts, archived: p.archived === true || p.status === 'archived', ccUpdatedAt: unix(p.updated_at), updatedAt: new Date() };
  const [existing] = await ctx.db.select().from(companycamProjects).where(eq(companycamProjects.ccId, ccId));
  // Recovery never guesses a client, even when a newly added client now matches the name.
  // Keep explicit skips, assigned projects, and any earlier recovery decisions intact.
  if (archiveUnmatched && (!existing || existing.decision === 'needs_review')) {
    const decision = 'unassigned';
    const values = { ...base, decision, note: 'Saved in Photos without a client or job. The original project is retained.' };
    if (existing) {
      await ctx.db.update(companycamProjects).set(values).where(and(eq(companycamProjects.id, existing.id),
        eq(companycamProjects.decision, 'needs_review'), isNull(companycamProjects.customerId), isNull(companycamProjects.jobId)));
    } else {
      await ctx.db.insert(companycamProjects).values({ ccId, ...values }).onConflictDoNothing();
    }
    return decision;
  }
  // Ben's decisions and settled matches stay; new and unsettled projects are matched (again).
  if (existing && existing.decision !== 'needs_review') {
    await ctx.db.update(companycamProjects).set(base).where(eq(companycamProjects.id, existing.id));
    return existing.decision;
  }
  ctx.matchIndex ??= await MatchIndex.load(ctx.db);
  const m = await ctx.matchIndex.match(ctx.db, facts);
  const decided = m.status === 'matched'
    ? { decision: 'matched', method: m.method, customerId: m.customerId, jobId: m.jobId, candidates: [], note: null }
    : {
      decision: 'needs_review', method: m.method, customerId: null, jobId: null, candidates: m.candidates,
      note: m.status === 'several'
        ? (m.method === 'address' ? 'Several customers have this address.' : m.method === 'contact' ? 'The project’s contact matches several customers.' : 'Several customers or jobs have this name.')
        : 'No customer matches the address, the name or the contact.',
    };
  await ctx.db.insert(companycamProjects).values({ ccId, ...base, ...decided })
    .onConflictDoUpdate({ target: companycamProjects.ccId, set: { ...base, ...decided } });
  return decided.decision;
}

async function projectsPhase(ctx: Ctx): Promise<PhaseResult> {
  let page = Number(ctx.cursor.page ?? 1);
  const seen = new Set((ctx.cursor.projectIds ?? []) as string[]);
  for (;;) {
    // Some accounts cap result pages below per_page. Only an empty page proves exhaustion.
    const list = await ctx.client.projects(page, ctx.options.archiveUnmatched);
    if (!list.length) break;
    for (const p of list) {
      const id = String(p.id);
      if (!p.id || seen.has(id)) throw new CompanyCamError('Project list changed or repeated. Recheck CompanyCam before continuing.');
      seen.add(id);
      if (p.status && p.status !== 'active' && p.status !== 'archived') continue;
      await upsertProject(ctx, p, ctx.options.archiveUnmatched);
      ctx.bump('projectsListed');
    }
    ctx.cursor.projectIds = [...seen];
    page++;
    ctx.cursor.page = page;
    await ctx.save();
    if (ctx.outOfTime()) return 'more';
  }
  const by = await decisionCounts(ctx.db);
  ctx.counts.projectsMatched = (by.matched ?? 0) + (by.resolved ?? 0) + (by.new_customer ?? 0);
  ctx.counts.projectsReview = by.needs_review ?? 0;
  return 'done';
}

async function decisionCounts(db: Db): Promise<Record<string, number>> {
  const rows = await db.select({ d: companycamProjects.decision, n: sql<number>`count(*)::int` }).from(companycamProjects).groupBy(companycamProjects.decision);
  return Object.fromEntries(rows.map((r) => [r.d, Number(r.n)]));
}

// ---------------------------------------------------------------------------------------------------------------
// count (dry run): photos per project, the image kinds CompanyCam lists, and a size sample
// ---------------------------------------------------------------------------------------------------------------

async function countPhase(ctx: Ctx): Promise<PhaseResult> {
  const kinds = new Set<string>((ctx.state.kinds as string[] | undefined) ?? []);
  const samples = (ctx.state.samples as number[] | undefined) ?? [];
  const statuses = (ctx.state.statuses ?? {}) as Record<string, number>;
  try {
    for (;;) {
      const [proj] = await ctx.db.select().from(companycamProjects).where(gt(companycamProjects.id, Number(ctx.cursor.afterRowId ?? 0))).orderBy(asc(companycamProjects.id)).limit(1);
      if (!proj) break;
      let after = (ctx.cursor.after as string | null | undefined) ?? null;
      let seen = Number(ctx.cursor.seen ?? 0);
      let sampled = Number(ctx.cursor.sampled ?? 0);
      for (;;) {
        const page = await ctx.client.projectPhotos(proj.ccId, after);
        for (const p of page.items) {
          if (p.status === 'deleted') continue;
          seen++;
          for (const u of p.uris ?? []) kinds.add(String(u.type ?? '').toLowerCase());
          const ps = p.processing_status ?? 'unknown';
          statuses[ps] = (statuses[ps] ?? 0) + 1;
          const original = renditions(p).original;
          if (original && sampled < 2 && samples.length < SAMPLE_SIZES) {
            const size = await ctx.client.size(original);
            if (size) samples.push(size);
            sampled++;
          }
        }
        after = page.next;
        if (!after) break;
        ctx.cursor = { afterRowId: ctx.cursor.afterRowId, after, seen, sampled };
        if (ctx.outOfTime()) return 'more';
      }
      await ctx.db.update(companycamProjects).set({ ccPhotoCount: seen, updatedAt: new Date() }).where(eq(companycamProjects.id, proj.id));
      ctx.bump('photosListed', seen);
      ctx.cursor = { afterRowId: proj.id };
      if (ctx.outOfTime()) return 'more';
    }
    if (ctx.state.tagCount === undefined) {
      let n = 0;
      for (let page = 1; page < 200; page++) {
        const list = await ctx.client.tags(page);
        n += list.length;
        if (list.length < PER_PAGE) break;
      }
      ctx.state.tagCount = n;
    }
    return 'done';
  } finally {
    ctx.state.kinds = [...kinds].filter(Boolean).sort();
    ctx.state.samples = samples;
    ctx.state.statuses = statuses;
  }
}

async function dryRunReport(ctx: Ctx): Promise<CompanyCamDryRunReport> {
  const [agg] = await ctx.db.select({
    projects: sql<number>`count(*)::int`, archived: sql<number>`count(*) filter (where ${companycamProjects.archived})::int`,
    photos: sql<number>`coalesce(sum(${companycamProjects.ccPhotoCount}), 0)::int`,
  }).from(companycamProjects);
  const by = await decisionCounts(ctx.db);
  const samples = (ctx.state.samples as number[] | undefined) ?? [];
  const average = samples.length ? Math.round(samples.reduce((a, b) => a + b, 0) / samples.length) : null;
  const photos = Number(agg?.photos ?? 0);
  const kinds = (ctx.state.kinds as string[] | undefined) ?? [];
  const statuses = (ctx.state.statuses ?? {}) as Record<string, number>;
  const notes: string[] = [];
  if (kinds.length) notes.push(`Image sizes CompanyCam lists: ${kinds.join(', ')}.${kinds.some((k) => /annotat|markup/.test(k)) ? ' Marked-up versions are listed and come over too.' : ' No marked-up versions are listed.'}`);
  const unusual = Object.entries(statuses).filter(([k]) => k !== 'processed');
  if (unusual.length) notes.push(`Photo processing in CompanyCam: ${Object.entries(statuses).map(([k, v]) => `${v} ${k}`).join(', ')}.`);
  if (average) notes.push(`Size estimate from ${samples.length} originals (about ${(average / 1048576).toFixed(1)} MB each); the smaller copies add a little.`);
  if (ctx.options.comments) notes.push('Comments are read with one extra CompanyCam call per photo; switch them off for a faster copy.');
  return {
    company: (ctx.state.companyName as string | null) ?? null,
    projects: Number(agg?.projects ?? 0), archivedProjects: Number(agg?.archived ?? 0), photos,
    users: Number(ctx.state.userCount ?? 0), tags: (ctx.state.tagCount as number | undefined) ?? null,
    sampledPhotos: samples.length, averageBytes: average, estimatedBytes: average !== null ? average * photos : null,
    match: { matched: by.matched ?? 0, needsReview: by.needs_review ?? 0, resolved: (by.resolved ?? 0) + (by.new_customer ?? 0), skipped: by.skipped ?? 0 },
    notes, errors: [],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// tags: read photo tags by tag (a few calls per tag) instead of one call per photo
// ---------------------------------------------------------------------------------------------------------------

async function tagsPhase(ctx: Ctx): Promise<PhaseResult> {
  if (!ctx.state.tagList) {
    const list: Array<{ id: string; name: string }> = [];
    for (let page = 1; page < 200; page++) {
      const items = await ctx.client.tags(page);
      list.push(...items.map((t) => ({ id: String(t.id), name: (t.display_value || t.value || '').trim() })).filter((t) => t.name));
      if (items.length < PER_PAGE) break;
    }
    ctx.state.tagList = list;
    await ctx.save();
  }
  const list = ctx.state.tagList as Array<{ id: string; name: string }>;
  let i = Number(ctx.cursor.tagIndex ?? 0);
  let after = (ctx.cursor.after as string | null | undefined) ?? null;
  while (i < list.length) {
    const tag = list[i]!;
    const page = await ctx.client.photosWithTag(tag.id, after);
    if (!ctx.state.tagMode && page.items.length) {
      // Is the tag filter honoured? Check the first and last photo's own tags once; if not, tags are read per photo.
      const probe = [page.items[0]!, page.items[page.items.length - 1]!];
      for (const p of probe) {
        const own = await ctx.client.photoTags(String(p.id));
        if (!own.some((t) => String(t.id) === tag.id || (t.display_value ?? '').trim() === tag.name)) {
          ctx.state.tagMode = 'per_photo';
          return 'done';
        }
      }
      ctx.state.tagMode = 'by_tag';
    }
    const seen = new Map<string, string | null>();
    for (const p of page.items) seen.set(String(p.id), p.project_id != null ? String(p.project_id) : null);
    if (seen.size) {
      await ctx.db.insert(companycamPhotos).values([...seen].map(([ccId, ccProjectId]) => ({ ccId, ccProjectId, tags: [tag.name] })))
        .onConflictDoUpdate({
          target: companycamPhotos.ccId,
          set: { tags: sql`array(select distinct x from unnest(${companycamPhotos.tags} || excluded.tags) as x order by x)`, updatedAt: new Date() },
        });
    }
    if (page.next) after = page.next;
    else {
      i++;
      after = null;
    }
    ctx.cursor = { tagIndex: i, after };
    if (ctx.outOfTime() && i < list.length) return 'more';
  }
  ctx.state.tagMode ??= 'by_tag';
  return 'done';
}

// ---------------------------------------------------------------------------------------------------------------
// photos: every importable project, page by page, a few photos in parallel
// ---------------------------------------------------------------------------------------------------------------

interface PageInBatch { proj: CompanyCamProjectRow; next: string | null; ids: string[] }
interface Task { photo: CcPhoto; proj: CompanyCamProjectRow }

/**
 * Runs `work` over `items` with at most `n` at a time; stops taking new ones when `stop()` says so (but always starts
 * at least one, so every call moves the run on).
 */
export async function pool<T>(items: T[], n: number, work: (t: T) => Promise<void>, stop: () => boolean): Promise<{ done: Set<number>; error: unknown }> {
  const done = new Set<number>();
  let next = 0;
  let error: unknown = null;
  const worker = async () => {
    while (next < items.length && !error && (next === 0 || !stop())) {
      const i = next++;
      try {
        await work(items[i]!);
        done.add(i);
      } catch (err) {
        error ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return { done, error };
}

async function recordsFor(db: Db, ids: string[]) {
  if (!ids.length) return new Map<string, typeof companycamPhotos.$inferSelect>();
  const rows = await db.select().from(companycamPhotos).where(inArray(companycamPhotos.ccId, ids));
  return new Map(rows.map((r) => [r.ccId, r]));
}
const SETTLED = new Set(['copied', 'skipped']);

/** Processes photos in parallel and reports which were finished (settled before, or done now). */
async function copyAll(ctx: Ctx, tasks: Task[]): Promise<Set<string>> {
  const known = await recordsFor(ctx.db, tasks.map((t) => String(t.photo.id)));
  const finished = new Set<string>();
  const todo: Task[] = [];
  for (const t of tasks) {
    const r = known.get(String(t.photo.id));
    if (r && SETTLED.has(r.status)) finished.add(String(t.photo.id));
    else todo.push(t);
  }
  const { done, error } = await pool(todo, ctx.options.concurrency, (t) => processPhoto(ctx, t.photo, t.proj, known.get(String(t.photo.id)) ?? null), ctx.outOfTime);
  for (const i of done) finished.add(String(todo[i]!.photo.id));
  if (error) throw error;
  return finished;
}

// Null destinations are valid only for a deliberately unassigned project in an opted-in run.
function eligibleProjects(options: Partial<RunOptions>) {
  const assigned = and(inArray(companycamProjects.decision, [...IMPORTABLE]), or(isNotNull(companycamProjects.customerId), isNotNull(companycamProjects.jobId)));
  return options.archiveUnmatched
    ? or(assigned, and(eq(companycamProjects.decision, 'unassigned'), isNull(companycamProjects.customerId), isNull(companycamProjects.jobId)))
    : assigned;
}

async function photosPhase(ctx: Ctx): Promise<PhaseResult> {
  const started = Date.now();
  let first = true;
  try {
    for (;;) {
      if (!first && ctx.outOfTime()) return 'more';
      first = false;
      const projects = await ctx.db.select().from(companycamProjects)
        .where(and(eligibleProjects(ctx.options), eq(companycamProjects.importState, 'pending')))
        .orderBy(asc(companycamProjects.id)).limit(25);
      if (!projects.length) return 'done';
      // A batch: pages from one or more projects until the workers have enough to do.
      const target = ctx.options.concurrency * 3;
      const pages: PageInBatch[] = [];
      const tasks: Task[] = [];
      for (const proj of projects) {
        let cursor = proj.photoCursor;
        for (;;) {
          const page = await ctx.client.projectPhotos(proj.ccId, cursor);
          pages.push({ proj, next: page.next, ids: page.items.map((p) => String(p.id)) });
          for (const photo of page.items) tasks.push({ photo, proj });
          ctx.bump('photosListed', page.items.length);
          if (!page.next || tasks.length >= target || pages.length >= 10) break;
          cursor = page.next;
        }
        if (tasks.length >= target || pages.length >= 10 || ctx.outOfTime()) break;
      }
      const finished = await copyAll(ctx, tasks);
      // Each page's cursor moves on only when every photo on it is settled (copied, skipped or recorded as failed),
      // and in order: a stop in the middle reads that page again next time, and its stored photos are not re-read.
      for (const pg of pages) {
        if (!pg.ids.every((id) => finished.has(id))) return 'more';
        const last = !pg.next;
        await ctx.db.update(companycamProjects).set({
          photoCursor: pg.next, pagesDone: sql`${companycamProjects.pagesDone} + 1`, photosSeen: sql`${companycamProjects.photosSeen} + ${pg.ids.length}`,
          ...(last ? { importState: 'done' } : {}), updatedAt: new Date(),
        }).where(eq(companycamProjects.id, pg.proj.id));
        pg.proj.photoCursor = pg.next;
        if (last) ctx.bump('projectsDone');
      }
      await ctx.save();
    }
  } finally {
    ctx.bump('activeMs', Date.now() - started);
  }
}

/** Stores or updates the record of one photo. */
async function putPhoto(db: Db, runId: number, ccId: string, ccProjectId: string | null, v: Partial<typeof companycamPhotos.$inferInsert>) {
  const values = { ...v, lastRunId: runId, updatedAt: new Date() };
  await db.insert(companycamPhotos).values({ ccId, ccProjectId, ...values }).onConflictDoUpdate({ target: companycamPhotos.ccId, set: { ccProjectId, ...values } });
}

/**
 * One photo: skipped when CompanyCam deleted it or marked it a duplicate, already-here when the Photos module has it,
 * otherwise downloaded (CompanyCam's own sizes) and stored with its time, author, place, tags, caption and comments.
 * Problems are recorded on the photo (retried later); only "slow down" and a refused token stop the call.
 */
/**
 * CompanyCam sends a photo's description as text, or as an object (seen on the real account: e.g. { content | text |
 * body | html }), or nothing. Any of those becomes plain caption text; anything else is no caption.
 */
export function captionText(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === 'string') return v.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || null;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(captionText).filter(Boolean).join(' ') || null;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    for (const k of ['content', 'text', 'body', 'value', 'description', 'html']) if (o[k] != null) return captionText(o[k]);
  }
  return null;
}

export async function processPhoto(ctx: Ctx, photo: CcPhoto, proj: CompanyCamProjectRow, record: typeof companycamPhotos.$inferSelect | null): Promise<void> {
  const ccId = String(photo.id);
  const db = ctx.db;
  const runId = ctx.run.id;
  if (photo.project_id != null && String(photo.project_id) !== proj.ccId) throw new CompanyCamError('Photo belongs to a different CompanyCam project.');
  if (photo.status === 'deleted' || photo.processing_status === 'duplicate') {
    await putPhoto(db, runId, ccId, proj.ccId, { status: 'skipped', lastError: photo.status === 'deleted' ? 'Deleted in CompanyCam.' : 'CompanyCam marked it a duplicate of another photo.' });
    ctx.bump('skipped');
    return;
  }
  try {
    if (await photoExists(db, 'companycam', photoRef(ccId))) {
      await putPhoto(db, runId, ccId, proj.ccId, { status: 'copied', lastError: null, nextAttemptAt: null });
      ctx.bump('alreadyHere');
      return;
    }
    if (photo.processing_status === 'pending' || photo.processing_status === 'processing') throw new CompanyCamError('Still being processed in CompanyCam; it is tried again later.');
    let r = renditions(photo);
    let refreshed = false;
    const refresh = async () => {
      photo = await ctx.client.photo(ccId);
      if (String(photo.id) !== ccId || (photo.project_id != null && String(photo.project_id) !== proj.ccId)) {
        throw new CompanyCamError('CompanyCam returned a different photo or project.');
      }
      r = renditions(photo);
      refreshed = true;
    };
    if (!r.original) await refresh();
    if (!r.original) throw new CompanyCamError('CompanyCam lists no original for this photo.');
    let original: Awaited<ReturnType<CompanyCamClient['download']>>;
    try {
      original = await ctx.client.download(r.original);
    } catch (err) {
      // An old image link: read the photo again for fresh links, once.
      if (refreshed || fatal(err) || !(err instanceof CompanyCamError) || ![401, 403, 404, 410].includes(err.status ?? 0)) throw err;
      await refresh();
      if (!r.original) throw err;
      original = await ctx.client.download(r.original);
    }
    const problems: string[] = [];
    const optional = async (url: string | null, what: string): Promise<PhotoBlob | null> => {
      if (!url || url === r.original) return null;
      try {
        const d = await ctx.client.download(url);
        return { data: d.data, contentType: d.contentType };
      } catch (err) {
        if (fatal(err)) throw err;
        problems.push(`${what}: ${message(err)}`);
        return null;
      }
    };
    const display = await optional(r.display, 'web size');
    const thumbnail = await optional(r.thumbnail, 'thumbnail');
    const annotated = await optional(r.annotated, 'marked-up version');
    let comments: Array<{ author: string | null; text: string; at: string | null }> | null = null;
    if (ctx.options.comments) {
      try {
        comments = (await ctx.client.photoComments(ccId)).filter((c) => c.status !== 'deleted' && (c.content ?? '').trim())
          .map((c) => ({ author: c.creator_name ?? null, text: String(c.content).trim(), at: unix(c.created_at)?.toISOString() ?? null }));
      } catch (err) {
        if (fatal(err)) throw err;
        problems.push(`comments: ${message(err)}`);
      }
    }
    let tags = record?.tags ?? [];
    if (ctx.state.tagMode === 'per_photo') {
      try {
        tags = (await ctx.client.photoTags(ccId)).map((t) => (t.display_value || t.value || '').trim()).filter(Boolean);
      } catch (err) {
        if (fatal(err)) throw err;
        problems.push(`tags: ${message(err)}`);
      }
    }
    const md5Ok = photo.hash ? photo.hash.toLowerCase() === original.md5 : null;
    const who = photo.creator_id != null ? (ctx.state.userMap as Record<string, { name: string; userId: string | null }> | undefined)?.[String(photo.creator_id)] : undefined;
    const lat = typeof photo.coordinates?.lat === 'number' ? photo.coordinates.lat : null;
    const lng = typeof photo.coordinates?.lon === 'number' ? photo.coordinates.lon : null;
    const saved = await savePhoto(db, {
      jobId: proj.jobId, customerId: proj.customerId,
      takenAt: unix(photo.captured_at) ?? unix(photo.created_at) ?? new Date(),
      takenByUserId: who?.userId ?? null, takenByName: captionText(photo.creator_name ?? who?.name),
      caption: captionText(photo.description), tags,
      lat: lat === 0 && lng === 0 ? null : lat, lng: lat === 0 && lng === 0 ? null : lng,
      source: 'companycam', sourceRef: photoRef(ccId),
      original: { data: original.data, contentType: original.contentType }, display, thumbnail, annotated,
      extra: {
        companycam: {
          photoId: ccId, projectId: proj.ccId, projectName: proj.name, projectArchived: proj.archived, photoUrl: photo.photo_url ?? null, internal: photo.internal ?? null,
          creatorId: photo.creator_id ?? null, creatorType: photo.creator_type ?? null, capturedAt: photo.captured_at ?? null, createdAt: photo.created_at ?? null,
          hash: photo.hash ?? null, md5Matches: md5Ok, kinds: r.kinds, originalUrl: r.original,
          ...(problems.length ? { notCopied: problems } : {}),
        },
        ...(comments && comments.length ? { comments } : {}),
      },
    });
    const bytes = original.data.length + (display?.data.length ?? 0) + (thumbnail?.data.length ?? 0) + (annotated?.data.length ?? 0);
    await putPhoto(db, runId, ccId, proj.ccId, { status: 'copied', photoId: saved.photoId, bytes, md5Ok, lastError: problems.length ? problems.join('; ').slice(0, 500) : null, nextAttemptAt: null });
    ctx.bump('copied');
    ctx.bump('bytes', bytes);
    if (md5Ok === false) ctx.bump('md5Mismatch');
  } catch (err) {
    if (fatal(err)) throw err;
    const attempts = (record?.attempts ?? 0) + 1;
    await putPhoto(db, runId, ccId, proj.ccId, {
      status: 'failed', attempts, lastError: message(err), nextAttemptAt: new Date(Date.now() + 60_000 * 2 ** Math.min(attempts - 1, 4)),
    });
    ctx.bump('failed');
  }
}

async function projectByCcId(ctx: Ctx, ccId: string | null): Promise<CompanyCamProjectRow | null> {
  if (!ccId) return null;
  if (!ctx.projectCache.has(ccId)) {
    const [row] = await ctx.db.select().from(companycamProjects).where(eq(companycamProjects.ccId, ccId));
    ctx.projectCache.set(ccId, row ?? null);
  }
  return ctx.projectCache.get(ccId)!;
}

// ---------------------------------------------------------------------------------------------------------------
// retry: failed photos again, with a growing wait (1, 2, 4, 8 minutes), up to five tries per import
// ---------------------------------------------------------------------------------------------------------------

async function retryPhase(ctx: Ctx): Promise<PhaseResult> {
  const eligible = inArray(companycamPhotos.ccProjectId,
    ctx.db.select({ ccId: companycamProjects.ccId }).from(companycamProjects).where(eligibleProjects(ctx.options)));
  const started = Date.now();
  let first = true;
  try {
    for (;;) {
      if (!first && ctx.outOfTime()) return 'more';
      first = false;
      const due = await ctx.db.select().from(companycamPhotos)
        .where(and(eligible, eq(companycamPhotos.status, 'failed'), sql`${companycamPhotos.attempts} < ${MAX_ATTEMPTS}`, or(isNull(companycamPhotos.nextAttemptAt), lte(companycamPhotos.nextAttemptAt, new Date())),
          gt(companycamPhotos.id, Number(ctx.cursor.afterId ?? 0))))
        .orderBy(asc(companycamPhotos.id)).limit(ctx.options.concurrency * 2);
      if (!due.length) {
        const [waiting] = await ctx.db.select({ n: sql<number>`count(*)::int`, at: sql<string | null>`min(${companycamPhotos.nextAttemptAt})` }).from(companycamPhotos)
          .where(and(eligible, eq(companycamPhotos.status, 'failed'), sql`${companycamPhotos.attempts} < ${MAX_ATTEMPTS}`));
        if (Number(waiting?.n ?? 0) > 0) {
          ctx.cursor = { waitingUntil: waiting?.at ?? null }; // the next call looks again (from the start)
          return 'more';
        }
        return 'done';
      }
      const { error } = await pool(due, ctx.options.concurrency, async (rec) => {
        const proj = await projectByCcId(ctx, rec.ccProjectId);
        if (!proj || (!(IMPORTABLE as readonly string[]).includes(proj.decision) && !(ctx.options.archiveUnmatched && proj.decision === 'unassigned'))) {
          throw new CompanyCamError('Project destination changed. Review the project before retrying.');
        }
        let photo: CcPhoto;
        try {
          photo = await ctx.client.photo(rec.ccId);
        } catch (err) {
          if (fatal(err)) throw err;
          if (err instanceof CompanyCamError && err.status === 404) {
            await putPhoto(ctx.db, ctx.run.id, rec.ccId, rec.ccProjectId, { status: 'skipped', lastError: 'No longer in CompanyCam.' });
            ctx.bump('skipped');
            return;
          }
          await putPhoto(ctx.db, ctx.run.id, rec.ccId, rec.ccProjectId, { attempts: rec.attempts + 1, lastError: message(err), nextAttemptAt: new Date(Date.now() + 60_000 * 2 ** Math.min(rec.attempts, 4)) });
          return;
        }
        if (String(photo.id) !== rec.ccId) throw new CompanyCamError('CompanyCam returned a different photo.');
        ctx.bump('retried');
        await processPhoto(ctx, photo, proj, rec);
      }, ctx.outOfTime);
      if (error) throw error;
      ctx.cursor = { afterId: due[due.length - 1]!.id };
    }
  } finally {
    ctx.bump('activeMs', Date.now() - started);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// verify: CompanyCam's photos per project against the records here; any not here are copied now
// ---------------------------------------------------------------------------------------------------------------

async function verifyPhase(ctx: Ctx): Promise<PhaseResult> {
  const started = Date.now();
  let first = true;
  try {
    for (;;) {
      if (!first && ctx.outOfTime()) return 'more';
      first = false;
      const [proj] = await ctx.db.select().from(companycamProjects)
        .where(and(eligibleProjects(ctx.options), eq(companycamProjects.importState, 'done'), or(isNull(companycamProjects.verifyState), sql`${companycamProjects.verifyState} <> 'done'`)))
        .orderBy(asc(companycamProjects.id)).limit(1);
      if (!proj) return 'done';
      const page = await ctx.client.projectPhotos(proj.ccId, proj.verifyCursor);
      const active = page.items.filter((p) => p.status !== 'deleted');
      const known = await recordsFor(ctx.db, active.map((p) => String(p.id)));
      const missing = active.filter((p) => !SETTLED.has(known.get(String(p.id))?.status ?? ''));
      if (missing.length) {
        ctx.bump('verifyMissing', missing.length);
        const finished = await copyAll(ctx, missing.map((photo) => ({ photo, proj })));
        if (!missing.every((p) => finished.has(String(p.id)))) return 'more';
      }
      const seen = proj.verifySeen + active.length;
      if (page.next) {
        await ctx.db.update(companycamProjects).set({ verifyCursor: page.next, verifySeen: seen, verifyState: 'running', updatedAt: new Date() }).where(eq(companycamProjects.id, proj.id));
        continue;
      }
      const [local] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(companycamPhotos)
        .where(and(eq(companycamPhotos.ccProjectId, proj.ccId), eq(companycamPhotos.status, 'copied')));
      await ctx.db.update(companycamProjects).set({
        verifyCursor: null, verifySeen: seen, verifyState: 'done', verifiedCcCount: seen, ccPhotoCount: seen, verifiedLocalCount: Number(local?.n ?? 0),
        verifiedAt: new Date(), updatedAt: new Date(),
      }).where(eq(companycamProjects.id, proj.id));
      ctx.bump('verifiedProjects');
    }
  } finally {
    ctx.bump('activeMs', Date.now() - started);
  }
}

const PHASE_FNS: Record<CompanyCamPhase, (ctx: Ctx) => Promise<PhaseResult>> = {
  company: companyPhase, users: usersPhase, projects: projectsPhase, count: countPhase, tags: tagsPhase, photos: photosPhase, retry: retryPhase, verify: verifyPhase,
};

// ---------------------------------------------------------------------------------------------------------------
// Review: Ben picks the customer (and job), keeps a project as its own customer, or skips it
// ---------------------------------------------------------------------------------------------------------------

export type Resolution =
  | { action: 'customer'; customerId: string; jobId?: string | null }
  | { action: 'new_customer' }
  | { action: 'skip' }
  | { action: 'review' };

export async function resolveProject(db: Db, id: number, body: Resolution, by: { id: string | null; name: string }) {
  const [row] = await db.select().from(companycamProjects).where(eq(companycamProjects.id, id));
  if (!row) throw notFound('No such CompanyCam project.');
  const [copied] = await db.select({ n: sql<number>`count(*)::int` }).from(companycamPhotos).where(and(eq(companycamPhotos.ccProjectId, row.ccId), eq(companycamPhotos.status, 'copied')));
  if (Number(copied?.n ?? 0) > 0) throw conflict('Its photos are already saved. Move them from the Photos page instead.', 'already_copied');
  const done = { resolvedByName: by.name, resolvedAt: new Date(), updatedAt: new Date(), importState: 'pending', photoCursor: null, pagesDone: 0, photosSeen: 0 };
  let values: Partial<typeof companycamProjects.$inferInsert>;
  if (body.action === 'customer') {
    const [c] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, body.customerId), isNull(customers.mergedIntoId), isNull(customers.removedAt)));
    if (!c) throw badRequest('That customer is not in ProTech OS (or was folded into another).', 'no_customer');
    if (body.jobId) {
      const [j] = await db.select({ id: coreProjects.id }).from(coreProjects).where(and(eq(coreProjects.id, body.jobId), eq(coreProjects.customerId, body.customerId)));
      if (!j) throw badRequest('That job is not one of this customer’s jobs.', 'no_job');
    }
    values = { ...done, decision: 'resolved', method: 'picked', customerId: body.customerId, jobId: body.jobId ?? null, note: null };
  } else if (body.action === 'new_customer') {
    const customerId = row.decision === 'new_customer' && row.customerId ? row.customerId : await customerFromProject(db, row, by);
    values = { ...done, decision: 'new_customer', method: 'new_customer', customerId, jobId: null, note: null };
  } else if (body.action === 'skip') {
    values = { ...done, decision: 'skipped', method: null, customerId: null, jobId: null, note: 'Skipped: its photos are not copied.' };
  } else {
    values = { ...done, decision: 'needs_review', method: null, customerId: null, jobId: null, resolvedByName: null, resolvedAt: null, note: 'Back on the review list.' };
  }
  const [updated] = await db.update(companycamProjects).set(values).where(eq(companycamProjects.id, id)).returning();
  await audit(db, null, {
    module: 'admin', action: `companycam_move.project_${body.action}`, entity: 'companycam_project', entityId: row.ccId,
    before: { decision: row.decision, customerId: row.customerId, jobId: row.jobId }, after: { decision: updated!.decision, customerId: updated!.customerId, jobId: updated!.jobId, by: by.name },
  });
  return updated!;
}

/** "Keep as its own customer": a customer (with the site address) made from the CompanyCam project. */
async function customerFromProject(db: Db, row: CompanyCamProjectRow, by: { id: string | null; name: string }): Promise<string> {
  const contact = row.contact ?? {};
  const a = row.address ?? {};
  const name = (contact.name ?? '').trim() || row.name.trim() || 'Customer from CompanyCam';
  const customerId = await db.transaction(async (tx) => {
    const [c] = await tx.insert(customers).values({
      displayName: name.slice(0, 200), email: contact.email?.trim() || null, phone: contact.phone?.trim() || null, source: 'companycam',
      notes: `Made from the CompanyCam project “${row.name}” when its photos were moved.`, createdById: by.id, updatedById: by.id,
    }).returning({ id: customers.id });
    if (a.street_address_1?.trim()) {
      await tx.insert(properties).values({
        customerId: c!.id, label: row.name.slice(0, 120) || null, address1: a.street_address_1.trim(), address2: a.street_address_2?.trim() || null,
        city: a.city?.trim() || null, state: a.state?.trim() || null, postalCode: a.postal_code?.trim() || null, country: a.country?.trim() || null,
      });
    }
    return c!.id;
  });
  await addTimeline(db, { customerId, kind: 'note', title: `Customer added from CompanyCam by ${by.name}`, actorUserId: by.id, module: 'crm', sourceRef: `companycam:project:${row.ccId}` });
  return customerId;
}

// ---------------------------------------------------------------------------------------------------------------
// What the page and the bots read
// ---------------------------------------------------------------------------------------------------------------

export async function photoTotals(db: Db) {
  const rows = await db.select({ s: companycamPhotos.status, n: sql<number>`count(*)::int`, b: sql<number>`coalesce(sum(${companycamPhotos.bytes}), 0)::bigint`,
    warnings: sql<number>`count(*) filter (where ${companycamPhotos.lastError} is not null)::int`,
    warningTypes: sql<string[]>`array_remove(array[
      case when bool_or(${companycamPhotos.lastError} like '%comments:%') then 'comments' end,
      case when bool_or(${companycamPhotos.lastError} like '%tags:%') then 'tags' end,
      case when bool_or(${companycamPhotos.lastError} like '%marked-up version:%') then 'markup' end,
      case when bool_or(${companycamPhotos.lastError} like '%web size:%') then 'display' end,
      case when bool_or(${companycamPhotos.lastError} like '%thumbnail:%') then 'thumbnail' end
    ], null)`,
  })
    .from(companycamPhotos).groupBy(companycamPhotos.status);
  const out = { copied: 0, skipped: 0, failed: 0, pending: 0, bytes: 0, withWarnings: 0, warningTypes: [] as string[] };
  for (const r of rows) {
    if (r.s === 'copied' || r.s === 'skipped' || r.s === 'failed' || r.s === 'pending') out[r.s] = Number(r.n);
    if (r.s === 'copied') {
      out.withWarnings = Number(r.warnings);
      out.warningTypes = r.warningTypes;
    }
    out.bytes += Number(r.b);
  }
  return out;
}

export async function projectTotals(db: Db) {
  const [agg] = await db.select({
    total: sql<number>`count(*)::int`,
    matched: sql<number>`count(*) filter (where ${companycamProjects.decision} = 'matched')::int`,
    resolved: sql<number>`count(*) filter (where ${companycamProjects.decision} in ('resolved', 'new_customer'))::int`,
    unassigned: sql<number>`count(*) filter (where ${companycamProjects.decision} = 'unassigned')::int`,
    needsReview: sql<number>`count(*) filter (where ${companycamProjects.decision} = 'needs_review')::int`,
    skipped: sql<number>`count(*) filter (where ${companycamProjects.decision} = 'skipped')::int`,
    done: sql<number>`count(*) filter (where ${companycamProjects.importState} = 'done' and ${companycamProjects.decision} in ('matched', 'resolved', 'new_customer', 'unassigned'))::int`,
    verified: sql<number>`count(*) filter (where ${companycamProjects.verifyState} = 'done')::int`,
    mismatched: sql<number>`count(*) filter (where ${companycamProjects.verifyState} = 'done' and ${companycamProjects.verifiedLocalCount} is distinct from ${companycamProjects.verifiedCcCount})::int`,
    expectedPhotos: sql<number | null>`sum(${companycamProjects.ccPhotoCount}) filter (where ${companycamProjects.decision} in ('matched', 'resolved', 'new_customer', 'unassigned'))::int`,
    unknownCounts: sql<number>`count(*) filter (where ${companycamProjects.ccPhotoCount} is null and ${companycamProjects.decision} in ('matched', 'resolved', 'new_customer', 'unassigned'))::int`,
  }).from(companycamProjects);
  const n = (v: unknown) => Number(v ?? 0);
  return {
    total: n(agg?.total), matched: n(agg?.matched), resolved: n(agg?.resolved), needsReview: n(agg?.needsReview), skipped: n(agg?.skipped),
    done: n(agg?.done), verified: n(agg?.verified), mismatched: n(agg?.mismatched),
    unassigned: n(agg?.unassigned), importable: n(agg?.matched) + n(agg?.resolved) + n(agg?.unassigned),
    /** CompanyCam's photo count over the projects being copied, when every one has been counted. */
    expectedPhotos: agg?.expectedPhotos != null && n(agg?.unknownCounts) === 0 ? n(agg.expectedPhotos) : null,
  };
}

/** Photos a minute over the time spent copying, and the minutes left at that pace. */
export function progress(run: CompanyCamRun | null, photos: Awaited<ReturnType<typeof photoTotals>>, expected: number | null) {
  const c = run?.counts ?? {};
  const handled = (c.copied ?? 0) + (c.alreadyHere ?? 0) + (c.skipped ?? 0);
  const minutes = (c.activeMs ?? 0) / 60_000;
  const rate = minutes > 0.05 && handled > 0 ? handled / minutes : null;
  const left = expected !== null ? Math.max(0, expected - photos.copied - photos.skipped) : null;
  return { photosPerMinute: rate ? Math.round(rate * 10) / 10 : null, photosLeft: left, etaMinutes: rate && left !== null ? Math.ceil(left / rate) : null };
}

const view = (r: CompanyCamRun | null) => r && {
  id: r.id, mode: r.mode, status: r.status, phase: r.phase, phaseLabel: r.phase ? PHASE_LABELS[r.phase as CompanyCamPhase] : null,
  phases: PHASES[r.mode as CompanyCamMode].map((key) => ({ key, label: PHASE_LABELS[key] })),
  options: r.options, counts: r.counts, report: r.report, error: r.error, ticks: r.ticks, startedByName: r.startedByName,
  startedAt: r.startedAt, finishedAt: r.finishedAt, updatedAt: r.updatedAt, waitingUntil: (r.cursor as { waitingUntil?: string } | null)?.waitingUntil ?? null,
};
export type RunView = NonNullable<ReturnType<typeof view>>;

/** Everything the admin page and the bots' status tool show. Counts only. */
export async function overview(db: Db) {
  const [connection, run, lastImport, lastDryRun, lastVerify, photos, projectsAgg] = await Promise.all([
    connectionState(db), latestRun(db), latestRun(db, 'import'), latestRun(db, 'dry_run'), latestRun(db, 'verify'), photoTotals(db), projectTotals(db),
  ]);
  const current = run?.status === 'running' ? run : lastImport;
  return {
    connection, run: view(run), lastImport: view(lastImport), lastDryRun: view(lastDryRun), lastVerify: view(lastVerify),
    photos, projects: projectsAgg, progress: progress(current, photos, projectsAgg.expectedPhotos),
    maxAttempts: MAX_ATTEMPTS, tuning: { perMinute: tuning.perMinute },
  };
}
