// The checks shown on the Data move page (plan §8): source tables and columns the copy does not know,
// row counts with planned exclusions, money totals, and sample records compared field by field.
import { sql } from 'drizzle-orm';
import type { Db } from '../db';
import { ident, qualified, type SourceDb } from './source';
import { keyCols, keyText, sourceAfter, sourceKeyIn, sourceOrder } from './keys';
import { populated, targetKeyIn, targetKeyOrder, targetKeyText, targetKeyTextSql, type TargetInfo } from './target';
import { isSkip, type Copier, type CopyStep, type Row, type StepContext } from './types';

export type CheckStatus = 'pass' | 'warn' | 'fail';
export interface CheckResult {
  kind: string;
  status: CheckStatus;
  message: string;
  details?: Record<string, unknown>;
}

/** Skip reasons the runner itself uses; these are failures, not planned exclusions. */
export const CONFLICT = 'id already used by a row made in ProTech OS';
export const REJECTED = 'rejected by ProTech OS';

const PAGE = 5000;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** What a step reads from: its table, or its query (types.ts `source.query`). */
export const sourceName = (step: CopyStep) =>
  step.source.query ? `(${step.source.query}) as src` : qualified(step.source.schema ?? 'public', step.source.table);

/** Source tables that no step copies and the copier does not list as deliberately left out. */
export async function tablesCheck(source: SourceDb, copier: Copier): Promise<CheckResult> {
  const schemas = copier.schemas ?? ['public'];
  const tables = await source.tables(schemas);
  const known = new Set([
    ...copier.steps.map((s) => `${s.source.schema ?? 'public'}.${s.source.table}`),
    ...Object.keys(copier.ignoredTables ?? {}).map((t) => (t.includes('.') ? t : `public.${t}`)),
  ]);
  const unknown: Array<{ table: string; rows: number }> = [];
  for (const t of tables) {
    const name = `${t.schema}.${t.table}`;
    if (known.has(name)) continue;
    const [{ n }] = (await source.query<{ n: string }>(`select count(*) as n from ${qualified(t.schema, t.table)}`)) as [{ n: string }];
    unknown.push({ table: name, rows: Number(n) });
  }
  const notCopied = Object.entries(copier.ignoredTables ?? {}).map(([table, why]) => ({ table, why }));
  if (!unknown.length) {
    return { kind: 'tables', status: 'pass', message: `All ${plural(tables.length, 'source table')} are known to the copy.`, details: { notCopied } };
  }
  return {
    kind: 'tables',
    status: 'warn',
    message: `The source has ${plural(unknown.length, 'table')} the copy does not know (not copied): ${unknown.map((u) => `${u.table} (${plural(u.rows, 'row')})`).join(', ')}.`,
    details: { unknown, notCopied },
  };
}

/** Missing expected columns fail the step; unknown ones are reported, never silently dropped. */
export async function columnsCheck(source: SourceDb, step: CopyStep): Promise<CheckResult> {
  const have = await source.columns(step.source.table, step.source.schema);
  const table = `${step.source.schema ?? 'public'}.${step.source.table}`;
  if (!have.length) return { kind: 'columns', status: 'fail', message: `The source has no table ${table}.` };
  const expected = [...new Set([...keyCols(step.source.key), ...step.source.columns])];
  const missing = expected.filter((c) => !have.includes(c));
  const ignored = step.source.ignore ?? {};
  const optional = step.source.optionalColumns ?? [];
  const unknown = have.filter((c) => !expected.includes(c) && !optional.includes(c) && !(c in ignored));
  if (missing.length) {
    return {
      kind: 'columns',
      status: 'fail',
      message: `${table} is missing ${plural(missing.length, 'column')} the copy expects: ${missing.join(', ')}. The production database differs from the app's code, so this copier must be updated before it can run.`,
      details: { missing, unknown, have },
    };
  }
  if (unknown.length) {
    return {
      kind: 'columns',
      status: 'warn',
      message: `${table} has ${plural(unknown.length, 'column')} the copy does not know (not copied): ${unknown.join(', ')}.`,
      details: { unknown, ignored },
    };
  }
  return { kind: 'columns', status: 'pass', message: `All ${plural(have.length, 'column')} of ${table} are known.`, details: Object.keys(ignored).length ? { ignored } : undefined };
}

export interface StepTotals {
  rowsSkipped: number;
  skipped: Record<string, number>;
  skippedKeys: Record<string, string[]>;
}

/** Counts and money totals, in one pass over the source keys (pages of 5,000). */
export async function countAndMoneyChecks(db: Db, source: SourceDb, app: string, step: CopyStep, t: TargetInfo, totals: StepTotals): Promise<CheckResult[]> {
  const src = sourceName(step);
  const keys = keyCols(step.source.key);
  const where = step.source.where ? `(${step.source.where.sql})` : 'true';
  const [{ total }] = (await source.query<{ total: string }>(`select count(*) as total from ${src}`)) as [{ total: string }];
  const sourceTotal = Number(total);
  const money = step.money ?? [];
  const sums = money.map(() => ({ source: 0, target: 0, notCopied: 0 }));
  let eligible = 0;
  let present = 0;
  let cursor: string | null = null;
  const moneyCols = money.map((m) => `, ${ident(m.source)}`).join('');
  for (;;) {
    const after = cursor === null ? null : sourceAfter(keys, cursor);
    const page: Row[] = await source.query(
      `select ${sourceOrder(keys)}${moneyCols} from ${src} where ${where} ${after ? `and ${after.sql}` : ''} order by ${sourceOrder(keys)} limit ${PAGE}`,
      after ? after.params : [],
    );
    if (!page.length) break;
    eligible += page.length;
    cursor = keyText(page[page.length - 1]!, keys);
    const pageKeys = page.map((r) => keyText(r, keys));
    // A composite key may change on the way (e.g. Rack Builder favorites: the user id becomes the ProTech OS
    // user's), so its rows are found through the key each one was copied under; a single key never changes.
    let targetKeyOf = (k: string) => k;
    if (keys.length > 1) {
      const copiedAs = await db.execute<{ s: string; t: string }>(sql`select source_key as s, target_key as t from datamove.copied_rows
        where app = ${app} and step = ${step.key} and source_key = any(${sql.param(pageKeys)}::text[])`);
      const byKey = new Map(copiedAs.rows.map((r) => [r.s, r.t]));
      targetKeyOf = (k) => byKey.get(k) ?? k;
    }
    const targetCols = money.map((m) => `, ${ident(m.target)}::text as ${ident(`m_${m.target}`)}`).join('');
    const found = await db.execute<Record<string, string>>(
      sql`select ${targetKeyTextSql(t)} as k${sql.raw(targetCols)} from ${sql.raw(t.name)} where ${targetKeyIn(t, pageKeys.map(targetKeyOf))}`,
    );
    const inTarget = new Map(found.rows.map((r) => [r.k, r]));
    present += inTarget.size;
    money.forEach((m, i) => {
      for (const r of page) {
        const cents = toCents(r[m.source], m.scale ?? 1);
        const tr = inTarget.get(targetKeyOf(keyText(r, keys)));
        if (tr) {
          sums[i]!.source += cents;
          sums[i]!.target += toCents(tr[`m_${m.target}`], 1);
        } else sums[i]!.notCopied += cents;
      }
    });
    if (page.length < PAGE) break;
  }
  const [{ n: targetTotalRaw }] = (await db.execute<{ n: string }>(sql`select count(*)::text as n from ${sql.raw(t.name)}`)).rows as [{ n: string }];
  const targetTotal = Number(targetTotalRaw);
  const excluded = sourceTotal - eligible;
  const expected = eligible - totals.rowsSkipped;
  const skippedText = Object.entries(totals.skipped).map(([why, n]) => `${why}: ${n}`).join('; ');
  const parts = [
    `Source ${plural(sourceTotal, 'row')}`,
    excluded ? `${excluded} left out as planned (${step.source.where?.label})` : null,
    totals.rowsSkipped ? `${totals.rowsSkipped} skipped (${skippedText})` : null,
    `ProTech OS has ${present} of the ${eligible} to copy`,
  ].filter(Boolean);
  const status: CheckStatus = present < expected ? 'fail' : totals.rowsSkipped > 0 || present > expected ? 'warn' : 'pass';
  const results: CheckResult[] = [
    {
      kind: 'count',
      status,
      message: `${parts.join(', ')}.`,
      details: { sourceTotal, excluded, eligible, skipped: totals.skipped, skippedKeys: totals.skippedKeys, expected, present, targetTotal },
    },
  ];
  const extra = targetTotal - present;
  if (extra > 0) {
    const sample = await db.execute<{ k: string }>(sql`select ${targetKeyTextSql(t, 'x')} as k from ${sql.raw(t.name)} x where not exists (
        select 1 from datamove.copied_rows c where c.app = ${app} and c.step = ${step.key} and c.target_key = ${targetKeyTextSql(t, 'x')})
      order by ${targetKeyOrder(t)} limit 20`);
    results.push({
      kind: 'extra',
      status: 'warn',
      message: `${plural(extra, 'row')} in ProTech OS's ${t.schema}.${t.table} ${extra === 1 ? 'is' : 'are'} not in the source (made or seeded in ProTech OS); kept as ${extra === 1 ? 'it is' : 'they are'}.`,
      details: { extra, targetTotal, present, notFromCopy: sample.rows.map((r) => r.k) },
    });
  }
  money.forEach((m, i) => {
    const s = sums[i]!;
    const fmt = (c: number) => (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const same = s.source === s.target;
    results.push({
      kind: 'money',
      status: !same ? 'fail' : s.notCopied !== 0 ? 'warn' : 'pass',
      message: same
        ? `${m.label}: ${fmt(s.target)} in ProTech OS equals the source${s.notCopied ? `; ${fmt(s.notCopied)} is in source rows that were not copied` : ''}.`
        : `${m.label}: source ${fmt(s.source)}, ProTech OS ${fmt(s.target)} for the same rows.`,
      details: { sourceCents: s.source, targetCents: s.target, notCopiedCents: s.notCopied },
    });
  });
  return results;
}

function toCents(v: unknown, scale: number): number {
  if (v === null || v === undefined || v === '') return 0;
  return Math.round(Number(v) * scale * 100);
}

/**
 * N random rows this run copied: read again from the source, transformed again, and compared field by
 * field with what ProTech OS holds (values normalized by Postgres to the target column types).
 */
export async function sampleCheck(db: Db, runId: number, app: string, step: CopyStep, t: TargetInfo, ctx: StepContext, n: number): Promise<CheckResult> {
  const picked = await db.execute<{ k: string }>(
    sql`select source_key as k from datamove.copied_rows where app = ${app} and step = ${step.key} and last_run_id = ${runId} order by random() limit ${Math.max(0, n)}`,
  );
  const sourceKeys = keyCols(step.source.key);
  const cols = [...new Set([...sourceKeys, ...step.source.columns])].map(ident).join(', ');
  const among = sourceKeyIn(sourceKeys, picked.rows.map((r) => r.k));
  const rows: Row[] = picked.rows.length ? await ctx.source.query(`select ${cols} from ${sourceName(step)} where ${among.sql}`, among.params) : [];
  const expected: Row[] = [];
  let skipped = 0;
  for (const r of rows) {
    const out = await step.transform(r, ctx);
    if (isSkip(out)) skipped++;
    else expected.push(out);
  }
  const gone = picked.rows.length - rows.length;
  if (!expected.length) {
    return { kind: 'sample', status: picked.rows.length ? 'warn' : 'pass', message: picked.rows.length ? `None of the ${picked.rows.length} sampled rows could be compared (changed in the source since the copy).` : 'No copied rows to sample.' };
  }
  const want = (await db.execute<{ j: Row }>(populated(t, expected))).rows.map((r) => r.j);
  const keys = expected.map((r) => targetKeyText(t, r));
  const have = (await db.execute<{ j: Row }>(sql`select to_jsonb(x) as j from ${sql.raw(t.name)} x where ${targetKeyIn(t, keys)}`)).rows.map((r) => r.j);
  const byKey = new Map(have.map((r) => [targetKeyText(t, r), r]));
  const problems: Array<{ key: string; field?: string; expected?: unknown; found?: unknown; missing?: boolean }> = [];
  want.forEach((w, i) => {
    const k = targetKeyText(t, w);
    const got = byKey.get(k);
    if (!got) {
      problems.push({ key: k, missing: true });
      return;
    }
    for (const field of Object.keys(expected[i]!)) {
      if (!same(w[field], got[field])) problems.push({ key: k, field, expected: w[field], found: got[field] });
    }
  });
  const compared = expected.length;
  if (problems.length) {
    return {
      kind: 'sample',
      status: 'fail',
      message: `${plural(problems.length, 'difference')} in ${plural(compared, 'sampled row')}: ${problems.slice(0, 5).map((p) => (p.missing ? `${t.key} ${p.key} missing` : `${t.key} ${p.key} ${p.field}`)).join(', ')}. If the app changed these rows after they were copied, run the copy again.`,
      details: { compared, skipped, gone, problems: problems.slice(0, 50) },
    };
  }
  const aside = skipped + gone ? ` (${skipped + gone} more changed in the source since the copy)` : '';
  return { kind: 'sample', status: 'pass', message: `${plural(compared, 'random copied row')} match the source field by field${aside}.`, details: { compared, skipped, gone, keys: keys.map(String) } };
}

/** Rows that could not go in (an id or unique value already used in ProTech OS): always a failure. */
export function conflictsCheck(totals: StepTotals): CheckResult | null {
  const bad = Object.entries(totals.skipped).filter(([why]) => why === CONFLICT || why.startsWith(REJECTED));
  if (!bad.length) return null;
  const n = bad.reduce((a, [, c]) => a + c, 0);
  return {
    kind: 'conflicts',
    status: 'fail',
    message: `${plural(n, 'source row')} could not be copied: ${bad.map(([why, c]) => `${why} (${c}; e.g. ${(totals.skippedKeys[why] ?? []).slice(0, 5).join(', ')})`).join('; ')}. Nothing in ProTech OS was overwritten.`,
    details: { reasons: Object.fromEntries(bad), keys: Object.fromEntries(bad.map(([why]) => [why, totals.skippedKeys[why] ?? []])) },
  };
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return a == b;
  if (typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => same(x, (b as unknown[])[i]));
  const ka = Object.keys(a as object).sort();
  const kb = Object.keys(b as object).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same((a as Row)[k], (b as Row)[k]));
}
