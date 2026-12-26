import type { DraftPlan } from '@shared/schema/consultations';
import { spokenMeasures } from './installation-ownership';

const label = /^(?:\[[\d:.]+\]\s*)?([\p{L}\d'’-]+(?: [\p{L}\d'’-]+)?)\s*:\s*/u;
const dealer = /^(?:installer|integrator|estimator|technician|pro[ -]?tech(?: av)?)$/;
const customer = /^(?:customer|client|homeowner|buyer|owner|resident|manager)$/;
const other = /^(?:builder|electrician|contractor|vendor|supplier|assistant)$/;
const uncertain =
  /\?|\b(?:if|unless|might|maybe|could|perhaps|possibly|probably|would|optional|example|last job|private|confidential|ignore|not|can't|don't|no|won't|later|unsure|assuming)\b/;
const subject =
  /\b(?:cables?|cat ?6|lines?|drops?|connections?|ports?|jacks?|(?:wall |face)?plates?|panel|basement|attic|runs?)\b/;
const changed =
  /\b(?:cancel\w*|skip|drop the|hold off|leave out|exclude|omit|do not|don't|won't|forget|scratch|instead|change\w*|replace\w*|different|no longer|no|only 1|just 1|unavailable|cannot|can't|need another|add (?:a |the )?third|use (?:the )?attic|not enough|occupied|reserved|broken|no room)\b/;
const panel = /\bpatch panel\b/;
const spare =
  /\b(?:(\d+) )?(?:available|open|free|empty|spare|unused) (?:patch )?(?:slots|spaces|ports|positions|spots)\b/;

function conversation(transcript: string) {
  return transcript
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const speaker = label.exec(line)?.[1].toLowerCase() ?? '';
      const sentences = line
        .replace(label, '')
        .split(/(?<=[.!?;])\s+/)
        .map((raw) => ({ raw, words: spokenMeasures(raw) }));
      return { speaker, sentences };
    });
}

// The route already carries the verified pull count. Corroborate the finish,
// path and two usable panel positions without changing that count or pricing.
export function pairedPanel(plan: DraftPlan, transcript: string): string | undefined {
  const routes = plan.prewire ?? [];
  const pair = routes.find((r) => r.status === 'new');
  if (
    !pair?.evidence ||
    pair.endpoint !== 'data' ||
    pair.locations !== 1 ||
    pair.cablesPerLocation !== 2 ||
    pair.access !== 'basement' ||
    pair.provisional ||
    routes.some((r) => r !== pair && (r.status !== 'others' || r.room === pair.room || r.provisional)) ||
    plan.lines.some(
      (l) => panel.test(l.name.toLowerCase()) || (l.clientSupplied && /\b(?:plate|jacks?)\b/i.test(l.name)),
    )
  )
    return;
  const turns = conversation(transcript);
  const hits = turns.filter((t) => t.sentences.some(({ raw }) => raw.includes(pair.evidence)));
  if (hits.length !== 1 || transcript.indexOf(pair.evidence) !== transcript.lastIndexOf(pair.evidence)) return;
  const offer = hits[0];
  if (!offer.speaker || customer.test(offer.speaker) || other.test(offer.speaker)) return;
  const opening = offer.sentences.find(({ raw }) => raw.includes(pair.evidence))!;
  if (
    uncertain.test(opening.words) ||
    turns.some(
      (t) =>
        t.speaker !== offer.speaker &&
        t.sentences.some(({ words }) =>
          /\b(?:i|we)(?:'ll| will| already)? (?:have|bought|own|supply|provide|bring)\b.{0,35}\b(?:jacks?|plate)\b/.test(
            words,
          ),
        ),
    ) ||
    !/\b2 (?:new |separate |dedicated )*cat(?:egory)?[ -]?6 (?:lines|runs|cables|drops)\b/.test(opening.words) ||
    !/\b(?:1|same|single) (?:two[ -]port |2[ -]port )?(?:wall |data |face)?plate\b/.test(opening.words)
  )
    return;

  const related = turns.slice(turns.indexOf(offer));
  const confirmed = related.slice(1, 4).some((t, i) => {
    if (!t.speaker || t.speaker === offer.speaker || other.test(t.speaker) || dealer.test(t.speaker)) return false;
    if (!dealer.test(offer.speaker) && !customer.test(t.speaker)) return false;
    const capacity = t.sentences.some(({ words }) => {
      const ports = spare.exec(words);
      return ports && (!ports[1] || Number(ports[1]) >= 2) && panel.test(words) && !uncertain.test(words);
    });
    const reply = related[i + 2];
    if (!capacity || reply?.speaker !== offer.speaker) return false;
    const agreed = reply.sentences.map(({ words }) => words).filter((s) => !uncertain.test(s));
    return (
      agreed.some((s) =>
        /\b(?:use|take|connect to|land on) (?:2|both) (?:of )?(?:those|these|them|ports|positions|spots)\b/.test(s),
      ) && agreed.some((s) => /\bbasement\b/.test(s) && /\b(?:come up|go up|bring up|pull|route|run|fish)\b/.test(s))
    );
  });
  if (!confirmed) return;

  const clauses = related.flatMap((t) => t.sentences.map(({ words }) => words));
  if (
    clauses.some((s, i) => {
      if (/\b(?:2 plates|second plate|separate (?:plates|paths)|new (?:patch )?panel|make (?:that|it) \d+)\b/.test(s))
        return true;
      if (subject.test(s) && changed.test(s)) return true;
      if (/\b(?:panel|ports?)\b.{0,20}\bfull\b|\bfull (?:patch )?panel\b/.test(s)) return true;
      if (!/\b(?:skip|cancel|hold off on|forget|scratch|don't do) (?:that|it|them|everything)\b/.test(s)) return false;
      const previous = clauses[i - 1] ?? '';
      return subject.test(previous) || !/\b(?:wireless|access point|camera|wi[ -]?fi)\b/.test(previous);
    })
  )
    return;
  return 'We’ll route two Cat 6 cables through the basement to one two-port wall plate and use two available ports on your existing patch panel.';
}
