// One job record (plan 5.1, SPN-001..006): every module's own "project" points at the CRM project
// (core.projects, from D-Tools) through a nullable core_project_id. This file reads and writes those links,
// and links existing records automatically where the match is unambiguous:
//   1. the D-Tools project id, 2. the D-Tools project number, 3. the exact customer + project name.
// Anything else waits on the "Link review" list (core.match_reviews, source job-link:<module>), where an
// admin picks the job or dismisses the record. Running it again never changes a link that is already set,
// and a record an admin unlinked or dismissed is never linked again automatically.
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { matchReviews } from '@shared/schema';
import { JOB_LINK_LABELS, JOB_LINK_MODULES, jobLinkReviewSource, type JobLinkModule, type JobRef } from '@shared/job-links';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { materialsConflict, norm } from './materials-match';
export { norm };

/** A module record that can be linked to a job. */
export interface LinkableRecord {
  id: string;
  name: string;
  client: string | null;
  address?: string | null;
  historyOfId?: string | null;
  historyJobId?: string | null;
  status?: string | null;
  number: string | null;
  dtoolsId: string | null;
  customerId: string | null;
  coreProjectId: string | null;
}

/** A job (CRM project) as the matcher sees it. */
export interface JobCandidate {
  id: string;
  name: string;
  number: string | null;
  dtoolsId: string | null;
  customerId: string | null;
  customerName: string | null;
}

const TABLES: Record<JobLinkModule, { table: SQL; rows: SQL }> = {
  projects: {
    table: sql`projects.projects`,
    rows: sql`select id::text as id, name, client_name as client, dtools_project_number as number, dtools_project_id as dtools_id,
      null::uuid as customer_id, core_project_id, history_of_id, history_job_id, status, site_address as address from projects.projects`,
  },
  timeclock: {
    table: sql`timeclock.projects`,
    rows: sql`select id::text as id, name, client_name as client, null::text as number, null::text as dtools_id,
      null::uuid as customer_id, core_project_id, address from timeclock.projects`,
  },
  proposals: {
    table: sql`proposals.projects`,
    rows: sql`select p.id::text as id, p.name, c.name as client, null::text as number, null::text as dtools_id,
      c.customer_id, p.core_project_id from proposals.projects p left join proposals.clients c on c.id = p.client_id`,
  },
  origin: {
    table: sql`origin.saved_configs`,
    rows: sql`select id::text as id, name, null::text as client, null::text as number, null::text as dtools_id,
      null::uuid as customer_id, core_project_id from origin.saved_configs`,
  },
  kgear: {
    table: sql`kgear.projects`,
    rows: sql`select id::text as id, name, null::text as client, null::text as number, null::text as dtools_id,
      null::uuid as customer_id, core_project_id from kgear.projects`,
  },
};

type Row = Record<string, unknown>;
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const toRecord = (r: Row): LinkableRecord => ({
  ...(r.history_of_id ? { historyOfId: str(r.history_of_id), historyJobId: str(r.history_job_id) } : {}),
  id: String(r.id), name: String(r.name ?? ''), client: str(r.client), number: str(r.number), dtoolsId: str(r.dtools_id),
  address: str(r.address), status: str(r.status), customerId: str(r.customer_id), coreProjectId: str(r.core_project_id),
});

async function records(db: Db, module: JobLinkModule, where?: SQL): Promise<LinkableRecord[]> {
  const q = where ? sql`select * from (${TABLES[module].rows}) r where ${where}` : TABLES[module].rows;
  return ((await db.execute(q)).rows as Row[]).map(toRecord);
}

export async function getLinkableRecord(db: Db, module: JobLinkModule, recordId: string): Promise<LinkableRecord | null> {
  const [row] = await records(db, module, sql`r.id = ${recordId}`);
  return row ?? null;
}

// Lock the list before its review everywhere, including the scheduled matcher.
export async function lockMaterialsList(db: Db, id: string) {
  const [list] = await records(db, 'projects', sql`r.id = ${id} for no key update`);
  return list;
}

export async function listJobCandidates(db: Db): Promise<JobCandidate[]> {
  const rows = (await db.execute(sql`select p.id, p.name, p.number, p.dtools_id, p.customer_id, c.display_name as customer_name
    from core.projects p left join core.customers c on c.id = p.customer_id`)).rows as Row[];
  return rows.map((r) => ({ id: String(r.id), name: String(r.name), number: str(r.number), dtoolsId: str(r.dtools_id), customerId: str(r.customer_id), customerName: str(r.customer_name) }));
}

export async function getJobRef(db: Db, coreProjectId: string): Promise<JobRef | null> {
  const [r] = (await db.execute(sql`select p.id, p.name, p.number, p.customer_id, c.display_name as customer_name
    from core.projects p left join core.customers c on c.id = p.customer_id where p.id = ${coreProjectId}`)).rows as Row[];
  return r ? { id: String(r.id), name: String(r.name), number: str(r.number), customerId: str(r.customer_id), customerName: str(r.customer_name) } : null;
}

/** Several jobs at once, by id (for lists that show "Job: name · customer" on each row). */
export async function jobRefs(db: Db, ids: Array<string | null | undefined>): Promise<Map<string, JobRef>> {
  const list = [...new Set(ids.filter((x): x is string => !!x))];
  if (!list.length) return new Map();
  const rows = (await db.execute(sql`select p.id, p.name, p.number, p.customer_id, c.display_name as customer_name
    from core.projects p left join core.customers c on c.id = p.customer_id where p.id in (${sql.join(list.map((v) => sql`${v}`), sql`, `)})`)).rows as Row[];
  return new Map(rows.map((r) => [String(r.id), { id: String(r.id), name: String(r.name), number: str(r.number), customerId: str(r.customer_id), customerName: str(r.customer_name) }]));
}

export type MatchRule = 'dtools_id' | 'dtools_number' | 'customer_name';
const evidence = (rec: LinkableRecord) => ({ ...rec, customerName: rec.client, address: rec.address ?? null });

/**
 * Never weaken a match after finding contradictory evidence. Sites and sold handoffs
 * are checked against the selected job again under lock before writing a link.
 */
export function jobCandidates(rec: LinkableRecord, jobs: JobCandidate[], module?: JobLinkModule):
    { rule: MatchRule | null; ids: string[]; hold?: string } {
  const materials = module === 'projects' || (!module && !!(rec.number || rec.dtoolsId));
  const byRule = (rule: MatchRule, pred: (j: JobCandidate) => boolean) => {
    const matches = jobs.filter(pred);
    if (!matches.length) return null;
    if (materials) {
      for (const job of matches) {
        const issue = materialsConflict(evidence(rec), { ...job, address: null });
        // Removing a conflicting match must not make an ambiguous number look unique.
        if (issue) return { rule, ids: [], hold: matches.length > 1 ? 'several_matches' : issue };
      }
    }
    return { rule, ids: matches.map(j => j.id) };
  };
  const name = norm(rec.name);
  const client = norm(rec.client);
  return (
    (rec.dtoolsId?.trim() ? byRule('dtools_id', (j) => j.dtoolsId?.trim() === rec.dtoolsId?.trim()) : null) ??
    (norm(rec.number) ? byRule('dtools_number', (j) => norm(j.number) === norm(rec.number)) : null) ??
    byRule('customer_name', (j) => {
      if (!name) return false;
      const sameCustomer = (rec.customerId && j.customerId === rec.customerId) || (!!client && norm(j.customerName) === client);
      if (sameCustomer && norm(j.name) === name) return true;
      // Calculators and Timeclock keep one free-text name: accept "<customer> <project>" written out in full.
      if (!materials && !rec.client && !rec.customerId && j.customerName) {
        const c = norm(j.customerName);
        const p = norm(j.name);
        return [`${c} ${p}`, `${c} - ${p}`, `${p} - ${c}`, `${c}: ${p}`].includes(name);
      }
      return false;
    }) ??
    // A D-Tools project number written in the record's name ("P-68 Emil kitchen").
    byRule('dtools_number', (j) => !materials && !!j.number && j.number.length >= 3 && new RegExp(`(^|[^A-Za-z0-9])${j.number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9])`, 'i').test(rec.name)) ?? { rule: null, ids: [] }
  );
}

/** Recheck both directions of a sold handoff. A new list must never inherit another list's acceptance.
 * Take the job lock before reading handoffs so an acceptance in progress has committed first. */
export async function materialsHold(db: Db, rec: LinkableRecord, id: string, rule?: MatchRule) {
  const locked = await db.execute(sql`select id from core.projects where id=${id} for share`);
  if (!locked.rowCount) return 'no_match';
  return checkMaterialsLink(db, rec, id, rule);
}

// The read-only preview runs the same checks without holding locks. The manual
// and scheduled writers always check again after locking both records.
async function checkMaterialsLink(db: Db, rec: LinkableRecord, id: string, rule?: MatchRule) {
  const [job] = (await db.execute<Row & JobCandidate & { address: string | null; mismatch: boolean }>(sql`
    select p.id, p.name, p.number, p.dtools_id as "dtoolsId", p.customer_id as "customerId",
      c.display_name as "customerName", s.address,
      (s.has_contract and not exists (select 1 from proposals.job_handoffs h
        where h.core_project_id = p.id and h.materials_project_id = ${rec.id}))
      or exists (select 1 from proposals.job_handoffs h
        where (h.materials_project_id = ${rec.id} and h.core_project_id is distinct from p.id)
           or (h.core_project_id = p.id and h.materials_project_id is distinct from ${rec.id})) as mismatch
    from core.projects p join intake.job_sites s on s.job_id = p.id
    left join core.customers c on c.id = p.customer_id where p.id=${id}
  `)).rows;
  if (!job) return 'no_match';
  if (job.mismatch) return 'handoff';
  const issue = materialsConflict(evidence(rec), job);
  if (issue) return issue;
  if (rule && jobCandidates(rec, [job], 'projects').rule !== rule) return 'no_match';
  return null;
}

const materialsIssues = {
  dtools_id: 'The list and job have different D-Tools project IDs.',
  dtools_number: 'The list and job have different D-Tools project numbers.',
  customer: 'The client on the list differs from the client on the job.',
  site: 'The installation address on the list differs from the job site. Check the street, unit and ZIP.',
  handoff: 'This list and job do not match the proposal handoff. Check the original sold equipment list.',
};

/** Called in the same transaction as the audit entry. Missing expectations allow initial attachment only. */
export async function setJobLink(db: Db, module: JobLinkModule, recordId: string, coreProjectId: string | null, actorUserId: string | null, expectedCoreProjectId?: string | null) {
  const rec = module === 'projects' ? await lockMaterialsList(db, recordId) : await getLinkableRecord(db, module, recordId);
  if (!rec) throw notFound(`That ${JOB_LINK_LABELS[module].record.toLowerCase()} does not exist.`);
  if (module === 'projects') {
    if (rec.historyOfId) throw conflict('This field history already belongs to a materials list.');
    if (rec.coreProjectId && rec.coreProjectId !== coreProjectId &&
        (await db.execute(sql`select 1 from projects.projects where history_of_id=${rec.id} limit 1`)).rowCount)
      throw conflict('This list has field history. Review the related records first.');
    if (rec.coreProjectId !== (expectedCoreProjectId ?? null)) throw conflict('The materials link changed. Reload it before choosing a job.');
    const issue = coreProjectId && await materialsHold(db, rec, coreProjectId);
    if (issue === 'no_match') throw badRequest('That job does not exist.');
    if (issue) throw conflict(materialsIssues[issue], issue);
  } else if (coreProjectId) {
    const job = await getJobRef(db, coreProjectId);
    if (!job) throw badRequest('That job does not exist.');
  }
  await db.execute(sql`update ${TABLES[module].table} set core_project_id = ${coreProjectId} where id::text = ${recordId}`);
  // The review item records the person's choice: linked → resolved, unlinked → dismissed (not linked again).
  const source = jobLinkReviewSource(module);
  const values = {
    status: coreProjectId ? 'resolved' : 'dismissed',
    outcome: coreProjectId ? 'attached' : 'unlinked',
    resolvedById: actorUserId,
    resolvedAt: new Date(),
  };
  await db
    .insert(matchReviews)
    .values({ source, sourceRef: recordId, label: reviewLabel(module, rec), reason: 'manual', details: { module, recordId, coreProjectId }, ...values })
    .onConflictDoUpdate({ target: [matchReviews.source, matchReviews.sourceRef], set: { ...values, details: { module, recordId, coreProjectId } } });
  return { before: rec.coreProjectId, after: coreProjectId };
}

export async function getJobLink(db: Db, module: JobLinkModule, recordId: string, proposedJobId?: string) {
  const rec = await getLinkableRecord(db, module, recordId);
  if (!rec) throw notFound();
  const coreProjectId = rec.coreProjectId ?? rec.historyJobId ?? null;
  const link = { module, recordId, coreProjectId, job: coreProjectId ? await getJobRef(db, coreProjectId) : null,
    ...(rec.historyOfId ? { historyOfId: rec.historyOfId } : {}) };
  if (!proposedJobId) return link;
  if (module !== 'projects') throw badRequest('Only a materials list can be checked against a proposed job.');
  const issue = await checkMaterialsLink(db, rec, proposedJobId);
  const [row] = (await db.execute<{ count: number }>(sql`
    select count(*)::int as count from projects.projects
    where core_project_id=${proposedJobId} and id<>${rec.id}`)).rows;
  return { ...link, preflight: { jobId: proposedJobId, conflict: issue, otherLists: row!.count } };
}

/** Every module record linked to a job, by module. */
export async function linkedRecords(db: Db, coreProjectId: string): Promise<Record<JobLinkModule, Array<{ id: string; name: string }>>> {
  const out = {} as Record<JobLinkModule, Array<{ id: string; name: string }>>;
  for (const m of JOB_LINK_MODULES) {
    out[m] = (await records(db, m, sql`r.core_project_id = ${coreProjectId}`)).map((r) => ({ id: r.id, name: r.name }));
  }
  return out;
}

function reviewLabel(module: JobLinkModule, rec: LinkableRecord) {
  return `${JOB_LINK_LABELS[module].record}: ${rec.name}${rec.client ? ` (${rec.client})` : ''}`;
}

export interface AutoLinkCounts {
  linked: number;
  toReview: number;
  alreadyLinked: number;
  leftAlone: number;
}

/**
 * Links every unlinked record whose job is unambiguous, and puts the rest on the Link review list.
 * Idempotent: safe to run on a schedule and by hand (SPN-003).
 */
export async function autoLinkJobs(db: Db, modules: readonly JobLinkModule[] = JOB_LINK_MODULES): Promise<Record<JobLinkModule, AutoLinkCounts>> {
  const jobs = await listJobCandidates(db);
  const result = {} as Record<JobLinkModule, AutoLinkCounts>;
  for (const module of modules) {
    const counts: AutoLinkCounts = { linked: 0, toReview: 0, alreadyLinked: 0, leftAlone: 0 };
    const source = jobLinkReviewSource(module);
    const reviews = await db.select().from(matchReviews).where(eq(matchReviews.source, source));
    const reviewByRef = new Map(reviews.map((r) => [r.sourceRef, r]));
    for (const rec of await records(db, module)) {
      if (rec.coreProjectId || rec.historyJobId) {
        counts.alreadyLinked++;
        continue;
      }
      const review = reviewByRef.get(rec.id);
      // A person dismissed it or unlinked it: never relink automatically.
      if (review && review.status !== 'pending') {
        counts.leftAlone++;
        continue;
      }
      const outcome = module === 'projects' ? await db.transaction(async tx => {
        // A manual link, unlink or dismissal may have committed after the scan began.
        const list = await lockMaterialsList(tx, rec.id);
        if (!list) return 'leftAlone';
        if (list.coreProjectId || list.historyJobId) return 'alreadyLinked';
        const [latest] = await tx.select().from(matchReviews).where(and(
          eq(matchReviews.source, source), eq(matchReviews.sourceRef, rec.id))).for('update');
        if (latest && latest.status !== 'pending') return 'leftAlone';
        return matchRecord(tx, module, list, jobs, latest);
      }) : await matchRecord(db, module, rec, jobs, review);
      counts[outcome]++;
    }
    result[module] = counts;
  }
  return result;
}

async function matchRecord(db: Db, module: JobLinkModule, rec: LinkableRecord, jobs: JobCandidate[],
  review?: typeof matchReviews.$inferSelect): Promise<keyof AutoLinkCounts> {
  const { rule, ids, hold: conflict } = jobCandidates(rec, jobs, module);
  // Timeclock sites require the directory sync. Materials require positive job evidence.
  let hold: string | null = conflict ?? null;
  if (module === 'timeclock' && ids.length === 1 && (rec.address || !rec.client || norm(rec.name) === norm(rec.client))) hold = 'verify_site';
  if (module === 'projects') {
    if (norm(rec.status) !== 'active') hold = 'inactive';
    else if (ids.length === 1 && rule) hold = await materialsHold(db, rec, ids[0]!, rule);
  }
  if (ids.length === 1 && !hold) {
    const updated = await db.execute(sql`update ${TABLES[module].table} set core_project_id = ${ids[0]} where id::text = ${rec.id} and core_project_id is null`);
    if (!updated.rowCount) return 'leftAlone';
    if (review) await db.update(matchReviews).set({ status: 'resolved', outcome: `auto:${rule}`, resolvedAt: new Date() })
      .where(and(eq(matchReviews.id, review.id), eq(matchReviews.status, 'pending')));
    return 'linked';
  }
  const candidateIds = module === 'projects' && hold ? [] : ids;
  const details = { module, recordId: rec.id, name: rec.name, client: rec.client, candidateIds, rule };
  const reason = hold ?? (ids.length > 1 ? 'several_matches' : 'no_match');
  const label = reviewLabel(module, rec);
  if (review) await db.update(matchReviews).set({ label, reason, details })
    .where(and(eq(matchReviews.id, review.id), eq(matchReviews.status, 'pending')));
  else await db.insert(matchReviews).values({ source: jobLinkReviewSource(module), sourceRef: rec.id, label, reason, details }).onConflictDoNothing();
  return 'toReview';
}
