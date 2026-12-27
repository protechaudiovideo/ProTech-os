import { sql } from 'drizzle-orm';
import { easternDate } from '@shared/today';
import { addDays } from '@shared/proposals/dates';
import { calculateQuote } from '@shared/proposals/calc';
import { canonicalJson } from '@shared/proposals/document';
import type { Quote, QuoteLine } from '@shared/proposals/schemas';
import type { Db } from '../../db';
import type { DB } from '../db';
import { sha256Hex } from '../ids';
import type { WriteEnv } from '../services/env';
import { PROTECH_TENANT } from '../services/tenants';

const digest = (v: unknown) => sha256Hex(canonicalJson(v));
const clean = (s: string) => s.trim().replace(/\s+/g, ' ');
const rows = (lines: QuoteLine[], fields: (line: QuoteLine) => unknown) =>
  lines.map((line) => canonicalJson(fields(line))).sort();
const withoutIds = <T extends { id: string }>(values: T[]) => values.map(({ id: _, ...rest }) => rest);

const families: Record<string, RegExp> = {
  Network: /\b(?:networks?|networking|wi[ -]?fi|access points?|routers?|gateway|ethernet|wlan)\b/i,
  Surveillance: /\b(?:cameras?|surveillance|cctv|nvr|video security)\b/i,
  Theater: /\b(?:theat(?:er|re)s?|cinemas?|projection|projectors?|surround)\b/i,
  Audio: /\b(?:audio|speakers?|amplifiers?|music|soundbars?|subwoofers?)\b/i,
  Video: /\b(?:video|televisions?|tv[s]?|displays?)\b/i,
  Automation: /\b(?:automation|control ?4|control systems?|smart home)\b/i,
  'Lighting & shades': /\b(?:lights?|lighting|shades?|dimmers?|lutron|blinds?)\b/i,
  Security: /\b(?:security|alarms?|intrusion|fire|access control)\b/i,
  'Whole home': /\bwhole[ -](?:house|home)\b/i,
};

// Classify once on the original proposal, never on a replacement product.
// Multi-system opportunities can appear in several groups but vote once overall.
function systems(q: Quote) {
  const labels = q.lines.filter((l) => l.kind === 'equipment').map((l) => l.system + ' ' + l.category);
  const tags = Object.entries(families)
    .filter(([group, re]) => labels.some((label) => re.test(label)) || (group === 'Whole home' && re.test(q.title)))
    .map(([group]) => group);
  return tags.length ? tags : ['Other'];
}

// Paragraph numbers only. Matching retained paragraphs by occurrence avoids
// flagging an entire scope whenever the first paragraph is removed.
function changedParagraphs(before: string, after: string) {
  if (clean(before) === clean(after)) return null;
  const blocks = (s: string) =>
    s
      .split(/\n\s*\n/)
      .map(clean)
      .filter(Boolean);
  const removed = (source: string[], target: string[]) => {
    const left = new Map<string, number>();
    for (const t of target) left.set(t, (left.get(t) ?? 0) + 1);
    return source.flatMap((s, i) => {
      if (!left.get(s)) return [i + 1];
      left.set(s, left.get(s)! - 1);
      return [];
    });
  };
  const a = blocks(before),
    b = blocks(after);
  return { removed: removed(a, b), added: removed(b, a) };
}

// Order, internal IDs, visual preferences, staff-only reserves and buy cost
// are not changes to the client offer. Include options even if not selected.
function basis(q: Quote) {
  const devices = q.lines.filter((l) => l.kind === 'equipment');
  const labor = q.lines.filter((l) => l.kind === 'labor');
  const charges = q.lines.filter((l) => l.kind === 'allowance');
  const key = (l: QuoteLine) => [l.productId, l.sku, l.model, l.name, l.location, l.system];
  const choice = (l: QuoteLine) => [l.optional, l.selected, l.optionGroup];
  const crew = q.crewPlan;
  return {
    totalCents: calculateQuote(q).totalCents,
    systems: systems(q),
    groups: {
      Equipment: digest([
        rows(devices, (l) => [key(l), choice(l), l.quantity, !!l.clientSupplied, l.manufacturer]),
        q.pendingProducts ?? [],
      ]),
      Labor: digest([
        rows(devices, (l) => [key(l), l.laborHours, l.deviceLabor, l.laborBasis]),
        rows(labor, (l) => [key(l), choice(l), l.quantity, l.laborType]),
        [crew?.access ?? 0, crew?.integration ?? 0, crew?.returnVisit ?? 0, crew?.instruction ?? 0],
      ]),
      Rates: digest([
        q.laborRateCents,
        q.crew,
        rows(
          devices.filter((l) => l.laborRateCents != null),
          (l) => [key(l), l.laborRateCents],
        ),
        rows(labor, (l) => [key(l), l.priceCents, l.laborRateCents]),
      ]),
      Pricing: digest([
        q.discountBps,
        q.taxBps,
        q.laborTaxBps,
        withoutIds(q.adjustments),
        rows(devices, (l) => [key(l), l.priceCents, l.taxable]),
        rows(charges, (l) => [key(l), choice(l), l.quantity, l.priceCents, l.taxable, l.feePercent]),
      ]),
      Scope: digest([
        [q.scope, q.summary, q.assumptions, q.exclusions].map(clean),
        rows(
          q.lines.filter((l) => !!l.description.trim()),
          (l) => [key(l), clean(l.description)],
        ),
      ]),
      Terms: digest([clean(q.terms), clean(q.serviceTerms), withoutIds(q.paymentSchedule)]),
      Plans: digest(withoutIds(q.supportPlans)),
    },
  };
}
type Basis = ReturnType<typeof basis>;
type Outcome = { changes: string[]; deltaCents: number };

function compare(first: Basis, last: Basis): Outcome {
  const changes = Object.entries(first.groups)
    .filter(([k, v]) => last.groups[k as keyof Basis['groups']] !== v)
    .map(([k]) => k);
  const deltaCents = last.totalCents - first.totalCents;
  if (deltaCents !== 0) changes.push('Total');
  return { changes, deltaCents };
}

// Called inside the materialization transaction, after the normal pricing
// rules run. A later version must never reset the first draft to a better score.
export async function startPerformance(db: DB, q: Quote, tenant: string) {
  if (tenant !== PROTECH_TENANT) return;
  const current = basis(q);
  await db
    .prepare(
      `
    insert into proposals.estimating_performance (quote_id,basis,outcome)
    values (?,?::jsonb,?::jsonb) on conflict (quote_id) do nothing
  `,
    )
    .run(q.id, JSON.stringify(current), JSON.stringify(compare(current, current)));
}

export async function inheritPerformance(env: WriteEnv, q: Quote) {
  if (env.tenantId !== PROTECH_TENANT || !q.parentQuoteId) return;
  const parent = await env.ctx.db
    .prepare(
      `
    select b.basis from proposals.estimating_performance b
    join proposals.quotes q on q.id=b.quote_id
    where q.id=? and q.tenant_id=? and q.opportunity_id=?
  `,
    )
    .get<{ basis: Basis }>(q.parentQuoteId, env.tenantId, q.opportunityId);
  if (!parent) return;
  await env.ctx.db
    .prepare(
      `
    insert into proposals.estimating_performance(quote_id,basis,outcome) values (?,?::jsonb,?::jsonb)
  `,
    )
    .run(q.id, JSON.stringify(parent.basis), JSON.stringify(compare(parent.basis, basis(q))));
}

// Only a successful owner presentation closes the first-review measurement.
// Do not turn agent actions or later client choices into training examples.
export async function trackPerformance(env: WriteEnv, next: Quote, humanBefore?: Quote, reviewed = false) {
  if (env.tenantId !== PROTECH_TENANT) return;
  const db = env.ctx.db;
  const row = await db
    .prepare('select basis,reviewed_at from proposals.estimating_performance where quote_id=?')
    .get<{ basis: Basis; reviewed_at: Date | null }>(next.id);
  if (!row || (row.reviewed_at && !humanBefore)) return;
  const current = basis(next);
  if (!row.reviewed_at) {
    await db
      .prepare(
        'update proposals.estimating_performance set outcome=?::jsonb, reviewed_at=? where quote_id=? and reviewed_at is null',
      )
      .run(JSON.stringify(compare(row.basis, current)), reviewed ? env.now : null, next.id);
  }
  if (!humanBefore) return;
  const edit = compare(basis(humanBefore), current);
  if (edit.changes.length) {
    await db
      .prepare(
        `
      insert into proposals.estimating_adjustments(quote_id,revision,categories,delta_cents,scope_edits) values (?,?,?,?,?::jsonb)
    `,
      )
      .run(
        next.id,
        env.newRevision,
        edit.changes,
        edit.deltaCents,
        JSON.stringify(changedParagraphs(humanBefore.scope, next.scope)),
      );
  }
}

type Row = Outcome & {
  quoteId: string;
  displayName: string;
  systems: string[];
  number: string;
  version: number;
  reviewedAt: string | null;
  sent: boolean;
  accepted: boolean;
};

function reviewCounts(reviews: Row[]) {
  const unchanged = reviews.filter((r) => !r.changes.length).length;
  return { reviewed: reviews.length, unchanged, material: reviews.length - unchanged };
}

function totals(reviews: Row[]) {
  const byCategory: Record<string, number> = {};
  for (const r of reviews) for (const k of r.changes) byCategory[k] = (byCategory[k] ?? 0) + 1;
  const bySystem: Record<string, { reviewed: number; unchanged: number; material: number }> = {};
  for (const r of reviews)
    for (const tag of r.systems) {
      const score = (bySystem[tag] ??= { reviewed: 0, unchanged: 0, material: 0 });
      score.reviewed++;
      if (r.changes.length) score.material++;
      else score.unchanged++;
    }
  return { ...reviewCounts(reviews), byCategory, bySystem };
}
export async function proposalPerformance(db: Pick<Db, 'execute'>, today = easternDate()) {
  // One vote per opportunity. Use the earliest owner decision or the latest
  // draft while waiting. Count delivery and acceptance across its versions.
  const { rows } = await db.execute<Row>(sql`
    with picked as (
      select distinct on (q.opportunity_id) q.id as "quoteId",c.name as "displayName",q.number,q.version,p.reviewed_at as "reviewedAt",
        p.basis->'systems' as systems, p.outcome->'changes' as changes, p.outcome->'deltaCents' as "deltaCents",
        bool_or(q.status='accepted') over(partition by q.opportunity_id) as accepted,
        bool_or(exists (
          select 1 from core.client_documents d join core.client_sends s on s.document_id=d.id
          where d.kind='proposal' and d.ref_id=q.id and s.intent='release'
            and s.channel in ('email','sms') and s.status='sent'
        )) over(partition by q.opportunity_id) as sent,
        q.updated_at
      from proposals.estimating_performance p
      join proposals.quotes q on q.id=p.quote_id
      join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id
      join proposals.clients c on c.id=o.client_id and c.tenant_id=q.tenant_id
      where q.tenant_id=${PROTECH_TENANT} and o.deleted_at is null
      order by q.opportunity_id, p.reviewed_at asc nulls last, q.version desc
    )
    select * from picked order by coalesce("reviewedAt",updated_at::timestamptz) desc, "quoteId"
  `);
  const reviewed = rows.filter((r) => r.reviewedAt);
  // The query returns one row per retained opportunity, newest first. Filter
  // out pending drafts before selecting the oldest presentations.
  const first20 = reviewCounts(reviewed.slice(-20));
  const start = addDays(today, -6);
  const week = reviewed.filter((r) => {
    const day = easternDate(new Date(r.reviewedAt!));
    return day >= start && day <= today;
  });
  return {
    tracked: rows.length,
    pending: rows.length - reviewed.length,
    ...totals(reviewed),
    weekly: totals(week),
    first20Presentations: { ...first20, remaining: 20 - first20.reviewed },
    sent: rows.filter((r) => r.sent).length,
    accepted: rows.filter((r) => r.accepted).length,
    recent: rows
      .slice(0, 20)
      .map(({ quoteId, displayName, number, version, reviewedAt, sent, accepted, changes, deltaCents }) => ({
        quoteId,
        displayName,
        number,
        version: Number(version),
        reviewedAt: reviewedAt ? new Date(reviewedAt).toISOString() : null,
        sent,
        accepted,
        changes,
        deltaCents,
      })),
  };
}

export async function performanceHistory(db: Pick<Db, 'execute'>, quoteId: string) {
  const { rows } = await db.execute<{
    revision: string;
    savedAt: string;
    changes: string[];
    deltaCents: string;
    scopeEdits: { added: number[]; removed: number[] } | null;
  }>(sql`
    select h.revision::text, h.saved_at as "savedAt", h.categories as changes, h.scope_edits as "scopeEdits", h.delta_cents as "deltaCents"
    from proposals.estimating_adjustments h join proposals.quotes q on h.quote_id=q.id
    join proposals.opportunities o on q.opportunity_id=o.id and q.tenant_id=o.tenant_id
    where q.id=${quoteId} and q.tenant_id=${PROTECH_TENANT} and o.deleted_at is null
    order by h.revision desc limit 50
  `);
  return {
    quoteId,
    edits: rows.map((r) => ({ ...r, savedAt: new Date(r.savedAt).toISOString(), deltaCents: Number(r.deltaCents) })),
  };
}
