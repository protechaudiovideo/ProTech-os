import type { InquiryFacts } from '@shared/inquiries';
import { normAddress } from '../matching';

// A request for help alone may be a design question. A fault plus a request
// for new equipment needs review, even when it came through a sales form.
const faults = [
  /\b(?:warranty (?:claim|repair|service)|service (?:call|request|issue)|repair|troubleshoot(?:ing)?|technical support|help fixing|support (?:request|issue))\b/i,
  /\b(?:(?:stopped|not|isn['’]t|is no longer) (?:working|responding)|(?:won['’]t|doesn['’]t) (?:turn on|work|connect))\b/i,
  /\b(?:offline|no (?:sound|picture|signal)|(?:network|system|wi[ -]?fi|internet) (?:is )?down|(?:is|are|has|have) broken)\b/i,
  /\b(?:keeps?|is|are) (?:cutting out|dropping(?: out)?|disconnecting|freezing|crashing)\b/i,
];
const assistance =
  /\b(?:help|support|warranty|broken|problems?|issues?|trouble|fix|malfunction|outage|intermittent)\b/i;
const sales =
  /\b(?:estimat(?:e|es|ing)|quot(?:e|es|ation)|consultation|pricing|new (?:house|home|build|construction|project)|renovation|remodel(?:ing)?|interested in|upgrade|(?:install|add|design|new) (?:a |some |new )?(?:network|speakers|lighting|cameras|theater|system|tv|shades))\b/i;
const separate =
  /\b(?:second|another|different|separate|other)\s+(?:project|job|home|house|office|property|address|location|site)\b/i;

export function requestEvidence(f: InquiryFacts) {
  const body = [f.work, f.message].filter(Boolean).join(' ');
  const service = f.intent === 'service' || faults.some((pattern) => pattern.test(body));
  const newWork = f.intent === 'sales' || sales.test(body);
  return {
    service,
    newWork,
    separate: separate.test(body),
    unclear: f.intent === 'unknown' || (!service && !newWork && assistance.test(body)),
  };
}

// Form notifications and direct emails usually contain no structured job
// identifier. Use conflicting written details to stop an automatic match.
// Never use a topic or a street found in prose to select a client or site.
const scopes = [
  /\b(?:network(?:ing)?|wi[ -]?fi|internet)\b/i,
  /\b(?:audio|speakers?|music|amplifiers?)\b/i,
  /\b(?:lights?|lighting)\b/i,
  /\b(?:theat(?:er|re)|cinema|projectors?)\b/i,
  /\b(?:shades?|blinds?)\b/i,
  /\b(?:security|cameras?|surveillance)\b/i,
  /\b(?:automation|smart home)\b/i,
  /\b(?:tvs?|televisions?)\b/i,
  /\bsimulators?\b/i,
];
const street =
  /\b\d{1,6}[a-z]?(?:[ \t]+[a-z0-9.'-]+){1,6}?[ \t]+(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|boulevard|blvd|place|pl|terrace|ter|circle|cir|parkway|pkwy|highway|hwy|way)\b/gi;

export function writtenSites(f: InquiryFacts) {
  const addresses = [f.address1, ...(f.message?.match(street) ?? []), ...(f.work?.match(street) ?? [])];
  return new Set(addresses.map(normAddress).filter((s): s is string => !!s));
}

type Original = { channel: string; facts: InquiryFacts };
const canonical = (s: string) =>
  s
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.!?]+$/, '');

export function conflictingWork(row: Original, title: string, history: Original[]) {
  const message = row.facts.message;
  if (!message) return false;
  const forms = history.filter((h) => h.channel === 'website' && h.facts.message);
  if (row.channel === 'website' && forms.length && !row.facts.work) {
    return !forms.some((h) => canonical(h.facts.message!) === canonical(message));
  }
  const previous = [title, ...history.flatMap((h) => [h.facts.work, h.facts.message])].join('\n');
  const stated = scopes.filter((topic) => topic.test(message));
  return (
    stated.length > 0 && scopes.some((topic) => topic.test(previous)) && !stated.some((topic) => topic.test(previous))
  );
}

// Only remove a generic subject. A room name, address, device or reference
// in the subject may distinguish two otherwise identical fault reports.
export function sameIssue(one: Original, two: Original) {
  const issue = ({ facts, channel }: Original) => {
    const text = facts.message ?? '';
    return canonical(
      channel === 'email'
        ? text.replace(
            /^(?:re:\s*)?(?:technical support|support|service(?: request)?|repair|help)[.!?]?\r?\n\r?\n/i,
            '',
          )
        : text,
    );
  };
  const key = issue(one);
  return (
    key.length >= 8 &&
    !/^(?:service (?:call|request)|technical support|support request)$/i.test(key) &&
    key === issue(two) &&
    canonical(one.facts.work ?? '') === canonical(two.facts.work ?? '') &&
    one.facts.projectRef === two.facts.projectRef
  );
}
