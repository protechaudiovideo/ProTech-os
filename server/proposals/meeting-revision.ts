import { drizzle } from 'drizzle-orm/node-postgres';
import { calculateQuote, isLineIncluded } from '@shared/proposals/calc';
import { repriceRuleLines } from '@shared/proposals/pricing-rules';
import { syncPlanRecommendation } from '@shared/proposals/service-plans';
import type { Quote, QuoteLine } from '@shared/proposals/schemas';
import * as schema from '@shared/schema';
import type { Db } from '../db';
import { lockProtection } from '../engineering/protection';
import { getBusinessRules } from '../rules/store';
import { checkNetwork } from './consultations/recheck';
import { newId, sha256Hex } from './ids';
import { os, systemPrincipal } from './os/context';
import { runMutation } from './services/env';
import { createQuoteRecord, requireOpenOpportunity, validateContentOrThrow } from './services/quotes';
import { contentOf, getQuote } from './services/repo';

export type MeetingChange = {
  action: 'add' | 'remove';
  item: string;
  /** Increment, not the final count. */
  quantity?: number;
  /** Count established in the discussion, before the requested change. */
  existing?: number;
  location?: string;
  evidence: string;
};

export type MeetingRevision = {
  quoteId?: string;
  draftId?: string;
  path?: string;
  applied: string[];
  unchanged: string[];
  review: string[];
  totalCents?: number;
  previousTotalCents?: number;
  laborHours?: number;
  marginPercent?: number;
  network?: string[];
};

type Input = {
  customerId: string;
  meetingId: string;
  title: string;
  transcript: string;
  changes: MeetingChange[];
  occurredAt?: Date;
  dryRun?: boolean;
};

const norm = (s = '') =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const words = (s: string, phrase: string) => (' ' + norm(s) + ' ').includes(' ' + norm(phrase) + ' ');
const outside = /\b(?:outdoor|exterior|outside|patio|garden|yard|driveway|porch|pool)\b/;
const safety = /\b(?:fire|smoke|co|carbon monoxide|life safety|heat detector)\b/;
const accessory = /\b(?:mount|shelf|bracket|adapter|cover|enclosure|cable|plate|box|kit)\b/;

// Normalize aliases, never discard a requested brand or model. For accessories
// the purpose can be in the description, but the item itself must be named.
function productWords(value: string) {
  return norm(value)
    .replace(/\b(?:wi fi|wifi|wireless) (?=access point|door contact|contact sensor)/g, '')
    .replace(/\b(?:ap|wap)s?\b/g, 'access point')
    .replace(/\b(?:door window|door|window) (?:contacts?(?: sensors?)?|sensors?)\b/g, 'contact sensor')
    .replace(/\b(?:streaming (?:box|player|device)|media streamer)\b/g, 'media player')
    .replace(/\b(?:uninterruptible power supply|battery backup)\b/g, 'ups')
    .replace(/\bpower distribution unit\b/g, 'pdu')
    .replace(/\b(?:shelves|shelving|tray)\b/g, 'shelf')
    .replace(/\b(switch)es\b/g, '$1')
    .replace(
      /\b(point|speaker|sensor|mount|player|camera|panel|router|modem|display|adapter|amplifier|bracket|shelf|cover|cable)s\b/g,
      '$1',
    );
}

const families = [
  'access point',
  'contact sensor',
  'media player',
  'network switch',
  'poe switch',
  'router',
  'modem',
  'patch panel',
  'ups',
  'pdu',
  'rack',
  'camera',
  'speaker',
  'amplifier',
  'tv mount',
  'power conditioner',
  'soundbar',
  'doorbell',
];
function targetOf(c: MeetingChange) {
  const item = productWords(c.item);
  const location = norm(c.location);
  return location && item.startsWith(location + ' ') ? item.slice(location.length + 1) : item;
}

function matches(line: QuoteLine, change: MeetingChange) {
  if (line.kind !== 'equipment') return false;
  const target = targetOf(change);
  if (!target) return false;
  if ([line.sku, line.model, line.name].some((v) => norm(v) === norm(change.item))) return true;
  const product = productWords(line.name + ' ' + line.model);
  const part = target.match(accessory)?.[0];
  if (part) {
    if (!words(product, part)) return false;
    const context = product + ' ' + productWords(line.description);
    return target.split(' ').every((token) => words(context, token));
  }
  const base = target.replace(/^(indoor|outdoor) /, '');
  if (base === 'rack' && !/\b(?:equipment rack|server rack|rack cabinet)\b/.test(product)) return false;
  if (!families.includes(base) || accessory.test(product) || !words(product, base)) return false;
  if (['access point', 'camera', 'speaker'].includes(base))
    return outside.test(product) === outside.test(target + ' ' + norm(change.location));
  return true;
}

function alreadyAbsent(lines: QuoteLine[], c: MeetingChange) {
  const target = targetOf(c);
  const part = target.match(accessory)?.[0];
  const family = part ?? families.find((f) => words(target, f));
  const preciseCode = /[a-z]/i.test(c.item) && /\d/.test(c.item) && norm(c.item).length >= 4;
  if (!family && !preciseCode) return false;
  return !lines.some((l) =>
    words(productWords([l.name, l.sku, l.model, l.description, l.category].join(' ')), family ?? target),
  );
}

// Never use a customer's name to choose a job. A unique matching quote number
// wins. Otherwise require a strictly better fit among current versions.
function choose(quotes: Quote[], changes: MeetingChange[], input: Input) {
  const refs = (input.title + ' ' + input.transcript).match(/\bQ-\d+\b/gi);
  if (refs) {
    const numbers = new Set(refs.map((r) => r.toUpperCase()));
    return numbers.size === 1 ? quotes.find((q) => numbers.has(q.number)) : undefined;
  }
  if (quotes.length === 1 && changes.every((c) => c.action === 'remove')) return quotes[0];
  const ranked = quotes
    .map((quote) => {
      const hits = new Set(changes.filter((c) => quote.lines.some((l) => matches(l, c))).map(targetOf));
      return { quote, score: hits.size };
    })
    .sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || best.score === 0 || ranked[1]?.score === best.score) return;
  return best.quote;
}

function equipmentIdentity(l: QuoteLine) {
  return JSON.stringify([
    l.productId,
    l.sku,
    l.name,
    l.model,
    l.manufacturer,
    l.priceCents,
    l.costCents,
    l.laborHours,
    l.laborRateCents,
    l.laborCostCents,
    l.taxable,
    l.system,
    l.phase,
    l.ruleKey,
  ]);
}

function reconcile(lines: QuoteLine[], c: MeetingChange, later: boolean, report: MeetingRevision) {
  const qty = c.quantity ?? 1;
  const room = c.location?.trim() ?? '';
  const label = c.item + (room ? ' · ' + room : '');
  const review = (message: string) => report.review.push(label + ' — ' + message);
  const options = lines.filter((l) => matches(l, c));
  if (safety.test(norm(c.item)) || options.some((l) => safety.test(norm(l.name))))
    return review('Engineering review required.');
  if (
    !Number.isSafeInteger(qty) ||
    qty < 1 ||
    qty > 100 ||
    room.length > 100 ||
    (c.existing !== undefined && (!Number.isSafeInteger(c.existing) || c.existing < 0))
  )
    return review('Verify quantity or location.');
  const placed = room ? options.filter((l) => norm(l.location) === norm(room)) : options;
  if (!options.length) {
    if (c.action === 'remove' && alreadyAbsent(lines, c)) return report.unchanged.push(label + ' — already absent.');
    return review('No exact equipment match on this proposal.');
  }
  if (options.some((l) => l.optional || l.optionGroup || !isLineIncluded(l)))
    return review('An optional selection needs review.');
  const count = options.reduce((n, l) => n + l.quantity, 0);
  if (c.existing !== undefined && count !== c.existing) {
    const target = c.action === 'add' ? c.existing + qty : c.existing - qty;
    if (count === target && (!room || (c.action === 'add' ? placed.length > 0 : placed.length === 0)))
      return report.unchanged.push(label + ' — quantity already reflected.');
    return review('The current count differs from the meeting.');
  }
  if (c.action === 'remove') {
    const line = placed[0];
    if (!line || placed.length !== 1 || qty > line.quantity || later)
      return review('Verify the exact removal against the latest scope.');
    if (qty === line.quantity) lines.splice(lines.indexOf(line), 1);
    else line.quantity -= qty;
    return report.applied.push('Removed ' + qty + ' × ' + line.name + (line.location ? ' · ' + line.location : ''));
  }
  if (room && placed.length && c.existing === undefined) {
    if (placed.reduce((n, l) => n + l.quantity, 0) >= qty)
      return report.unchanged.push(label + ' — already included at this location.');
    return review('Verify quantity at this location.');
  }
  if (later && c.existing === undefined)
    return review('The proposal changed after this meeting. Check the latest scope.');
  const pool = placed.length ? placed : options;
  const template = pool[0]!;
  if (
    new Set(pool.map(equipmentIdentity)).size !== 1 ||
    !template.priceCents ||
    (!room && pool.length > 1) ||
    placed.length > 1
  )
    return review('Choose a unique product, price and room.');
  if (room && placed.length === 0) {
    lines.push({
      ...template,
      id: newId('ln', 8),
      location: room,
      quantity: qty,
    });
  } else {
    template.quantity += qty;
  }
  report.applied.push('Added ' + qty + ' × ' + template.name + (room ? ' · ' + room : ''));
}

function totals(q: Quote, report: MeetingRevision) {
  const result = calculateQuote(q);
  report.totalCents = result.totalCents;
  report.laborHours = result.laborHundredths / 100;
  report.marginPercent = Math.round(result.marginPercent * 100) / 100;
  const network = checkNetwork(q.lines.filter(isLineIncluded).map((l) => ({ ...l, room: l.location })));
  report.network = [
    ...network.switches.map(
      (s) => s.used + ' of ' + s.limit + ' planned ports, ' + (s.watts ?? 'unknown') + ' W of ' + s.budget + ' W PoE',
    ),
    ...network.issues,
  ];
}

// The proposal transaction owns both the new version and the durable meeting
// key. A retried Inbox delivery must never increment quantities a second time.
export async function prepareMeetingRevision(db: Db, input: Input): Promise<MeetingRevision> {
  const report: MeetingRevision = { applied: [], unchanged: [], review: [] };
  const hold = (reason: string) => ({
    ...report,
    applied: [],
    review: [...report.review, reason],
  });
  if (!input.meetingId || !input.customerId || !input.transcript.trim())
    return hold('The meeting, customer and original transcript are required.');
  const changes = new Map<string, MeetingChange>();
  const transcript = input.transcript.replace(/\r\n/g, '\n');
  for (const c of input.changes) {
    if (
      !norm(c.item) ||
      !c.evidence.trim() ||
      !transcript.includes(c.evidence.replace(/\r\n/g, '\n')) ||
      (c.location && !words(c.evidence, c.location))
    ) {
      report.review.push('Check transcript evidence for ' + c.item + '.');
      continue;
    }
    const key = targetOf(c) + '|' + norm(c.location);
    const duplicate = changes.get(key);
    if (
      duplicate &&
      (duplicate.action !== c.action ||
        (duplicate.quantity ?? 1) !== (c.quantity ?? 1) ||
        duplicate.existing !== c.existing)
    )
      return hold('Conflicting instructions for ' + c.item + '.');
    changes.set(key, c);
  }
  if (!changes.size) return report;
  const { ctx, tenantId } = await os();
  const requestId = 'meeting:' + sha256Hex(input.meetingId);
  const rules = await getBusinessRules(db);
  return ctx.db.transaction(async (client) => {
    const prior = await ctx.db
      .prepare('SELECT selected_id FROM idempotency WHERE tenant_id=? AND request_id=?')
      .get<{ selected_id: string }>(tenantId, requestId);
    const linked = await ctx.db
      .prepare(
        `SELECT DISTINCT ON (o.id) q.id FROM clients c JOIN opportunities o ON o.client_id=c.id AND o.tenant_id=c.tenant_id
      JOIN quotes q ON q.opportunity_id=o.id AND q.tenant_id=c.tenant_id
      JOIN core.customers person ON person.id=c.customer_id AND person.merged_into_id IS NULL AND person.removed_at IS NULL
      WHERE c.tenant_id=? AND c.customer_id=? AND o.stage NOT IN ('lost','won') ORDER BY o.id,q.version DESC`,
      )
      .all<{ id: string }>(tenantId, input.customerId);
    if (prior) {
      if (!linked.some((l) => l.id === prior.selected_id))
        return hold('The previous meeting draft has been superseded or moved. Check the latest proposal.');
      const draft = await getQuote(ctx.db, tenantId, prior.selected_id);
      if (!draft || !draft.parentQuoteId) return hold('Review the existing meeting draft.');
      report.quoteId = draft.parentQuoteId;
      report.draftId = draft.id;
      report.path = '/quotes/' + draft.id;
      report.unchanged.push('Already prepared ' + draft.number + '.');
      totals(draft, report);
      return report;
    }
    const quotes = await Promise.all(linked.map((l) => getQuote(ctx.db, tenantId, l.id)));
    const source = choose(
      quotes.filter((q): q is Quote => !!q),
      [...changes.values()],
      input,
    );
    if (!source) return hold('No single current proposal matches this customer and meeting. Check the job.');
    report.quoteId = source.id;
    report.path = '/quotes/' + source.id;
    const protection = await lockProtection(drizzle(client, { schema }), source.id);
    if (
      protection.status === 'accepted' ||
      protection.status === 'uncertain' ||
      protection.ordered ||
      source.importedFrom ||
      !['open', 'presented'].includes(source.status)
    )
      return hold(protection.reasons.join(' ') || 'Check proposal history before making changes.');
    const content = structuredClone(contentOf(source));
    const later = !!input.occurredAt && Date.parse(source.updatedAt) > input.occurredAt.getTime();
    for (const c of changes.values()) reconcile(content.lines, c, later, report);
    report.previousTotalCents = calculateQuote(source).totalCents;
    if (!report.applied.length) {
      totals(source, report);
      return report;
    }
    content.revisionNote = '';
    const checked = validateContentOrThrow(repriceRuleLines(content, rules));
    checked.content.supportPlans = syncPlanRecommendation(checked.content.supportPlans, checked.totals.totalCents);
    totals({ ...source, ...checked.content }, report);
    if (input.dryRun) return report;
    const result = await runMutation(
      ctx,
      systemPrincipal(tenantId, 'Meeting revisions'),
      {
        revision: null,
        requestId,
        operation: 'meeting.revision',
        args: { source: source.id, customerId: input.customerId },
      },
      async (env) => {
        const opp = await requireOpenOpportunity(env, source.opportunityId, 'preparing meeting changes');
        const q = await createQuoteRecord(env, opp, checked.content, {
          parentQuoteId: source.id,
        });
        await env.activity(
          'meeting.revision',
          'Prepared ' +
            q.number +
            ' from ' +
            source.number +
            ' for internal review (' +
            report.applied.length +
            ' changes).',
          'quote',
          q.id,
        );
        return q.id;
      },
    );
    if (!result.selectedId) throw new Error('Meeting revision was not saved.');
    report.draftId = result.selectedId;
    report.path = '/quotes/' + result.selectedId;
    return report;
  });
}
