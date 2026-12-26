import type { Section, Work } from './installation-scope';
import { excerpts } from './openai-draft';
import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import type { Requirement } from './design';

const clean = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").trim();
const seller = /^(?:ben(?:jamin)?(?: longjohn)?|installer|technician|estimator|integrator|pro ?tech(?: av)?)$/;
const buyer = /^(?:owner|client|homeowner|customer|manager)$/;
const cautious =
  /\?|\b(?:maybe|if|might|unless|could|optional|later|not|don't|do not|won't|instead|no|never|probably|perhaps|possibly|example|pending|unconfirmed|can't|cannot|unsure|uncertain)\b/;
const hardware = /\b(?:access points?|aps?|wi[ -]?fi|dis[ck]s?|radios?)\b/;

function turns(sentences: string[]) {
  let voice = '';
  return sentences.map((sentence, i) => {
    const s = clean(sentence);
    const tag = /^([a-z '-]{1,34}):\s*/.exec(s);
    if (tag || !s) voice = tag?.[1] ?? '';
    const text = s.slice(tag?.[0].length ?? 0).replace(/[.!]+$/, '');
    return { i, text, installer: seller.test(voice), client: buyer.test(voice) };
  });
}

const supplied =
  /^(?:i|we)(?:'ll| will) (?:supply|provide) (?:it |one )?and (?:put it up|(?:mount|install) (?:one|it|the unit))\b/;
const approved =
  /^(?:yes,? )?(?:please )?(?:put|include|add) (?:it|that|this|one) (?:in|on|to) (?:the|our|my) (?:proposal|quote|estimate)$/;
const existingFeed =
  /^(?:just |only )?(?:the )?(?:one|1)(?: (?:access point|ap))?(?: in here| here)? (?:on|using) (?:the |that )?(?:existing|current|tested) (?:wire|line|cable|drop)$/;
const powered = /\b(?:poe|power)\b.{0,18}\b(?:end|plug|jack|line|drop|wire|cable)\b/;
const poweredPair =
  /\b(?:you've got|you have|there's|there is|this is) (?:an? )?araknis (?:router|gateway) and (?:an? )?(?:powered|poe) switch\b/;

// A generic installation may be authorized without a model. Work only from
// filtered citations. The standard catalog selection still runs in design.ts.
export function approvedAccessExtension(input: Requirement[], sentences: string[], routes: PrewireRoute[]) {
  const wanted = input.filter((r) => r.state === 'include');
  const [ap] = wanted;
  if (wanted.length !== 1 || ap.role !== 'ap' || ap.model || ap.quantity !== 1 || routes.length !== 1) return;
  const room = clean(ap.room);
  const [route] = routes;
  if (
    !/^[a-z]+(?:[ '-][a-z]+){0,5}$/.test(room) ||
    /\b(?:whole|project|home|unknown|outside|outdoor|yard|porch|patio|pool|exterior)\b/.test(room) ||
    ![room, room + ' ceiling'].includes(clean(route.room)) ||
    route.endpoint !== 'ap' ||
    route.status !== 'reuse' ||
    route.locations !== 1 ||
    route.cablesPerLocation !== 1 ||
    route.provisional ||
    route.cuts ||
    route.transition ||
    route.access === 'blocked'
  )
    return;
  const existing = (role: Requirement['role']) =>
    input.filter((r) => r.role === role && r.state === 'existing' && r.quantity === 1);
  const wire = existing('dataWire').find((r) => clean(r.room) === room);
  const router = existing('router')[0],
    sw = existing('switch')[0];
  if (
    !wire ||
    !router ||
    !sw ||
    clean(sw.room) !== clean(router.room) ||
    ['router', 'switch', 'dataWire'].some((role) => input.filter((r) => r.role === role).length !== 1) ||
    input.some((r) => r !== ap && (r.role === 'ap' || r.role === 'outdoorAP') && clean(r.room) === room)
  )
    return;
  const visit = turns(sentences);
  const cited = (i: number) => ap.cites.includes(i + 1);
  if (!ap.anchor || !visit.some(({ i, text }) => cited(i) && text.includes(clean(ap.anchor!)))) return;
  const proposal = visit.filter(
    ({ i, installer, text }) => cited(i) && installer && !cautious.test(text) && supplied.test(text),
  );
  if (proposal.length !== 1) return;
  const offer = proposal[0].i;
  const firstPlace = new RegExp('(?:^|\\bin (?:the )?)' + room + '$');
  if (
    !visit.some(
      ({ i, text, installer }) => i < offer && installer && cited(i) && firstPlace.test(text) && !cautious.test(text),
    )
  )
    return;
  const yes = visit[offer + 1];
  if (!yes?.client || !cited(yes.i) || !approved.test(yes.text)) return;
  const device = visit.find(
    ({ i, installer, text }) =>
      i < offer &&
      offer - i < 12 &&
      installer &&
      !cautious.test(text) &&
      router.cites.includes(i + 1) &&
      sw.cites.includes(i + 1) &&
      poweredPair.test(text),
  );
  if (
    !device ||
    !visit.some(
      ({ i, text }) =>
        i < device.i && cited(i) && /\b(?:one|1) (?:of (?:those|these) )?(?:dis[ck]s?|access point|ap)\b/.test(text),
    ) ||
    !visit.some(
      ({ i, text, installer }) =>
        i > device.i &&
        i < offer &&
        installer &&
        wire.cites.includes(i + 1) &&
        !cautious.test(text) &&
        powered.test(text),
    )
  )
    return;

  const goAhead = new RegExp('^(?:the )?' + room + '(?: work)? (?:can|should) (?:go (?:right )?ahead|proceed)$');
  const approval = visit.find(({ i, text, client }) => i > yes.i && client && cited(i) && goAhead.test(text));
  if (!approval) return;
  const recap = visit.find(
    ({ i, text, installer }) =>
      i > approval.i &&
      i <= approval.i + 3 &&
      installer &&
      cited(i) &&
      wire.cites.includes(i + 1) &&
      sentences[i].includes(route.evidence) &&
      !!route.evidence &&
      existingFeed.test(text),
  );
  const retained = recap && visit[recap.i + 1];
  if (
    !recap ||
    !retained?.installer ||
    !cited(retained.i) ||
    !/^(?:i|we) (?:won't|will not) (?:touch|change|disturb|move|replace) (?:the )?(?:other|remaining) (?:aps|access points)$/.test(
      retained.text,
    )
  )
    return;

  // Preserve a separate inquiry only if the customer explicitly puts that
  // other location aside and independently confirms this location afterward.
  const veto =
    /\b(?:cancel\w*|skip|forget|scratch|hold off|never mind|no longer|except|instead|defer\w*|wait|drop|(?:change|make) (?:that|it)|withdraw|remove|leave .{0,30} (?:off|out|alone)|take .{0,30} off|put .{0,30} on hold|changed my mind|not now)\b/;
  let deferred: string | undefined;
  const other = /^(?:let's )?(?:leave|keep) (?:the )?([a-z '-]{2,38}) (?:as a question|on hold|out|for later)\b/;
  for (const { i, text, client } of visit) {
    if (i === retained.i) continue;
    if (
      /\b(?:by others|mine|ours|own (?:unit|hardware|gear|device|ap|access point)|purchased|bought|ordered|supplied by|owner[ -]supplied|labor only|already have|already own|(?:we|i) own|(?:builder|owner|client|electrician|contractor) (?:will|can|is) (?:supply|buy|provid\w*|install\w*)|(?:failed|bad|damaged|dead) (?:wire|line|cable|port)|(?:wire|line|cable|port) (?:is |was )?(?:failed|bad|damaged|dead)|camera|smoke detector|speakers?|unifi|eero|ruckus|omada|mesh)\b/.test(
        text,
      ) ||
      (client && /\b(?:i|we)(?:'ll| will| can) (?:supply|buy|order|provide|mount|install)\b/.test(text)) ||
      (hardware.test(text) && /\b(?:\d{3}|outdoor|two|three|another|new model|own)\b/.test(text))
    )
      return;
    if (i < offer) continue;
    const focused = text.includes(room) || hardware.test(text);
    const previous = other.exec(visit[i - 1]?.text ?? '');
    if (i < approval.i && client && !focused) {
      if (other.test(text)) continue;
      if (
        previous &&
        !previous[1].includes(room) &&
        /^(?:don't|do not) (?:allow|include|add) anything for (?:that|it)\b/.test(text)
      ) {
        if (deferred) return;
        deferred = previous[1];
        continue;
      }
    }
    if (
      veto.test(text) ||
      ((focused || i > approval.i) && cautious.test(text)) ||
      /\b(?:do not|don't|not approved|only if|unless|won't|no more|no new|no thanks|not yet|still deciding)\b/.test(
        text,
      )
    )
      return;
  }
  const path = visit.filter((t) => t.i > yes.i && t.i < approval.i && t.installer);
  const separate =
    deferred &&
    path.some((t) => /\b(?:pipe|conduit|pathway)\b.{0,25}\bbetween (?:the )?buildings\b/.test(t.text)) &&
    path.some((t) => /\baccess (?:at|to) both ends\b/.test(t.text));
  return {
    ap,
    room: ap.room,
    quote: sentences[offer],
    retained: sentences[retained.i],
    future: separate ? deferred : undefined,
  };
}

// Move only a separate, explicitly declined connection. No raw question or
// location label becomes proposal text, and mixed current-work checks stay.
export function separateAccessInquiry(plan: DraftPlan, room: string, future: string) {
  const note =
    'Connecting the separate building is outside this proposal. A future connection requires checking the pathway between buildings and access at both ends.';
  const key = clean(room);
  if (!future || !/^[a-z]+(?: [a-z]+){0,3}$/.test(future) || future.includes(key) || key.includes(future)) return;
  const later = (q: string) =>
    clean(q).includes(future) &&
    !clean(q).includes(key) &&
    /^(?:can|could|before|will|please|who)\b[^.!?]{1,260}\?$/i.test(q) &&
    /\b(?:pathway|conduit|pipe)\b/i.test(q) &&
    /\baccess (?:at|to) both ends\b/i.test(q) &&
    !/\b(?:approval|existing network|switch|access point|gateway|router|power|safety|permit|utilities|electrical|quote|proposal|current|included|indoor|install\w*|cost|tax|total|payment|work|service call|prior to|required for)\b/i.test(
      q,
    );
  if (!plan.openQuestions.some(later)) return;
  plan.openQuestions = plan.openQuestions.filter((q) => !later(q));
  if (!plan.assumptions.includes(note)) plan.assumptions.push(note);
}

// Retained equipment still needs a compatibility, uplink and PoE check.
// Don't send the catalog a request for another router or switch.
export function retainedAccessNetwork(sentences: string[]) {
  const visit = turns(sentences);
  if (
    visit.some(
      ({ text }) =>
        /\b(?:replace|swap|change|upgrade|remove|new|additional|second|buy|install|add|bigger|larger|failed|broken|dead|faulty|unverified|insufficient)\b/.test(
          text,
        ) && /\b(?:routers?|gateways?|switch(?:es)?)\b/.test(text),
    )
  )
    return false;
  return visit.some(({ i, text, installer }) => {
    if (!installer || cautious.test(text)) return false;
    if (poweredPair.test(text))
      return visit.slice(i + 1, i + 7).some((t) => t.installer && !cautious.test(t.text) && powered.test(t.text));
    if (!/\b(?:this|the|that) switch (?:has|provides) (?:power|poe)\b/.test(text)) return false;
    const keep = visit[i + 1];
    return (
      keep?.installer &&
      /^(?:i|we)(?:'ll| can| will) (?:leave|keep|retain) both (?:boxes|units|devices)(?: in place| as is)?$/.test(
        keep.text,
      ) &&
      visit
        .slice(Math.max(0, i - 5), i)
        .some(
          (t) =>
            t.client && !cautious.test(t.text) && /\b(?:is|that's) (?:our |the |my )?(?:router|gateway)$/.test(t.text),
        )
    );
  });
}
// A generic coverage check does not promise testing on a personal device.
// Require a priced AP and the actual supply, setup and walk-test commitment
// on its evidence line. Emit fixed language only, never a credential or quote.
export function accessPhoneHandoff(plan: DraftPlan, jobs: Work[], transcript: string, add: Section) {
  const [job] = jobs;
  const [feed] = plan.prewire ?? [];
  if (
    jobs.length !== 1 ||
    job.role !== 'ap' ||
    job.units !== 1 ||
    job.owned ||
    !job.evidence ||
    !job.line.productId ||
    job.line.clientSupplied ||
    job.line.quantity !== 1 ||
    !(job.line.priceCents > 0) ||
    !plan.lines.includes(job.line) ||
    plan.prewire?.length !== 1 ||
    !feed ||
    feed.endpoint !== 'ap' ||
    feed.status !== 'reuse' ||
    feed.provisional ||
    feed.cuts ||
    feed.transition ||
    feed.access === 'blocked' ||
    feed.locations !== 1 ||
    feed.cablesPerLocation !== 1 ||
    clean(feed.room) !== clean(job.line.room)
  )
    return;
  const safe = excerpts(transcript);
  const at = safe.indexOf(job.evidence);
  if (at < 0 || at !== safe.lastIndexOf(job.evidence) || !retainedAccessNetwork(safe)) return;
  const visit = turns(safe);
  const order = visit[at],
    next = visit[at + 1];
  if (
    !order.installer ||
    !supplied.test(order.text) ||
    cautious.test(order.text) ||
    !next?.client ||
    !approved.test(next.text) ||
    !visit.some(
      (t) =>
        t.i > at && t.installer && existingFeed.test(t.text) && safe[t.i].includes(feed.evidence) && !!feed.evidence,
    ) ||
    !/\b(?:configur(?:e|ing) (?:it|the access point)|get it configured|set it up)\b/.test(order.text)
  )
    return;
  const check =
    /\b(?:walk|check|test|verify)\b.{0,44}\byour (?:own )?phone\b.{0,48}\b(?:make sure you can work|get online|signal|connection|coverage|wi[ -]?fi|reception)\b.{0,26}\b(?:at|by) (?:that|this|the|your) (table|desk)\b/.exec(
      order.text,
    );
  if (
    !check ||
    visit.some(
      ({ text, i }) =>
        (/\b(?:phone|walk[ -]?through|coverage|signal|test\w*|connection)\b/.test(text) &&
          /\b(?:skip|avoid|decline|no|don't|not|without|instead|can't|cannot|won't|unavailable|missing|lost|broken|failed|if|maybe|later)\b/.test(
            text,
          )) ||
        (i > at &&
          /\b(?:cancel|scratch|postpone|never mind|skip that|forget it|changed my mind|no thanks|hold off)\b/.test(
            text,
          )),
    )
  )
    return;
  add(
    'Testing and Handover',
    'We’ll configure the new access point on your existing network and test the Wi-Fi connection on your phone at the ' +
      check[1] +
      '.',
  );
}
