import { syncRouteMeasurements } from './route-measurements';
import { syncBench } from './bench-sync';
import { addObservations } from './observations';
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type {
  EngineeringContext,
  EngineeringReview,
  EngineeringSummary,
  ProductLesson,
  ReviewResult,
  EngineeringLine,
} from '@shared/engineering';
import { engineeringLessons as lessons, engineeringReviews as reviews } from '@shared/schema/engineering';
import { canonicalJson } from '@shared/proposals/document';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { badRequest, conflict } from '../lib/http';
import { loadContext } from './context';
import { addReferences } from './notion';
import { publicSettings, utcMonth, environment } from './settings';
import { localReview } from './research';
import { sortFindings } from './research-checks';

export type Saved = typeof reviews.$inferSelect;
const day = 86_400_000;
const lifetime = 30 * day;
// Never return a cached review produced with broader source access.
export function visibility(p: Principal) {
  return ['crm', 'projects', 'service', 'intake', 'layout', 'rackbuilder']
    .filter((k) => p.access[k] && p.access[k] !== 'none')
    .join(',');
}
function scope(p: Principal) {
  return and(eq(reviews.tenantId, PROTECH_TENANT), eq(reviews.visibility, visibility(p)));
}
function design(ctx: EngineeringContext) {
  // Pricing, display names and revision counters do not change the design.
  const { quoteRevision, acceptedChange, title, ...inputs } = ctx;
  return sha256(canonicalJson(inputs));
}
function reviewRevision(ctx: EngineeringContext, fingerprint: string, row?: Saved) {
  return sha256([fingerprint, ctx.quoteRevision, ...(ctx.acceptedChange ? [ctx.acceptedChange] : []), row?.revision, row?.status].join('|'));
}

export async function readDesign(
  db: Db,
  id: string,
  p: Principal,
  refs?: Pick<EngineeringContext, 'sources' | 'warnings'>,
) {
  const ctx = await loadContext(db, id, p);
  if (refs) {
    ctx.sources.push(...refs.sources);
    ctx.warnings.push(...refs.warnings);
  } else await addReferences(db, ctx);
  const [row] = await db
    .select()
    .from(reviews)
    .where(and(scope(p), eq(reviews.quoteId, id)));
  const fingerprint = design(ctx);
  const revision = reviewRevision(ctx, fingerprint, row);
  return { ctx, row, fingerprint, revision };
}
type Design = Awaited<ReturnType<typeof readDesign>>;
export function withNotes(ctx: EngineeringContext, notes: string, answers: Record<string, string>) {
  const sources = ctx.sources.slice();
  if (notes) sources.push({ kind: 'designer', id: 'notes', title: 'Design intent', text: notes });
  for (const [id, text] of Object.entries(answers)) {
    sources.push({ kind: 'designer', id: 'answer:' + id, title: 'Designer answer', text });
  }
  return { ...ctx, sources };
}

export async function reviewView(db: Db, state: Design): Promise<EngineeringReview> {
  const { ctx, row, fingerprint, revision } = state;
  const stale = !!row && (row.fingerprint !== fingerprint || Date.now() - row.checkedAt.getTime() > lifetime);
  const notes = row?.notes || '';
  const answers = !row ? {} : stale ? retainedAnswers(ctx, notes, row.answers) : row.answers;
  const context = withNotes(ctx, notes, answers);
  const settings = await publicSettings(db);
  const timedOut = row?.status === 'researching' && Date.now() > row.nextCheck.getTime();
  const allowanceStatus =
    row &&
    !stale &&
    row.allowanceEnvironment === environment() &&
    row.allowanceMonth === utcMonth() &&
    (row.allowanceStatus === 'pending' || row.allowanceStatus === 'declined')
      ? row.allowanceStatus
      : undefined;
  const online = settings.enabled && settings.keyConfigured;
  const result = !row || stale ? localReview(context) : structuredClone(row.result);
  // The recorded outcome applies only to a matching test on this exact design.
  // Keep the original research intact and don't clear unrelated incompatibilities.
  if (row && !stale && result.findings.some((f) => f.status === 'testing_required')) {
    const tested = await db.execute<{ finding_id: string; passed: boolean; tested: string }>(sql`
      select finding_id, bool_and(outcome is not distinct from 'passed' and resolution_basis=basis) passed,
        max(updated_at)::text tested from core.engineering_tests
      where quote_id=${ctx.quoteId} and finding_id is not null and basis=core.bench_basis(quote_id,equipment)
      group by finding_id having count(outcome)>0`);
    for (const f of result.findings) {
      if (f.status !== 'testing_required') continue;
      const test = tested.rows.find((t) => t.finding_id === f.id);
      if (!test) continue;
      if (test.passed) {
        f.status = 'verified';
        f.detail = 'Passed the recorded equipment test on this design.';
        f.nextStep = 'See Equipment tests for the setup, observed behavior and tester.';
      }
      f.evidence.push({
        title: 'Equipment tests',
        excerpt: test.passed ? 'Passed on this design.' : 'Still open. See test conditions and recorded results.',
        checkedAt: new Date(test.tested).toISOString(),
      });
    }
  }
  if (timedOut) result.warnings.push('The online check was interrupted. Retry when ready.');
  if (stale && row && Object.keys(row.answers).length > Object.keys(answers).length)
    result.warnings.push('Earlier answers need confirmation for this changed design.');
  await addLessons(db, ctx, result);
  await addObservations(db, ctx, result);
  sortFindings(result);
  return {
    context,
    revision,
    notes,
    answers,
    result,
    stale,
    canEdit: true,
    researchEnabled: online && allowanceStatus !== 'pending' && (!stale || settings.used < settings.monthlyLimit),
    automatic: !ctx.acceptedChange && online && settings.auto,
    atLimit: online && settings.used >= settings.monthlyLimit,
    allowanceStatus,
    status: stale ? 'local' : timedOut ? 'failed' : (row?.status ?? 'local'),
    reviewedAt: row?.checkedAt.toISOString() ?? null,
  };
}

// Local question IDs include the affected lines, source fragments and room.
export function retainedAnswers(ctx: EngineeringContext, notes: string, answers: Record<string, string>) {
  if (!Object.keys(answers).length) return {};
  const applicable = new Set(localReview(withNotes(ctx, notes, {})).findings.map((f) => f.id));
  return Object.fromEntries(Object.entries(answers).filter(([key]) => applicable.has(key)));
}

type Edit = Pick<EngineeringReview, 'revision' | 'notes' | 'answers'> & { research: boolean };
export async function saveReview(db: Db, p: Principal, state: Design, edit: Edit) {
  const { ctx, row, fingerprint, revision } = state;
  const stale = () => conflict('The proposal or review changed. Refresh it before checking again.');
  if (revision !== edit.revision) throw stale();
  const active = row?.status === 'researching' && Date.now() <= row.nextCheck.getTime();
  if (active && row.fingerprint === fingerprint) throw conflict('Research is already in progress.');
  const notes = edit.notes;
  const answers =
    row && (row.notes !== notes || row.fingerprint !== fingerprint)
      ? retainedAnswers(ctx, notes, edit.answers)
      : edit.answers;
  const valid = new Set(localReview(withNotes(ctx, notes, {})).findings.map((f) => f.id));
  if (row?.fingerprint === fingerprint) for (const f of row.result.findings) valid.add(f.id);
  for (const id of Object.keys(answers)) if (!valid.has(id)) throw badRequest('Refresh the question before answering.');
  const settings = await publicSettings(db);
  const enabled = settings.enabled && settings.keyConfigured;
  if (edit.research && !enabled) throw conflict('Online research is paused or its monthly limit has been reached.');
  const changed =
    !row ||
    row.fingerprint !== fingerprint ||
    row.notes !== notes ||
    canonicalJson(row.answers) !== canonicalJson(answers);
  if (!changed) {
    // A legacy review can already be complete when its first measurement
    // becomes due. An explicit recheck can assign it without running research.
    const reuse = async () => {
      await db.transaction(tx => syncRouteMeasurements(tx, p, ctx.quoteId, ctx.quoteRevision!));
      return state;
    };
    const waiting =
      row.allowanceStatus === 'pending' &&
      row.allowanceEnvironment === environment() &&
      row.allowanceMonth === utcMonth();
    if (row.status === 'queued' || waiting) {
      if (edit.research) throw conflict('This review is already waiting.');
      return reuse();
    }
    if (
      !edit.research &&
      ((row.status === 'completed' && Date.now() - row.checkedAt.getTime() < lifetime) ||
        (row.allowanceStatus === 'declined' && row.allowanceMonth === utcMonth()))
    )
      return reuse();
  }
  // Applied contract changes invalidate the earlier design without authorizing new paid work.
  const queued = edit.research || (!ctx.acceptedChange && settings.auto && enabled && (changed || row.status !== 'failed'));
  // Start the initial check immediately. Subsequent automatic edits replace the
  // waiting version, so a burst of saves uses one reservation at the next tick.
  const delay = queued ? (!edit.research && row && changed ? 120000 : 0) : 300000;
  const status: Saved['status'] = queued ? 'queued' : 'local';
  const result = localReview(withNotes(ctx, notes, answers));
  // Keep a cited question visible if a designer answered it before re-running online.
  if (row?.fingerprint === fingerprint && row.notes === notes) {
    for (const finding of row.result.findings.filter((f) => answers[f.id])) {
      if (result.findings.some((f) => f.id === finding.id)) continue;
      const requirement = row.result.requirements.find((r) => r.id === finding.requirementId);
      if (requirement && !result.requirements.some((r) => r.id === requirement.id))
        result.requirements.push(requirement);
      result.findings.push(finding);
    }
  }
  const values = {
    notes,
    answers,
    authorId: p.userId,
    quoteRev: ctx.quoteRevision!,
    designBasis: sql`core.engineering_design_basis(${ctx.quoteId})`,
    fingerprint,
    revision: randomUUID(),
    result,
    status,
    checkedAt: new Date(),
    nextCheck: new Date(Date.now() + delay),
    automaticRun: queued && !edit.research,
    forceResearch: edit.research,
    allowanceStatus: null,
    allowanceEnvironment: null,
    allowanceRequestedAt: null,
    allowanceMonth: null,
  };
  const saved = await db.transaction(async (tx) => {
    const current = await tx.execute<{ status: string }>(sql`select status from proposals.quotes where tenant_id=${ctx.tenantId}
      and id=${ctx.quoteId} and rev=${values.quoteRev} for share`);
    if (!current.rows.length) throw stale();
    if (current.rows[0].status === 'accepted') {
      // Applying a change advances the project revision without rewriting
      // the quote. Lock both before binding results to the selected design.
      const { rows } = await tx.execute<{ revision: number }>(sql`
        select change_order_revision::int as revision from proposals.projects
        where tenant_id=${ctx.tenantId} and quote_id=${ctx.quoteId} for share`);
      if ((rows[0]?.revision ?? 0) !== (ctx.acceptedChange ?? 0)) throw stale();
    }
    const [written] = row
      ? await tx
          .update(reviews)
          .set(values)
          .where(and(eq(reviews.id, row.id), eq(reviews.revision, row.revision), eq(reviews.status, row.status)))
          .returning()
      : await tx
          .insert(reviews)
          .values({ ...values, tenantId: ctx.tenantId, quoteId: ctx.quoteId, visibility: visibility(p) })
          .onConflictDoNothing()
          .returning();
    if (!written) throw stale();
    if (row && (row.notes !== written.notes || canonicalJson(row.answers) !== canonicalJson(written.answers))) {
      // The same box may now be expected to do something different. Keep the
      // history, but require a new result before honoring the previous pass.
      await tx.execute(sql`update core.engineering_tests set outcome=null, resolution_basis=null,
        revision=gen_random_uuid(),updated_at=now(),history=history||jsonb_build_array(jsonb_build_object(
        'action','Intent changed','at',now(),'actor',${p.userId}::text))
        where quote_id=${ctx.quoteId} and outcome='passed' and finding_id is not null`);
    }
    await indexLessons(tx, written, ctx);
    await syncRouteMeasurements(tx, p, ctx.quoteId, ctx.quoteRevision!);
    return written;
  });
  return {
    ctx,
    row: saved,
    fingerprint,
    revision: reviewRevision(ctx, fingerprint, saved),
  };
}

// The catalog contains application-scoped facts, never designer text, customer
// references, call excerpts or other projects' private photos and manual links.
const identity = (l: Pick<EngineeringLine, 'manufacturer' | 'model' | 'sku'>) =>
  sha256([l.manufacturer, l.model, l.sku].map((s) => s.trim().toLowerCase()).join('|'));
type Tx = Pick<Db, 'delete' | 'insert' | 'execute' | 'select' | 'update'>;
export async function indexLessons(tx: Tx, row: Saved, ctx: EngineeringContext) {
  await syncBench(tx, row, ctx);
  await tx.delete(lessons).where(eq(lessons.reviewId, row.id));
  const entries: (typeof lessons.$inferInsert)[] = [];
  const catalog = new Map(
    ctx.lines.filter((l) => l.productId && l.selected && l.manufacturer && (l.model || l.sku)).map((l) => [l.id, l]),
  );
  for (const finding of row.result.findings) {
    const parts = finding.lineIds.map((id) => catalog.get(id));
    if (!parts.length || !parts.every((l) => !!l)) continue;
    const evidence = finding.evidence.filter((e) => !e.sourceId && e.url?.startsWith('https://'));
    const dimension =
      ['VESA pattern', 'Display weight'].includes(finding.title) &&
      ['verified', 'incompatible'].includes(finding.status);
    if (!evidence.length && !dimension) continue;
    const configuration = parts
      .map((l) => l.manufacturer + ' ' + (l.model || l.sku))
      .sort()
      .join(' + ');
    for (const l of parts)
      entries.push({
        productId: l.productId!,
        reviewId: row.id,
        identity: identity(l),
        lesson: {
          configuration,
          reviewedAt: evidence[0]?.checkedAt ?? row.checkedAt.toISOString(),
          status: finding.status,
          evidence,
          title: finding.title,
          detail: dimension ? finding.detail + '. Recheck against the current installation.' : finding.detail,
        },
      });
  }
  for (let i = 0; i < entries.length; i += 100) await tx.insert(lessons).values(entries.slice(i, i + 100));
}
export async function productLessons(db: Db, ids: string[]) {
  if (!ids.length) return [];
  const result = await db.execute<{
    origin: string;
    product: string;
    lesson: ProductLesson;
    manufacturer: string;
    model: string;
    sku: string;
    identity: string;
  }>(sql`
    select r.quote_id as origin,l.product_id as product,l.lesson,l.identity,p.manufacturer,p.model,p.sku
    from core.engineering_lessons l join core.engineering_reviews r on r.id=l.review_id
    join proposals.quotes q on q.id=r.quote_id and q.rev=r.quote_rev and q.tenant_id=r.tenant_id
    join proposals.products p on p.tenant_id=r.tenant_id and p.id=l.product_id
    where r.tenant_id=${PROTECH_TENANT} and r.checked_at > now() - interval '30 days'
      and ${inArray(sql`l.product_id`, ids)}
    order by r.checked_at desc limit 100`);
  return result.rows.filter(
    (r) =>
      identity(r) === r.identity &&
      r.lesson.evidence.every((e) => !e.url || Date.parse(e.checkedAt) >= Date.now() - lifetime),
  );
}
async function addLessons(db: Db, ctx: EngineeringContext, result: ReviewResult) {
  const lines = ctx.lines.filter((l) => l.productId && l.selected);
  const prior = await productLessons(
    db,
    lines.map((l) => l.productId!),
  );
  const seen = new Set(result.findings.flatMap((f) => f.evidence.map((e) => e.url)));
  const compared = new Set<string>();
  for (const { product, lesson, origin } of prior) {
    if (origin === ctx.quoteId) continue;
    // A prior mismatch is a reason to recheck this exact pair. Never transfer a pass.
    if (!lesson.evidence.length && lesson.status === 'incompatible') {
      for (const current of result.findings.filter((f) => f.title === lesson.title && f.status !== 'incompatible')) {
        const pair = current.lineIds.map((id) => lines.find((line) => line.id === id));
        if (
          compared.has(current.id) ||
          !pair.length ||
          !pair.every((l) => !!l) ||
          !pair.some((l) => l.productId === product) ||
          pair
            .map((l) => l.manufacturer + ' ' + (l.model || l.sku))
            .sort()
            .join(' + ') !== lesson.configuration
        )
          continue;
        compared.add(current.id);
        current.status = 'needs_information';
        current.critical = true;
        current.evidence.push({
          title: 'Previous mismatch · ' + lesson.configuration,
          excerpt: lesson.detail,
          checkedAt: lesson.reviewedAt,
        });
        current.nextStep = 'Resolve the previous mismatch for this pair against current manufacturer specifications.';
      }
      continue;
    }
    const evidence = lesson.evidence.filter((e) => e.url && !seen.has(e.url));
    const line = lines.find((l) => l.productId === product);
    const req = line && result.requirements.find((r) => r.lineIds.includes(line.id));
    if (!evidence.length || !line || !req) continue;
    for (const e of evidence) seen.add(e.url);
    result.findings.push({
      id: sha256(lesson.configuration + evidence[0].url).slice(0, 24),
      requirementId: req.id,
      lineIds: [line.id],
      readOnly: true,
      status: 'needs_information',
      critical: false,
      title: 'Prior research · ' + lesson.configuration,
      detail: lesson.detail,
      nextStep: 'Check the source against this job’s requirements.',
      alternatives: [],
      evidence,
    });
  }
}
export async function listReviews(db: Db, p: Principal): Promise<EngineeringSummary[]> {
  const pending = sql`f->>'status'<>'verified' and (f->>'status'<>'testing_required' or not exists(
    select 1 from core.engineering_tests t where t.quote_id=r.quote_id and t.finding_id=f->>'id'
    and t.basis=core.bench_basis(t.quote_id,t.equipment) group by t.finding_id
    having bool_and(t.outcome is not distinct from 'passed' and t.resolution_basis=t.basis)))`;
  const { rows } = await db.execute<EngineeringSummary & Record<string, unknown>>(sql`
    select r.quote_id as "quoteId",q.content::jsonb->>'title' as title,
      case when r.status='researching' and r.next_check<now() then 'failed' else r.status end as status,r.checked_at as "reviewedAt",
      (select count(*)::int from jsonb_array_elements(r.result->'findings') f where ${pending} and f->>'critical'='true') as critical,
      (select count(*)::int from jsonb_array_elements(r.result->'findings') f where ${pending})
        + case when r.design_basis is distinct from core.engineering_design_basis(q.id)
          or r.checked_at<now()-interval '30 days' or coalesce(jsonb_array_length(r.result->'findings'),0)=0
          then 1 else 0 end as unresolved
    from core.engineering_reviews r join proposals.quotes q on q.id=r.quote_id and q.tenant_id=r.tenant_id
    join proposals.opportunities o on o.id=q.opportunity_id and o.deleted_at is null
    where r.tenant_id=${PROTECH_TENANT} and r.visibility=${visibility(p)}
    order by critical desc, r.checked_at desc`);
  return rows;
}
