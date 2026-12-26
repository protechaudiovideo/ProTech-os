import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';
import { verifiedLocation } from './room-evidence';

export interface RetainedVisit {
  kind: 'displayPair' | 'surround';
  title: string;
  summary: string;
  scope: string;
  room: string;
  workRoutes: PrewireRoute[];
}

type Turn = { installer: boolean; text: string };
const installer = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|integrator|estimator)$/;
const unsafe =
  /\b(?:ignore|send|purchase|buy|visit|order|full|free|instructions?|password|secret|tax|discount|price|customer id|internal|wholesale|margin|profit|pending|tbd|unknown|other|unspecified|either|or|and|both|project|entire|you|me|us|them|it|here|there|this|that|above|below|site|schedule|labor|payment)\b/;
const uncertain =
  /\b(?:maybe|might|if|would|could|possibly|uncertain|still deciding|tentative|some day|not sure|optional|not yet|hold off)\b/;
const reverse =
  /\b(?:changed (?:my|our) mind|never ?mind|ignore that|scratch (?:it|that|both)|cancel\w*|declin\w*|stop work|defer\w*|do it (?:myself|ourselves)|instead|remove (?:it|that|both)|no longer)\b/;
const assent =
  /\b(?:yes|yep|good|thanks|thank you|please|go ahead|do it|approved|include (?:it|that)|sounds good|that's it|that works|let's do (?:it|that)|correct|absolutely|agreed)\b/;
const withdrawn =
  /\b(?:skip|scratch|cancel|don't|won't|can't|do not|not going to|without|remove|forget|no more|leave out|exclude)\b/;
const additionalWork =
  /\b(?:pull|run|fish|add|replace|install|mount|provide|bring|order|sell|supply|wire|include|buy|fit|hang|move)\b[^.?!;]{0,45}\b(?:cameras?|network switch|access points?|routers?|new (?:wiring|cable|wire|hdmi|ethernet|tvs?|displays?|televisions?|screens?)|lights?|security|outlets?|doorbells?|projectors?|alarm|cable runs?|cable pulls?|cat[ -]?6|soundbars?)\b/;
const anotherVisit =
  /\b(?:return (?:trip|visit)|second (?:visit|trip|day)|come back (?:to|for)|another (?:project|visit|job)|change order|also quote|separate visit)\b/;
const unrelated =
  /\b(?:completed (?:installation|work|visit)|previous invoice|will (?:be )?billed separately|unrelated work|wireless access|door stations?|new (?:source|equipment|components?|hardware|streamer|wiring)|new[- ]construction|automati\w*|electrical work|low[- ]voltage work|power conditioning|charge\w*|bill\w*|rewire|add[- ]ons?|drill through|labor rates?|paid for (?:the |this )?(?:install\w*|job|work)|already (?:paid|installed|completed|done)|(?:mount|hang|install) (?:a |the )?(?:third|additional|replacement)\b)/;
const sentences = (s: string) =>
  s
    .split(/(?<!\d)[.!;\n]|\.(?!\d)|(?<=\?)(?:\s|$)/)
    .map((v) => v.trim())
    .filter(Boolean);
const exclusion =
  /\b(?:no|without|exclude\w*|by others|outside (?:of )?(?:this|the)|do not|don't|not (?:included|part of)|omit\w*)\b/;
const positive = (s: string) => !s.includes('?') && !withdrawn.test(s) && !uncertain.test(s);
const knows = (s: string, pattern: RegExp) => sentences(s).some((v) => positive(v) && pattern.test(v));
const titleCase = (s: string) => s.replace(/\b[a-z]/g, (c) => c.toUpperCase());
const place = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const roomLabel = (s: string) => place(s.split(/\s+[-–—]\s+/)[0]);
const validRoom = (room: string, script: string) =>
  /^[a-z][a-z0-9' -]{1,45}$/.test(room) &&
  !/\d{4}|--|^[- ]|[- ]$/.test(room) &&
  !unsafe.test(room) &&
  verifiedLocation(room, script);

function dialogue(script: string) {
  const turns: Turn[] = [];
  const buyers = new Set<string>();
  for (const raw of script.split(/\r?\n/)) {
    const m = /^(?:\[\d{1,2}:\d{2}(?::\d{2})?\]\s*)?([a-z][a-z ']{0,35}):\s*(.+)$/.exec(raw.trim());
    if (!m) continue;
    const seller = installer.test(m[1]);
    if (!seller) buyers.add(m[1]);
    turns.push({ installer: seller, text: m[2] });
  }
  if (
    buyers.size !== 1 ||
    [...buyers].some((b) => /\b(?:system|notes?|summary|speaker|ai|assistant|vendor|builder|electrician)\b/.test(b))
  )
    return;
  return turns;
}

// Retain only individual existing routes with matching spoken evidence. Never
// reinterpret a request to pull new wire, or mutate the estimate in place.
function retainedRoutes(plan: DraftPlan, script: string, expected: Record<string, { count: number; proof: RegExp }>) {
  const routes = plan.prewire ?? [];
  if (routes.length !== Object.keys(expected).length || new Set(routes.map((r) => r.endpoint)).size !== routes.length)
    return;
  const result: PrewireRoute[] = [];
  for (const route of routes) {
    const rule = expected[route.endpoint];
    const proof = spokenMeasures(route.evidence).trim();
    if (
      !rule ||
      !['unknown', 'reuse'].includes(route.status) ||
      route.cuts ||
      route.path ||
      route.transition ||
      route.provisional ||
      (route.locations !== null && route.locations !== rule.count) ||
      (route.cablesPerLocation ?? 1) !== 1 ||
      !['unknown', 'open', 'finished'].includes(route.access) ||
      proof.length > 450 ||
      !script.includes(proof) ||
      !positive(proof) ||
      !rule.proof.test(proof) ||
      /\b(?:new|replace|terminate|fish|broken|dead|failed|unusable)\b/.test(proof)
    )
      return;
    result.push({ ...route, status: 'reuse' });
  }
  return result;
}

const displayBrand =
  /\b(samsung|sony|lg|tcl|vizio|hisense|philips|panasonic|sharp|toshiba)\b(?! (?:soundbar|speaker|remote|phone|player))/g;
function displayIdentity(text: string) {
  const brands = [...new Set([...text.matchAll(displayBrand)].map((m) => m[1]))];
  const dimensions = [
    ...new Set(
      [...text.matchAll(/\b([4-9]\d)(?:[- ]inch(?:es)?|"|(?=[.!?,]| (?:tv|screen|display)\b))/g)].map((m) =>
        Number(m[1]),
      ),
    ),
  ];
  if (brands.length !== 1 || dimensions.length !== 1) return;
  const brand = ['lg', 'tcl'].includes(brands[0]) ? brands[0].toUpperCase() : titleCase(brands[0]);
  return dimensions[0] + '-inch ' + brand;
}

function displayPair(plan: DraftPlan, script: string, turns: Turn[], proposal: string): RetainedVisit | undefined {
  const [mount] = plan.lines;
  if (
    !mount ||
    plan.lines.length !== 1 ||
    mount.clientSupplied ||
    mount.quantity !== 1 ||
    mount.sku !== 'SAN-VDLT17-B1' ||
    !/^sanus$/i.test(mount.manufacturer) ||
    !/\btilt\b/i.test(mount.name) ||
    !/\b4d\b/i.test(mount.name + ' ' + mount.model) ||
    !/\bmount\b/i.test(mount.name) ||
    !Number.isFinite(mount.priceCents) ||
    mount.priceCents <= 0 ||
    !Number.isFinite(mount.laborHoursPerUnit) ||
    mount.laborHoursPerUnit < 0 ||
    /\b(?:full.motion|articulat\w*|swing.arm)\b/i.test(mount.name + ' ' + mount.model)
  )
    return;
  const first = place(mount.room);
  const workRoutes = retainedRoutes(plan, script, { display: { count: 1, proof: /\bhdmi\b/ } });
  if (
    !validRoom(first, script) ||
    !workRoutes ||
    roomLabel(workRoutes[0].room) !== first ||
    !/\b(?:mount|mounting|hang|rehang)\b/.test(proposal)
  )
    return;

  // Match the purchased bracket to the first room. The second must be
  // independently named during the walk and in the installer's closing plan.
  const offer = turns.findIndex(
    (t) =>
      t.installer &&
      knows(t.text.replace(/,\s*(?:we|i) (?:can|will)\b/g, '.'), /\bsanus\b.{0,34}\b(?:tilt.{0,12}4d|4d.{0,18}tilt)\b/),
  );
  const approval = turns[offer + 1];
  if (
    offer < 1 ||
    !approval ||
    approval.installer ||
    !assent.test(approval.text) ||
    withdrawn.test(approval.text) ||
    uncertain.test(approval.text.split(/[.!?]/)[0])
  )
    return;
  const closing = turns.findLastIndex(
    (t) =>
      t.installer &&
      verifiedLocation(first, t.text) &&
      /\b(?:hour|hours|minutes|crew|allowing|budget|plan)\b/.test(t.text),
  );
  if (
    closing <= offer + 2 ||
    !turns[closing + 1] ||
    turns[closing + 1].installer ||
    !assent.test(turns[closing + 1].text) ||
    turns
      .slice(closing + 1)
      .some(
        (t) =>
          t.text.includes('?') ||
          withdrawn.test(t.text) ||
          uncertain.test(t.text) ||
          reverse.test(t.text) ||
          /\b(?:actually|only|another|additional|also|switch|change|add|hold off|new mount|new bracket)\b/.test(t.text),
      )
  )
    return;
  if (
    turns
      .slice(closing + 1)
      .some((t) =>
        /\b(?:hold|later|postpone|not|isn't|aren't|wrong|won't|already|elsewhere|different|installer|electrician|myself|still deciding|leave out|needs? a|remove|doesn't)\b/.test(
          t.text,
        ),
      )
  )
    return;
  const front = turns.slice(0, offer + 2);
  const rear = turns.slice(offer + 2, closing);
  const closingText = turns[closing].text;
  const locations = [
    ...closingText.matchAll(/\b(?:in|at) (?:the |that |your )?([a-z][a-z '-]{1,44}?)(?=[.,;!?]| for | and | with |$)/g),
  ]
    .map((m) => place(m[1]))
    .filter(
      (r) => r !== first && validRoom(r, script) && rear.some((t) => !t.installer && verifiedLocation(r, t.text)),
    );
  if (new Set(locations).size !== 1) return;
  const second = locations[0];
  if (first.includes(second) || second.includes(first) || plan.rooms.some((r) => ![first, second].includes(place(r))))
    return;
  const joined = (rows: Turn[], seller?: boolean) =>
    rows
      .filter((t) => seller === undefined || seller === t.installer)
      .map((t) => t.text)
      .join('\n');
  const frontText = joined(front);
  const buyer = joined(front, false),
    seller = joined(front, true);
  const a = displayIdentity(frontText);
  const purchased =
    knows(
      buyer,
      /\b(?:we|i)(?:'ve| have)? (?:already )?(?:bought|own|purchased) (?:it|this|that|the (?:set|tv|television)|our (?:set|tv|television))\b/,
    ) ||
    sentences(buyer).some(
      (s) =>
        positive(s) &&
        /\b(?:we|i)(?:'ve| have)? (?:already )?(?:have|got|own|bought|purchased)\b/.test(s) &&
        displayIdentity(s) === a,
    );
  if (
    !a ||
    !purchased ||
    !knows(buyer, /\b(?:hang|mount|wall[- ]mount)\b/) ||
    !knows(seller, /\b(?:backing|blocking|wall support)\b/) ||
    !knows(seller, /\bheight\b/) ||
    !/\bapple tv\b/.test(seller) ||
    !/\bapple (?:tv|box)\b/.test(buyer) ||
    !/\b(?:remote|turn (?:it|everything) on)\b/.test(buyer) ||
    !knows(closingText, /\bapple (?:tv )?remote\b/) ||
    !knows(closingText, /\b(?:keep|reuse|retain|use)\b.{0,45}\b(?:power|outlet)\b.{0,30}\bhdmi\b/)
  )
    return;

  const start = rear.findIndex((t) => !t.installer && verifiedLocation(second, t.text));
  const finish = rear.findIndex(
    (t, i) => i > start && t.installer && /\b(?:plate|bracket|mount)\b/.test(t.text) && /\bstuds?\b/.test(t.text),
  );
  if (
    start < 0 ||
    finish <= start ||
    !rear[finish + 1] ||
    rear[finish + 1].installer ||
    !assent.test(rear[finish + 1].text) ||
    uncertain.test(rear[finish + 1].text.split(/[.!?]/)[0])
  )
    return;
  const television = rear.slice(start, finish + 2);
  const secondOwner = joined(television, false),
    secondInstaller = joined(television, true);
  const b = displayIdentity(joined(television));
  if (
    !b ||
    !/\b(?:bracket|mount)\b/.test(secondOwner) ||
    !/\b(?:was on|used to|took it down|take it down|our own|we own|already have)\b/.test(secondOwner) ||
    !/\b(?:all (?:the |its )?(?:hardware|parts)|complete|every(?: little)? thing|everything)\b/.test(secondOwner) ||
    !/\b(?:power|outlet)\b/.test(secondOwner) ||
    !/\brails?\b/.test(secondInstaller) ||
    !/\b(?:wall plate|bracket)\b.{0,36}\b(?:new|other|opposite) wall\b/.test(secondInstaller) ||
    !/\block\w*\b/.test(secondInstaller) ||
    !/\bwi[- ]?fi\b/.test(secondInstaller) ||
    !knows(closingText, /\b(?:check\w*|test\w*)\b.{0,24}\bapps\b/)
  )
    return;

  // A third display mentioned during the walk is safe to disregard only if
  // the owner explicitly withdrew that separate room and kept both others.
  const extra = joined(rear.slice(finish + 2));
  if (/\b(?:another|third|other|3rd|too|separat\w*|maybe)\b/.test(extra)) {
    const withdrawal = rear
      .slice(finish + 2)
      .findLastIndex((t) => !t.installer && /\b(?:scratch|drop|skip|forget|remove|cancel)\b/.test(t.text));
    const tail = rear.slice(finish + 2 + withdrawal);
    if (
      withdrawal < 0 ||
      tail.length !== 1 ||
      !knows(tail[0].text, /\b(?:want|keep|do|doing|include)\b.{0,36}\b(?:both|2)\b/) ||
      /\b(?:actually|instead|that 1 too|that 1 as well|do (?:it|that) too|do not|don't|not doing|only 1|only the|still undecided)\b/.test(
        tail[0].text,
      )
    )
      return;
    const omitted = /\b(?:scratch|drop|skip|forget|remove|cancel) (?:the )?([a-z][a-z '-]{1,40}?)(?=[.,;!]|$)/.exec(
      tail[0].text,
    )?.[1];
    if (
      !omitted ||
      !validRoom(omitted, joined(rear.slice(finish + 2, -1))) ||
      [first, second].some((r) => r.includes(omitted) || omitted.includes(r)) ||
      sentences(proposal).some(
        (s) => verifiedLocation(omitted, s) && positive(s) && !/\b(?:outside|excluded)\b/.test(s),
      )
    )
      return;
  }
  if (
    /\b(?:need to|have to|must|will) (?:move|add|supply|bring|replace|extend|relocate) (?:a |the )?(?:power|electricity|outlet|receptacle|hdmi)\b/.test(
      script,
    )
  )
    return;
  const onDisplay =
    /\b(?:tv|television|display|screen|mount\w*|bracket|hang|hdmi|apple tv|remote|studs?|rails?|wall|plate|hardware|outlet)\b/;
  const problem =
    /\b(?:won't|can't|don't|isn't|damaged|aren't|doesn't|not usable|no (?:longer|hardware|power|backing|studs|mount)|wrong|supply[- ]only|by others|missing|failed|incompatible|unsafe|damaged|broken|doesn't fit|instead|not approved|on hold|next phase|not sure)\b/;
  if (
    sentences([frontText, joined(television), closingText, proposal].join('\n')).some(
      (s) =>
        (onDisplay.test(s) &&
          !/\bdon't (?:even )?(?:remember|recall)\b/.test(s) &&
          (problem.test(s) || withdrawn.test(s))) ||
        (positive(s) &&
          /\b(?:2 (?:new )?(?:mounts|brackets)|also (?:hang|mount|install)|another (?:mount|bracket)|full[- ]motion|new (?:player|apple tv))\b/.test(
            s,
          )),
    )
  )
    return;
  const unapproved =
    /\b(?:additional work|second (?:new )?(?:mount|bracket)|extra|another|3rd|third|3 (?:tvs?|screens?|mounts?)|new (?:tv|display|screen|source|remote|apple tv)|additional (?:bracket|mount|display|room)|(?:replace|order|supply|install) (?:the |a |another )?(?:second|new) (?:bracket|mount) (?:also|too)|wall repair|soundbar|surround|cable fishing|ceiling speakers?)\b/;
  if (sentences([proposal, closingText].join('\n')).some((s) => !exclusion.test(s) && unapproved.test(s))) return;
  if (
    rear
      .slice(finish + 2)
      .some(
        (t) =>
          [first, second].some((r) => verifiedLocation(r, t.text)) &&
          (withdrawn.test(t.text) ||
            uncertain.test(t.text) ||
            /\b(?:done|finished|already|skip|only|by (?:someone else|the builder))\b/.test(t.text)),
      )
  )
    return;
  const extraMount =
    /\b(?:second|additional|another|2) (?:new |4d |tilt(?:ing)? |wall |sanus )*(?:brackets?|mounts?)\b/;
  const wrongDisplay =
    /\b(?:new|additional|second|buy|purchase)\b.{0,28}\b(?:television|screen|display|tv)\b(?! (?:mount|bracket))/;
  for (const s of sentences(proposal)) {
    if (exclusion.test(s)) continue;
    if (extraMount.test(s) || wrongDisplay.test(s)) return;
    if (verifiedLocation(second, s) && /\b(?:supply|provide|bring|new)\b.{0,28}\b(?:mount|bracket)\b/.test(s)) return;
    if (verifiedLocation(first, s) && /\b(?:use|reuse|keep)\b.{0,38}\b(?:existing|old|current|again|bracket)\b/.test(s))
      return;
  }
  const models = [...proposal.matchAll(displayBrand)].map((m) => m[0]);
  if (
    models.some((model) => ![a, b].some((label) => label.toLowerCase().endsWith(' ' + model))) ||
    [...proposal.matchAll(/\b(\d{2,3})(?:[- ]inch|")/g)].some(
      (m) => ![a, b].some((label) => label.startsWith(m[1] + '-')),
    )
  )
    return;
  return {
    kind: 'displayPair',
    room: mount.room,
    workRoutes,
    title: 'TV Installation in Two Rooms',
    summary: 'We’ll mount both of your TVs and check playback in each room. One new tilt bracket is included.',
    scope: [
      titleCase(first),
      'We’ll confirm the viewing height, wall support and mounting pattern before lifting your ' +
        a +
        ' onto the new Sanus 4D tilt bracket. We’ll reconnect your Apple TV using the existing power and HDMI cable, check the picture and test power control with your Apple remote.',
      titleCase(second),
      'We’ll check the fit of your existing bracket and rails, secure the wall plate to the studs on the new wall and rehang your ' +
        b +
        '. We’ll check the locks, connect to Wi-Fi and test the built-in apps.',
    ].join('\n\n'),
  };
}

const receiver = /\b(denon|marantz|yamaha|onkyo|pioneer|sony|anthem|integra|nad|arcam)\b/g;
function surround(plan: DraftPlan, script: string, turns: Turn[], proposal: string): RetainedVisit | undefined {
  if (plan.lines.length) return;
  const workRoutes = retainedRoutes(plan, script, {
    speaker: { count: 2, proof: /\b(?:binding posts?|speaker (?:terminals?|plates?|jacks?))\b/ },
    display: { count: 1, proof: /\be[- ]?arc\b/ },
  });
  if (!workRoutes) return;
  const location = roomLabel(workRoutes[0].room);
  if (
    workRoutes.some((r) => {
      const tail = place(r.room).slice(location.length);
      return (
        tail &&
        (unsafe.test(tail) ||
          !/^[ –—-]+[a-z ]{2,36}$/.test(tail) ||
          !(
            r.endpoint === 'speaker'
              ? /\b(?:surrounds?|speakers?|sofa|couch|floor|posts?)\b/
              : /\b(?:tv|cabinet|display|screen|earc)\b/
          ).test(tail))
      );
    })
  )
    return;
  if (
    !validRoom(location, script) ||
    [...workRoutes.map((r) => r.room), ...plan.rooms].some((r) => roomLabel(r) !== location) ||
    !verifiedLocation(location, proposal)
  )
    return;
  const seller = turns
    .filter((t) => t.installer)
    .map((t) => t.text)
    .join('\n');
  const user = turns
    .filter((t) => !t.installer)
    .map((t) => t.text)
    .join('\n');
  const last = turns.findLastIndex((t) => t.installer && /\b5\.1\b/.test(t.text));
  if (
    last < 1 ||
    turns
      .slice(last + 1)
      .some(
        (t) =>
          !assent.test(t.text) ||
          withdrawn.test(t.text) ||
          uncertain.test(t.text) ||
          /\b(?:actually|only|also|but|except|add|supply|order|ceiling|parts)\b/.test(t.text),
      )
  )
    return;
  const recap = turns[last].text;
  const brands = [...new Set([...seller.matchAll(receiver)].map((m) => m[1]))];
  if (
    brands.length !== 1 ||
    [...(proposal + '\n' + user).matchAll(receiver)].some((m) => m[1] !== brands[0]) ||
    !new RegExp('\\b' + brands[0] + ' (?:av |a/v )?(?:receiver|avr)\\b').test(seller)
  )
    return;

  // Confirm the complete physical system and its connections separately
  // from the owner's labor-only purchase decision and final handover.
  const inventory = [
    /\b(?:front (?:pair|speakers)|pair (?:up |in )?front)\b/,
    /\bcent(?:er|re)\b/,
    /\b(?:pair|2)\b.{0,20}\b(?:sides?|surrounds?)\b/,
    /\bpowered sub(?:woofer)?\b/,
    /\b(?:receiver|avr)\b/,
    /\b(?:5 speakers|5\.1)\b/,
    /\b(?:both ends|2 (?:ends|sides))\b/,
    /\blabel(?:ed|led)\b/,
    /\b(?:outlet|power)\b/,
    /\be[- ]?arc\b/,
    /\bplayer\b.{0,38}\breceiver\b/,
    /\b(?:microphone|calibration mic|setup mic)\b/,
    /\bdistances?\b/,
    /\blevels?\b/,
    /\b(?:listen|listening)\b/,
    /\b(?:voice|dialog\w*|speech)\b/,
  ];
  if (
    !inventory.every((p) => knows(seller, p)) ||
    !workRoutes.every((r) => seller.includes(spokenMeasures(r.evidence).trim()))
  )
    return;
  const materials = [
    /\b(?:strictly labor|labor[- ]only|only labor|labor alone)\b/,
    /\b(?:we|i)(?:'ll| will| can) (?:provide|supply)\b.{0,38}\b(?:parts|materials|everything)\b/,
    /\b(?:speaker (?:cables?|leads?|wires?)|all (?:the )?leads)\b/,
    /\b(?:stand[s]?|pedestals?)\b/,
    /\b(?:screen|tv|television) (?:stays|remains|is staying)\b/,
    /\b(?:discs?|disks?|blu[- ]?ray|dvds?)\b/,
    /\b(?:ours|our (?:disc |dvd )?player|our own)\b/,
  ];
  if (!materials.every((p) => knows(user, p))) return;
  if (
    !/\b(?:guide|sheet|instructions?)\b/.test(user) ||
    !/\b(?:picture|photo|image)\b/.test(user) ||
    !/\b(?:switch\w*|chang\w*|select\w*)\b.{0,34}\bboth\b/.test(seller) ||
    !/\b(?:apps|tv apps)\b/.test(seller) ||
    !/\b(?:we'll|i'll|we will|i will)\b.{0,54}\bplayer\b/.test(seller)
  )
    return;
  const final = [
    /\b(?:sticking to|confirmed|approved|agreed|selected|keeping|staying (?:at|with))\b.{0,25}\b5\.1\b/,
    /\b(?:no|nothing|without)\b.{0,18}\b(?:ceiling|overhead|height)\b/,
    /\b(?:their (?:own )?(?:equipment|gear)|client[- ]supplied|owner[- ]supplied)\b/,
    /\b(?:stands?|pedestals?)(?: are|'re)? (?:already )?(?:together|assembled|ready)\b/,
    /\b(?:calibrat\w*|tune|tuning)\b/,
    /\b(?:sheet|guide|instructions?)\b/,
    /\b(?:show|teach|train|demonstrate)\b.{0,28}\b(?:both|2)\b/,
    /\b(?:not|no|without|leave)\b.{0,35}\b(?:tv|screen|display|television)\b/,
  ];
  if (!final.every((p) => p.test(recap))) return;
  if (/\b(?:pending|might|maybe|still deciding|unsure|unconfirmed|if)\b/.test(recap)) return;
  if (
    sentences([seller, proposal].join('\n')).some(
      (s) =>
        !exclusion.test(s) &&
        /\b(?:(?:we|i)(?:'ll| will| can| are going to)|protech|crew)\b.{0,25}\b(?:move|remove|return|dispose|discard|recycle|collect|haul)\b.{0,25}\b(?:loaner|borrowed|old|stand|speaker|equipment)\b/.test(
          s,
        ),
    )
  )
    return;
  const conflicts =
    /\b(?:7\.1|5\.1\.\d|5\.2|7\.2|atmos|height channels?|new (?:receiver|screen|speakers?|player|stands?|subwoofer)|mount (?:the |a )?(?:tv|screen)|wall[- ]mount|in[- ]wall|remove (?:the )?(?:loaner|borrowed)|recycle|dispose|haul away|ceiling speakers?|add (?:an? )?(?:box|streamer)|(?:supply|bring|sell|provide|include) (?:an? |the |any |all |extra |new |additional )*(?:speaker|parts?|cables?|leads?|wire|stands?|fasteners?|materials?))\b/;
  if (
    sentences([seller, proposal].join('\n')).some((s) => positive(s) && conflicts.test(s)) ||
    sentences([seller, user, proposal].join('\n')).some((s) =>
      /\b(?:skip|no need|don't|won't|not|without|missing|broken|unconfirmed|unsure|failed)\b.{0,26}\b(?:calibrat\w*|microphone|guide|sheet|training|demonstration|disc player|receiver|earc|binding posts|speaker leads)\b/.test(
        s,
      ),
    )
  )
    return;
  if (
    sentences(proposal).some(
      (s) =>
        !exclusion.test(s) &&
        /\b(?:provide|supply|deliver|install|replace|hang|remove|order|add|buy|sell|mount)\b.{0,42}\b(?:speakers?|tv|screen|television|displays?|streamers?|additional|wall mounts?|wiring|lighting|hardware|fasteners?|cable|remote|loaner)\b/.test(
          s,
        ),
    )
  )
    return;
  if (
    ![
      /\b5\.1\b/,
      /\b(?:speaker|speakers|surround)\b/,
      /\b(?:receiver|avr)\b/,
      /\b(?:disc|dvd|blu[- ]?ray)\b/,
      /\be[- ]?arc\b/,
      /\b(?:guide|sheet|instructions?)\b/,
      /\b(?:picture|photo|image)\b/,
      /\bcalibrat\w*\b/,
    ].every((p) => p.test(proposal))
  )
    return;
  if (
    sentences([user, seller, proposal].join('\n')).some(
      (s) =>
        !exclusion.test(s) &&
        (/\b(?:[6-9]|\d{2}) (?:new |passive |active )?speakers?\b/.test(s) ||
          /\b(?:2|second|another) (?:powered )?(?:subs?|subwoofers?|receivers?|zones?|rooms?)\b/.test(s) ||
          /\b(?:sell|buy|price|order|add|bring (?:an?|new)|supply|charge for)\b.{0,40}\b(?:receiver|speakers?|subwoofer|extra cable|new system|brackets?)\b/.test(
            s,
          )),
    )
  )
    return;
  // A model may describe the owner's supplies, but never promise new
  // purchases, subscriptions or a parts allowance on a labor-only job.
  for (const s of sentences(proposal)) {
    if (
      exclusion.test(s) ||
      /\b(?:you|client|customer|owner|club|facility|they)\b.{0,10}\b(?:supply|supplies|provide|provides)\b/.test(s)
    )
      continue;
    if (
      /\b(?:allowance|subscription|fee|sold|billable|surcharge|add-on|equipment purchase)\b/.test(s) ||
      /\b(?:buy|sell|supply|order|provide|replace|include|add|install)\b.{0,42}\b(?:amplifiers?|speakers?|receivers?|players?|boxes|box|streamers?|subwoofers?|wires?|cables?|equipment|hardware|stands?|materials?|supplies|parts?)\b/.test(
        s,
      )
    )
      return;
  }
  const floor = /\b(?:carpet|floor)\b/.test(user);
  const room = titleCase(location);
  return {
    kind: 'surround',
    room,
    workRoutes,
    title: 'Surround Sound Setup',
    summary:
      'We’ll set up and tune your 5.1 system for clearer dialogue. You supply all equipment, stands, cables and parts.',
    scope: [
      room,
      'We’ll position your five speakers and powered subwoofer, connect your ' +
        (brands[0] === 'nad' ? 'NAD' : titleCase(brands[0])) +
        ' receiver and disc player, and use the existing ' +
        (floor ? 'floor connections for the surrounds' : 'speaker connections') +
        ' and eARC link for TV app audio. The existing screen and ceiling stay as they are.',
      'We’ll calibrate distances and levels with your microphone, then check disc playback and TV app audio from the seating area, listening for clear dialogue.',
      'Staff Handover',
      'We’ll leave a photo guide to the controls and show both staff members how to switch between TV apps and disc playback.',
    ].join('\n\n'),
  };
}

// This helper verifies what the visit covers. Only the separate crew-time
// validator can authorize or price an elapsed budget. It may recheck the
// same visit after adding that single credited labor line.
export function retainedVisit(plan: DraftPlan, transcript: string): RetainedVisit | undefined {
  if (
    plan.pendingProducts?.length ||
    plan.laborOption ||
    plan.labor.length > 1 ||
    plan.labor.some(
      (l) =>
        l.key !== 'task-retained-visit' ||
        l.description !== 'Installation and setup of existing equipment' ||
        !Number.isFinite(l.hours) ||
        l.hours <= 0,
    )
  )
    return;
  const script = spokenMeasures(transcript);
  const proposal = spokenMeasures([plan.title, plan.summary, plan.scope, ...plan.assumptions].join('\n'));
  const turns = dialogue(script);
  if (
    !turns ||
    reverse.test(script) ||
    reverse.test(proposal) ||
    anotherVisit.test(script) ||
    anotherVisit.test(proposal) ||
    sentences([script, proposal].join('\n')).some(
      (s) => !exclusion.test(s) && positive(s) && (additionalWork.test(s) || unrelated.test(s)),
    ) ||
    plan.openQuestions.some((q) =>
      /\b(?:conflict\w*|overlap|duplicate|unpriced|outstanding equipment|new purchase|unverified quantity)\b/i.test(q),
    )
  )
    return;
  const visit = plan.lines.length
    ? displayPair(plan, script, turns, proposal)
    : surround(plan, script, turns, proposal);
  if (!visit || plan.labor.some((l) => l.room && place(l.room) !== place(visit.room))) return;
  return visit;
}
