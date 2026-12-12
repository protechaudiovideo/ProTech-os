// The rehearsal preview's build reads the D-Tools quotes the move-out flagged for a total difference and prints
// their numbers to the build log (DTM-026), so the rebuild can be checked against D-Tools without anyone signing
// in. Read-only: one GET per quote to D-Tools, nothing written. Numbers and flags only: no customer names,
// descriptions or scope text (quote numbers identify them; names stay on Admin → Data move).
import type { Db } from '../../db';
import { dtools, dtoolsConfigured } from '../../integrations/dtools';
import { sql } from 'drizzle-orm';
import { latestRun, needsReview, startMove, tickWithLease } from './move';
import { isDToolsCutOver } from './cutover';
import { buildImportedQuote, describeReading, QUOTE_BUILDER_VERSION, QUOTE_READINGS } from './quote-content';
import { quoteDetail } from './shapes';

type Raw = Record<string, unknown>;
const n = (v: unknown) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v === null || v === undefined ? '-' : String(v).slice(0, 20));
const flag = (v: unknown, s: string) => (v === true ? s : '');

export async function logDToolsQuoteCheck(db: Db, opts: { max?: number; log?: (m: string) => void } = {}) {
  const log = opts.log ?? ((m: string) => console.log(`D-Tools quote check: ${m}`));
  if (!dtoolsConfigured()) return;
  const review = await needsReview(db, 2000);
  const tally = new Map<string, number>();
  for (const r of review) {
    const why = r.kind === 'quote' && /D-Tools total/.test(r.note ?? '') ? 'total differs' : ((r.review as { reason?: string } | null)?.reason ?? 'check');
    tally.set(`${r.kind}: ${why}`, (tally.get(`${r.kind}: ${why}`) ?? 0) + 1);
  }
  log(`needs you: ${review.length} (${[...tally].map(([k, v]) => `${v} ${k}`).join(', ') || 'nothing'})`);
  for (const r of review.filter((x) => !(x.kind === 'quote' && /D-Tools total/.test(x.note ?? ''))).slice(0, 20)) {
    const ref = r.kind === 'quote' ? ((r.label ?? '').match(/\(quote [^)]*\)/)?.[0] ?? r.dtoolsId) : r.dtoolsId;
    log(`  ${r.kind} ${ref}: ${(r.note ?? '').slice(0, 300)}`);
  }
  const flagged = review.filter((r) => r.kind === 'quote' && /D-Tools total/.test(r.note ?? ''));
  log(`${flagged.length} quote(s) flagged for a total difference.`);
  if (!flagged.length) return;
  const matches = new Map<string, number>();
  let shown = 0;
  for (const f of flagged) {
    let raw: Raw;
    try {
      raw = await dtools.quote(f.dtoolsId) as Raw;
    } catch (err) {
      log(`${f.dtoolsId}: could not read (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }
    const parsed = quoteDetail.safeParse(raw);
    if (!parsed.success) continue;
    const q = parsed.data;
    const price = Math.round((q.price ?? 0) * 100);
    const readings = QUOTE_READINGS.map((r) => ({ r, t: buildImportedQuote(q, { opportunityName: '', reading: r }).totals }));
    for (const { r, t } of readings) {
      const near = Math.abs(t.netCents - price) <= Math.max(500, price * 0.01) || Math.abs(t.totalCents - price) <= Math.max(500, price * 0.01);
      if (near) matches.set(describeReading(r), (matches.get(describeReading(r)) ?? 0) + 1);
    }
    const t1 = readings[0]!.t;
    log(`- quote ${q.number ?? '?'} v${q.version ?? '?'}: D-Tools ${(q.price ?? 0).toFixed(2)}, rebuilt net ${(t1.netCents / 100).toFixed(2)}, with tax ${(t1.totalCents / 100).toFixed(2)}, adjustments ${(t1.adjustmentCents / 100).toFixed(2)}`);
    if (shown >= (opts.max ?? 6)) continue;
    shown++;
    const t0 = readings[0]!.t;
    log(`== quote ${q.number ?? '?'} v${q.version ?? '?'} state=${q.state ?? '-'} price=${n(q.price)} servicePrice=${n(q.servicePrice)} ignoreItemLabor=${n(raw.isIgnoreItemLaborItems)} taxExempt=${n(q.isExemptFromTax)} area=${n(raw.projectArea)}`);
    log(`   rebuilt (first reading): equipment=${t0.equipmentCents / 100} labor=${t0.laborCents / 100} hours=${t0.hours} adjustments=${t0.adjustmentCents / 100} net=${t0.netCents / 100} tax=${(t0.totalCents - t0.netCents) / 100} total=${t0.totalCents / 100}`);
    log(`   readings: ${readings.map(({ t }) => t.netCents / 100).join(' / ')}`);
    log(`   laborTypes: ${(raw.laborTypes as Raw[] ?? []).map((l) => `#${n(l.id)} ${n(l.hourlyPrice)}/h cost ${n(l.hourlyCost)} secs ${n(l.totalTimeInSeconds)} diff ${n(l.difficultyFactor)} tax ${n(l.isTaxable)}`).join('; ') || '-'}`);
    log(`   taxSettings: ${JSON.stringify(raw.taxSettings ?? null)} taxes: ${(raw.taxes as Raw[] ?? []).map((t) => `#${n(t.id)} ${n(t.rate)} on ${n(t.applyOn)} group ${n(t.isGroup)}`).join('; ') || '-'}`);
    log(`   adjustments: ${(raw.adjustments as Raw[] ?? []).map((a) => `${n(a.isPercent) === 'true' || a.isPercent ? `${n(a.percent)}%` : ''} amt ${n(a.amount)} to ${n(a.applyTo)} tax ${n(a.isTaxable)}`).join('; ') || '-'}`);
    log(`   discounts: ${(raw.discounts as Raw[] ?? []).map((d) => `#${n(d.id)} ${d.isPercent ? `${n(d.percent)}%` : `$${n(d.amount)}`}`).join('; ') || '-'} alternateSets: ${(raw.alternateSets as Raw[] ?? []).length} lengths: ${(raw.lengths as Raw[] ?? []).length}`);
    log('   items: id type qty unitPrice msrp unitCost laborTime laborPrice laborItems(time/price) discount discId flags');
    for (const i of (raw.items as Raw[] ?? []).slice(0, 80)) {
      const li = (i.laborItems as Raw[] ?? []);
      const liTime = li.reduce((s, l) => s + (typeof l.time === 'number' ? l.time : 0), 0);
      const liPrice = li.reduce((s, l) => s + (typeof l.price === 'number' ? l.price : 0), 0);
      const flags = [
        flag(i.isOptional, 'opt'), flag(i.isOptionalRecommended, 'optRec'), i.alternateSetId != null ? `alt${n(i.alternateSetId)}` : '', flag(i.isRecommended, 'rec'),
        i.isBillable === false ? 'nonBillable' : '', flag(i.isClientSupplied, 'clientSupplied'), i.packageType ? `pkg:${n(i.packageType)}` : '', i.packageId != null ? `inPkg${n(i.packageId)}` : '',
        i.parentId != null ? `parent${n(i.parentId)}` : '', flag(i.isIgnorePackageItemLaborItems, 'pkgIgnoresLabor'), i.isTaxable === false ? 'noTax' : '', flag(i.isLengthBased, 'length'),
        i.allowanceType && i.allowanceType !== 'None' ? `allow:${n(i.allowanceType)}` : '',
      ].filter(Boolean).join(',');
      log(`   ${n(i.id)} ${n(i.type)} ${n(i.quantity)} ${n(i.unitPrice)} ${n(i.msrp)} ${n(i.unitCost)} ${n(i.unitLaborTime)} ${n(i.unitLaborPrice)} ${li.length ? `${li.length}x(${n(liTime)}/${n(liPrice)})` : '-'} ${n(i.discount)} ${n(i.discountId)} ${flags}`);
    }
  }
  log(`readings that match D-Tools (count of flagged quotes): ${[...matches].map(([k, v]) => `${v}× [${k}]`).join(' | ') || 'none'}`);
}

/**
 * When the quote rebuild has changed since the last import (QUOTE_BUILDER_VERSION), the rehearsal build runs the
 * import again itself, so Ben does not have to press Import after each fix. Only after someone has run an import
 * here, never after the cut over, and read-only on D-Tools like any import. Returns what it did.
 */
export async function refreshStaleQuotes(db: Db, opts: { budgetMs?: number; log?: (m: string) => void } = {}): Promise<string> {
  const log = opts.log ?? ((m: string) => console.log(`D-Tools quote check: ${m}`));
  if (!dtoolsConfigured() || await isDToolsCutOver(db)) return 'skipped';
  const last = await latestRun(db, 'import');
  if (!last) return 'skipped';
  const stale = await db.execute<{ n: number }>(sql`select count(*)::int as n from datamove.dtools_records
    where kind = 'quote' and coalesce((raw->>'builder')::int, 1) <> ${QUOTE_BUILDER_VERSION}`);
  const n = Number(stale.rows[0]?.n ?? 0);
  if (!n && last.status !== 'running') return 'up to date';
  if (last.status !== 'running') {
    log(`${n} quote(s) were built by an older rebuild; importing again (read-only on D-Tools).`);
    await startMove(db, 'import', { id: null, name: 'Preview build' });
  } else log('carrying on the running import.');
  const end = Date.now() + (opts.budgetMs ?? 15 * 60_000);
  while (Date.now() < end) {
    const r = await tickWithLease(db, { budgetMs: Math.min(240_000, Math.max(10_000, end - Date.now())) });
    if (!r.run || r.run.status !== 'running') {
      log(`import ${r.run?.status ?? 'finished'}${r.run?.error ? ` (${r.run.error})` : ''}.`);
      return r.run?.status ?? 'done';
    }
  }
  log('time is up for this build; the import carries on when Admin → Data move → D-Tools move-out is open.');
  return 'partial';
}
