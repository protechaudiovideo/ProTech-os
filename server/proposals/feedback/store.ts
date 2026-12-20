import type { Request } from 'express';
import { sql } from 'drizzle-orm';
import type { Db } from '../../db';
import { audit } from '../../core/audit';
import { conflict, forbidden, notFound } from '../../lib/http';
import { sha256Hex } from '../ids';
import { PROTECH_TENANT } from '../services/tenants';
import { relevant, type Correction } from './capture';

type Reader = Pick<Db, 'execute'>;
type Status = 'approved' | 'rejected';
type Example = { quoteId: string; number: string; detail: string };

function describe({ before, after }: Correction) {
  const show = (x: typeof before) =>
    !x
      ? 'None'
      : [
          x.room || 'Unassigned',
          x.labor ? x.hours + ' h' : x.quantity + ' × ' + (x.sku || 'unidentified item') + ' at ' + x.hours + ' h each',
        ].join(' · ');
  return show(before) + ' → ' + show(after);
}

export async function editHistory(db: Reader, quoteId: string) {
  const quote = await db.execute(
    sql`select 1 from proposals.quotes where tenant_id=${PROTECH_TENANT} and id=${quoteId}`,
  );
  if (!quote.rows.length) throw notFound('Proposal not found.');
  const { rows } = await db.execute<{ revision: string; savedAt: string; changes: Correction[] }>(sql`
    select revision::text, saved_at as "savedAt", changes from proposals.estimating_edits
    where quote_id=${quoteId} order by revision desc limit 50`);
  return {
    quoteId,
    edits: rows.map(({ revision, savedAt, changes }) => ({
      revision,
      savedAt,
      changes: changes.map((c) => ({ kind: c.kind, summary: c.summary, detail: describe(c) })),
    })),
  };
}

// Exactly one current vote per opportunity, and at most one vote from a client
// for a pattern. Retain older decisions so a manager can still retire them.
export async function feedback(db: Reader) {
  const { rows } = await db.execute<{
    id: string;
    number: string;
    client: string;
    revision: string;
    corrections: Correction[];
  }>(sql`
    select distinct on (q.opportunity_id) q.id, q.number, o.client_id as client,
      b.revision::text, b.corrections
    from proposals.estimating_baselines b join proposals.quotes q on q.id=b.quote_id
    join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id
    where q.tenant_id=${PROTECH_TENANT}
    order by q.opportunity_id, (q.status='accepted') desc, q.version desc`);
  const byKey = new Map<
    string,
    {
      kind: string;
      summary: string;
      clients: Set<string>;
      examples: Example[];
      refs: string[];
    }
  >();
  for (const q of rows)
    for (const c of q.corrections) {
      const row = byKey.get(c.key) ?? {
        kind: c.kind,
        summary: c.summary,
        clients: new Set<string>(),
        examples: [] as Example[],
        refs: [] as string[],
      };
      if (!row.clients.has(q.client) && row.examples.length < 5)
        row.examples.push({ quoteId: q.id, number: q.number, detail: describe(c) });
      row.clients.add(q.client);
      row.refs.push(q.id + ':' + q.revision);
      byKey.set(c.key, row);
    }
  const decisions = await db.execute<{ key: string; decision: Status; summary: string; revision: string }>(sql`
    select pattern_key as key, decision, summary, revision::text from proposals.estimating_decisions
    where tenant_id=${PROTECH_TENANT}`);
  const existing = new Map(decisions.rows.map((d) => [d.key, d]));
  const patterns = Array.from(new Set([...byKey.keys(), ...existing.keys()]))
    .flatMap((key) => {
      const d = existing.get(key),
        item = byKey.get(key),
        count = item?.clients.size ?? 0;
      if (!d && count < 2) return [];
      return [
        {
          key,
          count,
          summary: item?.summary ?? d!.summary,
          kind: item?.kind ?? 'inactive',
          status: d?.decision ?? ('pending' as const),
          examples: item?.examples ?? [],
          revision: sha256Hex(JSON.stringify([key, d?.revision, item?.refs])),
        },
      ];
    })
    .sort(
      (a, b) =>
        Number(b.status === 'pending') - Number(a.status === 'pending') ||
        b.count - a.count ||
        a.key.localeCompare(b.key),
    );
  return { tracked: rows.length, patterns };
}

export async function decide(db: Db, req: Request, input: { key: string; revision: string; decision: Status }) {
  if (req.principal?.via !== 'session' || req.principal.access.proposals !== 'manage')
    throw forbidden('A signed-in proposal manager must review this preference.');
  return db.transaction(async (tx) => {
    // The same transaction-scoped lock as proposal saves. Never approve stale evidence.
    await tx.execute(sql`select pg_advisory_xact_lock(724001)`);
    const p = (await feedback(tx)).patterns.find((item) => item.key === input.key);
    if (!p || p.revision !== input.revision || (input.decision === 'approved' && p.count < 2))
      throw conflict('The proposal evidence changed. Refresh and review the current examples.');
    await tx.execute(sql`
      insert into proposals.estimating_decisions (tenant_id,pattern_key,decision,revision,summary)
      values (${PROTECH_TENANT},${p.key},${input.decision},1,${p.summary})
      on conflict (tenant_id,pattern_key) do update set decision=excluded.decision,
        revision=proposals.estimating_decisions.revision+1`);
    await audit(tx, req, {
      module: 'proposals',
      action: 'estimating.preference',
      entity: 'estimating_pattern',
      entityId: p.key,
      before: { status: p.status },
      after: { decision: input.decision, count: p.count, revision: p.revision },
    });
    return { ok: true };
  });
}

function prompt(c: Correction) {
  const before = c.before?.sku,
    after = c.after?.sku;
  const name = after || before || c.family + ' labor';
  switch (c.kind) {
    case 'add':
      return 'Check whether ' + name + ' is required and missing.';
    case 'remove':
      return 'Check for unnecessary or already included ' + name + '.';
    case 'swap':
      return before && after ? 'Consider ' + after + ' over ' + before + ' when equivalent and compatible.' : '';
    case 'quantity':
      return 'Verify the count of ' + name + ' by location.';
    case 'room':
      return 'Verify placement of ' + name + ' against the stated room.';
    case 'labor':
      return 'Review labor coverage for ' + name + ' against the work scope.';
  }
}

/** Only validated catalog codes and fixed review text leave this module.
 * No notes, room labels, case data, customer choices, hours or prices. */
export async function approvedPreferences(db: Db, transcript: string, skuHints?: string[]): Promise<string[]> {
  const decisions = await db.execute(sql`select 1 from proposals.estimating_decisions
    where tenant_id=${PROTECH_TENANT} and decision='approved' limit 1`);
  if (!decisions.rows.length) return [];
  const { rows } = await db.execute<{ change: Correction }>(sql`
    with current_votes as (
      select distinct on (q.opportunity_id) o.client_id, b.corrections
      from proposals.estimating_baselines b join proposals.quotes q on q.id=b.quote_id
      join proposals.opportunities o on o.id=q.opportunity_id and o.tenant_id=q.tenant_id
      where q.tenant_id=${PROTECH_TENANT}
      order by q.opportunity_id, (q.status='accepted') desc, q.version desc
    )
    select (jsonb_agg(change)->0) as change from current_votes v
    cross join lateral jsonb_array_elements(v.corrections) change
    join proposals.estimating_decisions d on d.tenant_id=${PROTECH_TENANT}
      and d.pattern_key=change->>'key' and d.decision='approved'
    group by d.pattern_key having count(distinct v.client_id)>=2
    order by count(distinct v.client_id) desc,d.pattern_key`);
  const scope = transcript.replace(/\bspeaker[ _-]*\d+\s*:/gi, '').toUpperCase();
  const candidates = rows
    .map((r) => r.change)
    .filter(
      (c) =>
        relevant(c.family, scope) ||
        [c.before, c.after].some((l) => l?.sku && l.sku.length >= 4 && scope.includes(l.sku)),
    );
  if (!candidates.length) return [];
  const ids = [...new Set(candidates.flatMap((c) => [c.before?.productId, c.after?.productId]).filter(Boolean))];
  const verified = new Map<string, string>();
  if (ids.length) {
    const { rows } = await db.execute<{ id: string; sku: string }>(sql`
      select p.id,upper(trim(p.sku)) as sku from proposals.products p
      left join core.products product on product.id=p.core_product_id
      where p.tenant_id=${PROTECH_TENANT} and p.pricing_status='verified' and p.price_cents>0
      and (p.core_product_id is null or product.is_active is true) and product.is_discontinued is not true
      and p.id in (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})`);
    for (const p of rows) verified.set(p.id, p.sku);
  }
  const suggestions = new Set<string>();
  for (const c of candidates) {
    const safe = [c.before, c.after].every(
      (l) =>
        !l ||
        l.labor ||
        (l.productId &&
          verified.get(l.productId) === l.sku &&
          /^[A-Z0-9][A-Z0-9_.+/-]{1,49}$/.test(l.sku) &&
          !/\d{9}/.test(l.sku)),
    );
    const hint = safe && prompt(c);
    if (hint) {
      suggestions.add(hint);
      if (skuHints && c.after?.sku && ['add', 'swap'].includes(c.kind) && !skuHints.includes(c.after.sku))
        skuHints.push(c.after.sku);
    }
    if (suggestions.size >= 8) break;
  }
  return [...suggestions];
}
