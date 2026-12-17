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
import { badRequest, notFound } from '../lib/http';

/** A module record that can be linked to a job. */
export interface LinkableRecord {
  id: string;
  name: string;
  client: string | null;
  address?: string | null;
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
      null::uuid as customer_id, core_project_id from projects.projects`,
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
  id: String(r.id), name: String(r.name ?? ''), client: str(r.client), number: str(r.number), dtoolsId: str(r.dtools_id),
  address: str(r.address), customerId: str(r.customer_id), coreProjectId: str(r.core_project_id),
});

export const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();

async function records(db: Db, module: JobLinkModule, where?: SQL): Promise<LinkableRecord[]> {
  const q = where ? sql`select * from (${TABLES[module].rows}) r where ${where}` : TABLES[module].rows;
  return ((await db.execute(q)).rows as Row[]).map(toRecord);
}

export async function getLinkableRecord(db: Db, module: JobLinkModule, recordId: string): Promise<LinkableRecord | null> {
  const [row] = await records(db, module, sql`r.id = ${recordId}`);
  return row ?? null;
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

/**
 * The jobs a record could belong to, by the first rule that finds any. Exactly one candidate means the
 * link is unambiguous. Pure, so the rules are easy to test.
 */
export function jobCandidates(rec: LinkableRecord, jobs: JobCandidate[]): { rule: MatchRule | null; ids: string[] } {
  const byRule = (rule: MatchRule, pred: (j: JobCandidate) => boolean) => {
    const ids = jobs.filter(pred).map((j) => j.id);
    return ids.length ? { rule, ids } : null;
  };
  const name = norm(rec.name);
  const client = norm(rec.client);
  return (
    (rec.dtoolsId ? byRule('dtools_id', (j) => j.dtoolsId === rec.dtoolsId) : null) ??
    (rec.number ? byRule('dtools_number', (j) => !!j.number && norm(j.number) === norm(rec.number)) : null) ??
    byRule('customer_name', (j) => {
      if (!name) return false;
      const sameCustomer = (rec.customerId && j.customerId === rec.customerId) || (!!client && norm(j.customerName) === client);
      if (sameCustomer && norm(j.name) === name) return true;
      // Calculators and Timeclock keep one free-text name: accept "<customer> <project>" written out in full.
      if (!rec.client && !rec.customerId && j.customerName) {
        const c = norm(j.customerName);
        const p = norm(j.name);
        return [`${c} ${p}`, `${c} - ${p}`, `${p} - ${c}`, `${c}: ${p}`].includes(name);
      }
      return false;
    }) ??
    // A D-Tools project number written in the record's name ("P-68 Emil kitchen").
    byRule('dtools_number', (j) => !!j.number && j.number.length >= 3 && new RegExp(`(^|[^A-Za-z0-9])${j.number.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9])`, 'i').test(rec.name)) ?? { rule: null, ids: [] }
  );
}

/** Sets or clears one record's job. Clearing (or an admin choosing) is remembered so auto-linking leaves it alone. */
export async function setJobLink(db: Db, module: JobLinkModule, recordId: string, coreProjectId: string | null, actorUserId: string | null) {
  const rec = await getLinkableRecord(db, module, recordId);
  if (!rec) throw notFound(`That ${JOB_LINK_LABELS[module].record.toLowerCase()} does not exist.`);
  if (coreProjectId) {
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

export async function getJobLink(db: Db, module: JobLinkModule, recordId: string) {
  const rec = await getLinkableRecord(db, module, recordId);
  if (!rec) throw notFound();
  return { module, recordId, coreProjectId: rec.coreProjectId, job: rec.coreProjectId ? await getJobRef(db, rec.coreProjectId) : null };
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
      if (rec.coreProjectId) {
        counts.alreadyLinked++;
        continue;
      }
      const review = reviewByRef.get(rec.id);
      // A person dismissed it or unlinked it: never relink automatically.
      if (review && review.status !== 'pending') {
        counts.leftAlone++;
        continue;
      }
      const { rule, ids } = jobCandidates(rec, jobs);
      // A Timeclock site must be verified by the directory sync. The old
      // matcher can only recognize a distinct named job without a site.
      const verifySite = module === 'timeclock' && (!!rec.address || !rec.client || norm(rec.name) === norm(rec.client));
      if (ids.length === 1 && !verifySite) {
        const updated = await db.execute(sql`update ${TABLES[module].table} set core_project_id = ${ids[0]} where id::text = ${rec.id} and core_project_id is null`);
        if ((updated.rowCount ?? 0) > 0) counts.linked++;
        if (review) await db.update(matchReviews).set({ status: 'resolved', outcome: `auto:${rule}`, resolvedAt: new Date() }).where(eq(matchReviews.id, review.id));
        continue;
      }
      const details = { module, recordId: rec.id, name: rec.name, client: rec.client, candidateIds: ids, rule };
      const reason = ids.length > 1 ? 'several_matches' : ids.length ? 'verify_site' : 'no_match';
      if (review) await db.update(matchReviews).set({ label: reviewLabel(module, rec), reason, details }).where(and(eq(matchReviews.id, review.id), eq(matchReviews.status, 'pending')));
      else await db.insert(matchReviews).values({ source, sourceRef: rec.id, label: reviewLabel(module, rec), reason, details }).onConflictDoNothing();
      counts.toReview++;
    }
    result[module] = counts;
  }
  return result;
}
