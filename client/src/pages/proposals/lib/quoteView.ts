import { catalogLabor } from '@shared/proposals/crew-plan';
/**
 * Pure helpers for the quote editor: grouping, filtering, selection, reordering
 * and percentage parsing. No React, no DOM — unit-tested in tests/quote-ui.test.ts.
 */
import type { QuoteTotals } from '@shared/proposals/calc';
import { isLineIncluded } from '@shared/proposals/calc';
import { DEFAULT_BUSINESS_RULES } from '@shared/business-rules';
import { LIMITS } from '@shared/proposals/constants';
import { applyBps, mulDivRound } from '@shared/proposals/money';
import { isUnifiLine, productLinePrice, unifiPrice } from '@shared/proposals/pricing-rules';
import type { Product, QuoteContent, QuoteLine, Milestone } from '@shared/proposals/schemas';

export type LineGroupBy = 'location' | 'system' | 'phase' | 'category' | 'none';

export const GROUP_BY_LABELS: Record<LineGroupBy, string> = {
  location: 'Room / location',
  system: 'System',
  phase: 'Phase',
  category: 'Category',
  none: 'All items',
};

export const UNASSIGNED_LABEL = 'Unassigned';

export interface LineGroup {
  /** Stable key: the raw field value ('' for unassigned, '*' for the single "all items" group). */
  key: string;
  label: string;
  lines: QuoteLine[];
  count: number;
  /** Sum of included extended selling amounts (equipment/allowance) + standalone labor in the group. */
  subtotalCents: number;
  /** Rounded hundredths of an hour for included lines in the group. */
  hundredths: number;
}

export function groupKeyOf(line: QuoteLine, by: LineGroupBy): string {
  if (by === 'none') return '*';
  return (line[by] ?? '').trim();
}

/** Groups lines in first-appearance order (so manual line order drives group order). */
export function groupLines(lines: QuoteLine[], by: LineGroupBy, totals?: Pick<QuoteTotals, 'lines'> | null): LineGroup[] {
  const map = new Map<string, LineGroup>();
  for (const l of lines) {
    const key = groupKeyOf(l, by);
    let g = map.get(key);
    if (!g) {
      g = { key, label: by === 'none' ? 'All items' : key || UNASSIGNED_LABEL, lines: [], count: 0, subtotalCents: 0, hundredths: 0 };
      map.set(key, g);
    }
    g.lines.push(l);
    g.count++;
    const lt = totals?.lines[l.id];
    if (lt && lt.included) {
      g.subtotalCents += lt.extendedCents;
      g.hundredths += lt.laborHundredths;
    }
  }
  return [...map.values()];
}

/** Distinct, non-empty values for a grouping field (for datalists / pickers), in first-appearance order. */
export function distinctValues(lines: QuoteLine[], field: 'location' | 'system' | 'phase' | 'category' | 'optionGroup' | 'laborType'): string[] {
  const seen = new Set<string>();
  for (const l of lines) {
    const v = (l[field] ?? '').trim();
    if (v) seen.add(v);
  }
  return [...seen];
}

function norm(s: string): string {
  return s.normalize('NFKC').toLowerCase();
}

/** Case-insensitive multi-token search over name, SKU, manufacturer, model, location and system. */
export function lineMatches(line: QuoteLine, query: string): boolean {
  const tokens = norm(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = norm([line.name, line.sku, line.manufacturer, line.model, line.location, line.system, line.phase, line.category].join(' '));
  return tokens.every((t) => hay.includes(t));
}

export interface LineFilter {
  query: string;
  groupBy: LineGroupBy;
  /** null = all groups; otherwise only lines whose group key equals this. */
  groupKey: string | null;
}

export function filterLines(lines: QuoteLine[], f: LineFilter): QuoteLine[] {
  return lines.filter((l) => lineMatches(l, f.query) && (f.groupKey === null || f.groupBy === 'none' || groupKeyOf(l, f.groupBy) === f.groupKey));
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

/** Moves the line `fromId` to the array position currently held by `toId` (dnd-kit arrayMove semantics). */
export function reorderLines<T extends { id: string }>(lines: T[], fromId: string, toId: string): T[] {
  const from = lines.findIndex((l) => l.id === fromId);
  const to = lines.findIndex((l) => l.id === toId);
  if (from < 0 || to < 0 || from === to) return lines;
  const next = lines.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/**
 * Moves a line one step up/down relative to its neighbour within `sequence`
 * (the ids currently visible in its group). Returns the same array when it cannot move.
 */
export function moveLine<T extends { id: string }>(lines: T[], id: string, dir: -1 | 1, sequence?: string[]): T[] {
  const seq = sequence ?? lines.map((l) => l.id);
  const i = seq.indexOf(id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= seq.length) return lines;
  return reorderLines(lines, id, seq[j]);
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export function toggleInSet(set: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(set);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Selects all ids if any of them is unselected; otherwise deselects them all. */
export function toggleMany(set: ReadonlySet<string>, ids: string[]): Set<string> {
  const next = new Set(set);
  const allSelected = ids.length > 0 && ids.every((id) => next.has(id));
  for (const id of ids) {
    if (allSelected) next.delete(id);
    else next.add(id);
  }
  return next;
}

export type CheckState = 'none' | 'some' | 'all';
export function checkStateOf(set: ReadonlySet<string>, ids: string[]): CheckState {
  if (!ids.length) return 'none';
  let n = 0;
  for (const id of ids) if (set.has(id)) n++;
  return n === 0 ? 'none' : n === ids.length ? 'all' : 'some';
}

/** Drops selected ids that no longer exist. */
export function pruneSelection(set: ReadonlySet<string>, lines: { id: string }[]): Set<string> {
  const ids = new Set(lines.map((l) => l.id));
  return new Set([...set].filter((id) => ids.has(id)));
}

export function selectionSummary(set: ReadonlySet<string>, visibleIds: string[]): { selected: number; visibleSelected: number; hiddenSelected: number } {
  const visible = new Set(visibleIds);
  let visibleSelected = 0;
  for (const id of set) if (visible.has(id)) visibleSelected++;
  return { selected: set.size, visibleSelected, hiddenSelected: set.size - visibleSelected };
}

export function batchMove(lines: QuoteLine[], ids: ReadonlySet<string>, location: string): QuoteLine[] {
  return lines.map((l) => (ids.has(l.id) ? { ...l, location } : l));
}

export function batchRemove(lines: QuoteLine[], ids: ReadonlySet<string>): QuoteLine[] {
  return lines.filter((l) => !ids.has(l.id));
}

// ---------------------------------------------------------------------------
// Line construction
// ---------------------------------------------------------------------------

export function newLineId(): string {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Math.random().toString(36).slice(2, 14);
  return `ln_${rand}`;
}

export function baseLine(overrides: Partial<QuoteLine> & Pick<QuoteLine, 'name'>): QuoteLine {
  return {
    id: newLineId(),
    productId: null,
    sku: '',
    quantity: 1,
    costCents: 0,
    priceCents: 0,
    laborHours: 0,
    location: '',
    system: '',
    phase: '',
    category: '',
    taxable: true,
    kind: 'equipment',
    description: '',
    optional: false,
    selected: true,
    optionGroup: '',
    laborType: '',
    laborRateCents: null,
    laborCostCents: null,
    imageUrl: '',
    manufacturer: '',
    model: '',
    ruleKey: '',
    msrpCents: null,
    ...overrides,
  };
}

const { unifiBrands, unifiMarkupPercent } = DEFAULT_BUSINESS_RULES.proposalPricing;

export { productLinePrice };

/** Copies catalog attributes into an independent quote line snapshot. */
export function lineFromProduct(p: Product, location: string): QuoteLine {
  return baseLine({
    productId: p.id,
    name: p.name,
    sku: p.sku,
    manufacturer: p.manufacturer,
    model: p.model,
    description: p.description,
    imageUrl: p.imageUrl,
    priceCents: productLinePrice(p) ?? p.priceCents,
    costCents: p.costCents,
    ...catalogLabor(p, p.laborHours),
    taxable: p.taxable,
    category: p.category,
    location,
  });
}

export function laborLine(content: Pick<QuoteContent, 'laborRateCents' | 'laborCostCents'>, location = ''): QuoteLine {
  return baseLine({
    kind: 'labor',
    name: 'Installation labor',
    quantity: 1,
    priceCents: content.laborRateCents,
    costCents: content.laborCostCents,
    laborType: 'Installation',
    location,
  });
}

/** True when the product may be added automatically (approved or clearly-labeled sample pricing). */
export function canAddProduct(p: Product): boolean {
  const price = productLinePrice(p);
  return p.pricingStatus !== 'needs_price' && price !== null && price <= LIMITS.unitCentsMax;
}

/** Markup is profit divided by cost. The totals panel computes margin separately. */
export function lineMarkupBps(line: QuoteLine): number | null {
  if (line.kind !== 'equipment' || !line.costCents) return null;
  return line.markupBps ?? mulDivRound(line.priceCents - line.costCents, 10_000, line.costCents);
}

export function maxMarkupBps(costCents: number): number {
  if (!costCents) return 0;
  return Math.min(1_000_000, Math.floor((LIMITS.unitCentsMax - costCents) * 10_000 / costCents));
}

export function editLineMarkup(line: QuoteLine, markupBps: number): Partial<QuoteLine> {
  if (line.kind !== 'equipment' || !line.costCents || markupBps < 0 || markupBps > maxMarkupBps(line.costCents)) return {};
  return { markupBps, priceOverride: undefined, priceCents: line.costCents + applyBps(line.costCents, markupBps) };
}

/** Preserve the exact amount the user entered, even when the implied percentage rounds. */
export function editLinePrice(line: QuoteLine, priceCents: number): Partial<QuoteLine> {
  if (line.kind !== 'equipment') return { priceCents };
  return { priceCents, markupBps: undefined, priceOverride: true };
}

export function maxLineCostCents(line: QuoteLine): number {
  if (line.priceOverride || line.kind !== 'equipment') return LIMITS.unitCentsMax;
  const bps = line.markupBps ?? (isUnifiLine(line, unifiBrands) ? Math.round(unifiMarkupPercent * 100) : 0);
  return Math.floor(LIMITS.unitCentsMax * 10_000 / (10_000 + bps));
}

export function editLineCost(line: QuoteLine, costCents: number): Partial<QuoteLine> {
  if (costCents > maxLineCostCents(line)) return {};
  if (line.kind !== 'equipment' || !costCents || line.priceOverride) return { costCents, markupBps: undefined };
  if (line.markupBps !== undefined) return { costCents, ...editLineMarkup({ ...line, costCents }, line.markupBps) };
  if (isUnifiLine(line, unifiBrands)) return { costCents, priceCents: unifiPrice(costCents, unifiMarkupPercent) ?? line.priceCents };
  return { costCents };
}

// ---------------------------------------------------------------------------
// Percent / bps input parsing
// ---------------------------------------------------------------------------

/** "50" → 5000, "33.33" → 3333, "12.5%" → 1250. Returns null when invalid (negative, >2 decimals, non-numeric). */
export function parsePercentToBps(input: string, maxBps = 10_000): number | null {
  const s = input.trim().replace(/%$/, '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  const bps = Number(w) * 100 + Number((f + '00').slice(0, 2));
  if (!Number.isSafeInteger(bps) || bps > maxBps) return null;
  return bps;
}

export function bpsToPercentInput(bps: number): string {
  if (bps < 0) return `-${bpsToPercentInput(-bps)}`;
  const whole = Math.trunc(bps / 100);
  const frac = bps % 100;
  if (frac === 0) return String(whole);
  return `${whole}.${String(frac).padStart(2, '0')}`.replace(/0$/, '');
}

/** Parses a decimal quantity/hours string with at most `places` decimals. */
export function parseDecimal(input: string, places: number): number | null {
  if (places === 0) return /^\d+$/.test(input.trim()) && Number.isSafeInteger(Number(input)) ? Number(input) : null;
  const s = input.trim().replace(/,/g, '');
  if (!new RegExp(`^\\d+(\\.\\d{1,${places}})?$`).test(s) && !new RegExp(`^\\.\\d{1,${places}}$`).test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Suggests a unique milestone id from a label (letters/numbers/_/-, ≤80 chars). */
export function milestoneIdFromLabel(label: string, existing: Pick<Milestone, 'id'>[]): string {
  let base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  if (!base || base === 'demo') base = 'milestone';
  if (base === 'install') base = 'installation';
  const taken = new Set(existing.map((m) => m.id.toLowerCase()));
  let id = base;
  let n = 2;
  while (taken.has(id) || (id === 'install' && taken.has('installation'))) id = `${base}_${n++}`;
  return id;
}

// ---------------------------------------------------------------------------
// Draft comparison & agent handoff
// ---------------------------------------------------------------------------

/** Stable stringify for dirty-checking drafts (key order independent). */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v) ?? 'null';
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
    .join(',')}}`;
}

export function includedCount(lines: QuoteLine[]): number {
  return lines.filter(isLineIncluded).length;
}

/**
 * Builds a copyable instruction for an external, separately-authorized agent.
 * Nothing is executed by Fieldline; the agent must use the scoped MCP tools.
 */
export function buildAgentHandoff(input: { quoteId: string; number: string; version: number; sourceTranscriptId: string | null; request: string }): string {
  const lines = [
    `ProTech OS proposal change request`,
    ``,
    `Proposal: ${input.number} v${input.version} (quoteId: ${input.quoteId})`,
    input.sourceTranscriptId ? `Source transcript: ${input.sourceTranscriptId} — use fieldline_transcript to re-check evidence.` : `Source transcript: none linked.`,
    ``,
    `Requested change (from the owner):`,
    input.request.trim(),
    ``,
    `Instructions:`,
    `1. Call fieldline_proposal with this quoteId and re-read the CURRENT revision before editing; do not rely on earlier copies.`,
    `2. Use fieldline_catalog to find exact catalog productIds for any added equipment. Never invent products, prices or quantities; ask if unclear.`,
    `3. Apply only the requested change with fieldline_edit_proposal (pass the current revision and a new unique requestId). Preserve all unrelated content, lines and prices.`,
    `4. Save a draft only. Do not present, approve, send, charge, order or delete anything.`,
    `5. Report what changed, the new total and anything you could not do so the owner can review it in ProTech OS.`,
  ];
  return lines.join('\n');
}
