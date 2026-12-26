import { parseUsdToCents } from '@shared/proposals/money';
import { monitoringOffers } from '@shared/proposals/service-plans';
import type { DraftPlan } from '@shared/schema/consultations';

type Offer = NonNullable<DraftPlan['monitoringOffer']>;
type Decision = { offer: Offer; question?: string };
const clarify = 'Which monitoring should we quote for this property — intrusion only, intrusion and fire, or neither?';

const priceConflict =
  'Design review · The monthly amount discussed differs from the standard monitoring price. Which terms should we quote?';

const intrusion = /\b(?:alarms?|burglar(?:y)?|intrusion|security (?:system|panel)|pro ?a7\w*)\b/;
const service =
  /\b(?:monitor(?:ing|ed)|central station service|self monitor|monitor (?:our |the |my |this |that )?(?:alarms?|intrusion|fire|smoke|burglary|security system))\b/;
const other =
  /\b(?:cameras?|video|doorbell|network|remote support|power|temperature|water|energy|health|wifi|wi fi|internet|baby|screen|display|rack|router|ups|server|access points?)\b/;
const declined =
  /\b(?:no|not|never|don't|doesn't|won't|without|decline[ds]?|skip|drop|omit|remove|cancel|forget|exclude[ds]?|defer|hold off|leave out|opt out|self monitor\w*|local only)\b/;
const future =
  /\b(?:later|eventually|future|next year|phase (?:two|2)|optional|option|maybe|may|might|possibly|someday|deferred|if (?:we|needed|they)|consider\w*)\b/;
const undecided = /\b(?:unsure|undecided|not sure|haven't decided|to be decided|tbd|pending|whether|unclear)\b/;
const retained =
  /\b(?:already|currently|(?:existing|current) (?:alarm )?monitoring|have (?:an? )?(?:alarm )?monitoring|stay with|keep (?:our |the )?(?:current |existing )?(?:provider|monitoring|alarm monitoring)|monitored by|is monitored|are monitored|(?:by|through|with) (?:our |the )?(?:another|existing|different|current|other) (?:security )?(?:company|provider)|monitoring stays)\b/;
const takeover = /\b(?:take over|takeover|switch|transfer|move|replace)\b.{0,45}\bmonitoring\b|\bmonitoring takeover\b/;
const explanatory =
  /\b(?:we (?:can|could|offer|provide)|our (?:rate|price)|they offer|is available|for example|can include|used to|previously|neighbor|other property|if you|when you|once you|(?:verify|check) .{0,65}for monitoring|(?:doesn't|won't|does not|will not) (?:automatically )?(?:get|mean|activate|provide|make|include))\b/;
const request =
  /\b(?:include|add|quote|propose|put in|sign up|go with|make that|change that to|want(?:s)?|need|required|would like|select|choose|chose|request(?:ed)?|accept(?:ed)?|approves?|approved|agreed|confirmed|decided|yes|please|let's|must|take over|takeover)\b/;

const putOnProposal =
  /\b(?:put|show|list|add|include|quote|write)\b.{0,100}\b(?:proposal|estimate|quote|there|month|monthly)\b/;

// A client may refer to a specific service by repeating the amount just discussed.
// Match the actual conversation, never infer coverage from the price alone or use it as a rate.
const units =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const tens = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const spokenNumber = new RegExp(
  `\\b(?:(${tens.slice(2).join('|')})(?: (${units.slice(1, 10).join('|')}))?|(${units.join('|')}))\\b`,
  'g',
);
function monthlyReferenceCents(text: string) {
  const normalized = text.replace(spokenNumber, (_, tensWord, unitsWord, small) =>
    String(small ? units.indexOf(small) : 10 * tens.indexOf(tensWord) + (unitsWord ? units.indexOf(unitsWord) : 0)),
  );
  const rate =
    /\b(\d+(?:\.\d+)?)(?: (?:dollars?|bucks?|total|usd))?(?: (?:and )?(\d{1,2}) cents?)? (?:a |per |each )?mo(?:nth(?:ly)?)?\b/.exec(
      normalized,
    );
  if (!rate) return undefined;
  // A malformed or over-precise rate also needs a human review.
  if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(rate[1])) return Number.NaN;
  return parseUsdToCents(rate[1])! + Number(rate[2] ?? 0);
}

function requestedOffer(current: Decision, target: Offer, amountCents?: number): Decision {
  // Repeating the coverage without resolving an earlier rate dispute is not a correction.
  if (current.question === priceConflict && amountCents === undefined) return current;
  if (target === 'none') return { offer: 'none', question: clarify };
  const approved = monitoringOffers.find((p) => p.key === target);
  if (amountCents !== undefined && amountCents !== approved?.monthlyCents) {
    return { offer: 'none', question: priceConflict };
  }
  return { offer: target };
}

// Pronouns refer only to the immediately preceding offer. Match a whole reply
// so declining a particular device or a different provider cannot cancel it.
function declinesOffer(text: string) {
  const reply = text
    .replace(/^(?:(?:actually|please|on second thought|instead|no thanks) )+/, '')
    .replace(/(?: please| after all| for now| today| (?:in|on|from) (?:the |our )?(?:proposal|quote|estimate))$/, '');
  return (
    /^(?:no(?: thanks| thank you| just cameras)?|neither|we changed our minds?)$/.test(reply) ||
    /^(?:(?:we |i )?(?:don't|do not|won't) (?:include|add|quote|show|want|need)|skip|remove|omit|cancel|drop|scratch|forget|exclude|leave out) (?:it|that|this|that service|that option|the service)$/.test(
      reply,
    ) ||
    /^(?:leave|take) (?:it|that|this) (?:out|off)(?: (?:our |the )?(?:proposal|quote|estimate))?$/.test(reply) ||
    /^(?:i|we) (?:already |currently )?(?:have|use) (?:an? |our )?(?:alarm |security )?provider$/.test(reply) ||
    /^(?:(?:let us|let's|i'll|we'll|we will|i will) )?(?:decide|decide (?:on|about) (?:it|that)|revisit (?:it|that)) later$/.test(
      reply,
    )
  );
}

const fireCoverage =
  /\b(?:fire|smoke)(?: alarm| detectors?| sensors?)? monitor(?:ing|ed)\b|\bmonitor(?:ing|ed)? (?:the |our )?(?:(?:alarm|intrusion|burglary) )?(?:(?:and|with|plus|including|for|include) )?(?:the )?fire\b|\bmonitor (?:our |the )?(?:alarm|intrusion) and (?:\w+ )?smoke\b|\bfire included\b/;
const noFire =
  /\b(?:no|not|(?:don't|do not) (?:want|include|add)|without|remove|drop|skip|exclude|omit|defer) (?:the |any )?(?:fire|smoke)\b/;
const onlyIntrusion =
  /\b(?:alarms?|intrusion|burglary)(?: monitoring)? only\b|\b(?:only|just) (?:want |need |include )?(?:the )?(?:alarm|intrusion|burglary)\b(?! (?:and|plus|with) )/;
const both =
  /\b(?:alarm|intrusion|burglary) (?:and|plus|with) (?:fire|smoke)\b|\b(?:fire|smoke) (?:and|plus|with) (?:alarm|intrusion|burglary)\b/;

// Keep question marks for direct replies and keep "intrusion and fire" in a single clause.
function turns(transcript: string) {
  return transcript
    .toLowerCase()
    .replace(/^[ \t]*\[[\d:.]+\][ \t]*(?:[\p{L}\d .'-]{1,45}:\s*)?/gmu, '')
    .replace(/[’‘]/g, "'")
    .replace(/[-‐‑–—]/g, ' ')
    .replace(/[+&]/g, ' and ')
    .replace(/\b(?:speaker\s*\d+|client|customer|owner|installer|homeowner|salesperson)\s*:\s*/g, '')
    .split(
      /(?<!\d)\.|\.(?!\d)|[!;\r\n]+|(?<=\?)|\bbut\b|(?:,\s*(?:and )?| and )(?=(?:no\b|not\b|just\b|actually\b|instead\b|skip\b|remove\b|include\b|add\b|keep\b|(?:we |i )?(?:don't|do not)\b|fire (?:maybe |possibly )?later\b))/,
    )
    .map((s) => s.replace(/[,\/]/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function coverageText(text: string) {
  // A device being monitorable, or adding detector hardware to an existing system,
  // does not imply a new fire agreement.
  return text
    .replace(
      /\bmonitoring (?:devices?|equipment|sensors?|modules?|hardware|software|keypads?|apps?|cables?|interfaces?|wiring|communicators?)\b/g,
      '',
    )
    .replace(/\bwithout (?:any )?(?:automatic )?(?:activation|billing|enrollment|enrolment|auto pay)\b/g, '')
    .replace(
      /\b(?:no|not|do not|don't) (?:add |include |supply |install )?(?:more |additional )?(?:smoke|fire) (?:sensors?|detectors?)\b(?! monitoring)/g,
      '',
    )
    .replace(/\b(?:supports?|compatible with|ready for|capable of) (?:alarm |fire |intrusion )?monitoring\b/g, '')
    .replace(/\bmonitored (?:smoke|fire) (?:detectors?|sensors?|alarms?)\b/g, '')
    .replace(/\bfire (?:detection hardware|detectors?|sensors?|panels?)\b/g, '');
}

/** Read the original turns in order. The only output is a proposed offer or an internal question.
 * Service selection, provider activation and billing are separate workflows. */
export function monitoringDecision(transcript: string): Decision {
  let decision: Decision = { offer: 'none' };
  let last: { alarm: boolean; monitoring: boolean; answer?: Offer; fireUpgrade?: boolean; amountCents?: number } = {
    alarm: false,
    monitoring: false,
  };
  let quoted: { amountCents: number; offer: Offer; index: number } | undefined;
  for (const [index, raw] of turns(transcript).entries()) {
    const previous = last;
    const text = coverageText(raw);
    const alarm = intrusion.test(text.replace(/\b(?:fire|smoke) alarms?\b/g, ''));
    last = { alarm: alarm && !declined.test(text) && !other.test(text), monitoring: false };

    // Only an adjacent answer can resolve a specific question. "Yes" never resolves an either/or.
    if (previous.answer && /^(?:yes|yeah|correct|agreed|do it|please do|go ahead)(?: please)?$/.test(text)) {
      if (previous.answer !== 'none') decision = requestedOffer(decision, previous.answer, previous.amountCents);
      last.monitoring = true;
      continue;
    }
    if (previous.monitoring && declinesOffer(text)) {
      quoted = undefined;
      decision = { offer: previous.fireUpgrade ? 'intrusion' : 'none' };
      continue;
    }

    const amountCents = monthlyReferenceCents(text);
    const mentioned = service.test(text);
    const fire = fireCoverage.test(text) || (mentioned && both.test(text));
    if (
      amountCents !== undefined &&
      mentioned &&
      alarm &&
      !declined.test(text) &&
      !retained.test(text) &&
      !/\bor\b/.test(text) &&
      !other.test(text)
    ) {
      quoted = { amountCents, offer: fire ? 'intrusion_fire' : 'intrusion', index };
    } else if (amountCents !== undefined) {
      if (
        quoted &&
        index - quoted.index <= 6 &&
        amountCents === quoted.amountCents &&
        !other.test(text) &&
        !/\b(?:support|maintenance|service plan|subscription|warranty)\b/.test(text)
      ) {
        if (declined.test(text)) decision = { offer: 'none' };
        else if (putOnProposal.test(text) && !future.test(text) && !text.endsWith('?')) {
          decision = requestedOffer(decision, quoted.offer, amountCents);
          last.monitoring = true;
        }
      }
      quoted = undefined;
    }

    if (
      /^(?:(?:please|actually|let's) )*(?:take|leave) (?:the |our )?(?:(?:alarm|intrusion|security) )?monitoring (?:back )?(?:off|out)(?: (?:of |from )?(?:the |our )?(?:proposal|quote|estimate))?$/.test(
        text,
      )
    ) {
      decision = { offer: 'none' };
      quoted = undefined;
      continue;
    }
    // An answer about what the company sells is not a choice to include it.
    if (explanatory.test(text) || /^(?:do you (?:offer|provide|sell)|how much|what does .{0,45} cost)\b/.test(text))
      continue;
    if (
      other.test(text) &&
      !/\b(?:alarm|burglary|intrusion|fire) monitoring\b|\bmonitor (?:the |our )?(?:alarm|intrusion)\b/.test(text)
    )
      continue;
    const only = onlyIntrusion.test(text);
    const followUp =
      (previous.monitoring || decision.offer !== 'none') &&
      (only || both.test(text) || /^(?:include |cover |add |with )?fire(?: too| as well)?$/.test(text));
    const removeFire = noFire.test(text) || (previous.monitoring && /\bfire\b/.test(text) && future.test(text));
    const withFire = !removeFire && (fire || (followUp && /\bfire\b/.test(text)));

    // A change to fire coverage alone leaves the confirmed intrusion offer intact.
    if (!alarm && (removeFire || (withFire && (declined.test(text) || future.test(text))))) {
      quoted = undefined;
      if (decision.offer === 'intrusion_fire') decision = { offer: 'intrusion' };
      continue;
    }
    if (!mentioned && !followUp) continue;
    // An installer recap can label an already requested proposal row as an option.
    if (/^(?:(?:security|intrusion|alarm) )?monitoring options?$/.test(text)) continue;
    const context = alarm || previous.alarm || decision.offer !== 'none';
    if (!alarm && !withFire && !previous.alarm && !takeover.test(text)) {
      const explicit =
        /\b(?:include|quote|offer|add|want|need) (?:the )?(?:professional |security |monthly |paid |central station )?monitoring\b/.test(
          text,
        );
      const revision = previous.monitoring || decision.offer !== 'none' || decision.question;
      if (!explicit && !(revision && (declined.test(text) || future.test(text) || undecided.test(text)))) continue;
    }
    last.monitoring = true;

    const action = text.replace(noFire, '').replace(/^no (?=(?:alarm|intrusion) only\b)/, '');
    const either = /\bor\b/.test(action) && /\b(?:fire|smoke)\b/.test(action);
    const target: Offer =
      either || (withFire && only) || (!context && !only && !both.test(text))
        ? 'none'
        : withFire
          ? 'intrusion_fire'
          : 'intrusion';
    if (undecided.test(action)) {
      decision = { offer: 'none', question: clarify };
    } else if (declined.test(action) || future.test(action) || (retained.test(action) && !takeover.test(action))) {
      quoted = undefined;
      decision = { offer: 'none' };
    } else if (either || action.endsWith('?')) {
      last.answer = target;
      last.amountCents = amountCents;
      last.fireUpgrade = decision.offer === 'intrusion' && withFire && !alarm;
      decision = { offer: 'none', question: clarify };
    } else if (
      request.test(action) ||
      putOnProposal.test(action) ||
      takeover.test(action) ||
      followUp ||
      (mentioned && only && amountCents === undefined) ||
      /^(?:offer|price|provide|monitor (?:our |the )?(?:alarm|intrusion))\b/.test(action)
    ) {
      decision = requestedOffer(decision, target, amountCents);
    }
  }
  return decision;
}
