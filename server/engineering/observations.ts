import { inboxItems } from '@shared/schema/inbox';
import { expireInboxItems, postInboxItem } from '../inbox/store';
import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import { and, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { z } from 'zod';
import { cautions, type Caution, type Part, type Impact, type Observation, type ObservationReview } from '@shared/engineering-observations';
import { observations as table } from '@shared/schema/engineering-observations';
import type { EngineeringContext, ReviewResult } from '@shared/engineering';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict, forbidden, parseBody } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { environment } from './settings';

type Row = typeof table.$inferSelect;
const lastTest = sql<string>`(select ev->>'at' from jsonb_array_elements(t.history) with ordinality h(ev,n)
  where ev->>'action' in ('failed','partial','passed','unable') order by n desc limit 1)`;
const validTest = sql`t.outcome in ('failed','partial') and t.resolution_basis=t.basis
  and t.basis=core.bench_basis(t.quote_id,t.equipment) and coalesce(t.finding_id,'') not like 'route:%'`;
// A later pass, a changed configuration or a missing source needs a fresh
// human decision. A reassignment by itself does not replace a test result.
const needsReview = sql<boolean>`${table.status}='confirmed' and ${table.reference}='bench-test' and not exists(
  select from core.engineering_tests t
  where t.id=(${table.review}->'bench'->>'id')::uuid and ${validTest}
    and ${lastTest}=${table.review}->'bench'->>'event')`;
const lessonColumns = { ...getTableColumns(table), recheck: needsReview };
const documented = (r: Row & { recheck: boolean }) => r.status === 'confirmed' && !r.recheck;
const key = (p: Part) => p.brand.trim().toUpperCase() + '|' + p.model.trim().toUpperCase();
const caption = (p: Part) => p.brand + ' ' + p.model;
const matches = (parts: Part[], pool: Part[]) =>
  parts.length > 0 && parts.every((p) => pool.some((o) => key(o) === key(p)));
const text = (r: Row) => r.parts.map(caption).join(' + ') + ' · ' + cautions[r.issue][1];
async function equipment(db: Db, jobId: string): Promise<Part[]> {
  return (
    await db.execute<Part>(sql`select distinct trim(i.brand) brand,trim(i.model_part_sku) model from projects.items i
  join projects.projects p on p.id=i.project_id where p.core_project_id=${jobId}
  and p.status is distinct from 'Archived' and trim(i.model_part_sku)<>'' and trim(i.brand)<>''`)
  ).rows;
}
async function relevant(db: Db, pool: Part[]) {
  if (!pool.length) return [];
  return (
    await db
      .select(lessonColumns)
      .from(table)
      .where(
        and(
          sql`${table.status} <> 'retired'`,
          sql`(status='confirmed' or exists(select from core.engineering_signals where observation_id=${table.id} and not pending)) and exists(select 1 from jsonb_array_elements(parts) e where upper(e->>'model') in (${sql.join(
            pool.map((p) => sql`${p.model.toUpperCase()}`),
            sql`,`,
          )}))`,
        ),
      )
      .orderBy(desc(table.status), desc(table.updatedAt))
  ).filter((r) => matches(r.parts, pool));
}
export async function fieldWarnings(db: Db, jobId: string) {
  const pool = await equipment(db, jobId);
  return [
    ...new Set(
      (await relevant(db, pool)).map(
        (r) => (documented(r) ? 'Documented check · ' : 'Unconfirmed field report · ') + text(r),
      ),
    ),
  ];
}

export async function addObservations(db: Db, ctx: EngineeringContext, result: ReviewResult) {
  const lines = ctx.lines.filter((l) => l.selected && l.manufacturer && (l.model || l.sku));
  const part = (l: (typeof lines)[number]) => ({ brand: l.manufacturer, model: l.model || l.sku });
  const rows = await relevant(db, lines.map(part));
  const seen = new Set<string>();
  for (const r of rows) {
    for (const first of lines.filter((l) => key(part(l)) === key(r.parts[0]))) {
      const room = lines.filter((l) => l.location === first.location);
      if (!matches(r.parts, room.map(part))) continue;
      const lineIds = room.filter((l) => r.parts.some((p) => key(part(l)) === key(p))).map((l) => l.id);
      const id = sha256(['observation', r.issue, ...r.parts.map(key), ...lineIds].join(':')).slice(0, 24);
      if (seen.has(id)) continue;
      seen.add(id);
      const title =
        (documented(r) ? 'Documented check' : 'Unconfirmed report') + ' · ' + cautions[r.issue][0];
      const req = result.requirements.find((req) => req.lineIds.some((l) => lineIds.includes(l)));
      if (!req)
        result.requirements.push({ id, room: first.location, text: title, lineIds, critical: false, sourceIds: [] });
      result.findings.push({
        id,
        readOnly: true,
        requirementId: req?.id ?? id,
        lineIds,
        status: 'needs_information',
        critical: false,
        title,
        detail: r.parts.map(caption).join(' + '),
        nextStep: cautions[r.issue][1],
        alternatives: [],
        evidence: [
          {
            title:
              documented(r)
                ? 'Engineering reviewed technical evidence'
                : 'Requires independent confirmation',
            checkedAt: r.updatedAt.toISOString(),
            excerpt: 'Verify the conditions on this job. This is not a product-wide failure.',
          },
        ],
      });
    }
  }
}

// Resolve references only inside the owner/worker boundary. Never put an arbitrary
// source excerpt, URL or field answer into a different customer's review or prompt.
type Source = { job: string | null; body: string; parts?: Part[]; models?: string[]; forced?: boolean };
async function source(db: Db, kind: string, id: string) {
  const query = () => {
    switch (kind) {
      case 'Daily report':
        return sql`select job_id job,concat_ws(chr(10),sections->>'didntGoWell',sections->>'notes',sections->>'left',sections->>'done') body from core.daily_reports where id=${id}`;
      case 'Service ticket':
        return sql`select job_id job,concat_ws(' ',title,description,resolution) body from core.service_tickets where id=${id}`;
      case 'Service note':
        return sql`select t.job_id job,w.note body from core.service_work_logs w join core.service_tickets t on t.id=w.ticket_id where w.id=${id}`;
      case 'Materials note':
        return sql`select p.core_project_id job,i.comments body,jsonb_build_array(jsonb_build_object('brand',i.brand,'model',i.model_part_sku)) parts
 from projects.items i join projects.projects p on p.id=i.project_id where i.id=${id}`;
      case 'Field answer':
        return sql`select job_id job,concat_ws(' ',outcome,question,fix) body,model_names models,
 outcome in ('stuck','different') forced from core.engineering_field where id=${id} and outcome is not null`;
      case 'Return':
        return sql`select o.core_project_id job, concat_ws(' ',n.details->>'item',n.details->>'note') body,
 jsonb_build_array(jsonb_build_object('brand',l.brand,'model',l.part_number)) parts, true forced
 from purchasing.native_returns n left join purchasing.order_lines l on l.id=n.order_line_id left join purchasing.orders o on o.id=l.order_id
 where n.id=${id} and n.status not in ('draft','cancelled')`;
      case 'Vendor change':
        return sql`select o.core_project_id job, concat_ws(' ',v.summary,
 (select string_agg(concat_ws(' ',m->>'item',m->>'message',m->>'detail'),' ') from jsonb_array_elements(coalesce(v.data->'changes',v.data->'mismatches','[]')) m where m->>'kind'='substitution')) body,true forced
 from purchasing.order_events v join purchasing.orders o on o.id=v.order_id where v.id=${id}
 and (v.data->'changes' @> '[{"kind":"substitution"}]' or v.data->'mismatches' @> '[{"kind":"substitution"}]')`;
      case 'Bench test':
        return sql`select null job, concat_ws(' ',title,outcome,history->-1->>'conditions',history->-1->>'note',history->-1->>'observations') body,
 (select jsonb_agg(jsonb_build_object('brand',e->>'manufacturer','model',coalesce(nullif(e->>'model',''),e->>'sku'))) from jsonb_array_elements(equipment) e) parts,
 true forced from core.engineering_tests where id=${id} and outcome in ('failed','partial') and coalesce(finding_id,'') not like 'route:%'`;
    }
  };
  const q = query();
  return q ? (await db.execute<Source>(q)).rows[0] : undefined;
}
const issueOf = (s: string): Caution =>
  /\b(fit|fits|fitting|mount|clearance|backset|vesa|dimensions?|too (?:wide|large|small|long|short))\b/i.test(s)
    ? 'fit'
    : /firmware|driver|software/i.test(s)
      ? 'software'
      : /power|wiring|voltage|connector|\bpoe\b/i.test(s)
        ? 'power'
        : /stream|control|audio|playback|source|pairing/i.test(s)
          ? 'control'
          : /wi-?fi|connect|network|ethernet/i.test(s)
            ? 'network'
            : 'equipment';
const signals =
  /fail|not work|mismatch|incompatib|wouldn['’]?t|won['’]?t|doesn['’]?t|didn['’]?t|cannot|can['’]?t|no (?:sound|signal|audio|video|power)|too (?:wide|large|small|long|short)|not (?:fit|compatible|supported)|broken|defect|wrong|problem|issue|intermittent|unable|disconnect|replace[dm]|substitut/i;
const valid = (p: Part) => !!p.brand?.trim() && !!p.model?.trim() && p.model.length <= 100 && p.brand.length <= 100;
async function classify(db: Db, kind: string, ref: string, at: Date) {
  const src = await source(db, kind, ref);
  if (src?.body && kind === 'Daily report') src.body = src.body.replace(/^Engineering • .*$/gm, '');
  if (!src?.body?.trim() || (!src.forced && !signals.test(src.body))) return null;
  const issue = issueOf(src.body);
  let parts = (src.parts ?? []).filter(valid);
  if (!parts.length && src.job) {
    const pool = await equipment(db, src.job);
    const wanted = (src.models ?? []).map((m) => m.toUpperCase());
    const body = src.body.toUpperCase();
    parts = pool.filter(
      (p) =>
        valid(p) &&
        (wanted.length
          ? wanted.includes(p.model.toUpperCase())
          : p.model.length >= 3 &&
            new RegExp(
              '(?:^|[^A-Z0-9_-])' + p.model.toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Z0-9_-])',
            ).test(body)),
    );
    if (parts.some((p) => parts.some((t) => t.model === p.model && p.brand !== t.brand))) parts = [];
  }
  parts = Array.from(new Map(parts.map((p) => [key(p), p])).values()).sort((a, b) => key(a).localeCompare(key(b)));
  if (parts.length > 5) parts = [];
  const incident = sha256(
    src.job && parts.length
      ? [src.job, issue, at.toISOString().slice(0, 10), ...parts.map(key)].join('|')
      : kind + ':' + ref + ':' + issue + ':' + parts.map(key).join('|'),
  );
  const [row] = await db
    .insert(table)
    .values({ incident, issue, parts })
    .onConflictDoUpdate({ target: table.incident, set: { updatedAt: at } })
    .returning();
  return row.id;
}

export async function observationTick(db: Db) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ kind: string; ref: string; changed_at: Date | string }>(
      sql`select * from core.engineering_signals where pending order by changed_at limit 50 for update skip locked`,
    );
    const reviewedTest = rows.some(s => s.kind === 'Bench test') &&
      (await tx.execute(sql`select 1 from core.engineering_observations where ${needsReview} limit 1`)).rows.length;
    for (const s of rows) {
      const id = await classify(tx, s.kind, s.ref, new Date(s.changed_at));
      const match = sql`kind=${s.kind} and ref=${s.ref}`;
      if (id)
        await tx.execute(sql`update core.engineering_signals set pending=false,observation_id=${id} where ${match}`);
      else await tx.execute(sql`delete from core.engineering_signals where ${match}`);
    }
    await tx.execute(
      sql`delete from core.engineering_observations o where status='candidate' and not exists (select from core.engineering_signals s where s.observation_id=o.id)`,
    );
    if (reviewedTest) await reconcileImpacts(tx);
  });
}

const edit = z
  .object({
    id: z.string().uuid(),
    revision: z.string().uuid(),
    status: z.enum(['confirmed', 'retired']),
    issue: z.enum(['fit', 'control', 'power', 'software', 'network', 'equipment']),
    reference: z.string().trim().max(500),
    evidence: z.string().trim().max(1200),
    fix: z.string().trim().max(1200).optional(),
    standardUrl: z.url({ protocol: /^https$/, hostname: /^(?:[a-z0-9-]+\.)*notion\.(?:so|site)$/i })
      .max(500).refine(value => {
        const url = new URL(value);
        return url.pathname.length > 1 && !url.username && !url.password;
      }).optional(),
    standardVerified: z.literal(true).optional(),
    parts: z
      .array(z.object({ brand: z.string().trim().min(1).max(100), model: z.string().trim().min(1).max(100) }).strict())
      .max(5),
  })
  .strict();
export function observationRoutes(db: Db) {
  const r = Router();
  r.use(async (req, res, next) => {
    const {
      rows: [cfg],
    } = await db.execute<{ approver_id: string }>(
      sql`select approver_id from core.engineering_settings where environment=${environment()}`,
    );
    if (!cfg?.approver_id && req.method === 'GET') return void res.json({ observations: [], impacts: [] });
    if (cfg?.approver_id !== currentPrincipal(req).userId) throw forbidden();
    next();
  });
  // @mcp skip Private reports and owner evidence stay in the owner session. Matching caution labels are in proposals_design_review.
  r.get('/', async (_req, res) => {
    const rows = await db
      .select(lessonColumns)
      .from(table)
      .orderBy(sql`case status when 'candidate' then 0 when 'confirmed' then 1 else 2 end`, desc(table.updatedAt));
    const observations: Observation[] = [];
    const { rows: refs } = await db.execute<{ kind: string; ref: string; observation_id: string }>(
      sql`select kind,ref,observation_id from core.engineering_signals where observation_id is not null order by changed_at desc`,
    );
    for (const row of rows) {
      const signals = refs.filter((s) => s.observation_id === row.id);
      const examples: string[] = [];
      for (const s of signals.slice(0, 4)) {
        const src = await source(db, s.kind, s.ref);
        if (src?.body) examples.push(s.kind + ' · ' + src.body.slice(0, 650));
      }
      const { incident, updatedAt, ...data } = row;
      observations.push({ ...data, at: updatedAt.toISOString(), sources: signals.map((s) => s.kind), examples });
    }
    res.json({
      observations,
      impacts: await impacts(
        db,
        rows.filter(documented),
      ),
    });
  });
  // @mcp skip Only the designated owner can confirm technical evidence and link an already approved handbook standard.
  r.post('/', async (req, res) => {
    const input = parseBody(edit, req);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(724073)`);
      const owner = currentPrincipal(req);
      const current = await tx.execute(sql`select 1 from core.engineering_settings
        where environment=${environment()} and approver_id=${owner.userId} for share`);
      if (!current.rows.length) throw forbidden();
      const [old] = await tx.select().from(table).where(eq(table.id, input.id)).for('update');
      if (!old || old.revision !== input.revision)
        throw conflict('This observation changed. Refresh and check it again.');
      const review: ObservationReview = {
        ownerId: owner.userId, owner: owner.name, at: new Date().toISOString(),
        fix: input.fix || undefined, standardUrl: input.standardUrl,
      };
      if (input.status === 'confirmed') {
        if (!!input.standardUrl !== !!input.standardVerified)
          throw badRequest('Verify the approval in the handbook before linking a company standard.');
        if (new Set(input.parts.map(key)).size !== input.parts.length)
          throw badRequest('Include each equipment model once.');
        if (!input.parts.length || input.evidence.length < 20 || input.reference.length < 6)
          throw badRequest('Provide the exact equipment, evidence reference and observed result.');
        // Only an identified bench record or a documented technical source. Avoid publishing
        // arbitrary text from the source, including notes typed by the reviewer.
        if (input.reference === 'bench-test') {
          const { rows } = await tx.execute<{
            id: string; event: string; equipment: { manufacturer: string; model: string; sku: string }[];
          }>(sql`select t.id,${lastTest} event,t.equipment from core.engineering_signals s join core.engineering_tests t on t.id::text=s.ref
       where s.observation_id=${old.id} and s.kind='Bench test' and not s.pending and ${validTest} for share of t`);
          const proof = rows.find((r) => {
            const kit = r.equipment.map((e) => ({ brand: e.manufacturer, model: e.model || e.sku }));
            return r.event && matches(kit, input.parts) && matches(input.parts, kit);
          });
          if (!proof) throw badRequest('Use a current bench result for this exact equipment.');
          review.bench = { id: proof.id, event: proof.event };
        } else if (!z.string().url().safeParse(input.reference).success || !input.reference.startsWith('https://'))
          throw badRequest('Provide an HTTPS link to the supporting technical document.');
        for (const p of input.parts)
          if (!old.parts.some((o) => key(o) === key(p))) {
            const { rowCount } = await tx.execute(
              sql`select 1 from proposals.products where tenant_id=${PROTECH_TENANT} and lower(trim(manufacturer))=lower(${p.brand}) and lower(trim(coalesce(nullif(model,''),sku)))=lower(${p.model}) limit 1`,
            );
            if (!rowCount) throw badRequest('Choose the exact manufacturer and model in the proposal catalog.');
          }
      }
      const { status, issue, parts, reference, evidence } = input;
      const fields = status === 'retired' ? { status } : { status, issue, parts, reference, evidence, review };
      const [saved] = await tx
        .update(table)
        .set({ ...fields, revision: randomUUID(), updatedAt: new Date() })
        .where(eq(table.id, input.id))
        .returning();
      await audit(tx, req, {
        module: 'proposals',
        action: 'engineering.observation.' + input.status,
        entity: 'engineering_observation',
        entityId: old.id,
        before: old,
        after: saved,
      });
      if (old.status === 'confirmed' || saved.status === 'confirmed') await reconcileImpacts(tx);
    });
    res.json({ ok: true });
  });
  return r;
}

// Re-evaluate the affected models against current line choices and job links at
// read time. No copying of old proposals, research calls or new purchase actions.
async function impacts(db: Db, rows: Row[]): Promise<Impact[]> {
  if (!rows.length) return [];
  const keys = [...new Set(rows.flatMap((r) => r.parts.map(key)))];
  const filter = sql.join(
    keys.map((k) => sql`${k}`),
    sql`,`,
  );
  const { rows: lines } = await db.execute<{
    job: string | null;
    title: string;
    url: string;
    visit: string | null;
    stage: string;
    scope: string;
    part: string;
  }>(sql`
 with candidates as (
 select coalesce(h.core_project_id,p.core_project_id,o.core_project_id) job,q.number||' v'||q.version as title,
 '/proposals/quotes/'||q.id||'?tab=engineering' url,case when ep.presented_at is not null and q.status='open' then 'presented' else q.status end stage,
 'quote:'||q.id||':'||coalesce(e->>'location','') as scope, upper(trim(e->>'manufacturer')||'|'||trim(coalesce(nullif(e->>'model',''),e->>'sku'))) part
 from proposals.quotes q join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id and o.deleted_at is null
 left join proposals.projects p on p.quote_id=q.id and p.tenant_id=q.tenant_id
 left join proposals.job_handoffs h on h.quote_id=q.id and h.tenant_id=q.tenant_id
 left join core.engineering_presentations ep on ep.quote_id=q.id
 cross join lateral jsonb_array_elements(core.engineering_quote_content(q.id)->'lines') e
 where q.tenant_id=${PROTECH_TENANT} and q.status in ('open','presented','accepted') and q.source is distinct from 'dtools'
 and not (q.status='open' and exists(select 1 from proposals.quotes later where later.tenant_id=q.tenant_id and later.opportunity_id=q.opportunity_id and later.version>q.version))
 and (e->>'optional' is distinct from 'true' or e->>'selected'='true')
 union all
 select p.core_project_id,p.name,'/jobs/projects/'||p.id,'materials','list:'||p.id||':'||coalesce(i.location,''),upper(trim(i.brand)||'|'||trim(i.model_part_sku))
 from projects.items i join projects.projects p on p.id=i.project_id where p.core_project_id is not null and p.status is distinct from 'Archived'
 union all
 select coalesce(o.core_project_id,p.core_project_id),o.number::text,'/purchasing/orders/'||o.id,'ordered','order:'||o.id,upper(trim(l.brand)||'|'||trim(l.part_number))
 from purchasing.orders o join purchasing.order_lines l on l.order_id=o.id left join projects.projects p on p.id=o.project_id
 where o.status in ('approved','claimed','placed','shipped','partial','received')
 )
 select c.job,coalesce(j.name,c.title) title,c.url,c.stage,c.scope,c.part,l.install_start::text visit
 from candidates c left join core.projects j on j.id=c.job left join core.job_lifecycle l on l.job_id=c.job
 where c.part in (${filter}) and (c.job is null or j.status='active')`);
  const scopes = new Map<string, typeof lines>();
  for (const l of lines) {
    const set = scopes.get(l.scope) ?? [];
    set.push(l);
    scopes.set(l.scope, set);
  }
  const grouped = new Map<string, Impact>();
  for (const group of scopes.values()) {
    const l = group[0];
    const affected = rows.filter((r) => r.parts.length && r.parts.every((p) => group.some((g) => g.part === key(p))));
    if (!affected.length) continue;
    const target = l.job || l.url;
    const prior = grouped.get(target);
    const warnings = [...new Set([...(prior?.warnings ?? []), ...affected.map(text)])];
    const stage = [...new Set([...(prior?.stage.split(' · ') ?? []), l.stage])].join(' · ');
    grouped.set(target, { title: l.title, url: l.job ? '/projects/' + l.job : l.url, visit: l.visit, warnings, stage });
  }
  return [...grouped.values()].sort((a, b) => (a.visit || '9999').localeCompare(b.visit || '9999'));
}

// The shared Inbox contains a generic action per affected job. Keep names,
// equipment details, private excerpts and measurements in the owner-only view.
async function reconcileImpacts(db: Db) {
  const rows = await db.select().from(table).where(and(eq(table.status, 'confirmed'), sql`not (${needsReview})`));
  const active = await impacts(db, rows);
  const prefix = 'engineering.impact:' + environment() + ':';
  const actions = active.map((i) => ({
    ...i,
    key: prefix + sha256(JSON.stringify([i.url, i.warnings.sort(), i.stage, i.visit])),
  }));
  const valid = actions.length
    ? sql`and ${inboxItems.dedupeKey} not in (${sql.join(
        actions.map((i) => sql`${i.key}`),
        sql`,`,
      )})`
    : sql``;
  await expireInboxItems(
    db,
    sql`${inboxItems.dedupeKey} like ${prefix + '%'} ${valid}`,
    'The affected work changed. See Engineering for current checks.',
  );
  for (const [index, item] of actions.entries()) {
    await postInboxItem(db, {
      type: 'action_item',
      dedupeKey: item.key,
      title: 'Review an equipment match' + (item.visit ? ' before ' + item.visit : ''),
      body: 'A documented equipment check applies to this work. Review the design or schedule a test. Any change after presentation or ordering needs owner approval.',
      evidenceUrl: item.url,
      createdBy: 'ProTech Engineering',
      sortOrder: index,
      notify: false,
    });
  }
}
