// Read the existing sealed detail, never a fresh D-Tools response. There is deliberately
// no implied job total. Quotes overlap, projects can include changes, and some changes
// have an unsigned labor subtotal even when a line was removed.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { conflict } from '../lib/http';
import { unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { canSync } from './access';

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const input = {
  kind: z.enum(['quote', 'project', 'changeOrder']),
  runId: z.number().int().positive().optional().describe('Require the same latest completed or partial refresh on all pages.'),
  sourceId: key.optional().describe('Exact D-Tools source key from dtools_sync_records.'),
  parentId: key.optional().describe('Exact project key for changes, opportunity key for quotes.'),
  offset: z.number().int().min(0).max(1_000_000).optional(),
  limit: z.number().int().min(1).max(50).optional(),
};
type Kind = z.infer<typeof input.kind>;
type RecordRow = {
  source_id: string;
  parent_id: string | null;
  outcome: string;
  sealed: string;
};
type Detail = Record<string, unknown>;
const object = (x: unknown): x is Detail => !!x && typeof x === 'object' && !Array.isArray(x);
const integer = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x);
const words = (x: unknown) => typeof x === 'string' ? x.trim().toLowerCase() : '';
const states = [
  'Accepted', 'Accepted and Paid', 'Approved', 'Open', 'Active', 'New', 'Completed', 'Presented', 'Sent',
  'Draft', 'In Progress', 'Pending Payment', 'Declined', 'Cancelled', 'Canceled', 'Rejected', 'Void',
];
function state(value: unknown) {
  if (value == null || value === '') return null;
  return states.find(s => words(s) === words(value)) ?? 'Unknown';
}
const approved = (s: string) => ['Accepted', 'Accepted and Paid', 'Approved'].includes(s);

// Only the labor type total gives an explicit time unit. Preserve fractional hours by
// returning the original seconds. Never infer a duration from the invoice or sell rate.
function totals(types: unknown) {
  if (!Array.isArray(types) || !types.length) return null;
  const ids = new Set<number>();
  const groups = { installation: 0, programming: 0, other: 0 };
  let seconds = 0;
  for (const t of types) {
    if (!object(t) || !integer(t.totalTimeInSeconds)) return null;
    if (t.id != null) {
      if (!integer(t.id) || ids.has(t.id)) return null;
      ids.add(t.id);
    }
    const install = /\binstall(?:ation)?\b/.test(words(t.name));
    const program = /\bprogram(?:ming)?\b/.test(words(t.name));
    const role = install === program ? 'other' : install ? 'installation' : 'programming';
    groups[role] += t.totalTimeInSeconds;
    seconds += t.totalTimeInSeconds;
    if (!integer(groups[role]) || !integer(seconds)) return null;
  }
  return { seconds, groups };
}

// A displayed quantity can be negative AND marked Removed. Apply the sign once.
// Unit labor and its breakdown are alternative representations of the same work.
function lineTime(line: Detail): number | null {
  const unit = line.unitLaborTime;
  if (unit != null && !integer(unit)) return null;
  if (line.laborItems != null && !Array.isArray(line.laborItems)) return null;
  const parts = Array.isArray(line.laborItems) ? line.laborItems : [];
  let sum = 0;
  for (const item of parts) {
    if (!object(item) || !integer(item.time) || (item.timePerLength && !item.time)) return null;
    sum += item.time;
    if (!integer(sum)) return null;
  }
  if (unit && parts.length && sum !== unit) return null;
  if (unit == null && !parts.length && (line.laborItems == null || words(line.type) === 'labor')) return null;
  return unit || sum;
}

function reconcile(raw: Detail, kind: Kind, reported: number | null) {
  const list = Array.isArray(raw.items) ? raw.items : null;
  const ignoredPackages = new Set(list?.filter(i => object(i) && i.isIgnorePackageItemLaborItems === true).map(i => i.id));
  let added = 0, removed = 0, unclear = 0;
  let positive = 0, negative = 0;
  const seen = new Set<number>();
  for (const line of list ?? []) {
    if (!object(line)) { unclear++; continue; }
    if (words(line.type) !== 'labor' && (raw.isIgnoreItemLaborItems === true ||
        (line.packageId != null && ignoredPackages.has(line.packageId)))) continue;
    const unit = lineTime(line);
    if (unit === 0) continue;
    const change = words(line.changeType);
    const qty = line.quantity;
    if (!integer(qty) || !qty || unit == null || !integer(qty * unit) ||
        line.isOptional === true || line.alternateSetId != null || line.isLengthBased === true ||
        (integer(line.id) && seen.has(line.id))) { unclear++; continue; }
    if (integer(line.id)) seen.add(line.id);
    if (kind === 'changeOrder') {
      if (change === 'removed' || (!change && qty < 0)) {
        negative += Math.abs(unit * qty);
        removed++;
        continue;
      }
      if (change !== 'added') { unclear++; continue; }
    }
    if (qty < 0 || unit < 0) { unclear++; continue; }
    positive += unit * qty;
    added++;
  }

  const net = positive - negative;
  const comparable = !!list?.length && integer(positive) && integer(negative) && unclear === 0 && reported != null;
  // A zero net with equal additions and removals says nothing about the unit.
  const match = !comparable ? 'unknown' : !net && !reported ? 'zero'
    : net === reported ? 'seconds' : integer(positive * 60) && integer(negative * 60) && net * 60 === reported ? 'minutes' : 'mismatch';
  return {
    itemCount: list?.length ?? null, addedTimedLines: added, removedTimedLines: removed,
    ambiguousLines: unclear, itemTimeMatch: match,
    addedSeconds: match === 'seconds' ? positive : match === 'minutes' ? positive * 60 : null,
    removedSeconds: match === 'seconds' ? negative : match === 'minutes' ? negative * 60 : null,
  };
}

function project(row: RecordRow, kind: Kind) {
  let raw: unknown;
  try { raw = unseal<unknown>(row.sealed, null); } catch { raw = null; }
  const parent = kind === 'quote' ? 'opportunityId' : kind === 'changeOrder' ? 'projectId' : 'clientId';
  if (!object(raw) || raw.id !== row.source_id || !key.safeParse(row.source_id).success ||
      (row.parent_id !== null && !key.safeParse(row.parent_id).success) ||
      (raw[parent] != null && raw[parent] !== row.parent_id))
    throw conflict('Cannot verify the D-Tools labor record. Check the source refresh.');
  const status = state(raw.state), systemState = state(raw.systemState);
  const decisions = [status, systemState].filter((s): s is string => !!s);
  const accepted = kind !== 'project' && decisions.length > 0 && decisions.every(approved);
  const source = totals(raw.laborTypes);
  const reportedSeconds = source?.seconds ?? null;
  const items = reconcile(raw, kind, reportedSeconds);
  const reviewed = !['created', 'updated', 'unchanged'].includes(row.outcome);
  const matched = ['seconds', 'minutes', 'zero'].includes(items.itemTimeMatch);
  const number = String(raw.number ?? '');
  return {
    key: row.source_id, parentId: row.parent_id, number: /^(?:(?:Q|P|CO)-?)?\d{1,8}$/i.test(number) ? number : null,
    version: integer(raw.version) ? raw.version : null, status: status ?? systemState, systemState, accepted,
    needsLinkReview: reviewed || !row.parent_id,
    laborTypeCount: Array.isArray(raw.laborTypes) ? raw.laborTypes.length : null,
    reportedSeconds, reportedHours: reportedSeconds == null ? null : reportedSeconds / 3600,
    byTypeSeconds: source?.groups ?? null, ...items,
    acceptedDeltaSeconds: kind === 'changeOrder' && accepted && !reviewed && row.parent_id && matched ? reportedSeconds : null,
  };
}

registerTool({
  name: 'dtools_labor_records', prefix: 'dtools', module: 'proposals', access: 'read', permitted: canSync,
  strictInput: true, input,
  description: 'Admin with all sync scopes. Read archived D-Tools quote, project or change order planned labor. ' +
    'Filter by exact source or parent ID. Repeat runId across pages. Reported labor type seconds are source evidence ' +
    'only. Do not add overlapping versions, project totals or pending changes. Only acceptedDeltaSeconds gives a ' +
    'matched signed change. Null means unknown or held. Never starts a refresh or reads employee time or costs.',
  async handler({ kind, runId, sourceId, parentId, offset = 0, limit = 25 }, { db }) {
    // Limit the sealed data transfer to this page. Count and read in one statement so
    // a concurrent refresh cannot mix records from two runs or invalidate the offset.
    const result = await db.execute<RecordRow & { run_id: number; status: string; total: number }>(sql`
      with latest as (select id,status from core.dt_sync_runs where status in ('complete','partial') order by id desc limit 1),
      matches as (select r.source_id from core.dt_sync_records r join latest l on l.id=r.run_id
        where r.kind=${kind} ${sourceId ? sql`and r.source_id=${sourceId}` : sql``}
          ${parentId ? sql`and r.parent_id=${parentId}` : sql``}),
      page as (select source_id from matches order by source_id limit ${limit} offset ${offset})
      select l.id as run_id,l.status,(select count(*)::int from matches) as total,
        r.source_id,r.parent_id,r.outcome,r.sealed from latest l left join page p on true
        left join core.dt_sync_records r on r.run_id=l.id and r.kind=${kind} and r.source_id=p.source_id
      order by p.source_id`);
    const latest = result.rows[0];
    if (runId != null && runId !== latest?.run_id) throw conflict('The D-Tools refresh changed. Restart with the latest run.');
    const total = latest?.total ?? 0;
    return {
      runId: latest?.run_id ?? null, runStatus: latest?.status ?? null, kind, total,
      nextOffset: offset + limit < total ? offset + limit : null,
      rows: result.rows.filter(row => row.source_id != null).map(row => project(row, kind)),
    };
  },
});
