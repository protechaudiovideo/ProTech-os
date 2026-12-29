import { drizzle } from 'drizzle-orm/node-postgres';
import { catalogLabor } from '@shared/proposals/crew-plan';
import { calculateQuote, isLineIncluded } from '@shared/proposals/calc';
import { productLinePrice, isUnifiLine, repriceRuleLines } from '@shared/proposals/pricing-rules';
import { syncPlanRecommendation } from '@shared/proposals/service-plans';
import { quoteLineSchema, type Quote, type QuoteLine } from '@shared/proposals/schemas';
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
import { searchCatalog } from './services/catalog';
import { catalogIdentity } from '@shared/proposals/catalogIdentity';
import { isPricePerQuote } from '@shared/proposals/catalogPricing';
import { isExcluded } from './services/catalogExclusions';
import type { ImportedLine } from '../datamove/dtools/quote-content';
import { checkMeetingArchive, type ArchiveCheck } from './meeting-archive';
import type { DB } from './db';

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
  proposed?: string[];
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
  conditionalRemovals?: MeetingChange[];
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
const roomName = (s = '') =>
  norm(s)
    .replace(/\bmaster bedroom\b/g, 'primary bedroom')
    .replace(/\b(?:exercise|fitness|workout) room\b/g, 'gym')
    .replace(/\b(?:home )?theatre\b|\bhome theater\b/g, 'theater')
    .replace(/\b(?:main|1st) floor\b/g, 'first floor');
const sameRoom = (a: string, b: string) =>
  roomName(a) === roomName(b) ||
  a
    .split(/\s*(?:>|:|\/|\|| – | - )\s*/)
    .some((part, i, parts) => i === parts.length - 1 && roomName(part) === roomName(b));
const accessory = /\b(?:mount|shelf|bracket|adapter|cover|enclosure|cable|plate|box|kit)\b/;

// Normalize aliases, never discard a requested brand or model. For accessories
// the purpose can be in the description, but the item itself must be named.
function productWords(value: string) {
  return norm(value)
    .replace(/\bblu ?ray(?: disc)?(?: dvd)?(?: player)?s?\b/g, 'blu ray player')
    .replace(/\b(?:touch screen|touchscreen|touch panel|touchpanel)s?\b/g, 'touchscreen')
    .replace(/\b(?:sub woofer|subwoofer)s?\b/g, 'subwoofer')
    .replace(/\b(?:transmitter receiver|adapter|connection|conversion) kit\b/g, 'kit')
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
  'blu ray player',
  'touchscreen',
  'subwoofer',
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
  const product = productWords([line.manufacturer, line.name, line.model, line.sku].join(' '));
  const detail = productWords([line.description, line.category].join(' '));
  const exactModel = productWords(line.manufacturer + ' ' + line.model);
  if (target === exactModel && norm(line.model)) return true;
  // Permit a named product with a generation or finish suffix, not ancillary hardware.
  if (
    !accessory.test(product) &&
    !accessory.test(target) &&
    target.includes(' ') &&
    words(target, line.manufacturer) &&
    norm(line.manufacturer) &&
    target !== norm(line.manufacturer) &&
    words(product, target)
  )
    return true;
  const part = target.match(accessory)?.[0];
  if (part) {
    if (!words(product, part)) return false;
    const context = product + ' ' + detail;
    return target.split(' ').every((token) => words(context, token));
  }
  const base = target.replace(/^(indoor|outdoor) /, '');
  if (base === 'rack' && !/\b(?:equipment rack|server rack|rack cabinet)\b/.test(product)) return false;
  if (!families.includes(base) || accessory.test(product)) return false;
  if (
    !words(product, base) &&
    !words(productWords(line.category), base) &&
    !(base === 'blu ray player' && words(detail, base) && !/(?:compatible|support|for use with)/.test(detail))
  )
    return false;
  if (['access point', 'camera', 'speaker'].includes(base))
    return outside.test(product) === outside.test(target + ' ' + norm(change.location));
  return true;
}

function alreadyAbsent(lines: QuoteLine[], c: MeetingChange) {
  const target = targetOf(c);
  const part = target.match(accessory)?.[0];
  const family = part ?? families.find((f) => words(target, f));
  const preciseCode =
    /[a-z]/i.test(c.item) && /\d/.test(c.item) && !/^control ?4\b/i.test(c.item) && norm(c.item).length >= 4;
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
  if (
    quotes.length === 1 &&
    changes.every(
      (c) =>
        c.action === 'remove' || (c.location && quotes[0]!.lines.some((l) => sameRoom(l.location, c.location!))),
    )
  )
    return quotes[0];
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
    l.deviceLabor,
    l.laborBasis,
    l.laborRateCents,
    l.laborCostCents,
    l.taxable,
    l.system,
    l.phase,
    l.ruleKey,
  ]);
}

// Newly requested equipment must resolve to one verified, active product. No
// approximate substitutions, invented prices or assumptions about labor.
async function singleCatalogLine(
  db: DB,
  tenantId: string,
  c: MeetingChange,
  rules: Awaited<ReturnType<typeof getBusinessRules>>,
) {
  const target = targetOf(c);
  if (!target || !c.location) return;
  const page = await searchCatalog(db, tenantId, { q: target, limit: 100 });
  if (page.total > page.products.length) return;
  const matchesInCatalog = page.products.flatMap((p) => {
    const parsed = quoteLineSchema.safeParse({
      ...p,
      ...catalogLabor(p, p.laborHours),
      id: newId('ln', 8),
      productId: p.id,
      quantity: c.quantity ?? 1,
      location: c.location,
      system: p.category,
      priceCents: productLinePrice(p, rules.proposalPricing) ?? 0,
      ruleKey: isUnifiLine({ ...p, kind: 'equipment' }, rules.proposalPricing.unifiBrands) ? 'unifi_markup' : '',
    });
    if (!parsed.success || !matches(parsed.data, c)) return [];
    return [{ p, line: parsed.data }];
  });
  if (matchesInCatalog.length !== 1) return;
  const { p, line } = matchesInCatalog[0]!;
  if (
    p.pricingStatus !== 'verified' ||
    !line.priceCents ||
    !p.costCents ||
    !line.laborHours ||
    isPricePerQuote(p) ||
    isExcluded(p.manufacturer, p.sku) ||
    catalogIdentity(p.manufacturer, p.sku).retired ||
    safety.test(norm(p.name + ' ' + p.category))
  )
    return;
  return line;
}

async function reconcile(
  lines: QuoteLine[],
  c: MeetingChange,
  later: boolean,
  report: MeetingRevision,
  catalog: () => Promise<QuoteLine | undefined>,
) {
  const qty = c.quantity ?? 1;
  const room = c.location?.trim() ?? '';
  const label = c.item + (room ? ' · ' + room : '');
  const review = (message: string) => {
    const task = (c.action === 'add' ? 'Add ' : 'Remove ') + qty + ' × ' + label;
    (report.proposed ??= []).push(task);
    return report.review.push(task + ' — ' + message);
  };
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
  const placed = room ? options.filter((l) => sameRoom(l.location, room)) : options;
  if (!options.length) {
    if (c.action === 'remove' && alreadyAbsent(lines, c))
      return report.unchanged.push(label + ' — already absent.');
    if (c.action === 'add' && !later && !c.existing) {
      const extra = await catalog();
      if (extra) {
        lines.push(extra);
        return report.applied.push('Added ' + qty + ' × ' + extra.name + ' · ' + extra.location);
      }
    }
    return review('No unique equipment match with verified pricing and labor.');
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
    if (
      !line &&
      room &&
      options.every((l) => l.location.trim()) &&
      lines.some((l) => sameRoom(l.location, room)) &&
      c.existing === undefined
    )
      return report.unchanged.push(label + ' — already absent from this room.');
    if (!line || placed.length !== 1 || qty > line.quantity || later)
      return review('Verify the exact removal against the latest scope.');
    if (qty === line.quantity) lines.splice(lines.indexOf(line), 1);
    else line.quantity -= qty;
    return report.applied.push(
      'Removed ' + qty + ' × ' + line.name + (line.location ? ' · ' + line.location : ''),
    );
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
      (s) =>
        s.used + ' of ' + s.limit + ' planned ports, ' + (s.watts ?? 'unknown') + ' W of ' + s.budget + ' W PoE',
    ),
    ...network.issues,
  ];
}

// The proposal transaction owns both the new version and the durable meeting
// key. A retried Inbox delivery must never increment quantities a second time.
export async function prepareMeetingRevision(db: Db, input: Input): Promise<MeetingRevision> {
  const report: MeetingRevision = { applied: [], unchanged: [], review: [] };
  const proposed = input.changes.map(
    (c) =>
      (c.action === 'add' ? 'Add ' : 'Remove ') +
      (c.quantity ?? 1) +
      ' × ' +
      c.item +
      (c.location ? ' · ' + c.location : ''),
  );
  const hold = (reason: string) => ({
    ...report,
    applied: [],
    proposed,
    review: [...report.review, reason, ...proposed.map((x) => 'Not applied — ' + x)],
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
    const key = targetOf(c) + '|' + roomName(c.location);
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
  const conditional = (input.conditionalRemovals ?? []).filter(
    (c) =>
      c.action === 'remove' &&
      norm(c.item) &&
      c.evidence.trim() &&
      transcript.includes(c.evidence.replace(/\r\n/g, '\n')),
  );
  const edits = [...changes.values()];
  if (!changes.size && !conditional.length) return report;
  let stage = 'loading proposal settings';
  try {
    const { ctx, tenantId } = await os();
    const requestId = 'meeting:' + sha256Hex(input.meetingId);
    const rules = await getBusinessRules(db);
    const current = () =>
      ctx.db
        .prepare(
          `SELECT DISTINCT ON (o.id) q.id,q.dtools_id FROM clients c JOIN opportunities o ON o.client_id=c.id AND o.tenant_id=c.tenant_id AND o.deleted_at IS NULL
      JOIN quotes q ON q.opportunity_id=o.id AND q.tenant_id=c.tenant_id
      JOIN core.customers person ON person.id=c.customer_id AND person.merged_into_id IS NULL AND person.removed_at IS NULL
      WHERE c.tenant_id=? AND c.customer_id=? AND o.stage NOT IN ('lost','won') ORDER BY o.id,q.version DESC`,
        )
        .all<{ id: string; dtools_id: string | null }>(tenantId, input.customerId);
    // Retrieve external detail before taking the workspace write lock. Never
    // use a stub's empty line list as evidence that no equipment was sold.
    const archives = new Map<string, { source: Quote; archive: Extract<ArchiveCheck, { ok: true }>['source'] }>();
    const originals = await current();
    const refs = (input.title + ' ' + input.transcript).match(/\bQ-\d+\b/gi)?.map((r) => r.toUpperCase());
    const candidates = await Promise.all(originals.map((l) => getQuote(ctx.db, tenantId, l.id)));
    const imports = candidates.filter(
      (q): q is Quote => !!q && q.importedFrom === 'dtools' && (!refs || refs.includes(q.number)),
    );
    if (imports.length > 5) return hold('Several imported proposals match. Identify the current proposal.');
    for (const source of imports) {
      const check = await checkMeetingArchive(db, source.id);
      if (!check.ok) return hold(source.number + ' — ' + check.reason);
      if (!check.source.content.lines.length) return hold('No verified equipment on ' + source.number + '.');
      archives.set(source.id, { source, archive: check.source });
    }
    stage = 'checking proposal history';
    return await ctx.db.transaction(async (client) => {
      const prior = await ctx.db
        .prepare('SELECT selected_id FROM idempotency WHERE tenant_id=? AND request_id=?')
        .get<{ selected_id: string }>(tenantId, requestId);
      const linked = await current();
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
      if (
        linked.length !== originals.length ||
        linked.some((l, i) => l.id !== originals[i]?.id || l.dtools_id !== originals[i]?.dtools_id)
      )
        return hold('The proposal changed while checking current equipment. Review the latest version.');
      const quotes = await Promise.all(linked.map((l) => getQuote(ctx.db, tenantId, l.id)));
      const eligible: Quote[] = [];
      for (const q of quotes) {
        if (!q || (refs && !refs.includes(q.number))) continue;
        if (!q.importedFrom) {
          eligible.push(q);
          continue;
        }
        const record = archives.get(q.id);
        if (
          !record ||
          record.archive.externalId !== linked.find((l) => l.id === q.id)?.dtools_id ||
          record.source.rev !== q.rev ||
          record.source.updatedAt !== q.updatedAt ||
          record.source.status !== q.status
        )
          return hold('The imported source changed during review. Check the current version.');
        eligible.push({ ...q, ...record.archive.content });
      }
      const source = choose(eligible, [...edits, ...conditional], input);
      if (!source) return hold('No single current proposal matches this customer and meeting. Check the job.');
      report.quoteId = source.id;
      report.path = '/quotes/' + source.id;
      const protection = await lockProtection(drizzle(client, { schema }), source.id);
      const imported = archives.get(source.id)?.archive;
      const historyOnly =
        !!imported &&
        protection.imported === true &&
        protection.incomplete === false &&
        !protection.orderClaim &&
        !protection.ordered;
      if (
        protection.status === 'accepted' ||
        (protection.status === 'uncertain' && !historyOnly) ||
        protection.orderClaim ||
        protection.ordered ||
        !['open', 'presented'].includes(source.status)
      )
        return hold(protection.reasons.join(' ') || 'Check proposal history before making changes.');
      if (historyOnly)
        report.review.push('Private copy only. Check external order and presentation history before sharing.');
      stage = 'matching equipment';
      const content = structuredClone(contentOf(source));
      const stamp = Date.parse(imported?.modifiedAt ?? source.updatedAt);
      const later = !!input.occurredAt && (!Number.isFinite(stamp) || stamp > input.occurredAt.getTime());
      for (const c of conditional) {
        if (content.lines.some((l) => matches(l, c)) || !alreadyAbsent(content.lines, c))
          report.review.push(c.item + ' — conditional removal. Leave the scope intact until confirmed.');
        else report.unchanged.push(c.item + ' — already absent.');
      }
      for (const c of edits)
        await reconcile(content.lines, c, later, report, () => singleCatalogLine(ctx.db, tenantId, c, rules));
      report.previousTotalCents = calculateQuote(source).totalCents;
      if (
        imported &&
        imported.sourceTotalCents !== null &&
        report.previousTotalCents !== imported.sourceTotalCents
      ) {
        const money = (value: number) =>
          (value / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
        report.review.push(
          'Check reconstructed pricing before sharing. D-Tools recorded ' +
            money(imported.sourceTotalCents) +
            ', reconstructed ' +
            money(report.previousTotalCents) +
            '.',
        );
      }
      if (!report.applied.length) {
        totals(source, report);
        return report;
      }
      content.revisionNote = '';
      if (imported) {
        stage = 'linking equipment';
        // Keep the verified labels, descriptions and prices. Do not create or update
        // catalog records, or borrow another connection while holding the write lock.
        const originalIDs = new Set(source.lines.map((l) => l.id));
        const lines: ImportedLine[] = content.lines;
        const ids = [...new Set(lines.flatMap((l) => (l.dtoolsCatalogId ? [l.dtoolsCatalogId] : [])))];
        const links = new Map<string, string>();
        if (ids.length) {
          const { rows } = await client.query<{ external: string; product: string }>(
            `
          select c.dtools_id as external, min(p.id) as product from core.products c
          join proposals.products p on p.is_active and p.core_product_id=c.id and p.tenant_id=$1
          where c.dtools_id=any($2::text[]) group by c.dtools_id having count(*)=1`,
            [tenantId, ids],
          );
          for (const r of rows) links.set(r.external, r.product);
        }
        let custom = 0;
        content.lines = lines.map((raw) => {
          if (!originalIDs.has(raw.id) && !('dtoolsCatalogId' in raw)) return raw;
          const { dtoolsCatalogId, ...line } = raw;
          const productId = dtoolsCatalogId ? (links.get(dtoolsCatalogId) ?? null) : null;
          if (line.kind === 'equipment' && !productId) custom++;
          return { ...line, productId };
        });
        content.revisionNote = 'Private revision from ' + source.number + '. Imported prices retained.';
        if (custom)
          report.review.push('Check ' + custom + ' custom imported equipment line(s) without a catalog link.');
        content.summary = '';
      }
      stage = 'validating the proposed scope';
      const checked = validateContentOrThrow(repriceRuleLines(content, rules));
      checked.content.supportPlans = syncPlanRecommendation(
        checked.content.supportPlans,
        checked.totals.totalCents,
      );
      totals({ ...source, ...checked.content }, report);
      if (input.dryRun) return report;
      stage = 'saving the private revision';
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
  } catch (error) {
    const code = String((error as { code?: unknown })?.code ?? '');
    const tag = /^[A-Z0-9]{5}$/.test(code) ? ' (' + code + ')' : '';
    throw new MeetingRevisionFailure('Private revision stopped while ' + stage + tag + '. No edits confirmed.');
  }
}
export class MeetingRevisionFailure extends Error {}
