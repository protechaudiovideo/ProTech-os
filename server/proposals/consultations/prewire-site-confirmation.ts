import type { PrewireRoute } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';
import { oneDuration } from './crew-duration';
import { evidenceLocations } from './prewire-evidence-locations';

type Reading = PrewireRoute & { cites?: number[] };
type Requirement = {
  role: string;
  state: string;
  room: string;
  quantity: number | null;
  cites: number[];
  anchor?: string;
};

const label = /^([^:]{1,40}):\s*/;
const seller = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|technician|estimator|integrator)$/i;
const buyer = /^(?:client|owner|homeowner|customer|manager|buyer|resident)$/i;
// An explicit customer commitment in the second sentence of a turn is
// still theirs. Do not re-create it as a provisional installer order.
export function customerPulls(sentences: string[]) {
  const pulls = new Set<number>();
  let voice = '';
  sentences.forEach((line, i) => {
    voice = label.exec(line)?.[1] ?? voice;
    if (
      buyer.test(voice) &&
      /\b(?:we|i)(?:['’]ll| will| am going to| are going to) (?:pull|run|wire|fish)\b/i.test(line) &&
      /\b(?:myself|ourselves|that|them|cables?|lines?|wires?|drops?|cat ?6|ethernet)\b/i.test(line)
    )
      pulls.add(i);
  });
  return pulls;
}
const normalize = (text: string) =>
  spokenMeasures(text)
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const conditional =
  /\?|\b(?:if|unless|maybe|may|might|possibly|probably|could|would|optional|tentative|later|previously|old job|last house|last job|example|instead|not|never|don't|can't|won't|without|no|except|excluding|by others|unconfirmed)\b/;
const supplyOnly =
  /\b(?:box(?:es)?|spools?|reels?|foot|feet|ft|cords?|jumpers?|kits?|connectors?|parts?|delivery|unopened|sealed)\b/;
const cable = /\b(?:cat(?:egory)?[ -]?[5-8][ea]?|ethernet|(?:data|network) (?:cables?|wires?|lines?|drops?|runs?))\b/;
const counted =
  /\b(\d+) (?:new |separate |dedicated |additional )*(?:cat(?:egory)?[ -]?[5-8][ea]?|ethernet|(?:network|data) (?:cables?|lines?|drops?|runs?|wires?))\b/g;
const endpoint = { ap: /\b(?:access points?|w?aps?)\b/, camera: /\bcameras?\b/ };
const otherWork =
  /\b(?:speakers?|displays?|televisions?|tvs?|audio|subwoofers?|coax|hdmi|shades?|lighting|fixtures?|power cord|patch cords?)\b/;
const disputed =
  /\b(?:change(?:d)? (?:it|that|the (?:quantity|count))|make (?:that|it)|scratch that|never mind|no longer|skip|cancel|withdraw|drop the|omit|exclude|defer|instead|leave out|hold off|don't|do not|won't|will not|cancelled|not needed|no|by others|(?:electrician|builder|contractor|homeowner|owner|customer|client) (?:to|will|is|can) (?:wire|run|pull|do|install|handle)\w*)\b/;

// Canonicalize a spoken position without ever using a model number, a
// neighboring station or a generic mounting surface to identify its room.
const place = (text: string) =>
  normalize(text).replace(/\b(top|bottom) of (?:the )?(?:stairs|staircase)\b/g, (_, end) =>
    end === 'top' ? 'upstairs landing' : 'downstairs landing',
  );
const aliases = (room: string) =>
  room
    .split(/\s+[-–—]\s+|\s+(?:by|near|at|above|under|behind)\s+/i)
    .map((x) => place(x).replace(/^the /, ''))
    .filter(
      (x) =>
        /[a-z]{3}/.test(x) &&
        !/^(?:room|wall|ceiling|spot|side|path|camera|access point|cable|line|data|network|location|plate)$/.test(x),
    );

// A multi-turn installation needs independent evidence of the count,
// destination, assignment and approval. The reader supplies candidates,
// never the authority to install. Raw words can veto even when uncited.
export function siteConfirmations(
  rows: Reading[],
  requirements: Requirement[],
  safe: string[],
  raw: string[],
  customer: Set<number>,
) {
  if (!requirements.length || !rows.some((r) => r.cites?.length)) return new Map<Reading, { room?: string; endpoint?: 'data' }>();
  let voice = '';
  const turns = raw.map((line, i) => {
    voice = label.exec(line)?.[1] ?? voice;
    const words = spokenMeasures(line.replace(label, ''));
    return { i, words, text: safe[i] ? words : '', installer: seller.test(voice), client: buyer.test(voice) };
  });
  const verified = evidenceLocations(rows, requirements, turns, safe, customer);
  const atRoom = (r: Reading, role: string) =>
    requirements.filter((v) => v.role === role && normalize(v.room) === normalize(r.room));
  const valid = (ids?: number[]) => ids?.length && ids.every((id) => !!safe[id - 1]);
  const cited = (r: Reading, i: number) => !!r.cites?.includes(i + 1);
  const names = new Map(rows.map((r) => [r, aliases(r.room)]));
  const hasDevice = (r: Reading, i: number) => {
    const hits = atRoom(r, r.endpoint);
    return (
      hits.length === 1 &&
      hits[0].state === 'include' &&
      hits[0].quantity === 1 &&
      valid(hits[0].cites) &&
      hits[0].cites.includes(i + 1)
    );
  };
  for (const row of rows) {
    if (verified.has(row)) continue;
    const { room, evidence, status, cablesPerLocation: count } = row;
    if (
      !valid(row.cites) ||
      !normalize(room) ||
      !evidence ||
      row.provisional ||
      row.cuts ||
      (row.transition && status !== 'reuse') ||
      row.access === 'blocked' ||
      (row.endpoint !== 'ap' && row.endpoint !== 'camera' && row.endpoint !== 'data')
    )
      continue;
    const hits = turns.filter((t) => safe[t.i]?.includes(evidence));
    if (hits.length !== 1 || !cited(row, hits[0].i)) continue;
    const { i, text } = hits[0];
    const unambiguous = names
      .get(row)!
      .filter((n) => !rows.some((r) => r !== row && r.endpoint === row.endpoint && names.get(r)!.includes(n)));
    const named = (words: string) => {
      const full = ' ' + place(words) + ' ';
      return unambiguous.some((n) => full.includes(' ' + n + ' '));
    };
    const local = turns.filter((t) => cited(row, t.i) && t.text && Math.abs(t.i - i) <= 30);
    const wire = atRoom(row, 'dataWire');
    const match =
      wire.length === 1 &&
      wire[0].cites.includes(i + 1) &&
      valid(wire[0].cites) &&
      wire[0].quantity === count &&
      (!wire[0].anchor || safe[i].toLowerCase().includes(wire[0].anchor.toLowerCase()))
        ? wire[0]
        : undefined;

    // A future installation assigned to a third party has no chargeable
    // destination here. Supplying them cable does not transfer the work.
    if (
      status === 'others' &&
      row.endpoint === 'data' &&
      count === null &&
      row.locations === null &&
      match?.state === 'others' &&
      hits[0].client &&
      named(text) &&
      !conditional.test(text.replace(/\blater\b/, ''))
    ) {
      const helper =
        /\b(?:my|our|the) ([a-z]+) (?:will (?:do|handle)|is (?:doing|handling)) (?:all )?(?:the )?(?:wiring|cabling|wire pulls?)\b/.exec(
          text,
        )?.[1];
      if (
        helper &&
        local.some(
          (t) =>
            t.i > i &&
            t.installer &&
            !conditional.test(t.text) &&
            named(t.text) &&
            /\bleave\b/.test(t.text) &&
            new RegExp('\\bto (?:your|the) ' + helper + '\\b').test(t.text),
        ) &&
        !turns
          .slice(i + 1)
          .some((t) => named(t.words) && /\b(?:we'll (?:pull|wire|run)|instead|cancel|take over)\b/.test(t.words))
      )
        verified.set(row, {});
      continue;
    }
    if (
      !hits[0].installer ||
      row.locations !== 1 ||
      !count ||
      supplyOnly.test(text) ||
      rows.some(
        (other) =>
          other !== row &&
          normalize(other.room) === normalize(room) &&
          ['ap', 'camera', 'data'].includes(other.endpoint),
      )
    )
      continue;
    const later = turns.slice(i + 1);
    if (
      later.some((t) => {
        const s = t.words;
        // A last-minute change may only repeat a quantity or pronoun.
        if (
          /^(?:actually[, ]+)?(?:never mind|scratch that|make (?:it|that) \d+|change (?:it|that) to \d+)[.!]?$/.test(s)
        )
          return true;
        if (customer.has(t.i)) return true;
        // A client may set aside a different, optional device in the next
        // sentence. Only exempt the pronoun when both statements are cited
        // by that option, with no reference to a cable or physical route.
        if (
          row.endpoint === 'data' &&
          t.client &&
          /\bhold off on (?:that|it)\b/.test(s) &&
          !/\b(?:cabl\w*|wir\w*|lines?|run|pull|cat ?6|plate|drops?|connections?)\b/.test(s) &&
          requirements.some(
            (v) =>
              v.state === 'optional' &&
              (v.role === 'ap' || v.role === 'camera') &&
              v.anchor &&
              safe[t.i - 1]?.includes(v.anchor) &&
              v.cites.includes(t.i) &&
              v.cites.includes(t.i + 1) &&
              !/\b(?:cables?|wires?|lines?|runs?|pulls?|wiring|drops?)\b/.test(turns[t.i - 1].words),
          )
        )
          return false;
        if (/\b(?:both|all|either)\b.*\b(?:failed|faulty|damaged|dead)\b/.test(s)) return true;
        if (/\b(?:cancel|scratch|skip|forget|hold off on|don't do|do not do) (?:it|that|everything|all)\b/.test(s))
          return true;
        if (
          !disputed.test(s) &&
          !/\b(?:failed|damaged|bad cable|new count|replac\w* (?:that|the) (?:cable|wire))\b/.test(s)
        )
          return false;
        return (
          named(s) ||
          /\b(?:cables?|wiring|lines?|pulls?|runs?|drops?|ethernet|jacks?|those|them)\b/.test(s) ||
          cable.test(s)
        );
      })
    )
      continue;
    const after = local.filter((t) => t.i > i && !conditional.test(t.text));
    if (
      status === 'reuse' &&
      count === 1 &&
      row.endpoint !== 'data' &&
      !conditional.test(text) &&
      hasDevice(row, i) &&
      wire.every((v) => v.state === 'existing')
    ) {
      const pair = rows.filter((r) => r.endpoint === row.endpoint && r.evidence === evidence && r.status === 'reuse');
      const device = endpoint[row.endpoint];
      const joint =
        pair.length === 2 &&
        pair.every(
          (r) => r.locations === 1 && r.cablesPerLocation === 1 && valid(r.cites) && cited(r, i) && hasDevice(r, i),
        );
      // An installer can identify the existing devices as a counted group
      // rather than by room. Require the actual feeds and explicit use of
      // those same lines on the replacement pair, with no competing device.
      if (
        joint &&
        match?.state === 'existing' &&
        /\bboth (?:already )?have (?:a |an )?(?:network|data|ethernet|cat ?6) (?:cable|wire|line)s?\b/.test(text) &&
        requirements.filter((v) => v.role === row.endpoint && v.state === 'include').length === pair.length &&
        pair.every((r) => {
          const wires = atRoom(r, 'dataWire');
          return (
            wires.length === 1 &&
            wires[0].state === 'existing' &&
            wires[0].quantity === 1 &&
            valid(wires[0].cites) &&
            wires[0].cites.includes(i + 1) &&
            [i - 1, i, i + 1, i + 2].every((n) => cited(r, n))
          );
        }) &&
        local.some(
          (t) =>
            t.i === i - 1 &&
            t.installer &&
            device.test(t.text) &&
            !conditional.test(t.text) &&
            /\b(?:2|both) (?:are |of )(?:the |our |your )?(?:old|existing|current)\b/.test(t.text),
        ) &&
        after.some(
          (t) =>
            t.i === i + 1 &&
            t.installer &&
            /\bwe(?: can|'ll| will) (?:re)?use (?:both|these|those|the) (?:cables|lines|wires|drops)\b/.test(t.text) &&
            /\b(?:put in|install|fit|mount) 2\b/.test(t.text),
        ) &&
        after.some(
          (t) =>
            t.i === i + 2 && t.client && /^(?:all right|alright|okay|yes|good|fine|agreed|go ahead)[.!]?$/.test(t.text),
        )
      ) {
        verified.set(row, {});
        continue;
      }
      const use = after.some(
        (t) =>
          t.i <= i + 3 &&
          t.installer &&
          /\b(?:we|i)(?:'ll| will) .{0,48}\b(?:use|reuse|keep) (?:that|those|these|both|the (?:wires?|lines?|cables?))\b/.test(
            t.text,
          ),
      );
      if (!use) continue;
      if (
        named(text) &&
        /\b(?:a|1) (?:good|working|tested) (?:network |data |ethernet )?(?:line|drop|cable|wire)\b/.test(text)
      ) {
        verified.set(row, {});
        continue;
      }
      // For a joint test, reconcile the two explicitly named positions
      // against distinct included devices before applying the shared quote.
      if (
        !joint ||
        !/\b(?:a|1) (?:cable|wire|drop|line)\b.*\beach\b.*\bboth (?:check out|passed|test good|work)\b/.test(text) ||
        !after.some((t) => t.i <= i + 4 && t.installer && device.test(t.text) && /\b(?:each|both)\b/.test(t.text))
      )
        continue;
      if (
        local.some((t) => {
          if (t.i >= i || i - t.i > 5 || !t.client || conditional.test(t.text) || !pair.every((r) => cited(r, t.i)))
            return false;
          const positions = t.text.split(/\s+and\s+/);
          const assignments = positions.map((p) =>
            pair.filter((r) => names.get(r)!.some((n) => (' ' + place(p) + ' ').includes(' ' + n + ' '))),
          );
          return (
            positions.length === 2 &&
            positions.every((p) => /\b1 (?:by|at|in|over|on|near|above|behind)\b/.test(p)) &&
            assignments.every((matches) => matches.length === 1) &&
            assignments[0][0] !== assignments[1][0]
          );
        })
      )
        verified.set(row, {});
      continue;
    }
    if (
      status !== 'new' ||
      match?.state !== 'include' ||
      conditional.test(text.replace(/\bwe could (?=(?:pull|run|fish) )/, 'we will ')) ||
      /\b(?:existing|already|reuse|previous|supplied by|used to|instead|extra|spare|patch|approximately|about)\b/.test(
        text,
      )
    )
      continue;
    const amounts = [...text.matchAll(counted)];
    if (amounts.length !== 1 || Number(amounts[0][1]) !== count || !cable.test(spokenMeasures(evidence))) continue;
    if (row.endpoint === 'data') {
      // Two separate lines at one plate are a single pull when the
      // installer explicitly budgets, pulls and finishes them as a pair.
      if (
        count !== 2 ||
        !/\b(?:side by side|together|next to each other)\b.*\b(?:1|single|same) (?:wall |data )?plate\b/.test(text) ||
        later.some((t) =>
          /\b(?:(?:different|separate) (?:paths?|pulls?|routes?|plates?)|1 at a time|only 1|add (?:a |the )?third)\b/.test(
            t.words,
          ),
        ) ||
        (row.path && rows.some((r) => r !== row && r.path.toLowerCase() === row.path.toLowerCase()))
      )
        continue;
      const work = after.find(
        (t) =>
          t.installer &&
          !otherWork.test(t.text) &&
          /\b(?:pulling|running|fishing) (?:both|the pair)\b/.test(t.text) &&
          /\b(?:ends|terminat\w*)\b/.test(t.text) &&
          /\btest\w*\b/.test(t.text),
      );
      const request = local.some(
        (t) =>
          t.i < i &&
          t.client &&
          !conditional.test(t.text) &&
          /\b(?:(?:i|we)(?:'d)? (?:need|want|like)|give (?:me|us))\b.*\b1 for\b.+\b1 for\b/.test(t.text),
      );
      const budget =
        work &&
        after.some(
          (t) =>
            t.installer &&
            !otherWork.test(t.text) &&
            t.i <= work.i &&
            t.i >= work.i - 2 &&
            /\b(?:crew|team)\b/.test(t.text) &&
            /\b(?:pair|both)\b/.test(t.text) &&
            oneDuration(t.text)?.units,
        );
      if (
        request &&
        budget &&
        after.some(
          (t) =>
            t.installer &&
            t.i >= work.i &&
            named(t.text) &&
            /\b2 (?:[a-z]+ ){0,4}(?:connections|lines|drops|runs|cables)\b/.test(t.text),
        )
      )
        verified.set(row, {});
      continue;
    }
    if (count !== 1) continue;
    // A tentative customer walkthrough only becomes firm when a later
    // installer allowance repeats this cable and the customer approves it.
    if (
      hasDevice(row, i) &&
      named(text.split(/\bto\b/).at(-1) ?? '') &&
      /\b(?:pull|run|fish)\b.*\bfrom\b.*\bto\b/.test(text)
    ) {
      const budget = after.find(
        (t) =>
          t.installer &&
          !otherWork.test(t.text) &&
          oneDuration(t.text.replace(/\banother hour\b/, 'an hour'))?.units &&
          /\b(?:add|include|budget|allow|quote)\b/.test(t.text) &&
          named(
            /\b1 (?:[a-z]+ ){0,4}(?:cable|line|drop|wire|run)\b(?: (?:to|in|for) [a-z ]+)?/.exec(t.text)?.[0] ?? '',
          ) &&
          /\b(?:finish|terminat)\w* (?:at )?both ends\b/.test(t.text),
      );
      if (
        budget &&
        after.some(
          (t) =>
            t.i > budget.i &&
            t.i <= budget.i + 3 &&
            t.client &&
            /^(?:yes|good|great|okay|ok|agreed|go ahead|sounds good|do it)[.!]?$/.test(t.text) &&
            !turns.slice(budget.i + 1, t.i).some((v) => !v.installer || conditional.test(v.words)),
        )
      )
        verified.set(row, {});
      continue;
    }
    // A count can be a separate sentence between the route walk and
    // device placement. Require all three, the installer handoff and a
    // customer's explicit selection of that destination.
    const device = endpoint[row.endpoint];
    const route = local.find(
      (t) =>
        t.i === i - 1 &&
        t.installer &&
        named(t.text) &&
        !conditional.test(t.text) &&
        /\bfrom\b.*\b(?:to|into|through|via|under|above)\b/.test(t.text),
    );
    if (
      route &&
      hasDevice(row, i - 1) &&
      hasDevice(row, i + 1) &&
      /\b1 new\b/.test(text) &&
      after.some(
        (t) => t.i === i + 1 && t.installer && /\b(?:install|mount|put|fit)\b/.test(t.text) && device.test(t.text),
      ) &&
      after.some(
        (t) =>
          t.installer &&
          /\bwe(?:'ll| will)\b/.test(t.text) &&
          device.test(t.text) &&
          /\b(?:check|test|verify|connect|commission)\b/.test(t.text),
      ) &&
      after.some(
        (t) => t.client && named(t.text) && /\b(?:want|do|include|approve|go ahead|take care of)\b/.test(t.text),
      )
    )
      verified.set(row, {});
  }
  return verified;
}
