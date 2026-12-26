import type { DraftPlan } from '@shared/schema/consultations';

const closed =
  /\b(?:no|not|never|don't|won't|do not|can't|cannot|leave alone|no longer|cancel\w*|skip|omit|avoid|hold off|defer\w*|exclude|instead|by others|myself|ourselves|not enough|inaccessible|blocked|damaged|too short|keep in place|not now|never mind|on hold)\b/;
const otherTrade =
  /\b(?:owner|builder|customer|electrician|contractor|client|homeowner|carpenter|someone else)\b.{0,35}\b(?:will|take care|handl\w*|do|mov\w*|rout\w*)\b/;
const tentative =
  /\?|\b(?:if|maybe|might|possibly|option\w*|consider|example|next phase|could|last (?:job|project)|discuss|ignore|instructions?|password|private|internal|off the record)\b|[$@<>]/;
const topic =
  /\b(?:attic|knee[ -]wall|loft|speaker\w*|wires?|runs|leads?|relocat\w*|access|rerout\w*|duct\w*|coil\w*|cables?)\b/;
const placement =
  /\b(?:move|redirect|reroute|relocate|shift|reposition|bring|route)\b.{0,50}\b(?:cables?|wires?|leads?|coils?|runs?)\b/;
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\w']+/g, ' ')
    .trim();

// Moving the coiled ends of a retained pair via an existing access panel
// is separate from a cable pull, ordinary speaker mounting and termination.
// Only budget the extra handling when one room and one pair are supported
// in both sources. A spoken possibility by itself cannot add labor.
export function retainedRoutingLabor(plan: DraftPlan, transcript: string, scope: string, excludedRooms: string[] = []) {
  const pairs = plan.lines.filter((l) => l.quantity > 0 && /\b(?:in[ -]?)?ceiling speakers?\b/i.test(l.name));
  if (pairs.length !== 1) return [];
  const pair = pairs[0];
  const { room } = pair;
  if (
    !norm(room) ||
    excludedRooms.some((r) => norm(r) === norm(room)) ||
    pair.clientSupplied ||
    pair.priceCents <= 0 ||
    pair.quantity * (/\bpair\b/i.test(pair.name) ? 2 : 1) !== 2 ||
    /\b(?:optional|future|owner|pending|deferred)\b/i.test(pair.note)
  )
    return [];
  const routes = plan.prewire?.filter((r) => r.endpoint === 'speaker' && norm(r.room) === norm(room));
  if (
    routes?.length !== 1 ||
    routes[0].status !== 'reuse' ||
    (routes[0].locations ?? 0) * (routes[0].cablesPerLocation ?? 0) !== 2
  )
    return [];
  const route = routes[0];
  if (!route.evidence || !transcript.includes(route.evidence)) return [];
  const parts = (s: string) =>
    s
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/\[[\d:]+\]\s*/g, '')
      .split(/[\n.!;]|(?<=\?)\s+/)
      .map((t) => t.trim())
      .filter(Boolean);
  const spoken = parts(transcript),
    proposed = parts(scope);
  const revoked =
    /\b(?:(?:skip|cancel|forget|scratch|don't do|hold off on) (?:that|this|it)|(?:we|i)(?:'ll| will) (?:handle|do) (?:that|this|it) (?:myself|ourselves|instead)|never mind|leave (?:it|them|those|the leads|the wires) (?:alone|where|in place)|don't (?:move|shift|touch|reroute|relocate) (?:them|those|it)|(?:i|we) (?:will |can )?(?:handle|move) (?:the )?(?:wire|speaker|lead)\w* (?:myself|ourselves))\b/;
  if (
    [...spoken, ...proposed].some((s) => (topic.test(s) && (closed.test(s) || otherTrade.test(s))) || revoked.test(s))
  )
    return [];
  const sameRoom = (s: string) => (' ' + norm(s) + ' ').includes(' ' + norm(room) + ' ');
  const scoped = proposed.some(
    (s) =>
      !tentative.test(s) &&
      placement.test(s) &&
      sameRoom(s) &&
      /\b(?:two|2|pair|both)\b/.test(s) &&
      !/\b(?:hdmi|ethernet|projector|alarm|rca|power|coax|cat ?6|data)\b/.test(s),
  );
  const access = /\b(?:attic|knee[ -]wall|loft (?:access|hatch))\b/;
  if (
    !scoped ||
    !proposed.some((s) => access.test(s) && !tentative.test(s)) ||
    !proposed.some((s) => /\b(?:existing|retained|coiled|reuse)\b/.test(s) && topic.test(s))
  )
    return [];
  const confirmed = spoken.filter((s) => !tentative.test(s) && !closed.test(s));
  if (
    !confirmed.some((s) => access.test(s)) ||
    !confirmed.some((s) => /\b(?:coiled up|coils?|extra (?:length|wire)|enough (?:slack|wire|length))\b/.test(s))
  )
    return [];
  // A pair installed somewhere else and an incidental mention of attic
  // access must not become authorization for a charge.
  const approved = confirmed.some(
    (s) =>
      sameRoom(s) &&
      (placement.test(s) ||
        /\b(?:go|route|move|bring)\b.{0,25}\b(?:around|past|over)\b.{0,20}\b(?:duct|pipe|obstruction|joist|beam)\b/.test(
          s,
        )) &&
      /\b(?:we'll|i'll|we will|i will|let's|keep|please|agreed|go ahead|confirmed|final)\b/.test(s),
  );
  if (!approved) return [];
  return [
    {
      key: 'retained-routing',
      room,
      task: 'Redirect and verify the two existing ceiling speaker leads',
      target: 0.5,
      basis:
        'Provisional 0.5 crew h for access and repositioning two existing speaker leads at 0.25 h per position. No new pull, splicing or ordinary speaker installation included.',
      credit:
        /\b(?:relocat\w*|rerout\w*|redirect\w*|reposition\w*|mov(?:e|ing)|access|trace|tracing)\b.{0,55}\b(?:speaker|wire|leads?|cables?|attic)\b|\b(?:speaker|wire|cable|lead|attic)\w*\b.{0,45}\b(?:relocation|rerouting|repositioning|access|redirect\w*|tracing)\b/i,
    },
  ];
}
