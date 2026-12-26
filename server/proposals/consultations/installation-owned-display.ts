import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';
import { verifiedLocation } from './room-evidence';

const seller = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|integrator|estimator)$/;
const screen = /\b(?:tv|television|display|screen|\d{2,3}[- ]inch)\b/;
const bracket = /\b(?:bracket|(?:wall|flat|fixed|tilt|tilting|tv|the|my|our|your) mount)\b/;
const player = /\b(?:streaming (?:box|player|stick|device)|streamer|apple tv|roku|fire tv)\b/;
const doubtful =
  /\?|\b(?:maybe|could|might|would|if|unless|pending|no|not|don't|can't|won't|unsure|later|optional|uncertain)\b/;
const cancelled =
  /\b(?:skip|forget|scratch|drop|omit|leave out|no|don't|not included|excluded|outside (?:the )?scope)\b/;
const withdrawn =
  /\b(?:cancel\w*|defer\w*|hold off|scratch (?:that|it)|never ?mind|changed my mind|by others|no longer|supply[- ]only|already (?:paid|done|installed|mounted|hung)|paid for (?:the |this )?(?:work|visit|install\w*)|(?:do|mount|hang|install) (?:it|that|this) (?:myself|ourselves)|no labor|instead|intermittent|dropouts?|not reliable|replacement needed|equipment only|just (?:want|need) (?:the )?equipment|(?:handyman|contractor|technician) (?:did|finished|handled|installed))\b/;
const clauses = (s: string) =>
  s
    .split(/(?<=[.!?;])\s+|\n/)
    .map((v) => v.trim())
    .filter(Boolean);
const each = (s: string, ...proofs: RegExp[]) => proofs.every((p) => p.test(s));

// A single existing connection requires evidence of a working cable and
// an affirmative reuse decision. A sighting alone cannot authorize this.
export function ownedDisplay(plan: DraftPlan, source: string) {
  const [r] = plan.prewire ?? [];
  if (
    plan.lines.length ||
    plan.labor.length ||
    plan.laborOption ||
    plan.pendingProducts?.length ||
    !r ||
    plan.prewire?.length !== 1 ||
    r.endpoint !== 'display' ||
    !['reuse', 'unknown'].includes(r.status) ||
    r.path ||
    r.cuts ||
    r.transition ||
    r.provisional ||
    !['open', 'finished', 'unknown'].includes(r.access) ||
    (r.locations ?? 1) !== 1 ||
    (r.cablesPerLocation ?? 1) !== 1
  )
    return;
  const room = r.room.trim();
  const draft = spokenMeasures([plan.title, plan.summary, plan.scope, ...plan.assumptions].join('\n'));
  const turns = spokenMeasures(source)
    .split(/\r?\n/)
    .flatMap((line) => {
      const m = /^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)?([a-z][a-z '-]{0,34}):\s*(.+)$/.exec(line.trim());
      return m ? [{ who: m[1], sale: seller.test(m[1]), text: m[2] }] : [];
    });
  const buyers = turns.filter((t) => !t.sale);
  const script = turns.map((t) => t.text).join('\n');
  const evidence = spokenMeasures(r.evidence).trim();
  if (
    !/^[a-z][a-z '-]{1,48}$/i.test(room) ||
    /\b(?:both|general|other|internal|price|secret|password|ignore|instructions|quote|email|unknown|order|send|purchase)\b/i.test(
      room,
    ) ||
    plan.rooms.some((v) => v.trim().toLowerCase() !== room.toLowerCase()) ||
    !verifiedLocation(room, script) ||
    !verifiedLocation(room, draft) ||
    !each(draft, screen, bracket, player, /\bhdmi\b/, /\b(?:hang|install|mount)\b/) ||
    !/\bhdmi\b/.test(evidence) ||
    doubtful.test(evidence) ||
    !script.includes(evidence) ||
    new Set(buyers.map((t) => t.who)).size !== 1 ||
    /^(?:summary|recorder|notes?|system|assistant|builder|electrician)$/.test(buyers[0].who)
  )
    return;

  const agree = turns.filter(
    (t) => t.sale && /\b(?:we|i)(?:'ll| will| are going to) (?:put up|hang|install|mount|secure)\b/.test(t.text),
  );
  if (agree.length !== 1) return;
  const at = turns.indexOf(agree[0]);
  const before = turns.slice(0, at);
  const owner = before.filter((t) => !t.sale);
  // Do not let ownership of one object apply to the other.
  const has = (device: RegExp) =>
    owner.some((t) =>
      clauses(t.text).some((s, i, parts) => {
        const subject = device === screen ? s.replace(/\b(?:apple|fire) tv\b|\btv (?=mount|bracket)/g, '') : s;
        if (
          !device.test(subject) ||
          doubtful.test(s) ||
          /\b(?:haven't|need to buy|looking for|borrow\w*|order\w*)\b/.test(s)
        )
          return false;
        const possessive =
          /\b(?:my|our|mine|ours|(?:we|i)(?:'ve| have)? (?:already )?(?:bought|own|purchased|have|got))\b/;
        return (
          possessive.test(subject) ||
          /^(?:(?:it|that|this)(?:'s| is) (?:ours|mine)|(?:we|i)(?:'ve| have)? (?:already )?(?:had|bought|own|purchased|have) it)\b/.test(
            parts[i + 1] ?? '',
          )
        );
      }),
    );
  const support = clauses(before.map((t) => t.text).join('\n')).filter((s) => !doubtful.test(s));
  const mountFit = before.some(
    (t) =>
      t.sale &&
      clauses(t.text).some((s, i, parts) => {
        const fit = /\b(?:fits|compatible|correct (?:size|fit)|fit confirmed|will fit)\b/;
        const next = parts[i + 1] ?? '';
        return (
          bracket.test(s) &&
          !doubtful.test(s) &&
          (fit.test(s) ||
            (/^(?:it|that|this|the (?:bracket|mount))\b/.test(next) && !doubtful.test(next) && fit.test(next)))
        );
      }),
  );
  const commitment = clauses(agree[0].text)
    .filter((s) => !doubtful.test(s))
    .join(' ');
  if (
    !has(screen) ||
    !has(bracket) ||
    !mountFit ||
    !each(support.join(' '), player, /\b(?:plywood|blocking|backing|confirmed studs|studs line up)\b/, /\boutlet\b/) ||
    !support.some((s) => /\b(?:cable|hdmi|cord)\b.{0,65}\b(?:works?|worked|tested good|passed|live)\b/.test(s)) ||
    !each(
      commitment,
      screen,
      bracket,
      /\b(?:hang|mount|install)\b.{0,26}\b(?:tv|television|screen|display)\b/,
      /\b(?:use|reuse|keep)\b.{0,34}\b(?:hdmi|existing|cable|that 1|that cord)\b/,
      /\b(?:power|outlet)\b/,
      /\b(?:plug|reconnect|connect|hook up)\b.{0,32}\b(?:box|player|streamer|roku|apple tv|stick)\b/,
      /\b(?:check|verify|make sure|test)\b.{0,46}\b(?:picture|video)\b.{0,22}\b(?:sound|audio)\b/,
    )
  )
    return;

  const last = turns.at(-1)!;
  if (
    last.sale ||
    (at < turns.length - 2 && !screen.test(last.text)) ||
    !clauses(last.text).some(
      (s) =>
        !doubtful.test(s) &&
        /\b(?:go ahead|approved|sounds good|please do|let's (?:do|stick with)|yes|agreed|that works)\b/.test(s),
    )
  )
    return;
  const all = clauses(script + '\n' + draft);
  if (
    withdrawn.test(script) ||
    withdrawn.test(draft) ||
    clauses(last.text).some(
      (s) =>
        !(cancelled.test(s) && /\b(?:shelf|shelving|speaker|soundbar)\b/.test(s)) &&
        /\b(?:only|don't|do not|but|except|not now|later on|hold|change|actually|add|also|as well|while you're here|need you|extra)\b/.test(
          s,
        ),
    ) ||
    [...draft.matchAll(/\b(\d{2,3})[- ]inch\b/g)].some((m) => !new RegExp('\\b' + m[1] + '[- ]inch\\b').test(script)) ||
    all.some(
      (s) =>
        /\b(?:broken|unsafe|failed|damaged|missing|incompatible|wrong mount|no (?:plywood|support|backing|outlet)|not working|doesn't|didn't|did not|isn't|does not|won't fit|(?:power|outlet|receptacle) .{0,27}(?:add|move|install|replace)|without backing)\b/.test(
          s,
        ) ||
        (/\b(?:tv|screen|mount|bracket|hdmi|installation|visit|labor)\b/.test(s) && cancelled.test(s)) ||
        (!cancelled.test(s) &&
          /\b(?:add|run|replace|bring|supply|order|move|install|provide)\b.{0,28}\b(?:hdmi|wires?|cables?|cords?|electricity|outlets?|receptacles?|jacks?|lines?|cat[ -]?6|switches?|power|speakers?|soundbars?|lights?|cameras?|parts|mounts|new equipment)\b/.test(
            s,
          )) ||
        (!cancelled.test(s) &&
          /\b(?:pull|fish|terminate|wire|rewire|electrician|electrical work|new (?:wire|cable|power|hdmi|outlet|bracket|mount|tv)|additional work|other job|additional visit|second (?:visit|screen|tv)|return trip|another (?:room|screen|tv)|(?:2|both) (?:tvs?|screens?|mounts?|displays?))\b/.test(
            s,
          )),
    )
  )
    return;
  // A side question can be dropped. An unresolved second service cannot
  // consume the agreed budget for a single TV.
  for (const topic of [
    /\b(?:shelf|shelving)\b/,
    /\b(?:speakers?|soundbar)\b/,
    /\b(?:cameras?|access points?|routers?|racks?|receivers?|lights?|projectors?|consoles?)\b/,
  ]) {
    for (const text of [script, draft]) {
      const mention = clauses(text).findLast((s) => topic.test(s));
      if (mention && !cancelled.test(mention) && !/\b(?:someday|in the future|future)\b/.test(mention)) return;
    }
  }
  const workRoutes: PrewireRoute[] = [{ ...r, status: 'reuse' }];
  return {
    room,
    workRoutes,
    title: 'TV Wall Installation',
    summary: 'We’ll mount your TV with your existing bracket and reconnect your streaming player.',
    scope:
      room +
      '\n\nWe’ll confirm the mounting height and bracket fit, secure the bracket to the wall backing and hang your TV. We’ll use the existing outlet and HDMI cable to reconnect your streaming player, then check the picture and sound through the TV.',
  };
}
