import type { PrewireRoute } from '@shared/schema/consultations';
import type { Section, Work } from './installation-scope';

const conflict =
  /\b(?:failed|broken|bad|damaged|failed to|didn't pass|did not pass|not (?:working|tested|ready|wired|connected)|unreliable|retest|unverified|(?:might|maybe)[^?.!]{0,34}(?:drop|cabling|wire|port|cable|feed)|unknown|won't work|cancel\w*|forget that|ignore that|scratch that|instead|separate drop|additional (?:cable|wire|line)|(?:pull|run|replace|need|add) (?:a |another |the |one |two )?(?:new )?(?:cables?|wires?|lines?|drops?))\b/;
const normalize = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');

// A single confirmed existing line and an unclassified record of the same
// feed are one route. Keep other endpoints, disputed counts, cuts, unknown
// destinations and extra cables on the regular engineering review.
export function readyExistingFeed(candidate: PrewireRoute, proof: string, sentences: string[]) {
  if (
    !candidate.room ||
    !candidate.evidence ||
    !['ap', 'camera'].includes(candidate.endpoint) ||
    candidate.status !== 'unknown' ||
    candidate.cuts ||
    candidate.transition ||
    candidate.provisional ||
    candidate.path ||
    (candidate.locations ?? 1) !== 1 ||
    (candidate.cablesPerLocation ?? 1) !== 1
  )
    return false;
  const statement = normalize(proof);
  if (statement.length < 16 || !normalize(candidate.evidence).includes(statement)) return false;
  const text = normalize(sentences.join(' '));
  const at = text.indexOf(statement);
  if (
    at < 0 ||
    /\?|\b(?:maybe|if|would|might|could|suppose|imagine|perhaps|not|wasn't|never|unsure|probably|failed|used to|example)\b/.test(
      statement,
    ) ||
    conflict.test(text.slice(at + statement.length)) ||
    /\b(?:failed|defective|dead|damaged|unreliable|bad|broken|untested) (?:cables?|lines?|runs?|ports?)\b/.test(text)
  )
    return false;
  if (candidate.endpoint === 'ap')
    return (
      /\b(?:port|line|drop) (?:feeding|for|to) each\b.{0,38}\bpoe\b/.test(statement) &&
      /\b(?:cat ?6|cat six|wired|cables?)\b/.test(statement) &&
      /\b(?:good|working|tested|active)\b/.test(statement)
    );
  return (
    /\b(?:had (?:them|the builder|the electrician) (?:run|pull) (?:wire|cable)|already (?:run|wired|pulled))\b/.test(
      statement,
    ) &&
    /\b(?:they're|they are|lines are|cables are) all tested\b.{0,35}\bpoe\b/.test(text) &&
    /\b(?:no wiring to (?:put in|do)|no new (?:wiring|cabling|cables?))\b/.test(text)
  );
}

export function feedHandoff(jobs: Work[], routes: PrewireRoute[], transcript: string, add: Section) {
  if (!routes.length || routes.some((r) => r.status !== 'reuse' || r.provisional)) return;
  const has = (role: string) => jobs.some((j) => j.role === role);
  const text = normalize(transcript);
  if (
    /\b(?:cancel\w*|failed|damaged|no longer|trade in|private|confidential|off the record|hypothetical|example|no walkthrough|no playback|hold off|never mind|do not|don't (?:show|save|return|keep|adopt|leave|change|export|teach|use))\b/.test(
      text,
    )
  )
    return;
  const turns = transcript.split(/\r?\n/).map((s) =>
    normalize(s)
      .trim()
      .replace(/^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)+/, ''),
  );
  const seller = /^(?:ben(?:jamin)?(?: longjohn)?|installer|estimator|pro ?tech(?: av)?|integrator):/;
  const buyer = /^(?:client|customer|owner|homeowner|manager|it lead|it manager|director):/;
  const proposed = turns.filter((t) => seller.test(t)).join(' '),
    owner = turns.filter((t) => buyer.test(t)).join(' ');
  if (
    has('ap') &&
    !has('router') &&
    !has('switch') &&
    routes.every((r) => r.endpoint === 'ap') &&
    /\b(?:we're|we are) leaving (?:that|the) (?:other|last|second|third|fourth|fifth|sixth) one\b/.test(proposed) &&
    /\b(?:take|taking|remove|removing) (?:those|these|the old ones) (?:down|off)\b/.test(proposed) &&
    /\b(?:save|keep|set aside) (?:those|the) old (?:ones|units|access points|aps) for (?:me|us)\b/.test(owner) &&
    /\brouter\b/.test(proposed) &&
    /\bswitch\b/.test(proposed) &&
    !/\b(?:dispose|recycle|toss|throw|discard|trade in|replace (?:the )?(?:switch|router))\b/.test(text)
  )
    add(
      'Wi-Fi Coverage',
      'We’ll keep the other access point, router and switch in place and set aside the units we remove for you.',
    );
  if (
    has('camera') &&
    !has('recorder') &&
    routes.every((r) => r.endpoint === 'camera' || r.endpoint === 'data') &&
    /\b(?:running|using|have) (?:the |a |our )?(?:unvr|nvr|recorder)\b/.test(owner) &&
    /\bmanagers?\b.{0,48}\bplayback\b/.test(owner) &&
    /\badopt(?:ing)? (?:them|the cameras) (?:on|to|into) your (?:machine|recorder|unvr|nvr)\b/.test(proposed) &&
    /\b(?:go through|practice|show)\b.{0,70}\b(?:a day|playback|recordings?)\b.{0,68}\b(?:clip out|export|saving a clip|save a clip)\b/.test(
      proposed,
    )
  )
    add(
      'Camera Views',
      'We’ll connect the cameras to your existing recorder and show your managers how to find a recording by date, play it back and export a clip.',
    );
}
