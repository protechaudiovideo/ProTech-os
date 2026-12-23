// The proposals library (D-01 labor rates, D-02 payment options, D-03/D-17 service plans). Items are saved
// and retired through workspace commands (revision-checked like every other Fieldline record). Proposals
// copy what they pick, so a library edit never reprices an existing proposal.
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '@shared/schema';
import type { ConstructionType } from '@shared/proposals/constants';
import { crewRate, NEW_PROPOSAL_CREW, scheduleFromTerms, termsForConstruction } from '@shared/proposals/pricing-rules';
import { getBusinessRules } from '../../rules/store';
import { PROTECH_TENANT } from './tenants';
import { activeItems, LIBRARY_LIMIT, libraryItemInputSchema, type LibraryItem, type LibraryItemInput, type LibraryKind } from '@shared/proposals/proposalLibrary';
import type { QuoteContent } from '@shared/proposals/schemas';
import type { DB } from '../db';
import { parseJson } from '../db';
import { invalid, notFound } from '../http/errors';
import { newId } from '../ids';
import type { WriteEnv } from './env';

interface LibraryRow {
  id: string;
  kind: LibraryKind;
  name: string;
  data: string;
  is_default: number;
  retired_at: string | null;
  rev: number;
  created_at: string;
  updated_at: string;
}

const mapItem = (r: LibraryRow): LibraryItem =>
  ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    data: parseJson(r.data, {}),
    isDefault: r.is_default === 1,
    retiredAt: r.retired_at,
    rev: r.rev,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }) as LibraryItem;

export async function listProposalLibrary(db: DB, tenantId: string): Promise<LibraryItem[]> {
  return ((await db.prepare('SELECT * FROM library_items WHERE tenant_id = ? ORDER BY kind, lower(name)').all(tenantId)) as LibraryRow[]).map(mapItem);
}

async function getItem(db: DB, tenantId: string, id: string): Promise<LibraryRow | undefined> {
  return (await db.prepare('SELECT * FROM library_items WHERE tenant_id = ? AND id = ?').get(tenantId, id)) as LibraryRow | undefined;
}

const LABEL: Record<LibraryKind, string> = { labor_rate: 'labor rate', payment_option: 'payment option', service_plan: 'service plan' };

export async function saveLibraryItem(env: WriteEnv, input: LibraryItemInput): Promise<string> {
  const item = libraryItemInputSchema.parse(input);
  const db = env.ctx.db;
  let id = item.id;
  if (id) {
    const row = await getItem(db, env.tenantId, id);
    if (!row) throw notFound('Library item');
    if (row.kind !== item.kind) throw invalid('A library item cannot change kind.');
    env.assertFresh(row.rev, `The ${LABEL[item.kind]} "${row.name}"`);
    await db
      .prepare('UPDATE library_items SET name = ?, data = ?, is_default = ?, rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?')
      .run(item.name, JSON.stringify(item.data), item.isDefault ? 1 : 0, env.newRevision, env.now, env.tenantId, id);
  } else {
    const n = (await db.prepare('SELECT COUNT(*) AS n FROM library_items WHERE tenant_id = ? AND kind = ?').get(env.tenantId, item.kind)) as { n: number };
    if (Number(n.n) >= LIBRARY_LIMIT) throw invalid(`The library can hold at most ${LIBRARY_LIMIT} items of each kind.`);
    id = newId('lb');
    await db
      .prepare('INSERT INTO library_items (id, tenant_id, kind, name, data, is_default, retired_at, rev, created_at, updated_at) VALUES (?,?,?,?,?,?,NULL,?,?,?)')
      .run(id, env.tenantId, item.kind, item.name, JSON.stringify(item.data), item.isDefault ? 1 : 0, env.newRevision, env.now, env.now);
  }
  // Labor rates and payment options have one default; several service plans can be added by default.
  if (item.isDefault && item.kind !== 'service_plan') {
    await db
      .prepare('UPDATE library_items SET is_default = 0, rev = ?, updated_at = ? WHERE tenant_id = ? AND kind = ? AND id <> ? AND is_default = 1')
      .run(env.newRevision, env.now, env.tenantId, item.kind, id);
  }
  await env.activity('library.saved', `Saved ${LABEL[item.kind]} "${item.name}"`, 'library', id);
  return id;
}

export async function retireLibraryItem(env: WriteEnv, itemId: string, kind: LibraryKind, retired: boolean): Promise<string> {
  const row = await getItem(env.ctx.db, env.tenantId, itemId);
  if (!row || row.kind !== kind) throw notFound('Library item');
  env.assertFresh(row.rev, `The ${LABEL[kind]} "${row.name}"`);
  await env.ctx.db
    .prepare('UPDATE library_items SET retired_at = ?, is_default = CASE WHEN ? THEN 0 ELSE is_default END, rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?')
    .run(retired ? env.now : null, retired, env.newRevision, env.now, env.tenantId, itemId);
  await env.activity('library.saved', `${retired ? 'Retired' : 'Restored'} ${LABEL[kind]} "${row.name}"`, 'library', itemId);
  return itemId;
}

/**
 * New proposals start from the library: the default labor rate, the default payment option and the default
 * service plans. For fresh ProTech drafts the business rule sets the selling rate, leaving library cost intact.
 */
export async function withLibraryDefaults(db: DB, tenantId: string, content: QuoteContent, newPlanId: () => string, constructionType?: ConstructionType): Promise<QuoteContent> {
  const items = await listProposalLibrary(db, tenantId);
  const rate = activeItems(items, 'labor_rate').find((i) => i.isDefault);
  const option = activeItems(items, 'payment_option').find((i) => i.isDefault);
  const plans = activeItems(items, 'service_plan').filter((i) => i.isDefault);
  const rules = tenantId === PROTECH_TENANT
    ? await db.transaction(client => getBusinessRules(drizzle(client, { schema })))
    : null;
  const crew = rules && crewRate(rules, NEW_PROPOSAL_CREW);
  const paymentTermsKey = termsForConstruction(constructionType ?? 'existing');
  return {
    ...content,
    ...(rate ? { laborRateCents: rate.data.rateCents, laborCostCents: rate.data.costCents, laborRateName: rate.name } : {}),
    ...(crew ? { crew: NEW_PROPOSAL_CREW, laborRateCents: crew.cents, laborRateName: crew.label.slice(0, 120) } : {}),
    ...(rules && (constructionType || !option)
      ? { paymentTermsKey, paymentSchedule: scheduleFromTerms(rules, paymentTermsKey) }
      : option ? { paymentSchedule: option.data.milestones.map((m) => ({ ...m })) } : {}),
    ...(plans.length
      ? {
          supportPlans: plans.map((p) => ({
            id: newPlanId(),
            name: p.name,
            description: p.data.description,
            monthlyCents: p.data.monthlyCents,
            annualCents: p.data.annualCents,
            selected: false,
            terms: p.data.terms,
          })),
        }
      : {}),
  };
}
