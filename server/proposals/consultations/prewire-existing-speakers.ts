import type { PrewireRoute } from '@shared/schema/consultations';
import { routeRoom } from './prewire-locations';

type Reading = PrewireRoute & { cites?: number[] };
const label = /^([\w -]+?) (?:a (?:and|&) b|left (?:and|&) right|1 (?:and|&) 2|one (?:and|&) two)$/i;
const checked =
  /\b(?:we|i)(?:['’]ll| will) (?:check|test|trace|verify) (?:all )?(?:the |these |those )?(?:four|4) (?:existing |speaker )*(?:runs|wires|cables)\b/i;
const observed = /\b(?:these|those|there are|we have) (?:two|2)\b.{0,70}\bspeaker (?:wires|leads|cables)\b/i;
const placement =
  /\b(?:one|1) (?:at|on|for) each of (?:these|those|the existing) (?:speaker )?(?:wires|cables|leads)\b/i;
const redirect =
  /\b(?:go|move|route|bring|take)(?: (?:them|both|the (?:wires|leads)))? around (?:that |the |a )?(?:duct|pipe|obstruction)\b/i;
const covers = /\b(?:keep|leave) (?:the |those |these |existing |little |original |plastic )*(?:covers|plates)\b/i;
const words = (s: string) => ' ' + s.toLowerCase().replace(/\W+/g, ' ').trim() + ' ';

// Match complete label names, allowing a spoken abbreviation of "X Room".
// The four runs belong to two distinct pairs, never four per destination.
function labels(s: string) {
  const parts = s
    .replace(/^[\w'’-]+:\s*/, '')
    .replace(/[.!]$/, '')
    .split(/,\s*(?:and )?|;\s*/i);
  if (parts.length !== 2) return;
  const names = parts.map((p) =>
    label
      .exec(p)?.[1]
      ?.toLowerCase()
      .replace(/ room$/, ''),
  );
  if (names[0] && names[1] && names[0] !== names[1]) return [names[0], names[1]];
}

// "Keep the covers" alone must never qualify as retaining any wire.
export function installedSpeakerAnchor(s: string) {
  return !!labels(s) || observed.test(s) || placement.test(s) || covers.test(s);
}

export function inspectedSpeakerRuns(
  input: Reading,
  at: number,
  safe: string[],
  raw: string[],
  definite: (s: string, i: number) => boolean,
  spokenRoom: (s: string) => string,
) {
  if (
    !installedSpeakerAnchor(input.evidence) ||
    input.path ||
    input.cuts ||
    input.transition ||
    input.provisional ||
    !['unknown', 'finished', 'attic'].includes(input.access) ||
    !input.cites?.includes(at + 1) ||
    input.cites.some((n) => !Number.isInteger(n) || !safe[n - 1])
  )
    return;
  const room = routeRoom(input).toLowerCase();
  const short = room.replace(/ room$/, '');
  const withoutSplice = /\bwithout (?:putting )?(?:a |any )?(?:joint|splice)s?\b/i;
  const cited = input.cites
    .map((n) => n - 1)
    .sort((a, b) => a - b)
    .filter(
      (i) =>
        definite(safe[i].replace(withoutSplice, ''), i) &&
        !/\b(?:except|optional|unless|defer|future|instead|later|or|no|cannot|example|possibly|may)\b/i.test(safe[i]),
    );
  if (!cited.includes(at)) return;
  const schedules = cited.filter((i) => labels(safe[i])?.includes(short));
  if (schedules.length !== 1) return;
  const schedule = schedules[0];
  const test = cited.find(
    (i) =>
      i >= schedule &&
      i <= schedule + 15 &&
      checked.test(safe[i]) &&
      !/\b(?:client|homeowner|customer|owner|contractor|electrician|builder|by others)\b/i.test(safe[i]),
  );
  if (test === undefined) return;

  // Existing ends can be used in place, or redirected from an accessible
  // void. An inventory, a speaker count or a test by itself is insufficient.
  const end = cited.find((i) => i < schedule && i >= schedule - 60 && observed.test(safe[i]));
  const inRoom = (i: number) => words(safe[i]).includes(words(room));
  const mounted =
    end !== undefined &&
    cited.some(
      (i) =>
        i > end &&
        i <= end + 24 &&
        i < schedule &&
        placement.test(safe[i]) &&
        cited.some((j) => j >= end - 14 && j <= end && inRoom(j)) &&
        cited.some(
          (j) =>
            j > i && j <= i + 6 && /\b(?:just|use|do|install|keep) (?:the |those )?(?:two|2|pair)\b/i.test(safe[j]),
        ) &&
        [schedule, end, i].includes(at),
    );
  const slack = cited.find(
    (i) =>
      i < schedule &&
      /\benough (?:wire |cable )?(?:coiled|slack)\b.*\b(?:each|both) ends?\b.*\bwithout\b.*\b(?:joint|splice)s?\b/i.test(
        safe[i],
      ),
  );
  const moved =
    slack !== undefined &&
    cited.some(
      (i) =>
        i > slack &&
        inRoom(i) &&
        redirect.test(safe[i]) &&
        covers.test(safe[i]) &&
        /\b(?:two|2|both)\b/i.test(safe[i]) &&
        [schedule, i].includes(at),
    ) &&
    cited.some(
      (i) => i >= slack - 35 && i < slack && /\b(?:knee[ -]?wall|attic|crawl ?space|access hatch)\b/i.test(safe[i]),
    ) &&
    cited.some(
      (i) => i >= slack - 35 && i < slack && /\b(?:can get in|can reach|have access|clear access)\b/i.test(safe[i]),
    ) &&
    cited.some(
      (i) =>
        i > slack && i <= slack + 8 && /\b(?:leads|wires|cables) can come off\b.*\b(?:covers|plates)\b/i.test(safe[i]),
    );
  if (mounted === moved || (mounted && input.access === 'attic')) return;

  // Look beyond the selected citations, including redacted reversals. Do
  // not confuse a separate network pull or another room with this pair.
  const other = labels(safe[schedule])!.find((s) => s !== short)!;
  const conflict = raw.some((s, i) => {
    const local = words(s).includes(words(short));
    const place = spokenRoom(s);
    if (
      !local &&
      !/\b(?:all (?:four|4)|every|both rooms|all the)\b/i.test(s) &&
      (words(s).includes(words(other)) || (place && words(place) !== words(room)))
    )
      return false;
    if (
      !/\b(?:speakers?|also|then|except|plus)\b/i.test(s) &&
      /\b(?:cat ?[56]|ethernet|data|network|hdmi|rca|coax)\b/i.test(s)
    )
      return false;
    const nearby = cited.some((j) => Math.abs(i - j) <= 3);
    if (
      /\bif\b.*\b(?:bad|fail\w*)\b.*\b(?:ask|talk|review|discuss|stop|let you know)\b/i.test(s) &&
      !/\b(?:replace|new|run|pull|extend|splice|wire|install)\b/i.test(s)
    )
      return false;
    const work = s.replace(withoutSplice, '').replace(/\bno new (?:speaker )?(?:wire|cable|run|pull)s?\b/i, '');
    if (nearby && /\b(?:forget|cancel|skip|scratch|drop) (?:it|that|this|both)|\bnever mind\b/i.test(work)) return true;
    if (
      !/\b(?:wires?|wiring|cables?|cabling|runs|(?:speaker|a|that|this|the|one|each) run|leads?|coils?|speaker (?:lines?|pulls?))\b/i.test(
        s,
      ) &&
      !(moved && /\b(?:knee[ -]?wall|access|hatch|attic)\b/i.test(s)) &&
      !((local || nearby) && /\b(?:those|these|them|both|pair|speakers?|duct|pipe|covers?|plates?)\b/i.test(s))
    )
      return false;
    return (
      /\b(?:pull(?:ing)?|rewire|replace|extend|splice|abandon|skip|cancel|remove|except|instead|defer|omit|failed|damaged|broken|blocked|inaccessible|unusable|too short|no access|no slack|not enough|not sure|uncertain|no longer|by others|leave (?:those|them) alone|myself|ourselves|cannot|can['’]t|don['’]t|won['’]t|do not|electrician|builder|contractor)\b/i.test(
        work,
      ) ||
      /\b(?:new|extra|another|additional|run|install|add|fish) (?:a |one |1 |two |2 |the |new |speaker )*(?:wires?|wiring|runs?|cables?|pulls?)\b/i.test(
        work,
      ) ||
      /\b(?:not|never|unable to) (?:use|reuse|test|move|check|reach)\b|\b(?:owner|client|customer|homeowner|they) (?:will|can|to) (?:handle|move|test|check|provide|run|supply)\b/i.test(
        work,
      ) ||
      /\b(?:test|check|trace|have|found) (?:the |all |those )*(?:three|five|six|seven|eight|nine|ten|eleven|twelve|[35-9]|\d{2,}) (?:speaker )?(?:runs|wires|cables)\b/i.test(
        work,
      )
    );
  });
  if (!conflict) return { status: 'reuse' as const, locations: 2, cablesPerLocation: 1 };
}
