import { makerSites } from '../../engineering/manufacturers';
import { randomUUID } from 'node:crypto';
import type { PendingProduct } from '@shared/estimating';
import { compatibleLookup, lookupLocation, mentionsTitle, purchaseLookup, quotedToOrder } from './estimate-requests';
import { normalizePart, partKey } from '@shared/proposals/catalogIdentity';
import { researchProduct } from '../../openrouter/research';
import { os, systemPrincipal } from '../os/context';
import { findExisting } from '../services/catalog';
import { isExcluded } from '../services/catalogExclusions';
import { getTenant } from '../services/repo';
import { executeMutation } from '../services/workspace';
import { cleanTranscript, wiringOnly, suppliedEquipmentOnly } from './design';
import { followupQuantity, isStandardEstimatePart, sourcingEvidence, verifySpecialtyMatches, type EstimateOptions, type EstimatePass } from './estimate-ai';
import { searchEstimateCatalog } from './estimate-search';
import { separatePurchases } from './separate-purchases';
import { immediateVeto } from './order-veto';

type Identity = { manufacturer: string; sku: string; name?: string };
type Request = Identity & { query: string; domain: string; candidate?: RegExp };
const compact = (s: string) => s.toLowerCase().replace(/[^a-z0-9+]/g, '');

// A generated search string can contain arbitrary private text. Rebuild the
// outbound query from known public names or a tightly formed equipment SKU
// present in BOTH the request and the verified speech. Never send the string.
const modelPatterns: [string, string, RegExp][] = [
  ['UniFi', 'ui.com', /\b(?:UVC|USW|UAP|U6|U7|UDM|UXG|UA)(?:-(?:AI|Theta|Pro|Max|G[3-6]|Turret|Dome|Bullet|Flex|Ultra|Enterprise|Door|Hub|Doorbell|Instant|INS|PTZ|Wall|Lite|Outdoor|POE|[BW]|[1248]|16|24|48)){1,5}(?![a-z0-9-])/i],
  ['Control4', 'control4.com', /\bC4-(?:CORE[135]|HALO(?:-TS)?-(?:BL|WH)|EA[135]|T4(?:IW|TT)[78]-(?:BL|WH))(?![a-z0-9-])/i],
  ['Samsung', 'samsung.com', /\b(?:QN|UN)\d{2,3}[a-z0-9]{4,14}\b/i],
  ['Denon', 'denon.com', /\bAVR-?[xs]\d{3,4}h?\b/i],
  ['Marantz', 'marantz.com', /\b(?:SR|NR|AV)\d{4}[a-z]?\b/i],
  ['Sony', 'sony.com', /\b(?:XR|XBR|K)-\d{2,3}[a-z]\d{2,3}[a-z]?\b/i],
  ['Araknis Networks', 'snapav.com', /\bAN-\d{3}(?:-[a-z0-9]{1,6}){1,4}\b/i],
];

// An application is a request for a suggestion, never an exact SKU. Search
// only fixed public terms, keep the result in the draft and require review of
// the model and price. No inferred device is saved to the company catalog.
const applications: { spoken: RegExp; request: Request }[] = [
  { spoken: /\b(?:dual[ -](?:dome|sensor|lens)|multi[ -]?sensor) cameras?\b/i,
    request: { manufacturer: 'UniFi', domain: 'ui.com', sku: '', query: 'UniFi dual sensor camera',
      candidate: /\b(?:dual[ -](?:dome|sensor|lens)|multi[ -]?sensor)\b/i } },
  { spoken: /\b(?:mant(?:el|le)[ -]?mount)\b/i,
    request: { manufacturer: 'MantelMount', domain: 'mantelmount.com', sku: '', query: 'MantelMount manual pull down TV mount',
      candidate: /\b(?:manual|pull[ -]?down)\b/i } },
  { spoken: /\bmonitor (?:wall (?:mount )?)?arms?\b/i,
    request: { manufacturer: 'Ergotron', domain: 'ergotron.com', sku: '', query: 'Ergotron wall mount monitor arm',
      candidate: /(?=.*\bwall\b)(?=.*\barm\b)/i } },
];

// A never-stocked model can still have a known maker and purpose.
// Construct public search terms exclusively from the shared manufacturer
// list and these product families. Never copy a room or free-form text.
const deviceTypes = [
  'outdoor speaker', 'ceiling speaker', 'wall speaker', 'soundbar', 'subwoofer',
  'audio matrix', 'HDMI matrix', 'amplifier', 'AV receiver', '4K projector',
  'projector mount', 'video doorbell', 'dimmer', 'smart lock', 'keypad',
];
function familyRequest(query: string, speech: string): Request | undefined {
  const both = (term: string) => {
    const pattern = new RegExp('\\b' + term.replaceAll(' ', '[ -]') + 's?\\b', 'i');
    return pattern.test(query) && pattern.test(speech);
  };
  const brand = Object.keys(makerSites).filter(both);
  const types = deviceTypes.filter(both);
  if (brand.length !== 1 || types.length !== 1) return;
  const [manufacturer] = brand;
  const [family] = types;
  // Do not generalize an explicit model, variant, size or another brand
  // into a different purchase. The resulting suggestion stays unpriced.
  if (compact(query) !== compact(manufacturer + family) ||
      /\b(?:instead|only|except|kit|replacement|existing|matching|provided|supplied)\b/i.test(speech)) return;
  return { manufacturer, domain: makerSites[manufacturer], sku: '', query: manufacturer + ' ' + family,
    candidate: new RegExp('\\b' + family.replaceAll(' ', '[ -]') + 's?\\b', 'i') };
}

function publicRequest(item: PendingProduct): Request | undefined {
  if (!item.evidence) return;
  const both = (pattern: RegExp) => pattern.test(item.query) && pattern.test(item.evidence!);
  const any = (pattern: RegExp) => pattern.test(item.query) || pattern.test(item.evidence!);
  if (!any(/\b(?:kit|bundle|spare|replacement|accessory|motorized|motorised|powered|desk|ceiling|instead|only|bracket|adapter|cable|cover|case)\b/i)) {
    const application = applications.find(a => both(a.spoken));
    if (application && (application.request.manufacturer !== 'Ergotron' || both(/\bwall\b/i)) &&
        (application.request.manufacturer !== 'UniFi' || any(/\b(?:unifi|ubiquiti)\b/i))) return application.request;
  }
  const family = familyRequest(item.query, item.evidence);
  if (family) return family;
  if (any(/\b(?:lens(?:es)?|hub|mounts?|accessor(?:ies|y)|chargers?|adapters?|brackets?|cables?|bundles?)\b/i)) return;
  for (const [manufacturer, domain, pattern] of modelPatterns) {
    const sku = item.query.match(pattern)?.[0];
    if (sku && normalizePart(sku) === normalizePart(item.evidence.match(pattern)?.[0])) {
      return { manufacturer, domain, sku, query: manufacturer + ' ' + sku };
    }
  }
  if (both(/\btheta\b/i) && /\b(?:uni[ -]?fi|ubiquiti|ai|cameras?)\b/i.test(item.evidence)) {
    const pro = any(/\bpro\b/i);
    if (pro && !both(/\bpro\b/i)) return;
    return { manufacturer: 'UniFi', domain: 'ui.com', sku: pro ? 'UVC-AI-Theta-Pro' : 'UVC-AI-Theta',
      query: pro ? 'UniFi AI Theta Pro camera' : 'UniFi AI Theta camera' };
  }
  if (both(/\bturrets?\b/i) && both(/\bblack\b/i) && both(/\b(?:uni[ -]?(?:fi|fy|fied)|ubiquiti|G6)\b/i) &&
      !any(/\b(?:white|pro|ultra|g[1-5789])\b/i)) {
    return both(/\bg6\b/i)
      ? { manufacturer: 'UniFi', domain: 'ui.com', sku: 'UVC-G6-Turret-B', query: 'UniFi G6 Turret Black' }
      : { manufacturer: 'UniFi', domain: 'ui.com', sku: '', query: 'UniFi black outdoor turret camera' };
  }
  if (both(/\bhalo\b/i) && /\b(?:control\s*(?:4|four)|remote)\b/i.test(item.evidence) && !any(/\b(?:white|silver)\b/i)) {
    const touch = any(/\btouch\b/i);
    if (touch && !both(/\btouch\b/i)) return;
    return { manufacturer: 'Control4', domain: 'control4.com', sku: touch ? 'C4-HALO-TS-BL' : 'C4-HALO-BL',
      query: touch ? 'Control4 Halo Touch remote' : 'Control4 Halo remote' };
  }
  if (both(/\b(?:core[ -]?3|core three|control (?:four|4),? three processor)\b/i) &&
      both(/\b(?:control ?(?:4|four)|processor|controller)\b/i))
    return { manufacturer: 'Control4', domain: 'control4.com', sku: 'C4-CORE3', query: 'Control4 CORE 3 processor' };
  const tv = /\bS(8[05]|9[05])[A-Z]\b/i;
  const size = /\b(?:42|48|55|65|77|83|85|98)\b/;
  if (both(tv) && both(size) && item.evidence.match(size)?.[0] === item.query.match(size)?.[0] &&
      item.evidence.match(tv)?.[0].toUpperCase() === item.query.match(tv)?.[0].toUpperCase()) {
    const inches = item.query.match(size)![0];
    const model = item.query.match(tv)![0].toUpperCase();
    return { manufacturer: 'Samsung', domain: 'samsung.com', sku: 'QN' + inches + model + 'AFXZA',
      query: 'Samsung ' + inches + ' inch ' + model + ' TV' };
  }
}

function suggested(application: RegExp, name: string) {
  return application.test(name) &&
    !/\b(?:kit|accessory|replacement|cover|adapter|motorized|motorised|powered|desk|ceiling|stand|case|accessories)\b/i.test(name);
}

function exact(product: Identity, item: PendingProduct, request?: Request) {
  if (request?.candidate) return partKey(product.manufacturer, '') === partKey(request.manufacturer, '') &&
    suggested(request.candidate, product.name ?? '');
  if (request && !request.sku)
    return /^UVC-G[0-9]-(?:Pro-)?Turret-B$/i.test(product.sku) &&
      partKey(product.manufacturer, '') === partKey(request.manufacturer, '');
  if (request) return partKey(product.manufacturer, product.sku) === partKey(request.manufacturer, request.sku);
  // Unrecognized brands may still have an exact product in the private catalog.
  const code = normalizePart(product.sku);
  if (!item.evidence || code.length < 4 || !/\d/.test(code)) return false;
  const sku = new RegExp('(?:^|[^a-z0-9+/-])' + code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:$|[^a-z0-9+/-])', 'i');
  return sku.test(item.query) && sku.test(item.evidence) && compatibleLookup(item, product);
}

async function lookup(request: Request, db: EstimateOptions['db'], estimateId: string, signal: AbortSignal) {
  const { ctx, tenantId } = await os();
  const existing = () => findExisting(ctx.db, tenantId, request);
  if (signal.aborted || isExcluded(request.manufacturer, request.sku)) return;
  const prior = request.sku ? await existing() : null;
  if (prior === 'ambiguous') return;
  if (prior) return {
    name: prior.name.slice(0, 200), sku: prior.sku.slice(0, 100), manufacturer: prior.manufacturer.slice(0, 100),
    productId: prior.id,
    status: prior.pricing_status === 'needs_price' ? 'needs_price' as const : 'needs_review' as const,
  };
  const result = await researchProduct(db, { query: request.query, estimateId, signal });
  if (!result || signal.aborted || partKey(result.manufacturer, '') !== partKey(request.manufacturer, '')) return;
  if (request.candidate) {
    if (/\b(?:mount|bracket|adapter|remote|stand|case|cable|cover|kit|lens|lamp)\b/i.test(result.name) &&
        !/\b(?:mount|arm)\b/i.test(request.query)) return;
    if (!suggested(request.candidate, result.name) || isExcluded(request.manufacturer, result.sku)) return;
  } else if (!request.sku) {
    if (!/^UVC-G[0-9]-(?:Pro-)?Turret-B$/i.test(result.sku)) return;
  } else if (normalizePart(result.sku) !== normalizePart(request.sku)) return;
  const sourceUrl = result.sources.find(s => {
    try {
      const url = new URL(s);
      // Control4 publishes the numeric Halo data sheet by family slug. Its
      // model table identifies C4-HALO-BL. Never use a Halo Touch page here.
      const haloSheet = request.sku === 'C4-HALO-BL' &&
        /^(?:www|docs)\.control4\.com$/.test(url.hostname) &&
        /^\/docs\/product\/halo-remote\/data-sheet\/english\/(?:latest|revision\/[ab])(?:\/halo-remote-data-sheet-rev-[ab]\.pdf)?\/?$/i.test(url.pathname);
      // Some official pages append a description after the model. Only
      // accept such slugs for unpriced suggestions and require the entire
      // descriptive suffix to be present in the returned public name.
      const namedPage = request.candidate && url.pathname.split('/').some(segment => {
        const prefix = result.sku.toLowerCase() + '-';
        const slug = segment.toLowerCase();
        if (!slug.startsWith(prefix) || prefix.length < 5) return false;
        const words = slug.slice(prefix.length).split('-');
        const name: string[] = result.name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
        return words.length >= 2 && words.every(w => /^[a-z]{3,}$/.test(w) && name.includes(w)) &&
          !words.some(w => /^(?:pro|max|mini|plus|black|white|bundle|kit|replacement|accessory|outdoor|xl)$/.test(w));
      });
      return s.length <= 2048 && url.protocol === 'https:' && !url.username && !url.password &&
        (url.hostname === request.domain || url.hostname.endsWith('.' + request.domain)) &&
        (haloSheet || namedPage || url.pathname.split('/').some(segment => compact(segment.replace(/\.pdf$/i, '')) === compact(result.sku)));
    } catch { return false; }
  });
  if (!sourceUrl) return;
  if (!request.sku) return {
    status: 'needs_review' as const, sourceUrl,
    manufacturer: request.manufacturer, name: result.name, sku: result.sku,
    ...(result.priceCents !== null ? { referencePriceCents: result.priceCents } : {}),
  };
  const product = {
    manufacturer: request.manufacturer, sku: result.sku, name: result.name,
    sourceUrl, model: result.sku, description: result.description, pricingStatus: 'needs_price',
  };
  // A normal audited add with no ID or selling price. A concurrent catalog edit
  // can never be overwritten. Re-read the winner on a duplicate/revision race.
  const principal = systemPrincipal(tenantId, 'Consultation product research');
  const revision = Number((await getTenant(ctx.db, tenantId)).revision);
  const { selectedId } = await executeMutation(ctx, principal, {
    command: { type: 'product.save', product }, requestId: 'research:' + randomUUID(), revision,
  }).catch(() => ({ selectedId: null }));
  const winner = selectedId ? null : await existing();
  const productId = selectedId || (winner && winner !== 'ambiguous' ? winner.id : undefined);
  return {
    name: product.name, manufacturer: product.manufacturer, sku: product.sku, sourceUrl, productId,
    status: selectedId || (winner && winner !== 'ambiguous' && winner.pricing_status === 'needs_price')
      ? 'needs_price' as const : 'needs_review' as const,
    ...(result.priceCents !== null ? { referencePriceCents: result.priceCents } : {}),
  };
}

// Recover clear specialty-device requests even if a model emits just a
// question or drops one from a correction. Recap conflicts stay unpriced.
export function collectRequests(opts: EstimateOptions, draft: EstimatePass) {
  if (opts.blind || suppliedEquipmentOnly(opts.transcript) || wiringOnly(cleanTranscript(opts.transcript))) return;
  const pending = draft.plan.pendingProducts || [];
  const sentences = cleanTranscript(opts.transcript);
  const separate = separatePurchases(sentences,opts.transcript);
  const candidates: [RegExp, string, RegExp][] = [
    [/\btheta\b/i, 'UniFi AI Theta camera', /\b(?:theta|uvc-ai-theta)\b/i],
    [/\bturrets?\b/i, 'UniFi black outdoor turret camera', /\bturrets?\b/i],
    [/\bhalo\b/i, 'Control4 Halo remote', /\bhalo\b/i],
    [/\b(?:core[ -]?3|core three|control (?:four|4),? three processor)\b/i, 'Control4 CORE 3 processor', /\bcore[ -]?3\b/i],
  ];
  for (const [pattern, query, match] of candidates) {
    // A later option cannot reopen a product or replace an independent order.
    const index = sentences.findLastIndex(s => pattern.test(s) && !separate.has(s));
    const evidence = sentences[index];
    if (!evidence || evidence.length > 400 || !sourcingEvidence(evidence) ||
        !publicRequest({ query, evidence, name: query, status: 'needs_match' })) continue;
    if (draft.plan.lines.some(l => match.test(l.name + ' ' + l.sku) &&
        (!/turret/i.test(query) || /black|-b\b/i.test(l.name + ' ' + l.sku)) &&
        (!/halo/i.test(query) || !/touch|-ts-/i.test(l.name + ' ' + l.sku)))) continue;
    const existing = pending.find(p => match.test(p.query));
    const item: PendingProduct = existing || { query, name: query, status: 'needs_match' };
    if (!item.evidence) item.evidence = evidence;
    if (!item.quantity && item.evidence === evidence) {
      const n = followupQuantity(evidence, sentences[index + 1]);
      if (n) item.quantity = n;
    }
    if (!existing && pending.length < 20) pending.push(item);
  }
  if (pending.length) {
    draft.plan.pendingProducts = pending;
    draft.searches = pending.map(p => p.query);
  }
}

export async function sourceProducts(
  opts: EstimateOptions, id: string, deadline: number, draft: EstimatePass, research = false,
) {
  const added: string[] = [];
  const notes: string[] = [];
  const revision = { round: 1, searches: 0, added, notes };
  const pending = draft.plan.pendingProducts;
  if (!pending?.length || deadline - Date.now() < 15000) return revision;
  const requests = pending.filter(item => !item.productId && !quotedToOrder(item)).map(item => ({ item, request: publicRequest(item) }));
  if (!requests.length) return revision;
  // Always look for the full request before considering a manufacturer's
  // model alias. Different product families can share a series name.
  const searches = [...requests.map(r => r.item.query), ...requests.flatMap(r => r.request?.sku || [])];
  const products = await searchEstimateCatalog(opts.db, searches, opts.rulesText, new Set());
  revision.searches = new Set(searches).size;
  const remaining: PendingProduct[] = pending.filter(p => p.productId || quotedToOrder(p));
  const items: Parameters<typeof verifySpecialtyMatches>[3] = [];
  const lookups = new Map<string, Awaited<ReturnType<typeof lookup>>>();
  const seen = new Set<string>();
  const cutoff = Math.min(deadline - 12000, Date.now() + 40000);
  for (const { item, request: inferred } of requests) {
    const title = normalizePart(item.query);
    const named = title.includes(' ') && normalizePart(item.evidence).includes(title)
      ? products.filter(p => normalizePart(p.name) === title) : [];
    // A longer code or variant can contain the original title. Keep the
    // request visible, but do not let the shorter SKU bypass validation.
    const partial = named.length && !mentionsTitle(item);
    // Keep ambiguous names open. Never let a partial model match replace them.
    const request = named.length ? undefined : inferred;
    const matches = (p: Identity) => named.length
      ? named.length === 1 && partKey(p.manufacturer, p.sku) === partKey(named[0].manufacturer, named[0].sku)
      : exact(p, item, request);
    const covered = !partial && draft.plan.lines.find(l => !l.clientSupplied && matches(l) && item.room &&
      compact(l.room) === compact(item.room));
    if (covered && item.quantity === covered.quantity && request?.sku !== '') continue;
    const key = JSON.stringify([normalizePart(item.room), item.quantity, request?.sku ?
      partKey(request.manufacturer, request.sku) : title]);
    if (seen.has(key)) continue;
    seen.add(key);
    remaining.push(item);
    const local = named.length ? named : products.filter(matches);
    if (local.length || draft.plan.lines.some(matches)) {
      item.status = 'needs_review';
      if (partial || local.length !== 1) continue;
      const p = local[0];
      Object.assign(item, { productId: p.id, name: p.name.slice(0, 200), manufacturer: p.manufacturer.slice(0, 100), sku: p.sku.slice(0, 100) });
      // A complete title already went through normal assembly checks. Never
      // retry a held purchase as a specialty correction.
      if (named.length || request?.sku === '') continue;
      if (purchaseLookup(item) && !isStandardEstimatePart(p.sku) && !draft.plan.lines.some(l => matches(l) &&
          compact(l.room) === compact(item.room || '')) && item.quantity && item.evidence &&
          item.room && lookupLocation(item.room, item.evidence)) {
        items.push({ productId: p.id, room: item.room, system: p.category.split(/\s+>\s+/, 1)[0].trim() || 'Equipment', quantity: item.quantity,
          basis: 'requested', citations: [item.evidence], reason: '' });
      }
      continue;
    }
    if (!research || opts.blind || !request || isStandardEstimatePart(request.sku)) continue;
    // A withdrawn request can still need internal review. Do not spend
    // a research call on it. Check the immediate, unfiltered reply so a
    // hidden change of subject cannot transfer a veto to this product.
    if (item.evidence) {
      const at = opts.transcript.indexOf(item.evidence);
      if (at >= 0 && at === opts.transcript.lastIndexOf(item.evidence)) {
        const rest = opts.transcript.slice(at + item.evidence.length).replace(/^[.!](?=\s|$)/,'').trim();
        if (immediateVeto(rest.split(/\r?\n|(?<=[.!?])\s+/,1)[0])) continue;
      }
    }
    const time = Math.min(20000, cutoff - Date.now());
    if (!lookups.has(request.query) && lookups.size < 5 && time > 2000)
      lookups.set(request.query, await lookup(request, opts.db, id, AbortSignal.timeout(time)).catch(() => undefined));
    Object.assign(item, lookups.get(request.query));
  }
  if (items.length) {
    const verified = await verifySpecialtyMatches(opts, draft, products, items);
    const newLines = verified.plan.lines.slice(draft.plan.lines.length);
    added.push(...newLines.map(l => l.quantity + ' × ' + l.name + ' · ' + l.room));
    draft.plan.lines = verified.plan.lines;
    draft.plan.rooms = verified.plan.rooms;
    draft.plan.openQuestions = verified.plan.openQuestions;
    draft.evidence = verified.evidence;
  }
  const unresolved = remaining.filter(item => !items.some(i => i.productId === item.productId && i.room === item.room &&
    i.quantity === item.quantity && draft.plan.lines.some(l => !l.clientSupplied && l.quantity === i.quantity &&
      l.productId === i.productId && compact(l.room) === compact(i.room))));
  draft.plan.pendingProducts = unresolved.length ? unresolved : undefined;
  // A design hold is not a model search. Local recovery can retire searches,
  // never turn an internal hold into another paid correction.
  draft.searches = research ? unresolved.filter(p => !quotedToOrder(p)).map(item => item.query) :
    draft.searches.filter(q => !pending.some(p => p.query === q) || unresolved.some(p => p.query === q));
  if (added.length) notes.push('Recovered exact matches at verified catalog prices.');
  if (unresolved.some(p => p.sourceUrl)) notes.push('Sourced products need review. Public prices are excluded from totals.');
  return revision;
}
