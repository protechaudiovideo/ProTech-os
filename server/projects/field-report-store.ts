import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { atLeast } from '@shared/modules';
import { isFieldUser } from '@shared/lifecycle';
import { auditLog, type DailyReport } from '@shared/schema';
import {
  fieldReportBatchSchema, fieldReportDestinationFilterSchema, fieldReportFilterSchema,
  fieldReportInputSchema, fieldReportUpdateSchema, type FieldReport, type FieldReportBatch,
  type FieldReportDestination, type FieldReportDestinationFilter, type FieldReportFilter,
  type FieldReportInput, type FieldReportPage, type FieldReportSections, type FieldReportSource, type FieldReportUpdate,
} from '@shared/projects/field-reports';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { seal, sealingConfigured, unseal } from '../lib/seal';
import { ensureDate, filedReport } from '../lifecycle/report-day';

type Query = Pick<Db, 'execute'>;
type Destination = Pick<FieldReportDestination, 'projectId' | 'jobId' | 'customerId'>;
const may = (p: Principal, module: 'projects' | 'crm', level: 'view' | 'edit' = 'view') =>
  p.via !== 'device' && atLeast(p.access[module] ?? 'none', level) && hasScope(p, module, level);

// Raw posts and unresolved stops may refer to several households. A token
// restricted to just the materials module cannot see even their existence.
export const mayReviewFieldReports = (p: Principal) => p.isAdmin && may(p, 'projects') && may(p, 'crm');

function access(p: Principal, write = false) {
  if (!may(p, 'projects', write ? 'edit' : 'view')) throw forbidden();
  return may(p, 'crm');
}

function checked<T>(schema: { safeParse(input: unknown): { success: true; data: T } | { success: false } }, input: unknown) {
  const value = schema.safeParse(input);
  if (!value.success) throw badRequest('Check the report fields and remove private information.');
  return value.data;
}

function page<T>(data: T[], total: number, limit: number, offset: number): FieldReportPage<T> {
  return { data, total, limit, offset, nextOffset: offset + data.length < total ? offset + data.length : null };
}

// Material lists, CRM jobs without a material list and standalone clients are
// distinct destinations. Never join on a free-form client or location name.
function destinations(crm: boolean) {
  if (!crm) return sql`select id as "projectId", name as "projectName", null::uuid as "jobId",
    null::text as "jobName", null::uuid as "customerId", null::text as "customerName" from projects.projects`;
  return sql`
    select m.id as "projectId", m.name as "projectName", j.id as "jobId", j.name as "jobName",
      c.id as "customerId", c.display_name as "customerName"
    from projects.projects m full join core.projects j on j.id = m.core_project_id
    left join core.customers c on c.id = j.customer_id and c.removed_at is null and c.merged_into_id is null
    union all
    select null, null, null, null, id, display_name from core.customers
      where removed_at is null and merged_into_id is null`;
}

const contains = (text: SQL, term: string) => sql`strpos(lower(${text}), lower(${term})) > 0`;
function targetFilters(crm: boolean, f: FieldReportDestinationFilter) {
  if (!crm && (f.jobId || f.customerId)) throw forbidden();
  return [
    ...(f.customerId ? [sql`"customerId" = ${f.customerId}`] : []),
    ...(f.jobId ? [sql`"jobId" = ${f.jobId}`] : []),
    ...(f.projectId ? [sql`"projectId" = ${f.projectId}`] : []),
  ];
}

export async function listFieldReportDestinations(db: Db, p: Principal, filter: FieldReportDestinationFilter = {}) {
  const crm = access(p);
  const f = checked(fieldReportDestinationFilterSchema, filter);
  const { limit = 30, offset = 0 } = f;
  const where = targetFilters(crm, f);
  if (f.q) where.push(contains(sql`concat_ws(' ', "customerName", "jobName", "projectName")`, f.q));
  const [result] = (await db.execute<{ data: FieldReportDestination[]; total: number }>(sql`
    with filtered as (
      select * from (${destinations(crm)}) d
      ${where.length ? sql`where ${sql.join(where, sql` and `)}` : sql.empty()}
    )
    select count(*)::int as total, array(
      select row_to_json(d) from filtered d
      order by lower(coalesce("customerName", "jobName", "projectName")), "jobName" nulls first, "projectName",
        "projectId", "jobId", "customerId" limit ${limit} offset ${offset}
    ) as data from filtered`)).rows;
  return page(result!.data, result!.total, limit, offset);
}

// Resolve and validate all supplied parents before saving. Persist only the
// most specific foreign key so a CRM correction is reflected on the next read.
async function resolve(db: Query, crm: boolean, rows: Partial<Destination>[], allowUnassigned = false) {
  const targets = rows.map(r => ({
    projectId: r.projectId ?? null, jobId: r.jobId?.toLowerCase() ?? null, customerId: r.customerId?.toLowerCase() ?? null,
  }));
  if (!crm && targets.some(t => t.jobId || t.customerId)) throw forbidden();
  const { rows: invalid } = await db.execute(sql`
    select 1 from jsonb_to_recordset(${JSON.stringify(targets)}::jsonb)
      as t("projectId" text, "jobId" uuid, "customerId" uuid)
    left join projects.projects m on t."projectId" = m.id
    left join core.projects j on j.id = coalesce(m.core_project_id, t."jobId")
    left join core.customers c on c.id = coalesce(j.customer_id, t."customerId")
      and c.merged_into_id is null and c.removed_at is null
    where (t."projectId" is not null and m.id is null) or (t."jobId" is not null and j.id is null)
      or (t."customerId" is not null and c.id is null)
      or (m.id is not null and t."jobId" is not null and m.core_project_id is distinct from t."jobId")
      or (m.id is not null and t."customerId" is not null and m.core_project_id is null)
      or (j.id is not null and t."customerId" is not null and j.customer_id is distinct from t."customerId")
      or (not ${allowUnassigned} and num_nonnulls(t."projectId", t."jobId", t."customerId") = 0)
    limit 1`);
  if (invalid.length) throw badRequest('Choose a valid project or client. The project, job and client must agree.');
  return targets.map(t => ({
    projectId: t.projectId, jobId: t.projectId ? null : t.jobId, customerId: t.projectId || t.jobId ? null : t.customerId,
  }));
}

// Use the exact same field-safe projection as the lead's Daily reports tab,
// before running any free text search. Private values must not match a query.
function dailySections(report: DailyReport): FieldReportSections {
  const { sections: s, toOrder, scopeChanges } = filedReport(report);
  const lines = (v: string) => v.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const sections: FieldReportSections = {
    done: lines(s.done), left: lines(s.left), wentWell: lines(s.wentWell),
    didntGoWell: lines(s.didntGoWell), notes: lines(s.notes),
    parts: toOrder.map(t => `${t.quantity} × ${t.item}${t.note ? ' (' + t.note + ')' : ''}`),
    changes: [...lines(s.changeOrders), ...scopeChanges.map(t => t.description + (t.note ? ' (' + t.note + ')' : ''))],
  };
  return Object.fromEntries(Object.entries(sections).filter(([, values]) => values.length));
}

type ReportRow = Omit<FieldReport, 'sections' | 'canEdit'> & {
  sections: FieldReportSections;
  filed: Pick<DailyReport, 'sections' | 'toOrder' | 'scopeChanges'> | null;
};

function projectReport(p: Principal, row: ReportRow): FieldReport {
  const { filed, ...r } = row;
  const canEdit = !filed && may(p, 'projects', 'edit') && (p.isAdmin || r.authorId === p.userId);
  if (!filed) return { ...r, canEdit };
  return {
    ...r, canEdit,
    sections: dailySections({
      ...filed, id: r.id, jobId: r.jobId!, reportDate: r.date, authorId: r.authorId!, authorName: r.author,
      review: null, submissionKey: null, submittedAt: new Date(r.createdAt), updatedAt: new Date(r.updatedAt),
    }),
  };
}

async function reports(db: Query, p: Principal, f: FieldReportFilter, id?: string): Promise<FieldReportPage> {
  const crm = access(p);
  if (f.needsReview && !mayReviewFieldReports(p)) throw forbidden();
  if (f.from && f.to && f.to < f.from) throw badRequest('The end date must be on or after the start date.');
  const daily = crm && isFieldUser(p) && !f.needsReview;
  // Daily records must be searched only after field-level redaction. All
  // ordinary browsing and pure journal searches use database pagination.
  const searchDaily = daily && (f.q || f.section);
  const { limit = 30, offset = 0 } = f;
  const filters = targetFilters(crm, f);
  if (id) filters.push(sql`id = ${id}`);
  if (f.from) filters.push(sql`date >= ${f.from}`);
  if (f.to) filters.push(sql`date <= ${f.to}`);
  if (f.author) filters.push(contains(sql`author`, f.author));
  if (!mayReviewFieldReports(p) || f.needsReview != null) filters.push(sql`"needsReview" = ${!!f.needsReview}`);
  if (f.section) filters.push(sql`(source = 'daily' or jsonb_array_length(sections -> ${f.section}::text) > 0)`);
  if (f.q) filters.push(sql`(source = 'daily' or ${contains(sql`concat_ws(' ', title, author, "projectName", "jobName", "customerName")`, f.q)}
    or exists(select 1 from jsonb_each(sections) category, jsonb_array_elements_text(category.value) line
      where ${contains(sql`line.value`, f.q)}))`);
  const [result] = (await db.execute<{ data: ReportRow[]; total: number }>(sql`
    with entries as (
      select r.id, r.report_date as date, r.title, r.sections, r.author_name as author, r.author_id as "authorId",
        r.created_at as "createdAt", r.updated_at as "updatedAt", r.revision,
        case when r.source_id is null then 'field' else 'slack' end as source,
        case when r.source_id is null then 'field-report:' || r.id else 'slack:' || r.source_id || ':' || r.part end as "sourceId",
        r.project_id, r.job_id, r.customer_id, null::jsonb as filed
      from projects.field_reports r
      ${crm ? sql.empty() : sql`where r.project_id is not null`}
      ${daily ? sql`union all
      select d.id, d.report_date, 'Daily report', '{}'::jsonb, d.author_name, d.author_id,
        d.submitted_at, d.updated_at, 0, 'daily', 'daily-report:' || d.id, null, d.job_id, null,
        jsonb_build_object('sections', d.sections, 'toOrder', d.to_order, 'scopeChanges', d.scope_changes)
      from core.daily_reports d` : sql.empty()}
    ), single_list as (
      select core_project_id, min(id) as id from projects.projects
      where core_project_id is not null group by core_project_id having count(*) = 1
    ), visible as (
      select e.id, e.date, e.title, e.sections, e.author, e."authorId", e."createdAt", e."updatedAt",
        e.revision, e.source, e."sourceId", e.filed,
        m.id as "projectId", m.name as "projectName",
        ${crm ? sql`j.id as "jobId", j.name as "jobName", c.id as "customerId", c.display_name as "customerName",
          num_nonnulls(m.id, j.id, c.id) = 0`
          : sql`null as "jobId", null as "jobName", null as "customerId", null as "customerName", m.id is null`} as "needsReview"
      from entries e
      left join single_list sl on sl.core_project_id = e.job_id
      left join projects.projects m on m.id = coalesce(e.project_id, sl.id)
      ${crm ? sql`left join core.projects j on j.id = coalesce(e.job_id, m.core_project_id)
        left join core.customers c on c.id = coalesce(j.customer_id, e.customer_id)
          and c.removed_at is null and c.merged_into_id is null` : sql.empty()}
    ), filtered as (
      select * from visible ${filters.length ? sql`where ${sql.join(filters, sql` and `)}` : sql.empty()}
    )
    select count(*)::int as total, array(
      select row_to_json(r) from filtered r order by date desc, "createdAt" desc, id desc
      ${searchDaily ? sql.empty() : sql`limit ${limit} offset ${offset}`}
    ) as data from filtered`)).rows;
  const data = result!.data.map(row => projectReport(p, row));
  if (!searchDaily) return page(data, result!.total, limit, offset);
  const matches = data.filter(r => r.source !== 'daily' || (
    (!f.section || r.sections[f.section]?.length) &&
    (!f.q || [r.title, r.author, r.projectName, r.jobName, r.customerName, ...Object.values(r.sections).flat()]
      .some(value => value?.toLowerCase().includes(f.q!.toLowerCase())))
  ));
  return page(matches.slice(offset, offset + limit), matches.length, limit, offset);
}

export function listFieldReports(db: Db, p: Principal, filter: FieldReportFilter = {}) {
  return reports(db, p, checked(fieldReportFilterSchema, filter));
}

export async function getFieldReport(db: Query, p: Principal, id: string) {
  const [report] = (await reports(db, p, { limit: 1 }, id)).data;
  if (!report) throw notFound('Field report not found.');
  return report;
}

function receipt(p: Principal, action: string, entityId: string, revision: number) {
  return {
    actorKind: p.via === 'token' ? 'bot' : 'user', actorLabel: p.name, actorUserId: p.userId, module: 'projects',
    action: 'field_report.' + action, entity: 'field_report', entityId, after: { revision },
  };
}

export async function createFieldReport(db: Db, p: Principal, input: FieldReportInput) {
  const crm = access(p, true);
  const value = checked(fieldReportInputSchema, input);
  ensureDate(value.date);
  const requestId = value.requestId ?? null;
  const hash = requestId && sha256(JSON.stringify(value));
  return db.transaction(async tx => {
    const [t] = await resolve(tx, crm, [value]);
    const [created] = (await tx.execute<{ id: string }>(sql`
      insert into projects.field_reports (report_date, title, sections, project_id, job_id, customer_id,
        author_name, author_id, created_by_id, updated_by_id, request_id, request_hash)
      values (${value.date}, ${value.title}, ${JSON.stringify(value.sections)}::jsonb,
        ${t!.projectId}, ${t!.jobId}, ${t!.customerId}, ${p.name}, ${p.userId}, ${p.userId}, ${p.userId},
        ${requestId}, ${hash}) on conflict (created_by_id, request_id) do nothing returning id`)).rows;
    if (created) {
      await tx.insert(auditLog).values(receipt(p, 'create', created.id, 1));
      return getFieldReport(tx, p, created.id);
    }
    const [retry] = (await tx.execute<{ id: string }>(sql`select id from projects.field_reports
      where created_by_id = ${p.userId} and request_id = ${requestId} and request_hash = ${hash}`)).rows;
    if (!retry) throw conflict('This request already saved a different report. Check the saved report before retrying.');
    return getFieldReport(tx, p, retry.id);
  });
}

export async function updateFieldReport(db: Db, p: Principal, id: string, input: FieldReportUpdate) {
  const crm = access(p, true);
  const value = checked(fieldReportUpdateSchema, input);
  ensureDate(value.date);
  return db.transaction(async tx => {
    const report = await getFieldReport(tx, p, id);
    if (!report.canEdit) throw forbidden('Only the author or an administrator may edit a field entry. Filed daily reports are read only.');
    const [t] = await resolve(tx, crm, [value]);
    const [edited] = (await tx.execute<{ revision: number }>(sql`
      update projects.field_reports set title = ${value.title}, sections = ${JSON.stringify(value.sections)}::jsonb,
        report_date = ${value.date}, project_id = ${t!.projectId}, job_id = ${t!.jobId}, customer_id = ${t!.customerId},
        updated_by_id = ${p.userId}, revision = revision + 1, updated_at = now()
      where id = ${id} and revision = ${value.expectedRevision} returning revision`)).rows;
    if (!edited) throw conflict('This report changed. Reopen it before saving.');
    await tx.insert(auditLog).values(receipt(p, 'edit', id, edited.revision));
    return getFieldReport(tx, p, id);
  });
}

type Post = Omit<FieldReportSource, 'date' | 'part'>;
type PostRow = { id: string; ts: string; sealed: string };
type NewEntry = Destination & {
  id: string; date: string; title: string; sections: FieldReportSections; author: string; source: string; part: number;
};
type ImportReceipt = {
  id: string | null; sourceId: string | null; status: 'existing' | 'created' | 'wouldCreate'; needsReview: boolean;
};
const channel = 'C0A2PNG7RMX';

function openPost(sealed: string): Post {
  try {
    const post = unseal<Post | null>(sealed, null);
    if (post) return post;
  } catch { /* Keep encryption and source details out of responses. */ }
  throw conflict('The original is unavailable. Check the report encryption configuration.');
}

export async function getFieldReportSource(db: Db, p: Principal, id: string): Promise<FieldReportSource> {
  if (!mayReviewFieldReports(p)) throw forbidden();
  const report = await getFieldReport(db, p, id);
  if (report.source !== 'slack') throw notFound('This entry has no imported original.');
  const [row] = (await db.execute<{ sealed: string; part: number; date: string }>(sql`
    select s.sealed_post as sealed, r.part, r.source_date::text as date
    from projects.field_reports r join projects.field_report_sources s on s.id = r.source_id
    where r.id = ${id}`)).rows;
  if (!row) throw notFound();
  return { ...openPost(row.sealed), date: row.date, part: row.part };
}

// Deliberate administrator operation only. The immutable source and all of its
// stop records commit together. Replays never reassign or rewrite an entry.
export async function importFieldReports(db: Db, p: Principal, input: FieldReportBatch) {
  const crm = access(p, true);
  if (!mayReviewFieldReports(p)) throw forbidden();
  const { rows, dryRun = true, confirm } = checked(fieldReportBatchSchema, input);
  if (!dryRun && confirm !== 'IMPORT FIELD REPORTS') throw badRequest('Confirm the reviewed field report import.');
  if (!sealingConfigured()) throw badRequest('Set up encryption before importing field report originals.');
  const posts = new Map<string, Post>();
  const parts = new Set<string>();
  for (const r of rows) {
    ensureDate(r.date);
    if (r.link !== `https://protechaudiovideo.slack.com/archives/${channel}/p${r.ts.replace('.', '')}`) {
      throw badRequest('Use the matching Slack report permalink.');
    }
    const post: Post = {
      channel: r.channel, ts: r.ts, author: r.author, authorSlackId: r.authorSlackId, original: r.original, link: r.link,
    };
    const key = r.ts + ':' + r.part;
    const prior = posts.get(r.ts);
    if (parts.has(key)) throw badRequest('Each stop can appear only once per batch.');
    if (prior && JSON.stringify(prior) !== JSON.stringify(post)) throw badRequest('Split stops must share a single original.');
    posts.set(r.ts, post);
    parts.add(key);
  }

  return db.transaction(async tx => {
    if (!dryRun) await tx.execute(sql`select pg_advisory_xact_lock(hashtext('projects.field_reports.slack'))`);
    const originals = (await tx.execute<PostRow>(sql`
      select id, slack_ts as ts, sealed_post as sealed from projects.field_report_sources
      where channel = ${channel} and slack_ts in (${sql.join([...posts.keys()].map(ts => sql`${ts}`), sql`, `)})`)).rows;
    const stored = new Map(originals.map(s => [s.ts, s]));
    const existing = (await tx.execute<{ ts: string; part: number; id: string; needsReview: boolean }>(sql`
      select s.slack_ts as ts, r.part, r.id,
        num_nonnulls(r.job_id, r.project_id, c.id) = 0 as "needsReview"
      from projects.field_reports r join projects.field_report_sources s on s.id = r.source_id
      left join core.customers c on c.id = r.customer_id and c.removed_at is null and c.merged_into_id is null
      where s.channel = ${channel} and s.slack_ts in (${sql.join([...posts.keys()].map(ts => sql`${ts}`), sql`, `)})`)).rows;
    const previous = new Map(existing.map(r => [r.ts + ':' + r.part, r]));
    const newRows = rows.filter(r => !previous.has(r.ts + ':' + r.part));
    const targets = await resolve(tx, crm, newRows, true);
    const sources: PostRow[] = [];
    const entries: NewEntry[] = [];
    const results: ImportReceipt[] = [];
    for (const r of rows) {
      let source = stored.get(r.ts);
      const saved = previous.get(r.ts + ':' + r.part);
      if (saved && source) {
        results.push({
          id: saved.id, sourceId: `slack:${source.id}:${r.part}`, status: 'existing', needsReview: saved.needsReview,
        });
        continue;
      }
      const post = posts.get(r.ts)!;
      if (source) {
        if (JSON.stringify(openPost(source.sealed)) !== JSON.stringify(post)) {
          throw conflict('A new stop has a different original from the saved Slack post. Check that post.');
        }
      } else {
        source = { id: randomUUID(), ts: r.ts, sealed: seal(post) };
        stored.set(r.ts, source);
        sources.push(source);
      }
      const target = targets[entries.length]!;
      const id = randomUUID();
      entries.push({
        ...target, id, source: source.id, part: r.part, date: r.date, author: r.author, title: r.title, sections: r.sections,
      });
      results.push({
        id: dryRun ? null : id, sourceId: dryRun ? null : `slack:${source.id}:${r.part}`,
        status: dryRun ? 'wouldCreate' : 'created', needsReview: !target.customerId && !target.jobId && !target.projectId,
      });
    }
    if (!dryRun && entries.length) {
      if (sources.length) await tx.execute(sql`
        insert into projects.field_report_sources (id, channel, slack_ts, sealed_post)
        select id, ${channel}, ts, sealed from jsonb_to_recordset(${JSON.stringify(sources)}::jsonb)
          as s(id uuid, ts text, sealed text)`);
      await tx.execute(sql`
        insert into projects.field_reports (id, source_id, part, report_date, source_date, title, sections,
          author_name, project_id, job_id, customer_id, created_by_id, updated_by_id)
        select id, source, part, date, date, title, sections, author, "projectId", "jobId", "customerId", ${p.userId}, ${p.userId}
        from jsonb_to_recordset(${JSON.stringify(entries)}::jsonb) as r(
          id uuid, source uuid, part int, date date, title text, sections jsonb, author text,
          "projectId" text, "jobId" uuid, "customerId" uuid)`);
      await tx.insert(auditLog).values(entries.map(e => receipt(p, 'import', e.id, 1)));
    }
    return {
      dryRun, created: dryRun ? 0 : entries.length, wouldCreate: dryRun ? entries.length : 0,
      existing: rows.length - entries.length, needsReview: results.filter(r => r.needsReview).length, rows: results,
    };
  });
}
