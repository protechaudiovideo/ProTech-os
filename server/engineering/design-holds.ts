import { sql } from 'drizzle-orm';
import type { EngineeringContext } from '@shared/engineering';
import type { DesignHold } from '@shared/engineering-design';
import { isLineIncluded } from '@shared/proposals/calc';
import { QUOTE_DEFAULTS } from '@shared/proposals/constants';
import { quoteContentSchema, type QuoteContent } from '@shared/proposals/schemas';
import type { Db } from '../db';
import type { DB } from '../proposals/db';
import { wireRuns } from './wire-routes';
import { unsafeOption } from './options';
import { localReview } from './research-checks';
import { excerpt } from './sources';

// The quote writer uses Fieldline prepared statements on the active transaction.
// Drizzle callers (Sign, reminders, change orders and Engineering) read the same
// projection. No customer or staff evidence is returned by the hold check.
const gateQuery = `
  select core.engineering_quote_content(q.id)::text as content, exists(select from core.engineering_presentation_holds h
    where h.quote_id=q.id and h.reason='incompatible') incompatible,
    exists(select from core.engineering_presentation_holds h where h.quote_id=q.id and h.reason='test') pending,
    (select jsonb_agg(jsonb_build_object('title',t.title,'route',t.finding_id like 'route:%','lines',
      (select jsonb_agg(e->>'id') from jsonb_array_elements(t.equipment) e)))
      from core.engineering_tests t where t.quote_id=q.id and t.critical and t.finding_id is not null
      and t.outcome='passed' and t.basis=t.resolution_basis and t.basis=core.bench_basis(t.quote_id,t.equipment)) passed
  from proposals.quotes q where q.id=`;
type GateRow = {
  content: string;
  incompatible: boolean;
  pending: boolean;
  passed: { title: string; route: boolean; lines: string[] }[] | null;
};

const engineeringFields = quoteContentSchema.pick({ title: true, lines: true, scope: true, summary: true });
export function quoteContext(
  content: Pick<QuoteContent, 'title' | 'scope' | 'summary' | 'lines'>,
  quoteId: string,
): EngineeringContext {
  return {
    quoteId,
    tenantId: '',
    opportunityId: '',
    jobId: null,
    title: content.title,
    version: 0,
    warnings: [],
    sources: [content.scope === QUOTE_DEFAULTS.scope ? '' : content.scope, content.summary]
      .map(excerpt)
      .flatMap((text, i) =>
        text
          ? [
              {
                id: 'scope:' + (i ? 'summary' : 'scope'),
                title: 'Scope',
                kind: 'scope' as const,
                text,
              },
            ]
          : [],
      ),
    lines: content.lines
      .filter((l) => l.kind === 'equipment')
      .map((l) => ({
        id: l.id,
        name: l.name,
        sku: l.sku,
        model: l.model,
        manufacturer: l.manufacturer,
        category: l.category,
        productId: l.productId,
        location: l.location,
        system: l.system,
        description: l.description,
        quantity: l.quantity,
        selected: isLineIncluded(l),
        optional: l.optional,
        optionGroup: l.optionGroup,
        manualIds: [],
      })),
  };
}

type Gate = { reason: Exclude<DesignHold, 'options'>; option?: string; details: string[] };
function evaluate(row: GateRow | undefined, quoteId: string): Gate {
  const saved = row && engineeringFields.safeParse(JSON.parse(row.content));
  if (!row || !saved?.success) return { reason: 'missing', details: [] };
  const content = saved.data;
  const option = unsafeOption(content);
  // A never-requested online review must not bypass a known critical physical test.
  // Compare the exact selected line set, test and current equipment basis. A pass
  // in a different room, on another quantity or on another proposal cannot count.
  const local = localReview(quoteContext(content, quoteId));
  const critical = local.findings.filter((f) => f.critical);
  const conflicts = critical.filter((f) => f.status === 'incompatible');
  const untested = critical.filter(
    (f) =>
      f.status === 'testing_required' &&
      !row.passed?.some(
        (t) =>
          t.title === f.title && t.lines?.length === f.lineIds.length && f.lineIds.every((id) => t.lines.includes(id)),
      ),
  );
  const details = [...conflicts, ...untested].map((f) =>
    [
      local.requirements.find((r) => r.id === f.requirementId)?.room,
      f.title,
      f.status === 'incompatible' ? f.detail : 'Physical test required',
    ]
      .filter(Boolean)
      .join(' · '),
  );
  // Existing drafts, including ones predating automatic tasks, still need
  // proof before committing a fixed run. A read never creates the task.
  const unmeasured = wireRuns(content).filter(run => run.fixed &&
    !row.passed?.some(t => t.route && t.lines?.[0] === run.endpoint.id && run.cableIds.every(id => t.lines.includes(id))));
  for (const run of unmeasured)
    details.push(run.room + ' · Measure the actual cable route before committing to a fixed length.');
  if (option) details.push(option);
  return {
    reason: row.pending || untested.length || unmeasured.length ? 'test' : row.incompatible || conflicts.length ? 'incompatible' : null,
    option,
    details,
  };
}

export async function quoteGate(db: DB, id: string) {
  return evaluate(await db.prepare(gateQuery + '?').get<GateRow>(id), id);
}

export async function designGate(db: Pick<Db, 'execute'>, id: string) {
  const { rows } = await db.execute<GateRow>(sql`${sql.raw(gateQuery)}${id}`);
  return evaluate(rows[0], id);
}

export function holdCategory(gate: Awaited<ReturnType<typeof designGate>>) {
  return gate.reason ?? (gate.option ? ('options' as const) : null);
}
