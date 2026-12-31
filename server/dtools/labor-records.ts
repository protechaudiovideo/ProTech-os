// Read the existing sealed detail, never a fresh D-Tools response. There is deliberately
// no implied job total. Quotes overlap, projects can include changes, and some changes
// have an unsigned labor subtotal even when a line was removed.
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { conflict } from '../lib/http';
import { unseal } from '../lib/seal';
import { registerTool } from '../platform/mcp';
import { canSync } from './access';

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
const input = {
  kind: z.enum(['quote', 'project', 'changeOrder']),
  includeCrews: z.literal(true).optional().describe('Group planned time by explicit crew size. Cross-check possible named rosters separately. No actual shifts or signed changes.'),
  includeWork: z.literal(true).optional().describe('Return numeric work evidence by line, including verified partTimeByRole and work.partTimeUnit when available. Pages of five, up to 500 items per record. Never infer net hours from the header alone.'),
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

// Older installation labels sometimes list the crew instead of specifying
// a number. Surface only a possible roster length for comparison against
// the original proposal. A list of words is not proof of headcount.
function rosterLength(value: unknown) {
  if (typeof value !== 'string' || value.length > 160) return null;
  const parts = /^Installation \(([^()]+)\)$/.exec(value.trim().replace(/\s+/g, ' '))?.[1];
  if (!parts || !/^[^,&]+(?:, [^,&]+)? & [^,&]+$/.test(parts)) return null;
  const names = parts.split(/, | & /);
  if (names.some(word => !/^\p{Lu}\p{Ll}{1,30}$/u.test(word)) || new Set(names).size !== names.length) return null;
  // Common task pairs and material labels are not rosters.
  if (names.some(word => /^(?:parts?|material[s]?|labor|trim|finish|install|programming|setup|cable|wire|wiring|equipment|prewire|testing|service|audio|video|network|design|technicians?|techs?|client|owner|crew|team|other)$/i.test(word))) return null;
  return names.length;
}

// A product may mix installation and programming. Use the header's separate
// labor types, never the first component, the hourly rate or item quantity.
// Only recognized labels leave the archive, never user-defined text.
function crewBreakdown(types: unknown, reported: number | null) {
  if (!Array.isArray(types) || reported === null) return null;
  const groups = new Map<string, { role: string; technicians: number | null; seconds: number; rosterSize?: number }>();
  let personSeconds = 0, unassignedSeconds = 0, elapsed = 0;
  for (const type of types) {
    if (!object(type) || !integer(type.totalTimeInSeconds) || type.totalTimeInSeconds < 0) return null;
    const seconds = type.totalTimeInSeconds;
    if (!seconds) continue;
    const match = /^(installation|pre[ -]?wire|programming(?: (?:&|and) configuration)?)\s*\(([1-9]|1[0-2])\s+(?:techs?|technicians?)\)$/.exec(
      // Some one-person types append a first name. Accept only one token
      // after the explicit count and never emit that private annotation.
      words(type.name).replace(/\s+/g, ' ').replace(/^(installation \(1 (?:technician|tech)\)) - \p{L}{2,31}$/u, '$1'),
    );
    const roster = !match && rosterLength(type.name);
    const role = roster ? 'installation' : !match ? 'unassigned' : match[1].startsWith('pre') ? 'prewire' :
      match[1].startsWith('program') ? 'programming' : 'installation';
    const technicians = match ? Number(match[2]) : null;
    const key = role + '/' + (roster ? 'roster-' + roster : technicians);
    const group = groups.get(key) ?? { role, technicians, seconds: 0, ...(roster && { rosterSize: roster }) };
    group.seconds += seconds;
    groups.set(key, group);
    elapsed += seconds;
    if (technicians === null) unassignedSeconds += seconds;
    else personSeconds += seconds * technicians;
    if (!integer(elapsed) || !integer(personSeconds)) return null;
  }
  if (elapsed !== reported) return null;
  return {
    groups: [...groups.values()], unassignedSeconds,
    personSeconds: unassignedSeconds ? null : personSeconds,
  };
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

// These tokens allow matching identical identifiers inside a known job.
// A match alone does not establish that a change was accepted or priced.
export function linkRef(domain: 'line' | 'catalog', value: unknown) {
  if (!(typeof value === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(value) || integer(value))) return null;
  if (String(value) === '0') return null;
  return createHash('sha256').update(domain + '\0' + String(value)).digest('hex').slice(0, 24);
}

// An additions-only header can establish the unit of visible line times
// without proving that an untimed product was intended to take zero time.
// Keep this separate from the strict, source-reconciled signed delta.
function visibleChange(raw: Detail, header: number | null) {
  if (!Array.isArray(raw.items) || !raw.items.length || raw.items.length > 500 || header == null) return null;
  let plus = 0, minus = 0, unratedLines = 0;
  const ids = new Set<string>();
  for (const row of raw.items) {
    if (!object(row) || row.isOptional || row.alternateSetId != null ||
        row.isIgnorePackageItemLaborItems || raw.isIgnoreItemLaborItems ||
        !integer(row.quantity) || !row.quantity) return null;
    if (row.id != null) {
      if (ids.has(String(row.id))) return null;
      ids.add(String(row.id));
    }
    const direction = words(row.changeType);
    if ((direction !== 'removed' && direction !== 'added') || (direction === 'added' && row.quantity < 0)) return null;
    const unit = lineTime(row);
    if (unit === null || (row.unitLaborTime == null && !(Array.isArray(row.laborItems) && row.laborItems.length))) {
      if (row.unitLaborTime != null || row.laborItems != null && (!Array.isArray(row.laborItems) || row.laborItems.length)) return null;
      unratedLines++;
      continue;
    }
    if (!integer(unit) || (direction === 'added' && unit < 0) || row.isLengthBased && unit !== 0) return null;
    if (direction === 'removed') minus += Math.abs(row.quantity * unit);
    else plus += row.quantity * unit;
    if (!integer(minus) || !integer(plus)) return null;
  }
  if (!plus && !minus) return { headerBasis: 'noVisibleTime', unratedLines, addedSeconds: null, removedSeconds: null, netSeconds: null };
  const proposals = [1, 60].flatMap(factor => {
    if (!integer(plus * factor) || !integer(minus * factor)) return [];
    const addedSeconds = plus * factor, removedSeconds = minus * factor;
    const netSeconds = addedSeconds - removedSeconds;
    if (!header || (header !== netSeconds && header !== addedSeconds)) return [];
    return [{ headerBasis: header === netSeconds ? 'signed' : 'additionsOnly', unratedLines, addedSeconds, removedSeconds, netSeconds }];
  });
  return proposals.length === 1 ? proposals[0] : null;
}

type RoleTimes = { installation: number; programming: number; other: number };

function uniqueWorkId(seen: Set<string>, id: unknown) {
  if (id == null) return true;
  if (!integer(id) && !(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,120}$/.test(id))) return false;
  const value = String(id);
  if (seen.has(value)) return false;
  seen.add(value);
  return true;
}

// A line can mix programming with installation. A component needs its own
// labor type, never the first component's type, an inferred rate or a name
// supplied on the product. Prewire is "other" in the source header totals.
function componentRole(label: unknown): 'installation' | 'programming' | 'prewire' | null {
  if (rosterLength(label)) return 'installation';
  const name = words(label).replace(/\s+/g, ' ')
    .replace(/^(installation \(1 (?:technician|tech)\)) - \p{L}{2,31}$/u, '$1')
    .replace(/ \((?:[1-9]|1[0-2]) (?:techs?|technicians?)\)$/, '');
  if (/^install(?:ation)?$/.test(name)) return 'installation';
  if (/^program(?:ming)?(?: (?:&|and) configuration)?$/.test(name)) return 'programming';
  if (/^pre[ -]?wire$/.test(name)) return 'prewire';
  return null;
}

export function partRole(label: unknown): keyof RoleTimes | null {
  const role = componentRole(label);
  return role === 'prewire' ? 'other' : role;
}

// Cross-check visible components against every header role in the same
// unit. Untimed products and excluded alternatives get no split. They are
// never promoted to verified zero or used to certify a signed change.
function verifiedPartTimes(raw: Detail, kind: Kind, header: RoleTimes | null, ignored: Set<unknown>) {
  if (!header || !Array.isArray(raw.items) || raw.items.length > 500 || !Array.isArray(raw.laborTypes)) return null;
  const roles = new Map<number, NonNullable<ReturnType<typeof componentRole>>>();
  for (const type of raw.laborTypes) {
    if (!object(type) || !integer(type.totalTimeInSeconds) || type.totalTimeInSeconds < 0) return null;
    const role = componentRole(type.name);
    if (!role || !integer(type.id)) {
      if (type.totalTimeInSeconds) return null;
      continue;
    }
    roles.set(type.id, role);
  }
  const sums: RoleTimes = { installation: 0, programming: 0, other: 0 };
  const added: RoleTimes = { installation: 0, programming: 0, other: 0 };
  const splits = new Map<Detail, RoleTimes>();
  // Only an explicit prewire component qualifies. A header's "other" total alone never does.
  const prewire = new Map<Detail, number>();
  const ids = new Set<string>();
  let addedUnits = 0, removedUnits = 0;
  for (const item of raw.items) {
    if (!object(item)) return null;
    const labor = words(item.type) === 'labor';
    if (item.isOptional === true || item.alternateSetId != null || (!labor &&
        (raw.isIgnoreItemLaborItems === true || item.packageId != null && ignored.has(item.packageId)))) continue;
    if (!uniqueWorkId(ids, item.id)) return null;
    if (item.laborItems != null && !Array.isArray(item.laborItems)) return null;
    const parts = Array.isArray(item.laborItems) ? item.laborItems : [];
    if (!parts.length && item.unitLaborTime == null && !labor) continue;
    const unit = lineTime(item);
    const quantity = item.quantity;
    if (unit == null || unit < 0 || (item.unitLaborTime != null && unit !== item.unitLaborTime) ||
        !integer(quantity) || !quantity || !integer(quantity * unit) || item.isLengthBased) return null;
    const change = words(item.changeType);
    const removed = kind === 'changeOrder' && change === 'removed';
    if (!removed && (quantity < 0 || (kind === 'changeOrder' && change !== 'added'))) return null;
    if (removed) removedUnits += unit * Math.abs(quantity);
    else addedUnits += unit * quantity;
    if (!integer(addedUnits) || !integer(removedUnits)) return null;
    const split: RoleTimes = { installation: 0, programming: 0, other: 0 };
    const partIds = new Set<string>();
    // Standalone unit time can verify a header but is not a parts breakdown.
    for (const part of parts.length ? parts : [{ laborTypeId: item.laborTypeId, time: unit }]) {
      if (!object(part) || !integer(part.laborTypeId) || !integer(part.time) || part.time < 0 || part.timePerLength)
        return null;
      if (!uniqueWorkId(partIds, part.id)) return null;
      const component = roles.get(part.laborTypeId);
      if (!component) return null;
      if (component === 'prewire') prewire.set(item, (prewire.get(item) ?? 0) + part.time);
      const role = component === 'prewire' ? 'other' : component;
      split[role] += part.time;
      sums[role] += part.time * (removed ? -Math.abs(quantity) : quantity);
      if (!removed) added[role] += part.time * quantity;
    }
    if (parts.length) splits.set(item, split);
  }
  if (!splits.size) return null;
  const matches = (values: RoleTimes, factor: number) => values.installation * factor === header.installation &&
    values.programming * factor === header.programming && values.other * factor === header.other;
  // An additions-only header can also match a signed amount in a different unit.
  if (removedUnits && (matches(added, 1) || matches(added, 60))) return null;
  // Equal additions and removals cannot establish a unit. Explicit zero
  // components have the same value in either unit and are safe to retain.
  const seconds = matches(sums, 1), minutes = matches(sums, 60);
  if (!seconds && !minutes) return null;
  if (seconds && minutes && (addedUnits || removedUnits)) return null;
  if (minutes && (!integer(addedUnits * 60) || !integer(removedUnits * 60))) return null;
  return { splits, prewire, unit: seconds && minutes ? 'zero' : seconds ? 'seconds' : 'minutes' };
}

export type EquipmentRates = {
  installHoursPerUnit: number;
  programmingHoursPerUnit: number;
  prewireHoursPerUnit?: number;
};

// Projects multiplies each rate by its own current quantity. Reconcile the
// complete source first, before filtering materials or applying removals.
// Keep the original object as the key: identical products may have different
// estimates, even in the same room.
export function verifiedEquipmentLabor(raw: unknown) {
  const rates = new Map<object, EquipmentRates>();
  if (!object(raw) || !Array.isArray(raw.items)) return rates;
  const ignored = new Set(raw.items.filter(i => object(i) && i.isIgnorePackageItemLaborItems === true).map(i => i.id));
  const verified = verifiedPartTimes(raw, 'project', totals(raw.laborTypes)?.groups ?? null, ignored);
  if (!verified) return rates;
  const perHour = verified.unit === 'minutes' ? 60 : 3600;
  for (const [item, time] of verified.splits) {
    const type = words(item.type);
    const prewire = verified.prewire.get(item);
    if (type === 'labor' || type.includes('allowance') || time.other !== (prewire ?? 0) ||
        words(item.changeType) === 'removed' || (words(item.allowanceType) && words(item.allowanceType) !== 'none')) continue;
    const installHoursPerUnit = time.installation / perHour;
    const programmingHoursPerUnit = time.programming / perHour;
    if (installHoursPerUnit > 1_000_000 || programmingHoursPerUnit > 1_000_000 ||
        (prewire ?? 0) / perHour > 1_000_000) continue;
    rates.set(item, { installHoursPerUnit, programmingHoursPerUnit,
      ...(prewire != null ? { prewireHoursPerUnit: prewire / perHour } : {}) });
  }
  return rates;
}

// Only controlled evidence. Neither rates nor free text leave the archive.
function workEvidence(raw: Detail, kind: Kind, source: ReturnType<typeof totals>) {
  if (!Array.isArray(raw.items)) return null;
  const ignored = new Set(raw.items.filter(i => object(i) && i.isIgnorePackageItemLaborItems === true).map(i => i.id));
  const verified = verifiedPartTimes(raw, kind, source?.groups ?? null, ignored);
  const n = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : null;
  const groups = Array.isArray(raw.laborTypes) ? raw.laborTypes.filter(object) : [];
  const group = (id: unknown) => {
    const name = words(groups.find(g => integer(id) && g.id === id)?.name);
    return /\binstall(?:ation)?\b/.test(name) ? 'installation' :
      /\bprogram(?:ming)?\b/.test(name) ? 'programming' : 'other';
  };
  return {
    truncated: raw.items.length > 500,
    partTimeUnit: verified?.unit ?? null,
    ...(kind === 'changeOrder' && { visibleChange: visibleChange(raw, source?.seconds ?? null) }),
    lines: raw.items.slice(0, 500).map((item: unknown) => {
      if (!object(item)) return null;
      const type = words(item.type), change = words(item.changeType);
      const parts = Array.isArray(item.laborItems) ? item.laborItems : null;
      const durations = parts?.map(row => object(row) ? n(row.time) : null);
      const role = group(item.laborTypeId ?? parts?.[0]?.laborTypeId);
      return {
        lineRef: linkRef('line', item.id), catalogRef: linkRef('catalog', item.catalogId),
        change: change === 'added' || change === 'removed' || change === 'modified' ? change : change ? 'other' : null,
        type: ['labor', 'product', 'package', 'allowance', 'accessory', 'custom'].includes(type) ? type : 'other',
        role: parts?.some(row => object(row) && group(row.laborTypeId) !== role) ? 'mixed' : role,
        quantity: n(item.quantity), unitTime: n(item.unitLaborTime), partCount: parts?.length ?? null,
        partTime: durations?.every(t => t !== null) ? durations.reduce<number>((s, t) => s + (t ?? 0), 0) : null,
        partTimeByRole: verified?.splits.get(item) ?? null,
        timedByLength: item.isLengthBased === true || !!parts?.some(p => object(p) && p.timePerLength),
        optional: item.isOptional === true || item.alternateSetId != null,
        ignored: type !== 'labor' && (raw.isIgnoreItemLaborItems === true ||
          (item.packageId != null && ignored.has(item.packageId))),
      };
    }),
  };
}

function project(row: RecordRow, kind: Kind, includeWork: boolean, includeCrews: boolean) {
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
    ...(includeCrews && { staffing: crewBreakdown(raw.laborTypes, reportedSeconds) }),
    ...(includeWork && { work: workEvidence(raw, kind, source) }),
    acceptedDeltaSeconds: kind === 'changeOrder' && accepted && !reviewed && row.parent_id && matched ? reportedSeconds : null,
  };
}

registerTool({
  name: 'dtools_labor_records', prefix: 'dtools', module: 'proposals', access: 'read', permitted: canSync,
  strictInput: true, input,
  description: 'Admin with all sync scopes. Read archived D-Tools quote, project or change order planned labor. ' +
    'Filter by exact source or parent ID. Repeat runId across pages. Reported labor type seconds are source evidence ' +
    'only. Do not add overlapping versions, project totals or pending changes. Only acceptedDeltaSeconds gives a ' +
    'matched signed change. Null means unknown or held. Optional includeWork shows quantity, change direction and ' +
    'unitTime with partTime as a cross-check, in raw units. Never add these two measures. ' +
    'work.lines[].partTimeByRole splits partTime per unit into installation, programming and other when verified against header roles. ' +
    'Check work.partTimeUnit before converting. Null is unknown. This split does not certify a change or measure time worked. ' +
    'Optional includeCrews groups header seconds by explicit staffing. staffing.personSeconds is null for ' +
    'unassigned time. rosterSize suggests a possible named crew. It stays unassigned until independently ' +
    'verified. A header can contain additions only. Never use it as a net change. ' +
    'Match lineRef or catalogRef only inside a verified job. work.visibleChange is provisional visible time, ' +
    'not a signed budget. Check headerBasis, unratedLines and acceptance. No refresh or payroll.',
  async handler({ kind, runId, sourceId, parentId, offset = 0, includeWork, includeCrews, limit: requested = 25 }, { db }) {
    const limit = includeWork ? Math.min(requested, 5) : requested;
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
      rows: result.rows.filter(row => row.source_id != null).map(row => project(row, kind, !!includeWork, !!includeCrews)),
    };
  },
});
