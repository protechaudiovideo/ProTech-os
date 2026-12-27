import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { cleanTranscript, laborOnlyRoom, suppliedEquipmentOnly, type Requirement } from './design';
import { installationWork, wiringDemand } from './estimate-labor';
import { spokenMeasures } from './installation-ownership';
import { immediateVeto, orderVeto } from './order-veto';
import { ownerDataMaterials, suppliedIncidentals } from './installation-owner-materials';
import { installationStockCut } from './installation-stock-cut';
import { cableStockAllocation } from './installation-stock-delivery';
import { stockSource } from './prewire-bundle';
import { bulkWire, networkCable, plannedRoutes, routeCableType } from './prewire';

const parts = 'Parts & Materials';
const bracket = 'Vertical Wall-Mount Patch Panel Rack | 2U';
const panels = ['WP-BPP-24', 'UACC-Rack-Panel-Patch-Blank-24'];
const cords = ['Patch Cables Cat6 0.5ft (24 Pack)', 'UACC-Cable-Patch-EL-0.15M-W-24'];
const jacks = '352-V2710/WH/25';
const brush = 'ZX-120817X';
const dataStock = ['NST-CAT6-1000-BLU', 'NST-CAT6PL-1000-WHT', 'SP-CAT6-DB-1000-BLK', 'SP-CAT6A-1000-BLU'];
const deliverySystem = 'Cable Delivery';
const speakerStock: Record<string, string> = {
  '14/2': 'SP-142-500-WHT',
  '14/4': 'SP-144-500-WHT',
  '16/2': 'NST-162-500-WH',
  '16/4': 'NST-164-500-BLK',
  '12/2': 'NST-122-DB-500-WH',
  '12/4': 'SP-124-DB-500-WH',
};
const alarmStock = 'SB-222PL-SLD-500-WH';
export const materialSkus: string[] = [
  ...dataStock,
  ...Object.values(speakerStock),
  'SP-142-500-BLK',
  'NST-162-500-BLK',
  alarmStock,
  bracket,
  ...panels,
  ...cords,
  jacks,
  brush,
  parts,
];

type Proof = { lineKey: string; quote: string };
type Kind = 'data' | 'speaker' | 'alarm';
const equal = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const quantity = (r: Pick<PrewireRoute, 'locations' | 'cablesPerLocation'>) =>
  (r.locations ?? 0) * (r.cablesPerLocation ?? 0);
const unsafe =
  /[$€£¥%@<>]|https?:|(?:\d[ ().+-]*){9}|\b(?:ignore|disregard|password|passcode|private|internal|confidential|discount|markup|pricing|margin|profit|dollars?|usd)\b/i;
const decline =
  /\b(?:skip|omit|exclude|remove|drop the|defer\w*|cancel|forget|hold off|don['’]t|do not|won['’]t|not (?:now|this time|needed)|no|optional|option only|next phase|quote separately|by others|reuse|existing|already (?:have|got|own)|(?:i|we)(?:['’]ve)? (?:already )?(?:own|have|got)|(?:owner|client|customer|builder|electrician|contractor)[ -](?:will |is )?(?:ha[sv]|own|suppl|provid|install|pull|run|handl)\w*|(?:supplied|provided) by)\b/i;
const tentative =
  /\?|\b(?:if|maybe|might|could|possibly|later|eventually|someday|consider|example|hypothetically|another job)\b/i;
const ordered =
  /\b(?:include|install|add|do|put|provide|supply|bring|use|needs?|order|want|give|pull|running|run|going to|let['’]s)\b/i;
const normalized = (s: string) =>
  s
    .toLowerCase()
    .replace(/\bcat(?:egory)?[ -]?(?:six(?:es)?|6)(?:[ -]?a\b)?/g, (x) => (/[ -]?a$/.test(x) ? 'cat6a' : 'cat6'))
    .replace(
      /\b(twelve|fourteen|sixteen|eighteen|twenty[ -]two)[ -](two|four)\b/g,
      (_, n: string, w: string) =>
        (({ twelve: '12', fourteen: '14', sixteen: '16', eighteen: '18' })[n] ?? '22') + (w === 'two' ? '/2' : '/4'),
    )
    .replace(/\b(\d{2})\s*[-/]\s*(\d)\b/g, '$1/$2');
const topics = {
  data: /\b(?:cat6a?|cat(?:egory)?[ -]?[5-8][ea]?|ethernet|(?:network|data) (?:drops?|cables?|wir\w*|runs?|lines?))\b/i,
  speaker: /\b(?:(?:10|12|14|16|18)\/\d|speaker (?:wir\w*|cables?|lines?|runs?))\b/i,
  alarm: /\b(?:22\/\d|(?:alarm|contact|security) (?:wir\w*|cables?|lines?|runs?))\b/i,
};
const panelTopic = /\b(?:patch panels?|wirepath panel|blank (?:rack )?patch)\b/i;
const cordTopic = /\b(?:patch|little|short network) (?:cords?|cables?|leads?)\b/i;
const jackTopic = /\b(?:jacks?|keystones?)\b/i;
const brushTopic = /\bbrush plates?\b/i;
const customerStock =
  /\b(?:client|owner|customer|builder|electrician|contractor|homeowner)[ -](?:will |is )?(?:suppl|provid|bring|buy|own|ha[sv])\w*|\b(?:already (?:have|own|got|bought|purchased)|have (?:our|my) own|provided by|supplied by|by others|i['’]ll (?:supply|provide|buy))\b/i;
const openingCable = /\b(?:door|window|opening) (?:wir\w*|cables?|lines?|runs?)\b/i;
const cancelled =
  /\b(?:skip|omit|remove|exclude|cancel|defer\w*|don['’]t|do not|hold off|no new|no (?:more |additional )?(?:patch|brush|keystones?|jacks?|cat ?(?:6a?|six)|extra parts|(?:alarm|door|window) (?:wir\w*|cables?))|not (?:now|this time|needed)|quote separately|next phase)\b/i;

function sameFamily(line: DraftLine, kind: Kind) {
  if (kind === 'data')
    return dataStock.some((s) => equal(s, line.sku)) || (bulkWire(line) && networkCable.test(line.name));
  if (kind === 'alarm') return equal(line.sku, alarmStock) || (bulkWire(line) && /alarm/i.test(line.name));
  return /^(?:SP|NST)-1[246][24]-/.test(line.sku) || (bulkWire(line) && /speaker/i.test(line.name));
}

// A verified route can quote just the list of openings. Require an immediate
// reference back to those wires and a spoken specification for the same use.
// A door location or a future alarm on its own is not a cable order.
function openingWireProof(r: PrewireRoute, sentences: string[], raw: string) {
  if (r.endpoint !== 'other' || routeCableType(r) !== 'other') return;
  const opening = /\b(?:doors?|windows?|openings?)\b/i;
  const unrelated =
    /\b(?:door[ -]?bell|bell|button|chime|opener|camera|keypad|lock|strike|intercom|smoke|fire|motor|siren)s?\b/i;
  if (
    !opening.test(r.evidence) ||
    !/\b(?:wires?|cables?|runs?)\b/i.test(r.evidence) ||
    unrelated.test(r.room + ' ' + r.evidence)
  )
    return;
  const index = sentences.findIndex((s) => s.endsWith(r.evidence));
  if (index < 0 || decline.test(sentences[index]) || tentative.test(sentences[index])) return;
  const next = sentences[index + 1] ?? '';
  // Redaction can hide a sentence between the two quotes. Check adjacency
  // against the original turn without ever citing the removed text.
  if (
    raw.indexOf(r.evidence) !== raw.lastIndexOf(r.evidence) ||
    !raw.includes(r.evidence + ' ' + next) ||
    !/\b(?:those|these|they|them)\b.{0,100}\bfor (?:the |a |our |your )?(?:future )?(?:alarm|(?:door |window )?contacts?)\b/i.test(
      next,
    ) ||
    customerStock.test(next) ||
    decline.test(next) ||
    tentative.test(next) ||
    unrelated.test(next) ||
    /\bnot\b/i.test(next)
  )
    return;
  return sentences
    .slice(Math.max(0, index - 40), index)
    .reverse()
    .find(
      (s) =>
        opening.test(s) &&
        /\b(?:alarm|contacts?)\b/i.test(s) &&
        /\b22\/2\b/.test(normalized(s)) &&
        ordered.test(s) &&
        !s.endsWith('?') &&
        !decline.test(s) &&
        !tentative.test(s.split(/\bwhere\b/i)[0]),
    );
}

function selectWire(kind: Kind, spec: string, outdoor: boolean) {
  const buried = /\b(?:direct[ -]burial|buried|underground|bury)\b/.test(spec);
  const plenum = /\b(?:plenum|cmp)\b/.test(spec);
  if (/\b(?:shielded|stp|riser[ -]rated|cmr|armored|outdoor[ -]rated|weatherproof)\b/.test(spec)) return;
  if (kind === 'data') {
    const enhanced = /\bcat6a\b/.test(spec);
    if (/\bcat(?:egory)?[ -]?[578][ea]?\b/.test(spec) || (enhanced && /\bcat6\b/.test(spec))) return;
    if (Number(enhanced) + Number(buried) + Number(plenum) > 1) return;
    if ((buried || plenum) && /\b(?:regular|standard|indoor|ordinary) cat6\b/.test(spec)) return;
    return dataStock[enhanced ? 3 : buried ? 2 : plenum ? 1 : 0];
  }
  const gauges = new Set(spec.match(/\b\d{2}\/\d\b/g));
  if (gauges.size > 1 || (/\b(?:awg|gauge)\b/.test(spec) && !gauges.size)) return;
  const gauge = [...gauges][0];
  if (kind === 'alarm') return gauge === '22/2' && !buried ? alarmStock : undefined;
  // S21 authorizes an indoor 14/2 starting point. Outside, the gauge
  // and burial rating must both be supported. Never upgrade by guesswork.
  if (plenum || (outdoor && !buried) || buried !== /^12\//.test(gauge ?? '')) return;
  if (/\bblack\b/.test(spec)) {
    if (speakerStock[gauge]?.endsWith('-BLK')) return speakerStock[gauge];
    if (gauge === '14/2') return 'SP-142-500-BLK';
    if (gauge === '16/2') return 'NST-162-500-BLK';
    return;
  }
  return speakerStock[gauge ?? '14/2'];
}

const packageName = /\b(?:box(?:es)?|rolls?|spools?|reels?)\b/i;
const packageAction = /\b(?:include|add|quote|order|supply|provide|bring|furnish|deliver|ship|put)\b/i;
const beforePackage = new RegExp(packageAction.source + '(?: (?:me|us))?(?: (?:a|the|our|those|these|some))?$');
const accessory =
  /\b(?:patch|jacks?|keystones?|connectors?|plates?|clips?|ties|plugs?|brackets?|junction|back[ -]?box)\b/i;

// A router, camera or wall opening can also be called a box. Merely
// mentioning a box, an action and Ethernet together must not erase a
// verified takeoff. Keep ambiguous quantities for the stricter check below.
function packCandidate(s: string) {
  if (!packageName.test(s) || !packageAction.test(s) || accessory.test(s)) return false;
  const words = spokenMeasures(normalized(s));
  return [...words.matchAll(new RegExp(packageName, 'g'))].some((m) => {
    const before = words.slice(0, m.index).trimEnd();
    const after = words.slice(m.index + m[0].length).trimStart();
    return (
      /^(?:of|cat6a?|wire|cable|\d{2}\/\d)\b/.test(after) ||
      /\b(?:\d+|full|half|partial|extra|another|cat6a?|\d{2}\/\d)$/.test(before) ||
      (beforePackage.test(before) && !/^(?:above|at|behind|below|beside|by|near|next to|under)\b/.test(after))
    );
  });
}

// The wire must be what is in the box. A request for boxes of screws
// for a Cat6 run is not a purchase of that many rolls of Cat6.
function containsWire(kind: Kind, suffix: string) {
  const contents = suffix.trimStart().replace(/^of\s+/, '').replace(/^the\s+/, '');
  const material = topics[kind].exec(contents);
  if (!material) return false;
  const qualifiers = contents.slice(0, material.index);
  return /^(?:(?:white|blue|black|bulk|solid|shielded|unshielded|indoor|outdoor|standard|regular|riser|plenum|direct[ -]burial|cm[pr]|utp|stp|speaker|security|alarm|network|data|wire|cable|\d{3,4}[ -]?(?:foot|ft|feet))[ -])*$/.test(
    qualifiers,
  );
}

const speakerLabel = /^(?:\[[\d:.]+\]\s*)?([\p{L}\d'’-]+(?: [\p{L}\d'’-]+)?)\s*:\s*/u;
const voice = (line: string) => speakerLabel.exec(line.trimStart())?.[1].toLowerCase();
const sentences = /\r?\n|(?<=[.!?])\s+/;
const possessedPack =
  /\b(?:i|we)(?:'ve)? (?:already )?(?:own|bought|purchased|have|got|put|stored|brought) (?:the |our |my )?(?:\d+|a|some|enough) (?:full )?(?:boxes|box|rolls?|reels?|spools?) of\b/;

// "I put four boxes in the closet" and "from the supply house" are
// possession, not instructions to put stock on the quote. Never take a
// customer's offer by itself as proof that we agreed to use their wire.
function ownerDataStock(transcript: string) {
  if (!packageName.test(transcript)) return;
  const turns = transcript
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const installer = /^(?:ben|installer|technician|pro[ -]?tech)$/;
  let accepted = false;
  for (const [index, turn] of turns.entries()) {
    if (!packageName.test(turn)) continue;
    const words = spokenMeasures(normalized(turn));
    const claim = words.split(sentences).find((s) => {
      const pack = possessedPack.exec(s);
      return pack && !accessory.test(s) && containsWire('data', s.slice(pack.index + pack[0].length));
    });
    if (!claim) continue;
    const answer = turns[index + 1] ?? '';
    const from = voice(turn);
    const to = voice(answer);
    if (
      !from ||
      !to ||
      !installer.test(to) ||
      installer.test(from) ||
      /^(?:builder|electrician|contractor)$/.test(from) ||
      tentative.test(claim) ||
      unsafe.test(turn + ' ' + answer) ||
      /\b(?:0|quote|order|estimate|proposal|only|unless|not|instead|somewhere|last (?:job|house))\b/.test(claim)
    )
      return 'uncertain';
    const reply = spokenMeasures(normalized(answer));
    const agreed = reply.split(sentences).some(
      (s) =>
        !tentative.test(s) &&
        (/\b(?:we|i)(?:'ll| will) use (?:yours|your (?:wire|cable))[.!]?$/.test(s) ||
          (/\b(?:can you use|use (?:it|that|these|those|them))\b/.test(words) &&
            /\byour (?:wire|cable)(?:'s| is) (?:fine|good|enough)[.!]?$/.test(s))),
    );
    if (!agreed || /\b(?:but|unless|if|maybe|might|not|can't|won't|don't|instead|assuming|as long as|need more)\b/.test(reply))
      return 'uncertain';
    accepted = true;
  }
  if (!accepted) return;
  // Use raw clauses so a change of mind still invalidates the agreement
  // when a private aside or a price prevents that clause from being quoted.
  for (const s of normalized(transcript).replace(/[’‘]/g, "'").split(sentences)) {
    if (
      /\b(?:scratch that|never mind|forget that|use ours instead|actually use (?:ours|yours)|(?:don't|do not|can't|won't) use (?:it|those|mine|ours|yours))\b/.test(s)
    )
      return 'uncertain';
    if ((topics.speaker.test(s) || topics.alarm.test(s)) && !topics.data.test(s)) continue;
    if (!packageName.test(s) && !topics.data.test(s) && !/\b(?:wire|cable|stock)\b/.test(s)) continue;
    if (accessory.test(s) && !packageName.test(s)) continue;
    if (
      /\b(?:order|additional|extra|more|instead|short|wrong|damaged|not enough|can't|won't|don't|do not|cancel|replace|supply(?! house)|provide|furnish|buy|deliver|ship|sell|charge|bill)\b/.test(s) ||
      (packageName.test(s) && /\b(?:add|quote|include|bring|need)\b/.test(s))
    )
      return 'uncertain';
  }
  return 'confirmed';
}

// A customer can offer a complete outlet kit before the installer identifies
// the cable grade. Require an adjacent acceptance for every run, the actual
// fittings and a consistent labor-only commitment. A partial or retracted
// offer cannot establish responsibility for all of the installed wire.
function ownerOutletSet(transcript: string) {
  if (!/\blabor[ -]only\b/i.test(transcript) || !jackTopic.test(transcript)) return;
  const turns = transcript
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => ({ speaker: voice(s) ?? '', raw: s, text: spokenMeasures(normalized(s.replace(speakerLabel, ''))) }));
  const offer =
    /\b(?:use|install) (?:this|that|the|our|my) (?:box|roll|spool|reel) of (?:cat6 )?(?:wire|cable) (?:that )?(?:i|we) (?:already )?(?:bought|purchased|have|own)\b/;
  const leads = /\b(?:jumpers?|patch (?:leads?|cords?|cables?))\b/;
  const claims = turns.filter(
    ({ text }) =>
      offer.test(text) && jackTopic.test(text) && leads.test(text) && /\b(?:wall |face)?plates?\b/.test(text),
  );
  if (!claims.length) return;
  const claim = claims[0];
  const i = turns.indexOf(claim);
  const installer = turns[i + 1];
  const unsafeOffer =
    /\b(?:if|maybe|unless|assuming|might|instead|possibly|probably|wrong|too short|missing|damaged|broken|not enough|can't|won't|except|but)\b/;
  if (
    claims.length !== 1 ||
    !/^(?:owner|client|customer|homeowner|manager)$/.test(claim.speaker) ||
    !installer ||
    !/^(?:ben|installer|technician|integrator|pro[ -]?tech)$/.test(installer.speaker) ||
    unsafe.test(claim.raw + ' ' + installer.raw) ||
    unsafeOffer.test(claim.text + ' ' + installer.text) ||
    tentative.test(installer.text) ||
    cancelled.test(installer.text) ||
    !/\bcat6\b/.test(installer.text) ||
    !/\b(?:enough|sufficient|plenty)\b/.test(installer.text) ||
    !/\b(?:match(?:es)?|compatible|work together)\b/.test(installer.text)
  )
    return null;
  const accepted =
    /\b(?:we|i)(?:'ll| will) use (?:all )?your (?:stuff|parts|materials|supplies|equipment|kit) for all (\d+)(?: (?:runs|lines|drops|cables))?(?:,? including (?:the |your )?(?:jumpers|patch cords|patch cables|patch leads))?(?:[.!]|$)/.exec(
      installer.text,
    );
  const runs = Number(accepted?.[1]);
  const jacks = /\b(\d+) (?:little |data |cat6 |keystone )*jacks?\b/.exec(claim.text);
  if (!runs || !jacks || Number(jacks[1]) < runs) return null;
  const closing = turns.slice(i + 1).filter((t) => t.speaker === installer.speaker && /\blabor[ -]only\b/.test(t.text));
  if (closing.length !== 1 || unsafe.test(closing[0].raw) || tentative.test(closing[0].text)) return null;
  const count = /\blabor[ -]only (?:on|for) (?:all |the |those |these )*(\d+) (?:runs?|drops?|lines?|cables?)\b/.exec(
    closing[0].text,
  );
  if (Number(count?.[1]) !== runs) return null;
  for (const text of turns.slice(i).flatMap((t) => t.text.split(sentences))) {
    if (
      /\b(?:scratch that|never ?mind|hold off|cancel (?:that|it)|make (?:that|it)|don't use|do not use|can't use|use ours|not labor[ -]only|don't have|do not have|can't find)\b/.test(
        text,
      )
    )
      return null;
    if (
      /\b(?:labor[ -]only|stock|wire|cable|cat6a?|jacks?|plates?|parts|materials?|runs?|jumpers?|patch cords?|boxes|plugs?)\b/.test(
        text,
      ) &&
      (unsafeOffer.test(text) ||
        cancelled.test(text) ||
        /\b(?:order|supply|provide|sell|charge|replace|bring|extra|more|cat6a|not|no longer)\b/.test(text))
    )
      return null;
  }
  return runs;
}

export function ownerSuppliedDataCable(transcript: string, runs?: number): boolean {
  const all = ownerDataMaterials(transcript, runs);
  if (all) return all === 'confirmed';
  const supplied = ownerOutletSet(transcript);
  if (supplied !== undefined) return !!supplied && (runs === undefined || runs === supplied);
  return ownerDataStock(transcript) === 'confirmed';
}

// Only the accepted, priced delivery line can authorize a customer-facing
// delivery statement. Do not promise a missing, edited or provisional sale.
export function confirmedCableDelivery(
  plan: Pick<DraftPlan, 'lines'>,
  transcript: string,
): { boxes: number; fromStock: boolean } | undefined {
  const lines = plan.lines.filter((line) => sameFamily(line, 'data'));
  if (lines.length !== 1 || lines[0].system !== deliverySystem) return;
  const line = lines[0];
  const { delivery, fromStock } = cableStockAllocation(transcript);
  if (
    delivery &&
    equal(line.sku, dataStock[0]) &&
    line.productId &&
    !line.clientSupplied &&
    line.priceCents > 0 &&
    line.laborHoursPerUnit === 0 &&
    line.quantity === delivery.boxes &&
    line.room === delivery.room
  )
    return { boxes: delivery.boxes, fromStock: fromStock === true };
}

// A stock purchase can stand alone, including when another trade pulls it.
// This is only a reason to look up the catalog. It never authorizes a sale.
export function hasCablePackRequest(transcript: string) {
  return (
    transcript
      .split(sentences)
      .some((s) => packCandidate(s) && Object.values(topics).some((topic) => topic.test(normalized(s)))) ||
    cableStockAllocation(transcript).delivery !== undefined
  );
}

function acceptedPackQuestion(raw: string, quote: string) {
  const start = raw.indexOf(quote);
  if (start < 0 || start !== raw.lastIndexOf(quote)) return false;
  // Check adjacency on the original recording, including any redacted turns.
  // Allow one explanation about leftovers, never another question.
  const tail = raw.slice(start + quote.length, start + quote.length + 450).trimStart();
  const [first, second] = tail.split(sentences, 2);
  const response =
    /\b(?:leftover|remaining|excess|unused|surplus)\b/i.test(first) && !first.includes('?') ? second : first;
  if (!response || !cleanTranscript(response).length) return false;
  const requester = voice(raw.slice(raw.lastIndexOf('\n', start) + 1, start));
  const responder = voice(response);
  if (
    (requester && requester === responder) ||
    /^(?:installer|pro[ -]?tech|technician)$/.test(requester ?? '') ||
    /^(?:customer|owner|homeowner|client|builder|electrician)$/.test(responder ?? '')
  )
    return false;
  return /^(?:yes|sure|absolutely|correct|agreed|you got it|go ahead|let['’]s do that|we can do that)(?:,? (?:please|we can|do that|go ahead|we can do that))?[.!]?$/i.test(
    response.replace(speakerLabel, '').trim(),
  );
}

// A first-person promise to add stock needs both roles on the original
// recording. A placement instruction alone does not sell a whole box.
function acceptedPackOffer(raw: string, quote: string) {
  const at = raw.indexOf(quote);
  if (at < 0 || at !== raw.lastIndexOf(quote) || orderVeto(quote)) return false;
  const customer = /^(?:owner|homeowner|client|customer|manager)$/;
  const [seller, buyer = '', following = ''] = raw.slice(raw.lastIndexOf('\n', at) + 1).split(/\r?\n/, 3);
  if (
    !/^(?:installer|integrator|tech(?:nician)?|pro[ -]?tech|estimator)$/.test(voice(seller) ?? '') ||
    !customer.test(voice(buyer) ?? '') ||
    unsafe.test(seller) || tentative.test(seller) || cancelled.test(seller) ||
    seller.split(sentences).some((s) => !s.includes(quote) && packageAction.test(s))
  ) return false;
  const [reply, ...rest] = buyer.replace(speakerLabel, '').split(sentences);
  // A quick agreement can be followed by a correction to ownership.
  if (customer.test(voice(following) ?? '')) rest.push(...following.split(sentences));
  if (rest.some((s) => (packageName.test(s) || /\b(?:wire|cable)\b/i.test(s)) &&
      (orderVeto(s) || /\b(?:my|our) (?:wire|cable)\b/i.test(s)))) return false;
  return /^(?:yes|sure|great|agreed|sounds good|go ahead|let['’]s do that)(?:,? please)?[.!]?$/i.test(reply) &&
    !immediateVeto(rest[0] ?? following);
}

// undefined = no independent purchase. null = a request was made but cannot
// be priced safely. In the second case even a provisional box must be held.
function packOrder(raw: string, source: string[], kind: Kind, capacity: number, inventory: DraftLine[], rooms: string[]) {
  let order: { quote: string; count: number; spec: string } | undefined;
  const candidate = (s: string) => packCandidate(s) && topics[kind].test(normalized(s));
  const requests = source.filter(candidate);
  // Missing or redacted requests cannot justify a specific quantity or a
  // fallback purchase. Preserve the original proof for every quoted order.
  if (raw.split(sentences).filter(candidate).length !== requests.length) return null;
  for (const sentence of requests) {
    const quote = sentence.replace(speakerLabel, '');
    const spec = normalized(quote);
    let words = spokenMeasures(spec)
      .replace(/\b(\d) hundred\b/g, (_, n) => n + '00')
      .replace(/\bthousand\b/g, '1000')
      .replace(/^(?:(?:please|just|also|and|then|yes|okay|let's|i want you to|we want you to)[, ]+)+/, '');
    // A location can lead the instruction. Only remove a known room
    // name and never a conditional, negative or third-party clause.
    for (const room of rooms) {
      const prefix = 'under ' + spokenMeasures(normalized(room));
      if (words.startsWith(prefix + ' ') || words.startsWith(prefix + ', ')) {
        words = words.slice(prefix.length).replace(/^,? +/, '');
        break;
      }
    }
    const promise = /^(?:i|we)(?:'ll| will) (?=add |include |quote |put )/.exec(words);
    const document = /\b(?:on|in|to) (?:the |my |our |your )?(?:quote|order|estimate|proposal)\b/.test(words);
    if (promise) {
      // Outside an explicit quote, require transfer of the remaining
      // stock to the customer. Cable left in our truck isn't theirs.
      const handover = /\bleave (you )?the (?:excess|rest|surplus|remainder|leftovers|(?:unused|spare|leftover) (?:cable|wire))( (?:with|for) you)?\b/.exec(words);
      const transfer = handover && (handover[1] || handover[2]) &&
        (!words.startsWith('put ') || /\bon (?:there|it|that)\b/.test(words));
      if ((!document && !transfer) || !acceptedPackOffer(raw, quote)) return null;
      words = words.slice(promise[0].length);
    }
    const request =
      /^(?:(can|could|would|will) you (?:please )?)?(?:include|add|quote|order|supply|provide|bring|furnish|deliver|ship|put) (?:us |me )?(a|\d{1,3}) (?:full )?(?:\d{3,4}[ -]?(?:foot|ft|feet)[ -])?(?:box(?:es)?|spools?|rolls?|reels?)\b/.exec(
        words,
      );
    if (
      !request ||
      (/\bput\b/.test(words) && !promise && !document) ||
      decline.test(words.replace(/\b(?:electrician|contractor|builder) (?:will )?(?:pull|run|install)\w*\b/g, '')) ||
      customerStock.test(words) ||
      /\b(?:if|maybe|or|optional|per|unless|instead|plus|later|might|another|approximately|around|about|extra|more|additional)\b/.test(
        words,
      ) ||
      ((request[1] || words.includes('?')) && (!request[1] || !acceptedPackQuestion(raw, quote)))
    )
      return null;
    const count = request[2] === 'a' ? 1 : Number(request[2]);
    // A named brand may qualify the contents of a package. It must
    // match the stock actually chosen by the cable specification.
    const sku = selectWire(kind, spec, false);
    const product = inventory.find(p => equal(p.sku, sku ?? ''));
    const maker = product?.manufacturer?.trim().toLowerCase();
    const suffix = ' ' + words.slice(request[0].length).trim() + ' ';
    const contents = maker && maker.length >= 3 ? suffix.replace(' ' + maker + ' ', ' ') : suffix;
    if (!containsWire(kind, contents)) return null;
    const lengths = [...words.matchAll(/\b(\d+)[ -]?(?:ft\b|feet\b|foot\b|['′])/g)];
    if (
      !count ||
      (order && order.count !== count) ||
      (order && selectWire(kind, spec, false) !== selectWire(kind, order.spec, false)) ||
      lengths.some((m) => Number(m[1]) !== capacity) ||
      /\b(?:met(?:er|re)s?|yards?|partial|half)\b/.test(words) ||
      (words.match(/\b(?:box(?:es)?|rolls?|spools?|reels?)\b/g) ?? []).length > 1 ||
      Object.values(topics).filter((topic) => topic.test(spec)).length > 1
    )
      return null;
    order = { quote, count, spec };
  }
  if (!order) return;
  return packWithdrawn(raw, kind, order.quote) ? null : order;
}

function packWithdrawn(raw: string, kind: Kind, quote: string) {
  if (
    /\b(?:cancel|scratch|forget|skip|remove) (?:that|those|it|them)\b|\b(?:make (?:that|it)|change (?:that|it) to)\b.{0,35}\b(?:boxes|rolls|spools|reels)\b/i.test(
      raw.slice(raw.lastIndexOf(quote) + quote.length),
    )
  )
    return true;
  // Cancellations and ownership in private clauses still veto a purchase.
  return raw.split(/[.!?;\n]/).some((s) => {
    if (accessory.test(s)) return false;
    const clause = normalized(s);
    if (Object.entries(topics).some(([family, re]) => family !== kind && re.test(clause)) && !topics[kind].test(clause))
      return false;
    return (
      (packageName.test(s) || topics[kind].test(clause) || /\b(?:wire|cable|stock|order|materials?)\b/i.test(s)) &&
      (cancelled.test(s) ||
        customerStock.test(s) ||
        /\b(?:never mind|scratch|forget|no (?:more )?(?:boxes|rolls|wire|cable)|i (?:can|will) (?:supply|provide|buy)|(?:we|i) (?:have|own) (?:the |our |my )?(?:wire|cable|stock|boxes))\b/i.test(
          s,
        ))
    );
  });
}

function matchesPack(spec: string, kind: Kind, sku: string) {
  const grade = kind === 'data' ? /\bcat6a?\b/ : /\b\d{2}\/\d\b/;
  if (!grade.test(spec) || sku !== selectWire(kind, spec, false)) return false;
  const colors = spec.match(/\b(?:red|green|gray|grey|orange|purple|yellow|brown|pink|blue|black|white)\b/g) ?? [];
  const color = sku.endsWith('-BLK') ? 'black' : sku.endsWith('-BLU') ? 'blue' : 'white';
  return colors.every((c) => c === color);
}

// A room-specific order for different gauges cannot be reconciled as
// one cable type. Keep only independently verified stock, with a complete
// list in one offer and explicit approval of all the packages.
function separateSpeakerStock(
  raw: string, source: string[], inventory: DraftLine[], stock: DraftLine[], evidence: Proof[], capacity: number,
) {
  if (stock.length < 2 || new Set(stock.map(l => l.sku)).size !== stock.length) return false;
  const quotes = stock.map(l => evidence.find(e => e.lineKey === l.key)?.quote ?? '');
  if (quotes.some(q => !q || !source.includes(q) || raw.indexOf(q) < 0 || raw.indexOf(q) !== raw.lastIndexOf(q))) return false;
  const at = raw.indexOf(quotes[0]);
  const [offer, reply = '', next = ''] = raw.slice(raw.lastIndexOf('\n', at) + 1).split(/\r?\n/, 3);
  const seller = voice(offer), buyer = voice(reply);
  const anonymous = /^(?:speaker *\d{1,2}|[a-z])$/;
  if (!seller || !buyer || seller === buyer ||
      !((anonymous.test(seller) && anonymous.test(buyer)) ||
        (/^(?:installer|integrator|tech(?:nician)?|pro[ -]?tech|estimator)$/.test(seller) &&
         /^(?:owner|homeowner|client|customer|manager)$/.test(buyer)))) return false;
  if (!packageAction.test(offer) || unsafe.test(offer) || tentative.test(offer) || decline.test(offer) ||
      /\b(?:or|alternative|unless|our stock|from stock|partial|half)\b/i.test(offer) ||
      /\b(?:by the foot|per foot|cut footage only|time (?:and|&) materials)\b/i.test(raw)) return false;
  const [acceptance, ...rest] = reply.split(sentences);
  const decision = acceptance.replace(speakerLabel, '').replace(/^(?:(?:yes|okay|good|please|agreed|go ahead and)[, ]+)+/i, '');
  const handover = /^(?:leave|give) (?:me|us) (?:what['’]s left|the (?:rest|balance|remainder|excess|leftovers?|unused (?:wire|cable))) (?:from|of|on) /i;
  const confirmed = decision.replace(handover, '').replace(/^(?:include|supply|deliver|order|add) /i, '');
  // A buyer can revise the whole set, one package, or its ownership
  // without repeating the gauge. Never keep the old grouped purchase.
  const changed = (s: string) => {
    if (immediateVeto(s) || /\b(?:my|our|your) (?:own |spare )?(?:materials?|wires?|cables?|rolls?|reels?|spools?|boxes)\b/i.test(s))
      return true;
    // A new billing basis requires review even when both full packages
    // are physically delivered. Keep unrelated equipment decisions apart.
    if (/\b(?:charge|bill|pay)\b/i.test(s) && /\b(?:actual\w*|only|just|footage|length|used|pull\w*)\b/i.test(s)) return true;
    const packageRef = packageName.test(s) ||
      /\b(?:them|those|these|ones?|both|either|neither|first|second|last|other)\b(?=$|[.,!? ]*$| (?:one|ones|instead|separately|for|on|to|from|off|are|is|as|a|the|only|out)\b)/i.test(s);
    const materialRef = /\b(?:gauge|wires?|cables?|quantit(?:y|ies)|counts?|stock|lengths?|footage|remainder)\b/i.test(s);
    const revision = /\b(?:separate(?:ly)?|alternative|upgrade|revis\w*|change|switch|swap|make|double|increase|reduce|instead|meant|ours|mine)\b/i.test(s);
    return (packageRef && orderVeto(s)) || ((packageRef || materialRef) && revision);
  };
  if (confirmed === decision || unsafe.test(acceptance) || changed(acceptance) || !cleanTranscript(acceptance).length ||
      !/^(?:both|all) (?:the )?(?:full )?(?:reels|spools|boxes|rolls)\b/i.test(confirmed) ||
      (/\bboth\b/i.test(acceptance) && stock.reduce((n,l) => n + l.quantity,0) !== 2) ||
      rest.some(changed) || changed(next.split(sentences, 1)[0]) || packWithdrawn(raw, 'speaker', offer)) return false;
  const orders = raw.split(sentences).filter(s => packageName.test(s) && Object.values(topics).some(t => t.test(normalized(s))));
  if (orders.length !== stock.length || orders.some(s => !quotes.some(q => s.includes(q)))) return false;

  return stock.every((line,index) => {
    const quote = quotes[index];
    if (!/^L\d+$/.test(line.key) || !line.productId || line.priceCents <= 0 || line.clientSupplied ||
        laborOnlyRoom(raw, line.room) || !offer.includes(quote) || !matchesPack(normalized(quote), 'speaker', line.sku)) return false;
    const [product, other] = inventory.filter(p => equal(p.sku,line.sku));
    if (!product || other || product.productId !== line.productId || product.priceCents !== line.priceCents || product.clientSupplied) return false;
    const words = spokenMeasures(normalized(quote)).replace(/\b(\d)[ -]hundred\b/g, (_, n) => n + '00');
    const counts = [...words.matchAll(/\b(a|\d+) (?:full )?(?:(\d+)[ -]?(?:ft|foot|feet) )?(?:box(?:es)?|rolls?|spools?|reels?)\b/g)];
    if (!counts.length || Number(counts[0][2]) !== capacity ||
        counts.some(m => (m[1] === 'a' ? 1 : Number(m[1])) !== line.quantity)) return false;
    const contents = ' ' + words.slice(counts[0].index! + counts[0][0].length).trim() + ' ';
    const maker = product.manufacturer.trim().toLowerCase();
    if (!containsWire('speaker',maker ? contents.replace(' '+maker+' ',' ') : contents)) return false;
    // Accept a shortened destination only when unique among these orders.
    const context = offer.slice(0, offer.indexOf(quote) + quote.length).split(sentences).slice(-2).reverse()
      .map(s => ' '+s.toLowerCase().replace(/[^a-z0-9-]+/g, ' ')+' ');
    const assignment = context.find(s => stock.some(l => s.includes(' '+l.room.toLowerCase().trim()+' ')));
    const full = line.room.trim().toLowerCase();
    if (!full) return false;
    if (assignment) return assignment.includes(' '+full+' ');
    const room = full.split(' ').at(-1)!;
    return room.length >= 3 && !/^(?:room|floor|area|zone)$/.test(room) &&
      stock.filter(l => l.room.toLowerCase().split(' ').at(-1)===room).length === 1 &&
      context.some(s => s.includes(' '+room+' '));
  });
}

// A box size, number of outlets, trench length or longest path isn't a takeoff.
// Accept a single explicit aggregate or a stated minimum number of stock units.
function stockUnits(sentences: string[], kind: Kind, capacity: number, purchase?: number) {
  const totals = new Set<number>();
  const packs = new Set<number>(purchase ? [purchase] : []);
  let minimum = 1;
  for (const s of sentences) {
    if (decline.test(s) || tentative.test(s) || /\b(?:each|per|apiece|longest|trench|between|or|up to)\b/.test(s))
      continue;
    const over = /\bmore than (?:a|one|1) (?:box|spool|roll|reel) of\b/.exec(s);
    if (over && containsWire(kind, s.slice(over.index + over[0].length))) minimum = 2;
    const requested =
      /\b(?:need|include|order|supply|use|bring|allow for) (a|one|two|three|four|five|six|\d{1,2}) (?:full )?(?:box(?:es)?|spools?|rolls?|reels?) of\b/.exec(
        s,
      );
    if (requested && containsWire(kind, s.slice(requested.index + requested[0].length))) {
      const n = ['a', 'one', 'two', 'three', 'four', 'five', 'six'].indexOf(requested[1]);
      packs.add(n < 0 ? Number(requested[1]) : Math.max(1, n));
    }
    const feet = [...s.matchAll(/\b(\d{1,5})\s*(?:feet|ft)\b/g)];
    if (
      feet.length === 1 &&
      /\b(?:total\w*|altogether|all in|combined)\b/.test(s) &&
      !/\b(?:box(?:es)?|spools?|rolls?|reels?)\b/.test(s)
    ) {
      totals.add(Number(feet[0][1]));
    }
  }
  if (totals.size > 1 || packs.size > 1) return;
  const footage = [...totals][0];
  const stated = [...packs][0];
  const units = purchase ?? (footage ? Math.ceil(footage / capacity) : (stated ?? minimum));
  if (footage === 0 || units < minimum || (stated && stated !== units) || footage > units * capacity) return;
  return { units, footage, packs: stated, minimum: !footage && !stated };
}

// Only an explicit length per cable, including the loops, supports a cut
// total. Return null for conflicting measurements and undefined for no claim.
function measuredCut(route: PrewireRoute, source: string[], raw: string) {
  const { evidence } = route;
  if (!/\bcat6\b/.test(normalized(evidence))) return;
  const i = source.findIndex((s) => s.includes(evidence));
  if (i < 0 || !/\b(?:same (?:path|route|pull)|together|side by side)\b/i.test(source[i])) return;
  const value = /\b(?:ft|feet)\b/i.test(source[i]) ? source[i] : (source[i + 1] ?? '');
  if (!/\b(?:ft|feet)\b/i.test(value) || !/\b(?:each|apiece|per (?:run|cable|line))\b/i.test(value)) return;
  const count = /\b(\d+) (?:separate |new )?cat6 (?:cables?|lines?|runs?|drops?)\b/.exec(
    spokenMeasures(normalized(evidence)),
  );
  if (
    raw.indexOf(evidence) !== raw.lastIndexOf(evidence) ||
    (value !== source[i] && !raw.includes(source[i] + ' ' + value)) ||
    (count && Number(count[1]) !== quantity(route)) ||
    (!count && route.provisional) ||
    decline.test(value) ||
    tentative.test(value) ||
    /\b(?:or|about|around|roughly|approximately|between|up to|at least|hundred|thousand|without|excluding|plus|trench|conduit|hdmi|speaker|alarm|patch cord)\b|\d[.,-]\d/i.test(
      value,
    ) ||
    !/\b(?:including|with|includes?) (?:the )?(?:service loops?|slack)\b/i.test(value)
  )
    return null;
  const lengths = [...spokenMeasures(value).matchAll(/\b(\d{1,3})\s*(?:ft|feet)\b/g)];
  if (lengths.length !== 1) return null;
  if (
    source
      .slice(i + 1)
      .some(
        (s) =>
          s !== value &&
          /\b(?:ft|feet)\b/i.test(s) &&
          /\b(?:each|apiece|per (?:run|cable|line)|instead|actually|correction)\b/i.test(s),
      )
  )
    return null;
  return Number(lengths[0][1]);
}

// A spare punch-down port terminates the closet end. It is not a second
// purchased keystone. Require a retained panel and enough stated positions.
function retainedPorts(source: string[], runs: number) {
  return source.some((s, i) => {
    if (!/\bpunch[ -]?down\b/i.test(s) || tentative.test(s) || cancelled.test(s)) return false;
    const ports = /\b(\d+) (?:spare|unused|open|available) (?:cat6 )?ports?\b/.exec(spokenMeasures(normalized(s)));
    const context = source.slice(Math.max(0, i - 4), i + 1).join(' ');
    return (
      !!ports &&
      Number(ports[1]) >= runs &&
      panelTopic.test(context) &&
      /\b(?:ours|staying|existing|keep|reuse|retain|already have|in place)\b/i.test(context)
    );
  });
}

/** Only augment a verified estimate. The transcript supports scope and material
 * selection. The local catalog supplies every sale unit, price and labor field. */
export function addInstallationMaterials(
  plan: DraftPlan,
  inventory: DraftLine[],
  transcript: string,
  evidence: Proof[],
  requirements: Requirement[] = [],
): void {
  const source = cleanTranscript(transcript).filter((s) => !unsafe.test(s));
  const fullText = source.join(' ');
  const verified = (quote: string) =>
    quote.length >= 4 && quote.length <= 400 && !unsafe.test(quote) && fullText.includes(quote);
  const review = (detail: string) => {
    const q = 'Design review · ' + detail;
    if (!plan.openQuestions.includes(q)) plan.openQuestions.push(q);
    plan.finished = false;
  };
  const withSku = (...skus: string[]) => plan.lines.filter((l) => skus.some((s) => equal(l.sku, s)));
  const remove = (line: DraftLine) => {
    plan.lines = plan.lines.filter((l) => l !== line);
    for (let i = evidence.length - 1; i >= 0; i--) if (evidence[i].lineKey === line.key) evidence.splice(i, 1);
  };
  const add = (sku: string, n: number, room: string, system: string, quote: string) => {
    if (withSku(sku).length) return;
    const matches = inventory.filter((l) => equal(l.sku, sku));
    const product = matches[0];
    if (
      matches.length !== 1 ||
      !product.productId ||
      product.clientSupplied ||
      !Number.isSafeInteger(product.priceCents) ||
      product.priceCents <= 0 ||
      !Number.isFinite(product.laborHoursPerUnit) ||
      product.laborHoursPerUnit < 0
    ) {
      review('Verify a unique active priced catalog entry for ' + sku + '.');
      return;
    }
    if (
      !verified(quote) ||
      !room.trim() ||
      unsafe.test(room) ||
      laborOnlyRoom(transcript, room) ||
      !Number.isSafeInteger(n) ||
      n < 1 ||
      n > 999 ||
      plan.lines.length >= 100 ||
      plan.lines.some((l) => l.productId === product.productId)
    ) {
      review('Confirm scope, location and count before adding ' + sku + '.');
      return;
    }
    let id = 1;
    while (plan.lines.some((l) => l.key === 'M' + id)) id++;
    const key = 'M' + id;
    plan.lines.push({ ...product, key, quantity: n, room, system });
    if (!plan.rooms.includes(room)) plan.rooms.push(room);
    evidence.push({ lineKey: key, quote });
  };
  const allowance = () =>
    plan.lines.filter((l) => equal(l.sku, parts) || /\bparts (?:and|&) materials\b/i.test(l.name));
  const work = installationWork(plan, transcript);
  const equipment = work.lines.filter(
    (l) => !materialSkus.some((s) => equal(s, l.sku)) && !l.clientSupplied && l.priceCents > 0,
  );
  const installationProof = evidence.filter(
    (e) => equipment.some((l) => l.key === e.lineKey) && verified(e.quote) && !decline.test(e.quote),
  );
  // A transfer or a repair alone doesn't create a project allowance. Check
  // for a distinct, verified expansion across rooms before treating it as one.
  const takeover =
    /\b(?:takeover|take over (?:the |our |this )?(?:existing )?system|repair (?:the|our|this) (?:existing )?system)\b/i.test(
      transcript,
    );
  const expansion =
    new Set(equipment.map((l) => l.room.toLowerCase())).size > 1 &&
    installationProof.some(
      (e) =>
        /\b(?:add(?:ing)?|install|put|fit) (?:an? |one )?(?:new|additional|another|second)\b/i.test(e.quote) &&
        !tentative.test(e.quote),
    );
  const allMaterials = ownerDataMaterials(transcript);
  const suppliedMaterials =
    allMaterials !== undefined ||
    suppliedEquipmentOnly(transcript) ||
    /\b(?:client|builder|electrician) (?:will )?(?:provide|suppl)\w* all (?:the )?materials\b/i.test(transcript);
  const noInstallation = work.supply || suppliedMaterials;
  const exception =
    noInstallation ||
    (takeover && !expansion) ||
    (suppliedIncidentals(transcript) &&
      !plan.prewire?.some((r) => r.status === 'new' || r.status === 'unknown') &&
      !wiringDemand(plan, transcript).provisional) ||
    /\b(?:change[ -]order|design[ -](?:fee|only)|service (?:call|visit|only)|repairs?[ -](?:only|visit)|takeover[ -]only|troubleshoot(?:ing)? only|time (?:and|&) materials|no (?:extra )?parts|(?:skip|remove|exclude) (?:the )?(?:extra )?(?:parts|materials) allowance)\b/i.test(
      transcript,
    );
  if (exception) {
    for (const l of allowance()) if (/^[LDM]\d+$/.test(l.key) && l.priceCents > 0) remove(l);
  }
  const kit = noInstallation ? ownerOutletSet(transcript) : undefined;
  if (kit !== undefined || allMaterials) {
    const incoming = (plan.prewire ?? []).filter((r) => routeCableType(r) === 'data' && r.status === 'new');
    const count = incoming.reduce((n, r) => n + quantity(r), 0);
    const accepted =
      count > 0 &&
      incoming.every((r) => !r.provisional && quantity(r) > 0 && verified(r.evidence)) &&
      (allMaterials ? ownerDataMaterials(transcript, count) === 'confirmed' : count === kit);
    for (const l of plan.lines) {
      if (!/^[LDM]\d+$/.test(l.key) || l.clientSupplied || l.priceCents <= 0) continue;
      if (
        sameFamily(l, 'data') ||
        (allMaterials &&
          /\b(?:wall plates?|faceplates?|keystones?|patch cords?|patch cables?|data jacks?|low[ -]voltage rings?|cable (?:supports?|labels?|ties)|hook and loop|mounting screws?|fasteners?)\b/i.test(
            l.name,
          )) ||
        [...cords, jacks].some((sku) => equal(sku, l.sku)) ||
        /\b(?:(?:data|keystone|cat ?6|rj-?45) (?:wall plates?|jacks?|plugs?|patch cords?)|(?:one|two|1|2)[ -]port wall plates?)\b/i.test(
          l.name,
        )
      )
        remove(l);
    }
    if (accepted && allMaterials) {
      const takeoff =
        'Design review · Measure ' +
        count +
        ' data runs and service loops. Verify cable rating and stock quantity before quoting.';
      plan.openQuestions = plan.openQuestions.filter((q) => q !== takeoff);
    }
    review(
      accepted
        ? 'Verify the usable cable length, jacket rating and compatibility of the customer’s jacks, plates and patch leads.'
        : 'Confirm the customer-supplied cable and outlet parts for each run before pricing materials.',
    );
  }
  if (noInstallation) {
    for (const l of withSku(...materialSkus)) {
      if (allMaterials && (l.clientSupplied || sameFamily(l, 'speaker') || sameFamily(l, 'alarm'))) continue;
      if (/^[DM]\d+$/.test(l.key) && l.priceCents > 0) remove(l);
    }
    if (!hasCablePackRequest(transcript)) return;
  }
  const piece = installationStockCut(transcript);
  if (!source.length && piece === undefined) return;

  // Raw clauses are negative evidence only. A price or private comment in
  // the same sentence as a cancellation cannot erase that cancellation.
  const vetoes = transcript
    .split(/[.!?;\n]|\bbut\b/i)
    .filter(
      (s) =>
        cancelled.test(s) ||
        customerStock.test(s) ||
        ((jackTopic.test(s) || cordTopic.test(s)) && packageName.test(s) && possessedPack.test(spokenMeasures(s))),
    )
    .map(normalized);
  const named = (s: string, room: string) =>
    !!room && (' ' + s.replace(/\W+/g, ' ') + ' ').includes(' ' + room.toLowerCase().replace(/\W+/g, ' ') + ' ');
  const globalVetoes = vetoes.filter((s) => !plan.prewire?.some((r) => named(s, r.room)));
  const wireVeto = (s: string, kind: Kind) =>
    (topics[kind].test(s) || (kind === 'alarm' && openingCable.test(s))) && !jackTopic.test(s) && !cordTopic.test(s);
  const delegated = requirements.filter((r) => r.role === 'dataWire' && r.state !== 'include');
  const dataBlocked = delegated.some(
    (r) => /^(?:whole (?:home|house|project)|project|site|all)$/i.test(r.room) && !cordTopic.test(r.anchor ?? ''),
  );
  const alarmProof = new Map<PrewireRoute, string>();
  for (const route of plan.prewire ?? []) {
    if (route.status !== 'new' || !verified(route.evidence)) continue;
    const proof = openingWireProof(route, source, transcript);
    if (proof) alarmProof.set(route, proof);
  }
  const stockKind = (r: PrewireRoute) => (alarmProof.has(r) ? 'alarm' : routeCableType(r));
  const supplied = (r: PrewireRoute) => {
    const kind = stockKind(r);
    if (
      laborOnlyRoom(transcript, r.room) ||
      (kind === 'data' && delegated.some((d) => equal(d.room, r.room) && !cordTopic.test(d.anchor ?? '')))
    )
      return true;
    return (
      (kind === 'data' || kind === 'alarm' || kind === 'speaker') &&
      vetoes.some((s) => wireVeto(s, kind) && named(s, r.room))
    );
  };
  const rows = (plan.prewire ?? []).filter(
    (r) =>
      r.status === 'new' &&
      r.locations &&
      r.cablesPerLocation &&
      Number.isSafeInteger(quantity(r)) &&
      quantity(r) > 0 &&
      verified(r.evidence) &&
      !supplied(r),
  );
  const group = (kind: Kind) => rows.filter((r) => stockKind(r) === kind);
  const data = group('data');
  // Match the wiring planner's companion device allowances only when at
  // least one pull was actually verified. A device list isn't a cable order.
  const counted = { ...plan, prewire: plan.prewire?.filter((r) => r.status !== 'new' || rows.includes(r)) };
  const networkRuns = data.length ? wiringDemand(counted, transcript).networkRuns : 0;
  const outlet =
    data.length === 1 &&
    data[0].endpoint === 'data' &&
    data[0].locations === 1 &&
    quantity(data[0]) === networkRuns &&
    data[0].room.trim() &&
    !unsafe.test(data[0].room)
      ? data[0]
      : undefined;
  const cut = outlet && measuredCut(outlet, source, transcript);
  const speakers = group('speaker').length
    ? plannedRoutes({ ...counted, lines: work.lines }, transcript, [], () => {}).filter(
        (r) => r.status === 'new' && routeCableType(r) === 'speaker',
      )
    : [];
  const rack = requirements.find(
    (r) =>
      r.role === 'rack' &&
      ['include', 'existing'].includes(r.state) &&
      r.anchor &&
      verified(r.anchor) &&
      !unsafe.test(r.room) &&
      source.some((s) => s.toLowerCase().includes(r.room.toLowerCase())),
  );
  const landing = fullText.match(/\b(?:utility|equipment|server|network) (?:room|closet)\b/i)?.[0];
  const central =
    withSku(...panels, bracket)[0]?.room ||
    rack?.room ||
    plan.lines.find((l) => /^(?:USW-|UDM-|AN-\d+-(?:SW|RT)|WB-800-|SR-WM)/i.test(l.sku))?.room ||
    (landing && (plan.rooms.find((room) => equal(room, landing)) || landing.replace(/\b\w/g, (c) => c.toUpperCase())));
  const audioHead = plan.lines.find((l) => /^(?:Sonos-Amp|4S-AMPLTIUS1BLK|PROA\d+)/i.test(l.sku))?.room;
  const placeholder = /^(?:equipment location|whole (?:home|house)|project|site|all)$/i;
  const destinations = plan.rooms.filter((room) => !placeholder.test(room));
  const baseRoom =
    [central, audioHead, destinations.length === 1 ? destinations[0] : '', rows[0]?.room].find(
      (room) => room && !laborOnlyRoom(transcript, room),
    ) || 'Equipment Location';
  // The earlier network compiler can only identify the default landing
  // point. A verified passive panel or a sole room gives us the actual one.
  if (rows.length && !placeholder.test(baseRoom)) {
    for (const l of withSku(dataStock[0], parts)) {
      if (!/^D\d+$/.test(l.key) || !placeholder.test(l.room) || l.priceCents <= 0) continue;
      const previous = l.room;
      l.room = baseRoom;
      if (!plan.rooms.includes(baseRoom)) plan.rooms.push(baseRoom);
      if (!plan.lines.some((line) => line.room === previous) && !plan.labor.some((line) => line.room === previous))
        plan.rooms = plan.rooms.filter((r) => r !== previous);
    }
  }
  const clauses = source.flatMap((s) => s.split(/;\s*|\bbut\b/i).map((s) => s.trim()));
  const vetoed = (topic: RegExp) => vetoes.some((s) => topic.test(s));
  const held = (topic: RegExp) => vetoed(topic) || clauses.some((s) => topic.test(normalized(s)) && decline.test(s));
  for (const [pattern, skus] of [
    [panelTopic, panels],
    [cordTopic, cords],
    [jackTopic, [jacks]],
    [brushTopic, [brush]],
  ] as const) {
    if (vetoed(pattern)) {
      for (const line of withSku(...skus)) if (/^[LDM]\d+$/.test(line.key) && line.priceCents > 0) remove(line);
    }
  }
  const approved = (topic: RegExp) => {
    if (held(topic)) return;
    return source.find(
      (s, i) =>
        topic.test(s) &&
        !s.endsWith('?') &&
        !decline.test(s) &&
        ((ordered.test(s) && !tentative.test(s)) ||
          source.slice(i + 1, i + 4).some((a) => /\b(?:do that|let['’]s do|go ahead)\b/i.test(a) && !decline.test(a))),
    );
  };
  // Only ungroup thousands immediately attached to a length. Never parse a
  // price as a dimension or use a rewritten statement as a source citation.
  const ungroupLength = (s: string) => s.replace(/\b(\d{1,2}),(\d{3})(?=[ -]?(?:ft|feet|foot)\b)/gi, '$1$2');
  const lengths = ungroupLength(transcript);
  const lengthProof = lengths === transcript ? clauses : cleanTranscript(lengths).filter((s) => !unsafe.test(s));
  const specs = lengthProof.map(normalized);
  // A scoped cancellation of a spare wire is not a blanket stock veto.
  // Keep any third-party cable ownership independent from termination work.
  const allWireSupplied = globalVetoes.some(
    (s) =>
      !Object.values(topics).some((re) => re.test(s)) &&
      ((customerStock.test(s) &&
        /\b(?:(?:suppl\w*|provid\w*|bring\w*|buy\w*|have|got|own\w*) (?:all |the |our |bulk |their )*(?:cables?|wires?|cabling|wiring)|(?:cables?|wires?|cabling|wiring) (?:is |are |will be )?(?:provided|supplied) by)\b/.test(
          s,
        )) ||
        /\b(?:all (?:the )?|no new |skip (?:the )?|do not (?:run|pull) )(?:wires?|cabling|wiring|cables?)\s*$/.test(s)),
  );
  // The design pass runs before materials. Retire only its exact placeholders
  // for settled stock. Keep the physical rating and reach checks on the job.
  const settledDataStock = (purchased?: DraftLine) => {
    const measure = 'Design review · Measure ' + networkRuns + ' data runs and service loops.';
    const oldTakeoff = measure + ' Verify cable rating and stock quantity before quoting.';
    const existingPacks = new Set(
      delegated
        .filter(
          (r) =>
            r.state === 'existing' &&
            r.anchor &&
            verified(r.anchor) &&
            packageName.test(r.anchor) &&
            topics.data.test(normalized(r.anchor)) &&
            !accessory.test(r.anchor),
        )
        .map(
          (r) => 'Verify existing or separately supplied dataWire in ' + r.room + ' and any contracted installation labor.',
        ),
    );
    plan.openQuestions = plan.openQuestions.flatMap((q) => {
      if (purchased && q === 'Design review · Verify application of ' + purchased.name + ' before adding it.') return [];
      if (!purchased && networkRuns && existingPacks.has(q)) return [];
      if (networkRuns && q === oldTakeoff)
        return [measure + ' Check the rating and usable length of the ' + (purchased ? 'ordered' : 'customer’s') + ' cable.'];
      return [q];
    });
  };
  const allocation = cableStockAllocation(transcript);
  let dataSku: string | undefined;
  for (const kind of ['data', 'speaker', 'alarm'] as const) {
    const capacity = kind === 'data' ? 1000 : 500;
    const purchase = packOrder(transcript, source, kind, capacity, inventory, [...plan.rooms, baseRoom]);
    const delivery = kind === 'data' ? allocation.delivery : undefined;
    if (noInstallation && purchase === undefined && delivery === undefined) continue;
    const routes = group(kind);
    const runs =
      kind === 'data' ? networkRuns : (kind === 'speaker' ? speakers : routes).reduce((n, r) => n + quantity(r), 0);
    const material = specs.filter(
      (s) =>
        topics[kind].test(s) &&
        (!/\b(?:patch cord|patch cable|keystone|jack)s?\b/.test(s) ||
          /\b(?:pull|run|route|drops?|lines?|wiring)\b/.test(s)),
    );
    const spec = [purchase?.spec, ...material.filter((s) => !decline.test(s))].filter(Boolean).join(' ');
    const stock = plan.lines.filter((l) => sameFamily(l, kind));
    const provisional = stock.find((l) => /^D\d+$/.test(l.key) && equal(l.sku, dataStock[0]));
    const dropGenerated = () => {
      for (const line of stock)
        if (/^[LDM]\d+$/.test(line.key) && line.priceCents > 0 && !line.clientSupplied) remove(line);
    };
    const ownership = kind === 'data' && ownerDataStock(transcript);
    if (ownership) {
      dropGenerated();
      if (ownership === 'uncertain' || delivery || purchase || stock.some((l) => plan.lines.includes(l) && l.priceCents > 0))
        review('Confirm the data cable order, quantity and supplier before charging for whole boxes.');
      else settledDataStock();
      continue;
    }
    const excluded =
      suppliedMaterials ||
      allWireSupplied ||
      (kind === 'data' && dataBlocked && ((!purchase && !delivery) || delegated.some((r) => r.state !== 'others'))) ||
      (!purchase && !delivery && !runs && plan.prewire?.some((r) => stockKind(r) === kind && supplied(r))) ||
      globalVetoes.some((s) => wireVeto(s, kind));
    if (excluded) {
      dropGenerated();
      if (runs)
        review(
          'Confirm responsibility for ' +
            kind +
            ' cable. Allow only contracted terminations and testing on supplied wiring.',
        );
      continue;
    }
    // Never infer a sale of the container from the installer's cut.
    // Limit a definite measurement to its single corroborated new run.
    // Independent approved deliveries retain their own proof and price.
    if (kind === 'data' && piece !== undefined && delivery === undefined) {
      dropGenerated();
      const route = data[0];
      if (
        piece &&
        verified(piece.quote) &&
        purchase === undefined &&
        data.length === 1 &&
        quantity(route) === 1 &&
        !route.provisional &&
        (piece.quote.includes(route.evidence) || route.evidence.includes(piece.quote))
      ) {
        if (runs === 1) {
          plan.openQuestions = plan.openQuestions.filter(
            (q) =>
              q !==
              'Design review · Measure 1 data runs and service loops. Verify cable rating and stock quantity before quoting.',
          );
        }
        review(
          'Confirm the jacket rating, service loop and billing unit for the ' +
            piece.feet +
            ' ft Cat 6 cut before pricing.',
        );
      } else {
        review('Confirm the Cat 6 cut length, stock source and billing unit before pricing any cable.');
      }
      continue;
    }
    // An unopened delivery is not an allowance for installation. Resolve it
    // independently of every route, length and provisional stock quantity.
    if (kind === 'data' && (delivery !== undefined || (allocation.fromStock !== undefined && purchase === undefined))) {
      dropGenerated();
      const other = stock.some((l) => plan.lines.includes(l) || !equal(l.sku, dataStock[0]));
      if (
        other ||
        delivery === null ||
        (delivery &&
          (!verified(delivery.quote) ||
            (!verified(delivery.product) && !lengthProof.some((s) => s.includes(ungroupLength(delivery.product)))) ||
            purchase))
      ) {
        review('Confirm the separate cable delivery, quantity and specification before charging for unopened stock.');
      } else if (delivery) {
        add(dataStock[0], delivery.boxes, delivery.room, deliverySystem, delivery.quote);
        const item = withSku(dataStock[0])[0];
        if (item) {
          item.laborHoursPerUnit = 0;
          plan.openQuestions = plan.openQuestions.filter(
            (q) => q !== 'Design review · Verify application of ' + item.name + ' before adding it.',
          );
          if (delivery.riser && !/\b(?:riser|cmr)\b/i.test(item.name + ' ' + item.model))
            review('Verify the riser marking on the unopened Cat 6 cable before delivery.');
        }
      }
      if (runs || allocation.fromStock !== undefined) {
        plan.openQuestions = plan.openQuestions.filter(
          (q) =>
            q !== 'Design review · Measure ' + runs + ' data runs and service loops. Verify cable rating and stock quantity before quoting.',
        );
        review(
          allocation.fromStock
            ? 'Confirm how to bill cut cable from our stock after checking the jacket and measuring the runs with service loops.'
            : 'Confirm the source, measured length and billing unit for the installed cable separately from any delivery.',
        );
      }
      continue;
    }
    // Taking the cable for a pull from an available spool is not an
    // order for a new box. Keep independent sales and the actual pull.
    if (kind === 'data' && purchase === undefined && source.some(s =>
      stockSource.test(s) && topics.data.test(normalized(s)) &&
      /\b(?:pull|run|route|fish)(?:ing)?\b/i.test(s) && !/\b(?:patch|hdmi|cord|tv box|cable box)\b/i.test(s) &&
      (plan.prewire ?? []).some(r => r.status !== 'reuse' && stockKind(r) === 'data' && verified(r.evidence) &&
        (r.evidence.includes(s) || s.includes(r.evidence))))) {
      dropGenerated();
      const pending = 'Design review · Measure ' + networkRuns +
        ' data runs and service loops. Verify cable rating and stock quantity before quoting.';
      plan.openQuestions = plan.openQuestions.filter(q => q !== pending);
      review('Check the available cable length and jacket rating. Price only any additional cable needed for the new runs.');
      continue;
    }
    if (kind === 'speaker' && separateSpeakerStock(transcript, source, inventory, stock, evidence, capacity)) {
      for (const line of stock) line.laborHoursPerUnit = 0;
      continue;
    }
    if (purchase === null) {
      dropGenerated();
      review('Confirm the ' + kind + ' cable order, quantity and supplier before charging for whole boxes.');
      continue;
    }
    if (!runs && !purchase) continue;
    if (!spec && !routes.some((r) => /\b(?:cables?|wiring|wire|pre[ -]?wire|drops?|lines?)\b/i.test(r.evidence))) {
      if (provisional) remove(provisional);
      review('Verify the scope and cable type for ' + kind + ' runs before selecting stock.');
      continue;
    }
    const outside = routes.some((r) =>
      /\b(?:outdoors?|exterior|patio|garden|yard|pergola|porch|pool|buried|underground)\b/i.test(
        r.room + ' ' + r.evidence,
      ),
    );
    const sku = selectWire(kind, spec, outside);
    const units = stockUnits(material, kind, capacity, purchase?.count);
    const selected = inventory.find(p => equal(p.sku, sku ?? ''));
    const described = (model: string) => {
      if (!purchase || !selected || !sku) return false;
      const words = (s: string): string[] => normalized(s).match(/[a-z0-9]+/g) ?? [];
      const color = sku.endsWith('-BLK') ? 'black' : sku.endsWith('-BLU') ? 'blue' : 'white';
      const label = words([selected.manufacturer, selected.name, selected.model, color].join(' '));
      const terms = words(model);
      const order = words(purchase.spec);
      return terms.some(t => /^cat6a?$/.test(t)) && terms.every(t => label.includes(t) && order.includes(t));
    };
    const customData =
      kind === 'data' &&
      requirements.some(
        (r) =>
          r.role === 'dataWire' &&
          r.state === 'include' &&
          r.model &&
          !equal(r.model, sku ?? '') &&
          !/^cat ?6$/i.test(r.model) && !described(r.model),
      );
    if (kind === 'data' && outlet && cut !== undefined && sku === dataStock[0] && !customData) {
      const total = cut ? cut * runs : 0;
      const conflict =
        !total || !units || (units.footage && units.footage !== total) || (units.packs && units.packs * 1000 < total);
      if (conflict || !units?.packs) {
        if (purchase) dropGenerated();
        else
          for (const line of stock)
            if (/^[LDM]\d+$/.test(line.key) && equal(line.sku, sku) && line.priceCents > 0) remove(line);
        const lengths = runs + ' × ' + cut + ' ft including service loops';
        review(
          conflict
            ? 'Verify individual cut lengths, service loops and stock allocation before pricing data cable.'
            : 'Verify ' +
                total +
                ' ft of Cat 6 for ' +
                outlet.room +
                ' (' +
                lengths +
                '). Confirm jacket rating and how to bill cut cable before charging for a full box.',
        );
        continue;
      }
    }
    if (
      !sku ||
      !units ||
      customData ||
      (purchase && !matchesPack(purchase.spec, kind, sku)) ||
      /\b(?:(?:bill|charge)(?:ed|d)? (?:by (?:the )?foot|per foot)|cut footage only|time (?:and|&) materials)\b/i.test(
        transcript,
      )
    ) {
      if (purchase) dropGenerated();
      else if (provisional) remove(provisional);
      review(
        'Confirm ' +
          kind +
          ' cable type, rating and billing unit' +
          (runs ? ' for ' + runs + ' runs' : '') +
          ' before pricing.',
      );
      continue;
    }
    if (kind === 'data') dataSku = sku;
    const system = kind === 'data' ? 'Network Prewire' : kind === 'speaker' ? 'Audio Prewire' : 'Alarm Prewire';
    if (purchase) {
      // Replace the reader and design compiler's provisional quantities
      // together, tracing the one sale back to the spoken stock order.
      const existing = stock.find((l) => equal(l.sku, sku) && !l.clientSupplied && !/^D\d+$/.test(l.key));
      dropGenerated();
      if (stock.some((l) => plan.lines.includes(l) || (l !== provisional && !equal(l.sku, sku)))) {
        review('Reconcile the requested ' + kind + ' cable with existing stock before quoting.');
        continue;
      }
      add(sku, purchase.count, existing?.room || baseRoom, existing?.system || system, purchase.quote);
      const purchased = withSku(sku)[0];
      if (purchased) {
        purchased.laborHoursPerUnit = 0;
        if (kind === 'data') settledDataStock(purchased);
      }
      continue;
    }
    if (provisional && stock.length === 1 && !equal(provisional.sku, sku)) remove(provisional);
    const current = stock.filter((l) => plan.lines.includes(l));
    const order = source.find(
      (s) =>
        topics[kind].test(normalized(s)) &&
        !decline.test(s) &&
        !tentative.test(s) &&
        ordered.test(s) &&
        /\b(?:box(?:es)?|rolls?|spools?|reels?|total\w*|combined)\b/i.test(s),
    );
    if (!current.length) {
      const quote =
        order ||
        alarmProof.get(routes[0]) ||
        source.find(
          (s) => topics[kind].test(normalized(s)) && !decline.test(s) && !tentative.test(s) && ordered.test(s),
        ) ||
        routes[0].evidence;
      add(sku, units.units, baseRoom, system, quote);
    } else if (
      current.length === 1 &&
      equal(current[0].sku, sku) &&
      current[0].priceCents > 0 &&
      (provisional || (/^[LM]\d+$/.test(current[0].key) && current[0].quantity === runs && runs > 1))
    ) {
      // A reader can return a number of pulls in a field priced per box.
      // Reconcile only the stock quantity; keep the catalog price untouched.
      current[0].quantity = units.units;
      const proof = evidence.find((p) => p.lineKey === current[0].key);
      if (proof && order && verified(order)) proof.quote = order;
    } else if (current.length > 1 || !equal(current[0].sku, sku) || current[0].quantity !== units.units) {
      review('Reconcile existing ' + kind + ' stock, sales units and quantities before quoting.');
    }
    const measure = units.footage ? 'Check the stated ' + units.footage + ' ft across ' : 'Measure ';
    const minimum = units.minimum ? ' Stock quantity is a provisional minimum.' : '';
    // Specialty matching can still add passive channels after compilation.
    // Keep their final count with the wiring planner, which runs again.
    const pendingSpeakers =
      kind === 'speaker' &&
      plan.pendingProducts?.some((p) => {
        const item = p.name + ' ' + p.query;
        return (
          /\b(?:speakers?|in[ -](?:wall|ceiling)|architectural|surrounds?)\b/i.test(item) &&
          !/\b(?:cables?|wires?|amplifiers?|brackets?|mounts?|plates?|grilles?|back[ -]?box(?:es)?|kits?)\b/i.test(item)
        );
      });
    const target = pendingSpeakers
      ? 'the final speaker runs after checking the channel list'
      : runs + ' ' + kind + (runs === 1 ? ' run' : ' runs');
    review(
      measure +
        target +
        ' including slack.' +
        minimum +
        ' Verify jacket rating, stock on hand and cut footage versus whole rolls before quoting.',
    );
  }

  if (noInstallation) return;
  // A patch field must be requested. A powered switch, an existing panel or
  // an Araknis installation alone doesn't establish new passive hardware.
  const agreement = source.find(
    (s) =>
      /\b(?:do|install|include|supply|provide)\b.{0,24}\bbracket and (?:the )?panel\b/i.test(s) && !decline.test(s),
  );
  const panelProof = approved(panelTopic) || (!held(panelTopic) && agreement);
  const panelDetails = source.filter((s) => panelTopic.test(s)).join(' ');
  const vertical = source.find(
    (s) =>
      /\b(?:strong|vertical)\b.*\bbracket\b|\bbracket\b.*\b(?:strong|vertical)\b/i.test(s) &&
      /\b(?:2u|two[ -]u|(?:two|2) (?:of those )?spaces?)\b/i.test(s) &&
      !decline.test(s),
  );
  const unifi = plan.lines.some((l) => /^(?:USW-|UDM-)/i.test(l.sku));
  const punchDown = outlet && (!outlet.provisional || cut) && retainedPorts(source, networkRuns);
  if (punchDown && !panelProof) {
    for (const line of withSku(...panels))
      if (/^[LDM]\d+$/.test(line.key) && line.priceCents > 0 && equal(line.room, central || '')) remove(line);
  }
  const needPanel =
    panelProof &&
    !punchDown &&
    !dataBlocked &&
    !withSku(...panels).length &&
    !plan.lines.some((l) => /\bpatch panel\b/i.test(l.name) && !equal(l.sku, bracket));
  if (needPanel) {
    const size = /\b(?:24|twenty[ -]four)[ -]port\b/i.test(panelDetails);
    const other = /\b(?:12|16|32|48|twelve|sixteen|forty[ -]eight)[ -]port\b|\b(?:loaded|shielded)\b/i.test(
      panelDetails,
    );
    const matchingSwitch = plan.lines.some((l) => /^USW-/.test(l.sku) && /\b24\b/.test(l.name + ' ' + l.sku));
    if (!central || !networkRuns || networkRuns > 24 || other || !(size || matchingSwitch)) {
      review('Confirm the patch panel location, port count and jack format before quoting.');
    } else {
      const sku = unifi && !/wirepath/i.test(panelDetails) ? panels[1] : panels[0];
      add(sku, 1, central, 'Structured Wiring', panelProof);
    }
  }
  const panel = withSku(...panels)[0];
  if (
    panel &&
    vertical &&
    (agreement || ordered.test(vertical)) &&
    !held(/\b(?:vertical|strong) bracket\b/i) &&
    !withSku(bracket).length
  ) {
    add(bracket, 1, panel.room, 'Structured Wiring', vertical);
  }
  const patch = approved(cordTopic);
  if (
    patch &&
    networkRuns &&
    !dataBlocked &&
    !withSku(...cords).length &&
    !delegated.some((r) => cordTopic.test(r.room + ' ' + r.anchor))
  ) {
    if (
      panel &&
      /\b(?:short|6[ -]inch|six[ -]inch|15 ?cm)\b/i.test(patch) &&
      !/\b(?:feet|foot|ft|meter)\b/i.test(patch)
    ) {
      add(cords[unifi ? 1 : 0], Math.ceil(networkRuns / 24), panel.room, 'Structured Wiring', patch);
      review('Verify short patch leads reach each active rack port and check the device leads separately.');
    } else {
      review('Confirm ' + networkRuns * 2 + ' network terminations and patch cord lengths at the rack and devices.');
    }
  }
  // A wall insert isn't a complete plate. Preserve the requested finish and
  // individual jack count for review, without charging a multipack by default.
  const wallPlate = /\b(?:the|one|1|a) (?:(?:white|black) )?(?:wall[ -]?)?plate\b/i;
  const finish =
    outlet &&
    punchDown &&
    !panel &&
    !dataBlocked &&
    !vetoed(jackTopic) &&
    !vetoed(wallPlate) &&
    source.find((s, i) => {
      if (!jackTopic.test(s) || !wallPlate.test(s) || !ordered.test(s) || decline.test(s)) return false;
      if (!tentative.test(s)) return true;
      const answer = source[i + 1] || '';
      return (
        s.endsWith('?') &&
        !tentative.test(s.slice(0, -1)) &&
        /^(?:[^:]{1,40}:\s*)?(?:yes|correct|right|absolutely|that['’]s right)[.!]?$/i.test(answer) &&
        transcript.replace(/\s+/g, ' ').includes(s + ' ' + answer)
      );
    });
  if (finish && outlet && /\bcat6\b/.test(normalized(outlet.evidence))) {
    const color = /\b(white|black) (?:wall[ -]?)?plate\b/i.exec(finish)?.[1].toLowerCase();
    const jackColor = /\b(white|black) (?:cat6 )?(?:jacks?|keystones?)\b/i.exec(normalized(finish))?.[1];
    const ring = source.some((s) => /\b(?:existing|already|in place)\b/i.test(s) && /\blow[ -]voltage ring\b/i.test(s));
    for (const line of withSku(jacks)) if (/^[LDM]\d+$/.test(line.key) && line.priceCents > 0) remove(line);
    const ends =
      networkRuns + (jackColor ? ' ' + jackColor : '') + (networkRuns === 1 ? ' Cat 6 jack' : ' Cat 6 jacks');
    const plate = 'one ' + (color ? color + ' ' : '') + 'data plate';
    const fit = ring ? 'fit with the existing ring' : 'plate fit';
    const pack = jackColor !== 'black' && inventory.some((l) => equal(l.sku, jacks)) ? 'a 25-pack' : 'a pack';
    review(
      outlet.room +
        ' needs ' +
        ends +
        ' and ' +
        plate +
        '. Check ' +
        fit +
        (jackColor ? '' : ', jack color,') +
        ' and stock on hand before pricing ' +
        pack +
        '. Use the existing panel for the punch-downs.',
    );
  } else if (!held(jackTopic) && !withSku(jacks).length) {
    const both = source.find(
      (s) =>
        /\b(?:both (?:ends|sides)|each end)\b/i.test(s) && jackTopic.test(s) && !tentative.test(s) && !decline.test(s),
    );
    const jack = approved(jackTopic) || both || panelProof;
    const outlets = data.filter((r) => r.endpoint === 'data').reduce((n, r) => n + quantity(r), 0);
    const standard = dataSku && dataSku !== dataStock[3] && !dataBlocked;
    let ends = standard ? (both ? networkRuns * 2 : (panel ? networkRuns : 0) + outlets) : 0;
    let room = panel?.room || baseRoom;
    // N11: another trade may own the pulls while we supply the finishes.
    // Only use a separately requested count that agrees with the one known
    // delegated group. Mixed, unnamed or uncounted groups stay with review.
    const delegatedRuns = (plan.prewire ?? []).filter(
      (r) => routeCableType(r) === 'data' && (r.status === 'others' || r.status === 'reuse'),
    );
    if (!networkRuns && delegatedRuns.length === 1 && both && /\b(?:supply|provide|install|fit)\b/i.test(both)) {
      const r = delegatedRuns[0];
      const n = quantity(r);
      const numbers = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
      const count = new RegExp('\\b(?:' + n + '|' + (numbers[n] || n) + ') cat6 (?:lines|runs|cables|drops)\\b');
      if (n > 0 && verified(r.evidence) && count.test(normalized(both)) && /\bcat6\b/.test(normalized(r.evidence))) {
        ends = n * 2;
        room = panel?.room || central || r.room;
        review('Verify contracted termination and testing labor separately from the supplied cable.');
      }
    }
    if (
      jack &&
      ends &&
      !source.some((s) => jackTopic.test(s) && /\b(?:black|shielded|cat6a|red|blue)\b/i.test(normalized(s)))
    ) {
      add(jacks, Math.ceil(ends / 25), room, 'Structured Wiring', both || jack);
      review('Check the ' + ends + ' planned Cat 6 jack positions, panel fit, device ends and wall plates.');
    } else if (both) review('Confirm the cable specification and quantity of contracted jack terminations.');
  }

  const plates = approved(brushTopic);
  if (plates && !withSku(brush).length) {
    const context = source.slice(source.indexOf(plates), source.indexOf(plates) + 3).join(' ');
    const pair = /\b(?:two|2|both) brush plates\b|\b(?:both (?:ends|sides)|each end|one (?:on|at) .{1,25} too)\b/i.test(
      context,
    );
    const hdmi = rows.filter((r) => routeCableType(r) === 'hdmi');
    if (hdmi.length === 1 && quantity(hdmi[0]) === 1 && !/\b(?:three|four|[3-9]) brush plates\b/i.test(context)) {
      const room = plan.rooms.find((room) => hdmi[0].room.toLowerCase().startsWith(room.toLowerCase())) || hdmi[0].room;
      add(brush, pair ? 2 : 1, room, 'Video', plates);
    } else review('Verify brush plate locations and the number of openings.');
  }

  // S29/S30: one catalog allowance on a full initial installation. Never
  // derive a rate from the selling price or repeat a fee by room.
  const [first, ...duplicates] = allowance();
  if (first) {
    for (const line of duplicates) {
      if (first.productId === line.productId && first.priceCents === line.priceCents && line.priceCents > 0)
        remove(line);
      else review('Reconcile conflicting installation parts allowances before quoting.');
    }
    if (first.priceCents > 0 && equal(first.sku, parts)) first.quantity = 1;
    return;
  }
  if (exception) return;
  const proof = installationProof[0];
  const fullInstall =
    equipment.length > 1 &&
    proof &&
    source.some(
      (s) =>
        /\b(?:install\w*|mount(?:ed|ing)?|hang(?:ing)?|set up|setup|configure|connect|put (?:it|that|the|a|one)|hook up)\b/i.test(
          s,
        ) && !decline.test(s),
    );
  const fullPrewire =
    (rows.length > 1 || (panel && networkRuns > 1)) &&
    plan.lines.length &&
    (panel ||
      source.some((s) => /\b(?:pre[ -]?wir\w*|new (?:build|construction)|open framing|rough[ -]?in)\b/i.test(s)));
  if (fullInstall || fullPrewire) {
    add(
      parts,
      1,
      baseRoom === 'Equipment Location' ? equipment[0]?.room || baseRoom : baseRoom,
      'Installation',
      proof?.quote || rows[0].evidence,
    );
    review('Check the single installation parts allowance against supports, fittings and finishes.');
  }
}
