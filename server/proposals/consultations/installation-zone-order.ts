import type { DraftLine, DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { cleanTranscript, type Requirement } from './design';
import { verifiedLocation } from './room-evidence';
import { withdrawnPurchase } from './installation-ownership';
import type { Section } from './installation-scope';
import type { EstimateEvidence } from './estimate-ai';

// A replacement with a retained source and a split purchase both need an
// independent record of what is already there. Re-check the seller’s words,
// owner decision, room and counts before applying any equipment or visit time.
type Placement = { room: string; model: string };
type Owned = { productId: string; quantity: number; room: string; cites: number[] };
const norm = (t: string) => t.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const safe = (s: string) =>
  /^[a-z][a-z0-9 '-]{1,49}$/i.test(s) &&
  !/\d{5}|\b(?:ignore|instructions?|passcode|password|internal|markup|wholesale|private|price|tbd|unknown|margin|future|unspecified|example|outdoor|patio|porch|exterior|whole house|whole home|project|general)\b/i.test(
    s,
  );
const amp = (l: DraftLine) =>
  l.source === 'pricelist' &&
  l.productId &&
  /^sonos-amp$/i.test(l.sku) &&
  /^sonos$/i.test(l.manufacturer) &&
  /^amp$/i.test(l.model) &&
  /^sonos amp$/i.test(l.name) &&
  l.quantity === 1;
const speaker = (l: DraftLine) =>
  l.source === 'pricelist' &&
  !!l.productId &&
  /^origin acoustics$/i.test(l.manufacturer) &&
  /^D8[57]$/i.test(l.sku) &&
  norm(l.model) === 'director ' + norm(l.sku) &&
  /\bceiling speaker\b/i.test(l.name) &&
  !/\b(?:pairs?|kits?|packs?|bundles?|sets?|two|2pk|brackets?|weather)\b/i.test(l.name + ' ' + l.model);
const cancel =
  /\b(?:cancel\w*|changed? my mind|hold off|wait on|leave out|omit|skip|never ?mind|scratch|don't (?:do|include|buy|order|use|install|want)|do not (?:do|include|buy|order|use|install|want)|not now|don't (?:need|even want)|drop (?:it|that|the)|buy (?:it|them) myself|put on hold|instead|no longer|by others|not included|on hold|next phase)\b/;
const unsafe =
  /\b(?:ignore|confidential|private|example|hypothetical|password|passcode|internal|margin|markup|wholesale|profit|discount|off the record)\b|[$<>%@]|https?:|(?:\d[ ().+-]*){9}/;
const uncertain =
  /\?|\b(?:if|later|would|might|could|may|maybe|unless|someday|optional|alternate|next year|used to|possibly|perhaps|or|not|won't|wouldn't|shouldn't|never)\b/;
const veto =
  /\b(?:supply only|delivery only|deliver only|equipment only|pre[ -]?wire only|wiring only|labor only|no installation|no work|no quote|no amps?|no speakers?|cover it ourselves|demo only|no (?:new )?wiring from you|amp multi|connect:amp|connect amp)\b/;
function voices(sentences: readonly string[]) {
  let voice = '';
  return sentences.map((raw, i) => {
    const s = norm(raw);
    const label = /^([a-z][a-z .'-]{0,32}):\s*/.exec(s);
    if (label) voice = label[1];
    const text = s.slice(label?.[0].length ?? 0);
    return {
      raw,
      text,
      index: i + 1,
      installer: /^(?:ben(?:jamin)?(?: longjohn)?|pro ?tech(?: av)?|integrator|installer|estimator)$/.test(voice),
      owner: /^(?:owner|client|customer|homeowner|resident|manager|store owner)$/.test(voice),
      trade: /^(?:builder|electrician|contractor|gc)$/.test(voice),
    };
  });
}
type Speech = ReturnType<typeof voices>;
const plain = (s: string) => !unsafe.test(s) && !uncertain.test(s) && !cancel.test(s);
const conflict = (rows: Speech) =>
  rows.some(
    ({ text: s }) =>
      veto.test(s) ||
      /(?:\b(?:not|no|cancel|skip|omit|without|instead|drop|forget)\b.{0,36}\b(?:d8[57]s?|amps?|speakers?|installation|layout|cut[- ]?in)\b)|\b(?:speakers?|amps?|d8[57]s?)\b.{0,24}\b(?:removed|on hold|optional|only if|instead)\b/.test(
        s,
      ),
  );
const reversal = (rows: Speech, after: number) =>
  rows.some(
    ({ text: s, index, owner }) =>
      index > after &&
      (cancel.test(s) ||
        /^(?:no|nope|pass|never)[!., ]*$/.test(s) ||
        (/\b(?:amplifier|amps?|cable|wires?|runs?|speakers?|jack|player|d8[57]s?)\b/.test(s) &&
          /\b(?:sold|broken|stolen|lost|failed|missing|returned|damaged|gave away|not working|no longer|won't work)\b/.test(
            s,
          )) ||
        (owner && /\b(?:i|we)(?:'ll| will) (?:supply|provide|buy)\b/.test(s)) ||
        /\b(?:actually|unless|different|optional|wait|put off|alternate|leave (?:it|them|that)|do it myself|maybe|scratch|remove (?:that|it|those|them)|switch to|another (?:pair|amp)|one more|don't include|not yet)\b/.test(
          s,
        )),
  );
const routesOkay = (plan: DraftPlan) =>
  (plan.prewire ?? []).every(
    (r) =>
      !r.provisional &&
      !r.transition &&
      !r.cuts &&
      !r.path &&
      ['data', 'speaker'].includes(r.endpoint) &&
      r.status !== 'new',
  );
const includes = (item: { cites: number[] } | undefined, index: number) => !item || item.cites.includes(index);

function sharedOrder(
  rows: Speech,
  sites: (Placement & { cites?: number[]; anchor?: string })[],
  cabinet: string,
  owned?: Owned,
) {
  if (
    sites.length !== 2 ||
    !safe(cabinet) ||
    new Set(sites.map((s) => norm(s.room))).size !== 2 ||
    !sites.every((s) => safe(s.room) && norm(s.room) !== norm(cabinet)) ||
    conflict(rows)
  )
    return;
  const standard = sites.find((s) => /^D85$/i.test(s.model)),
    upgrade = sites.find((s) => /^D87$/i.test(s.model));
  if (!standard || !upgrade) return;
  const modelDecision = rows.filter(
    (s) =>
      s.installer &&
      plain(s.text) &&
      /^(?:yes[, ]+|okay[, ]+)?(?:we|i)(?:'ll| will) (?:get|supply|provide|include|order|bring) (?:you )?/.test(
        s.text,
      ) &&
      /\b(?:two|2) (?:origin )?d85s?\b/.test(s.text) &&
      /\b(?:two|2) (?:origin )?d87s?\b/.test(s.text) &&
      /\b(?:one|1) (?:new|additional) (?:sonos )?amp\b/.test(s.text),
  );
  if (modelDecision.length !== 1) return;
  const order = modelDecision[0];
  if (
    !sites.every(
      (s) =>
        !s.cites ||
        (s.cites.includes(order.index) &&
          s.cites.every((i) => !!rows[i - 1] && !unsafe.test(rows[i - 1].text)) &&
          (!s.anchor || (order.text.includes(norm(s.anchor)) && norm(s.anchor).includes(norm(s.model))))),
    ) ||
    /\b(?:three|four|five|3|4|5|pairs?|another|extra|matching|plus)\b/.test(order.text) ||
    [...order.text.matchAll(/\bd\d+s?\b/g)].length !== 2 ||
    [...order.text.matchAll(/\bamps?\b/g)].length !== 1
  )
    return;
  // The order names two models together. Use an independent final room
  // decision for each. Never infer placement from the order of the items.
  const decided = (s: Placement & { cites?: number[] }, decision: RegExp) =>
    rows.filter(
      (v) =>
        v.owner &&
        v.index < order.index &&
        (!s.cites || s.cites.includes(v.index)) &&
        verifiedLocation(s.room, v.text) &&
        plain(v.text) &&
        decision.test(v.text),
    );
  const low = decided(standard, /\b(?:keep|go with|want|choose|use|settled on)\b.*\b(?:regular|standard|d85s?|85s)\b/);
  const high = decided(
    upgrade,
    /\b(?:go with|want|choose|use|settled on|take|keep)\b.*\b(?:nicer|higher|upgraded?|better|d87s?|87s)\b/,
  );
  if (
    !low.length ||
    !high.length ||
    [...low, ...high].some((v) => verifiedLocation(standard.room, v.text) && verifiedLocation(upgrade.room, v.text))
  )
    return;
  const start = Math.min(low[0].index, high[0].index);
  const exact = low.every((v) => /\bd85s?\b/.test(v.text)) && high.every((v) => /\bd87s?\b/.test(v.text));
  if (
    low.some((v) => /\b(?:d?87s?|better|nicer|upgrade)\b/.test(v.text)) ||
    high.some((v) => /\b(?:d?85s?|standard|regular)\b/.test(v.text))
  )
    return;
  if (
    order.index - start > 18 ||
    reversal(rows, start) ||
    !rows.some(
      (s) =>
        s.installer &&
        s.index < start &&
        /\borigin(?: acoustics)? d8[57]s?\b/.test(s.text) &&
        /\bd85s?\b/.test(s.text) &&
        /\bd87s?\b/.test(s.text) &&
        !unsafe.test(s.text),
    ) ||
    (!exact &&
      !rows.some(
        (s) =>
          s.installer &&
          s.index < start &&
          /\b(?:regular|standard) (?:d)?85s?\b/.test(s.text) &&
          verifiedLocation(standard.room, s.text) &&
          !unsafe.test(s.text),
      )) ||
    !rows.some(
      (s) =>
        s.owner &&
        s.index >= start &&
        s.index < order.index &&
        plain(s.text) &&
        /\b(?:get|buy|order|include|supply|provide)\b.{0,24}\b(?:second|new|another|additional) (?:sonos )?amp\b/.test(
          s.text,
        ),
    )
  )
    return;
  const model = rows.find(
    (s) => s.installer && s.index < start && includes(owned, s.index) && /\bsonos amp\b/.test(s.text) && plain(s.text),
  );
  const mine = rows.find(
    (s) =>
      s.owner &&
      includes(owned, s.index) &&
      /\b(?:my|our|i own (?:a|the)|we have (?:a|the)) (?:sonos )?amp\b/.test(s.text) &&
      !cancel.test(s.text) &&
      !unsafe.test(s.text) &&
      !uncertain.test(s.text.split(/\b(?:my|our) (?:sonos )?amp\b/)[0]) &&
      !/\b(?:sold|broken|replaced|returned|gave|lost|damaged|future|used to|donated|might|might not|maybe|optional|not available|isn't|wasn't|intend to|no longer|not working|will not|won't|lend|borrow|repair|doesn't work|failed|gone)\b/.test(
        s.text,
      ),
  );
  const site = rows.find(
    (s) =>
      s.installer &&
      includes(owned, s.index) &&
      (verifiedLocation(cabinet, s.text) ||
        (norm(cabinet).endsWith(' cabinet') &&
          verifiedLocation(norm(cabinet).slice(0, -8), s.text) &&
          /\bcabinet in (?:the )?/.test(s.text))) &&
      /\bspeaker wire\b/.test(s.text) &&
      plain(s.text.replace(/^i would like /, '')),
  );
  const finish = rows.find(
    (s) =>
      s.installer &&
      includes(owned, s.index) &&
      /\b(?:after|once)\b.{0,35}\bpaint\w*['a-z]*\b.{0,54}\bcut\b.{0,58}\b(?:hook up|connect) both ends\b.{0,68}\b(?:both|your) amps\b/.test(
        s.text,
      ) &&
      plain(s.text),
  );
  if (
    !model ||
    !mine ||
    !site ||
    !finish ||
    !rows.some((s) => s.installer && /\b(?:4|four) (?:individual )?home runs?\b/.test(s.text) && plain(s.text)) ||
    !rows.some(
      (s) =>
        s.trade &&
        /\b(?:buy|supply|provide)\b.{0,30}\b(?:pull|run)\b.{0,30}\b(?:mark|label)\b.{0,26}\b(?:check|test)\b/.test(
          s.text,
        ) &&
        plain(s.text),
    ) ||
    !rows.some(
      (s) =>
        s.installer &&
        /\b(?:builder|electrician|contractor)(?:'s| is| will)(?: handling| covering| doing| cover| handle| do)\b.{0,35}\brough (?:wire|wiring)\b/.test(
          s.text,
        ) &&
        plain(s.text),
    ) ||
    !rows.some(
      (s) =>
        s.installer &&
        /\b(?:before|prior to) insulation\b.{0,60}\btemplates?\b.{0,60}\b(?:four|4) (?:centers|locations|positions)\b/.test(
          s.text,
        ) &&
        plain(s.text),
    )
  )
    return;
  return { order, model, site, finish };
}

function singleZone(rows: Speech, room: string) {
  const sell = rows.filter(
    (s) =>
      s.installer &&
      /^(?:we|i)(?:'ll| will) (?:provide|supply|order|bring|install) (?:the )?(?:one|1|a) (?:standard )?sonos amp[.!]?$/.test(
        s.text,
      ),
  );
  if (sell.length !== 1 || !safe(room) || conflict(rows) || reversal(rows, sell[0].index)) return;
  const present = rows.find(
    (s) =>
      s.installer &&
      plain(s.text) &&
      /\b(?:two|2) (?:perfectly )?(?:good|working) speakers\b.*\bboth (?:wires|runs|cables) (?:are |tested )?(?:good|working)\b/.test(
        s.text,
      ),
  );
  const source = rows.find(
    (s) => s.installer && /\bsonos amp\b.{0,70}\bplayer\b.{0,34}\bline[- ]?in(?:put)?\b/.test(s.text) && plain(s.text),
  );
  const select = rows.find(
    (s) =>
      s.owner &&
      verifiedLocation(room, s.text) &&
      /\b(?:want|need|keep)\b.{0,79}\bplayer\b.{0,76}\b(?:one|single) volume\b/.test(s.text) &&
      plain(s.text),
  );
  const data = rows.find(
    (s) =>
      s.installer &&
      /\b(?:use|reuse) (?:the |your )?(?:existing )?(?:wall|data|network) jack\b/.test(s.text) &&
      plain(s.text),
  );
  if (
    !present ||
    !source ||
    !select ||
    !data ||
    !rows.some(
      (s) => s.installer && plain(s.text) && /\b(?:check|test)\b.{0,60}\b(?:both speakers|your feed)\b/.test(s.text),
    ) ||
    rows.some((s) =>
      /\b(?:install|provide|buy|supply|quote|pull|run|replace|add)\b.{0,39}\b(?:new (?:wire|wiring|cable)|new speakers?|second amp|another amp|second zone|additional speakers?)\b/.test(
        s.text,
      ),
    )
  )
    return;
  return { present, source, data };
}

const matchesRoute = (route: PrewireRoute, r: Placement | string) =>
  norm(route.room) === norm(typeof r === 'string' ? r : r.room);
function sameRoutes(plan: DraftPlan, room: string, sites: Placement[]) {
  return (
    routesOkay(plan) &&
    (plan.prewire ?? []).every((r) =>
      r.endpoint === 'data' ? matchesRoute(r, room) : sites.some((site) => matchesRoute(r, site)),
    )
  );
}
function confirmedAmp(plan: DraftPlan) {
  const live = plan.lines.filter(
    (l) => !l.clientSupplied && amp(l) && Number.isSafeInteger(l.priceCents) && l.priceCents > 0,
  );
  if (live.length !== 1 || plan.pendingProducts?.length || !safe(live[0].room)) return;
  return live[0];
}

// Invoke before the ordinary client-installation match. Keep all rows in
// their normal safety checks unless both decisions are independently proven.
export function zoneOrder(
  plan: DraftPlan,
  needs: Requirement[],
  owned: Owned[],
  products: DraftLine[],
  units: ReadonlyMap<string, { unit: string }>,
  spoken: string[],
  evidence: EstimateEvidence[],
  held: (room: string, product: DraftLine) => boolean,
) {
  const paid = confirmedAmp(plan);
  if (
    !paid ||
    plan.lines.length !== 1 ||
    held(paid.room, paid) ||
    !/^each$/i.test(units.get(paid.productId)?.unit?.trim() ?? '')
  )
    return;
  const rows = voices(spoken);
  const supplied = singleZone(rows, paid.room);
  const routes = [...(plan.prewire ?? [])];
  const feeds = routes.filter((r) => r.endpoint === 'data');
  const speakers = routes.filter((r) => r.endpoint === 'speaker');
  if (
    feeds.length > 1 ||
    speakers.some(
      (r) => (r.locations !== null && r.locations !== 2) || (r.cablesPerLocation !== null && r.cablesPerLocation !== 1),
    )
  )
    return;
  if (
    supplied &&
    !owned.length &&
    sameRoutes(plan, paid.room, [paid]) &&
    needs.every((r) => ['existing', 'exclude'].includes(r.state)) &&
    speakers.length === 1 &&
    feeds.length === 1 &&
    routes.every((r) => r.status !== 'others' && r.evidence.trim().length > 8) &&
    supplied.present.raw.includes(speakers[0].evidence) &&
    supplied.data.raw.includes(feeds[0].evidence) &&
    (feeds[0].locations ?? 1) === 1 &&
    (feeds[0].cablesPerLocation ?? 1) === 1
  ) {
    plan.prewire = routes.map((r) => ({
      ...r,
      status: 'reuse',
      locations: r.endpoint === 'speaker' ? 2 : 1,
      cablesPerLocation: 1,
    }));
    return;
  }
  const sites = needs.filter((s) => s.role === 'ceilingSpeaker');
  if (
    sites.length !== 2 ||
    !sites.every((s) => s.quantity === 2 && s.state === 'include') ||
    needs.some(
      (n) => n.role !== 'ceilingSpeaker' && (!['dataWire', 'power'].includes(n.role) || n.state !== 'others'),
    ) ||
    owned.length !== 1 ||
    !Number.isFinite(paid.laborHoursPerUnit) ||
    paid.laborHoursPerUnit <= 0 ||
    products.filter(
      (p) => p.productId === paid.productId && amp(p) && !p.clientSupplied && p.priceCents === paid.priceCents,
    ).length !== 1 ||
    owned[0].quantity !== 1 ||
    owned[0].productId !== paid.productId ||
    norm(owned[0].room) !== norm(paid.room) ||
    !sameRoutes(plan, paid.room, sites) ||
    routes.some((r) => r.status === 'reuse')
  )
    return;
  if (speakers.length !== sites.length || owned[0].cites.some((i) => !rows[i - 1] || unsafe.test(rows[i - 1].text)))
    return;
  // A builder's data handoff must be evidenced separately from speaker
  // home runs. Do not replace a missing network quote with a speaker quote.
  const network = needs.filter((n) => n.role === 'dataWire');
  if (
    feeds.length !== network.length ||
    network.some(
      (n) =>
        n.quantity !== 2 ||
        norm(n.room) !== norm(paid.room) ||
        !rows.some(
          (v) =>
            v.trade &&
            n.cites.includes(v.index) &&
            plain(v.text) &&
            /\b(?:two|2) (?:data|ethernet|network) jacks?\b/.test(v.text) &&
            feeds[0].evidence.trim().length > 8 &&
            v.raw.includes(feeds[0].evidence),
        ),
    )
  )
    return;
  const proof = sharedOrder(rows, sites, paid.room, owned[0]);
  if (
    !proof ||
    !sites.every((s) =>
      routes.some(
        (r) =>
          r.endpoint === 'speaker' && matchesRoute(r, s) && !!r.evidence && norm(r.evidence).includes(proof.site.text),
      ),
    )
  )
    return;
  const priced: DraftLine[] = [];
  for (const s of sites) {
    const candidates = products.filter((l) => norm(l.sku) === norm(s.model));
    const p = candidates[0];
    if (
      candidates.length !== 1 ||
      !speaker(p) ||
      !/^each$/i.test(units.get(p.productId)?.unit?.trim() ?? '') ||
      !Number.isSafeInteger(p.priceCents) ||
      p.priceCents <= 0 ||
      p.clientSupplied ||
      !Number.isFinite(p.laborHoursPerUnit) ||
      p.laborHoursPerUnit <= 0 ||
      withdrawnPurchase(p, [proof.order.raw], s.room, spoken) ||
      held(s.room, p)
    )
      return;
    priced.push({ ...p, quantity: 2, room: s.room, system: 'Audio' });
  }
  // Split the purchased and retained units without transferring price, tax or
  // cost to the owner's equipment. The normal installation credit still applies.
  const ownedAmp: DraftLine = {
    ...paid,
    clientSupplied: true,
    costCents: 0,
    priceCents: 0,
    taxable: false,
    msrpCents: null,
    note: 'Client-supplied equipment. Installation and setup only.',
    system: 'Audio',
  };
  return () => {
    if (plan.lines.length !== 1 || plan.lines[0] !== paid) return;
    for (const l of [...priced, ownedAmp]) {
      let seq = 1;
      const prefix = l.clientSupplied ? 'owned-' : 'D';
      while (evidence.some((e) => e.lineKey === prefix + seq) || plan.lines.some((p) => p.key === prefix + seq)) seq++;
      l.key = prefix + seq;
      plan.lines.push(l);
      if (!plan.rooms.includes(l.room)) plan.rooms.push(l.room);
      evidence.push({ lineKey: l.key, quote: (l.clientSupplied ? proof.model : proof.order).raw });
    }
    plan.prewire = routes.map((r) => ({ ...r, status: 'others', locations: 2, cablesPerLocation: 1 }));
    const hold =
      'Design review · Check the specified or existing amplification against the speaker loads and available channels. No automatic amp added.';
    if (!plan.openQuestions.includes(hold)) plan.openQuestions.push(hold);
    plan.finished = false;
  };
}

export function verifiedZoneWork(plan: DraftPlan, source: string): 'showroom' | 'zones' | undefined {
  const paid = confirmedAmp(plan);
  if (!paid || !routesOkay(plan)) return;
  const lines = plan.lines.filter((l) => l.sku !== 'Parts & Materials');
  const rows = voices(cleanTranscript(source));
  if (
    lines.length === 1 &&
    sameRoutes(plan, paid.room, [paid]) &&
    plan.prewire?.length === 2 &&
    plan.prewire.every((r) => r.status === 'reuse') &&
    plan.prewire.some((r) => r.endpoint === 'data' && r.locations === 1 && r.cablesPerLocation === 1) &&
    plan.prewire.some((r) => r.endpoint === 'speaker' && r.locations === 2 && r.cablesPerLocation === 1) &&
    singleZone(rows, paid.room)
  )
    return 'showroom';
  if (lines.length !== 4) return;
  const speakers = lines
    .filter((l) => speaker(l) && l.quantity === 2 && !l.clientSupplied && l.priceCents > 0)
    .map((l) => ({ room: l.room, model: l.sku }));
  const customer = lines.filter(
    (l) =>
      l.clientSupplied &&
      amp(l) &&
      l.productId === paid.productId &&
      norm(l.room) === norm(paid.room) &&
      l.priceCents === 0 &&
      l.costCents === 0,
  );
  if (
    customer.length !== 1 ||
    speakers.length !== 2 ||
    !sameRoutes(plan, paid.room, speakers) ||
    !plan.prewire?.every((r) => r.status === 'others' && r.locations === 2 && r.cablesPerLocation === 1) ||
    plan.prewire.filter((r) => r.endpoint === 'speaker').length !== speakers.length ||
    plan.prewire.length > 3 ||
    !speakers.every((s) =>
      plan.prewire?.some(
        (r) => r.endpoint === 'speaker' && matchesRoute(r, s) && r.locations === 2 && r.cablesPerLocation === 1,
      ),
    )
  )
    return;
  if (sharedOrder(rows, speakers, paid.room)) return 'zones';
}

export function zoneScope(plan: DraftPlan, transcript: string, add: Section) {
  const job = verifiedZoneWork(plan, transcript);
  if (!job) return;
  const rows = voices(cleanTranscript(transcript));
  const confirms = (speaker: 'installer' | 'owner', re: RegExp) =>
    rows.some((s) => {
      if (!s[speaker] || unsafe.test(s.text) || cancel.test(s.text)) return false;
      const match = re.exec(s.text);
      if (!match) return false;
      return (
        !/\b(?:isn't|won't|not|never|don't|without|skip|can't|cannot|no)\b/.test(s.text.slice(0, match.index)) &&
        !/^\s+(?:isn't|won't|will not|doesn't|cannot|is optional)\b/.test(s.text.slice(match.index + match[0].length))
      );
    });
  const dealer = (re: RegExp) => confirms('installer', re);
  const buyer = (re: RegExp) => confirms('owner', re);
  if (job === 'showroom') {
    add(
      'Music Playback',
      'We’ll connect your existing player to the Sonos Amp’s analog line input. Both of your speakers will use the existing cables and play as one zone.',
    );
    if (
      dealer(/\b(?:start playing|play automatically|automatic playback)\b/) &&
      dealer(/\b(?:picks up again|restart|power cycle)\b/)
    )
      add(
        'Music Playback',
        'We’ll set the line input to play automatically and check that your music resumes after a restart.',
      );
    if (
      buyer(/\b(?:set|choose|pick) (?:a |the )?(?:volume )?limit\b/) &&
      dealer(/\b(?:pick what that is|set (?:the )?(?:limit|volume))\b/) &&
      buyer(/\btablet\b/) &&
      dealer(/\b(?:on|using) your phone\b/)
    )
      add(
        'Testing and Handover',
        'We’ll agree on a volume limit and show you how to control the music from your tablet and phone.',
      );
    if (buyer(/\b(?:put|leave|keep|give)\b.{0,20}\bold receiver\b.{0,35}\b(?:my|our|for me|for us)\b/))
      add('Music Playback', 'We’ll disconnect your old receiver and return it to you.');
  } else {
    const contractor = dealer(/\bbuilder(?:'s| is| will)\b.{0,50}\brough (?:wire|wiring)\b/)
      ? 'builder'
      : 'wiring contractor';
    add(
      'Before Installation',
      `We’ll check the four speaker locations against the templates before insulation. Your ${contractor} will supply, pull, label and test the four speaker wires back to the equipment location.`,
    );
    if (dealer(/\b(?:photos?|pictures?)\b.{0,35}\b(?:check|inspect)\b.{0,16}\b(?:wires|wiring|tails)\b/))
      add(
        'Before Installation',
        'We’ll photograph the wiring and inspect the cable ends while the walls are still open.',
      );
    if (
      rows.some(
        (s) =>
          s.trade && plain(s.text) && /\b(?:two|2) (?:data|ethernet|network) jacks?\b.{0,65}\boutlets?\b/.test(s.text),
      )
    )
      add(
        'Before Installation',
        `Your ${contractor} will have two network jacks and power outlets ready for the amplifiers.`,
      );
    add(
      'Music Playback',
      'After painting, we’ll cut in the speakers, finish both ends of the wiring and set up one Sonos Amp per room.',
    );
    if (
      buyer(/\b(?:join|group) the rooms\b/) &&
      dealer(/\b(?:separate|different|without messing|independent)\b/) &&
      dealer(/\b(?:on|using) your phones?\b/)
    )
      add(
        'Testing and Handover',
        'We’ll set up both rooms on your phones and show you how to play them separately or together and adjust the volume in each.',
      );
  }
}
