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

// A bare number in a street name would swallow the real house number in
// "3 speakers at 17 Main St". Allow numbered streets such as 12th Avenue.
const suffix = '(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|court|ct|boulevard|blvd|place|pl|terrace|ter|circle|cir|parkway|pkwy|highway|hwy|way)';
const word = String.raw`(?!(?:and|plus|at|in|on|for|with|to|along)\b)(?:[a-z][a-z0-9.'-]*|\d{1,4}(?:st|nd|rd|th))`;
const streetName = String.raw`(?:${word}[ \t]+){1,6}?${suffix}\b`;
const houseNumber = String.raw`\d{1,6}[a-z]?`;
const street = new RegExp(String.raw`\b${houseNumber}[ \t]+(${streetName})`, 'gi');

// Keep unit identifiers separate from street keys. A bare street and the
// same street with one named apartment can describe a single installation.
const unitCode = String.raw`(?:[a-z]?\d{1,6}[a-z]?|[a-z])(?:-[a-z0-9]{1,6})?`;
const unitLabel = String.raw`\b(?:apartment|apt|suite|ste|unit)\b\.?\s*(?:#\s*)?`;
const listedUnits = new RegExp(
  String.raw`\b(?:apartments|apts|suites|stes)\b\.?\s*#?(${unitCode})\s*(?:and\b|,|&|\+)\s*#?(${unitCode})\b`,
  'gi',
);
const namedUnit = new RegExp(String.raw`${unitLabel}(${unitCode})\b`, 'gi');
const unitAfterStreet = new RegExp(String.raw`^\.?\s*(?:,\s*)?#\s*(${unitCode})\b`, 'i');
const secondLineUnit = new RegExp(String.raw`^#?\s*(${unitCode})$`, 'i');
const followsUnitLabel = new RegExp(String.raw`(?:${unitLabel}|#\s*)$`, 'i');

export function writtenSites(f: InquiryFacts) {
  const addresses = [
    ...(f.address1?.match(street) ?? [f.address1]),
    ...(f.message?.match(street) ?? []),
    ...(f.work?.match(street) ?? []),
  ];
  const streets = new Set(addresses.map(normAddress).filter((s): s is string => !!s));
  const units = new Set<string>();
  const secondLine = f.address2?.trim().match(secondLineUnit);
  if (secondLine) units.add(secondLine[1].toLowerCase());
  for (const text of [f.address1, f.address2, f.work, f.message]) {
    if (!text) continue;
    for (const match of text.matchAll(namedUnit)) {
      // Equipment labels such as "speaker unit #1" do not identify homes.
      if (/^unit\b/i.test(match[0]) && /\b(?:speaker|camera|tv|display|device|control|base|head|indoor|outdoor)\s+$/i.test(text.slice(0, match.index))) continue;
      units.add(match[1].toLowerCase());
    }
    for (const [, first, second] of text.matchAll(listedUnits)) {
      units.add(first.toLowerCase());
      units.add(second.toLowerCase());
    }
    // A bare # only identifies a unit beside a street, never in TV #1.
    for (const match of text.matchAll(street)) {
      const unit = unitAfterStreet.exec(text.slice(match.index + match[0].length));
      if (unit) units.add(unit[1].toLowerCase());
    }
  }
  return { streets, units };
}

export function conflictingSites(current: ReturnType<typeof writtenSites>, prior: InquiryFacts) {
  if (!current.streets.size && !current.units.size) return false;
  const previous = writtenSites(prior);
  const conflict = (a: Set<string>, b: Set<string>) => a.size > 0 && [...b].some((key) => !a.has(key));
  return conflict(current.streets, previous.streets) || conflict(current.units, previous.units);
}

// A count must qualify the properties themselves. "Three rooms" and
// "two home theaters" say nothing about the number of installation sites.
const propertyCount =
  /\b(?:[2-9]|[1-9]\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|both|several|multiple|a (?:couple|pair) of)(?:[\s-]+(?:new|build|construction|custom|detached|different|separate|distinct|residential|single[ -]family)){0,3}[\s-]+(?:(?:town)?homes|(?:town)?houses|residences|properties|addresses|(?:(?:job|home)[\s-]?)?sites)\b/i;
const join = String.raw`\s*(?:,\s*)?(?:and\b|plus\b|[+&])\s*`;
const nextStreet = new RegExp(String.raw`^\.?${join}(?:${houseNumber}[ \t]+)?(${streetName})`, 'i');
const sharedStreet = new RegExp(String.raw`\b(${houseNumber})${join}(${houseNumber})[ \t]+${streetName}`, 'gi');

// A builder may give one house number and only the name of a second
// street. That is evidence to review, never a second address to create.
export function multipleSites(f: InquiryFacts, sites = writtenSites(f)) {
  if (sites.streets.size > 1 || sites.units.size > 1) return true;
  for (const text of [f.address1, f.work, f.message]) {
    if (!text) continue;
    if (propertyCount.test(text) || /\bmulti[ -]?(?:site|property)\b/i.test(text)) return true;
    for (const pair of text.matchAll(sharedStreet)) {
      // In "Apt 2 and 17 Main St", 2 is not the first house number.
      if (followsUnitLabel.test(text.slice(0, pair.index))) continue;
      if (pair[1].toLowerCase() !== pair[2].toLowerCase()) return true;
    }
    for (const match of text.matchAll(street)) {
      const next = nextStreet.exec(text.slice(match.index + match[0].length));
      if (next && normAddress(match[1]) !== normAddress(next[1])) return true;
    }
  }
  return false;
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
