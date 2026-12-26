// Work in hundredths throughout. Keep the text on either side of the
// duration so a caller can require an actual commitment to specific work.
const small =
  'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(
    ' ',
  );
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const duration =
  /(?<![\d.:/])\b(\d+(?:\.\d{1,2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?)( and (?:a half|a quarter|three quarters))?( extra| additional)?( crew)?[- ](hours?|hrs?|minutes?|mins?)\b/g;

function hundredths(found: RegExpMatchArray) {
  const [a, b] = found[1].split(/[ -]/);
  const n = tens.indexOf(a);
  const value = /^\d/.test(a)
    ? Number(a)
    : n >= 0
      ? (n + 2) * 10 + (b ? small.indexOf(b) : 0)
      : b
        ? NaN
        : small.indexOf(a);
  if (value <= 0 || !Number.isFinite(value)) return 0;
  const fraction = found[2] === ' and a half' ? 0.5 : found[2] === ' and a quarter' ? 0.25 : found[2] ? 0.75 : 0;
  if (fraction && a.includes('.')) return 0;
  return Math.round(((value + fraction) * 100) / (found[5].startsWith('m') ? 60 : 1));
}

export function elapsedParts(source: string) {
  // Never read the tail of a grouped, negative, mixed-day, currency
  // or malformed number as a positive crew allowance.
  if (
    /(?:\d\s*,\s*|[−–—$£€]|(?:^|\s)[-+]\s*|\b(?:minus|negative)\s+)\d+(?:\.\d+)?(?: (?:crew|extra|additional))?[ -](?:hours?|minutes?|hrs?|mins?)\b/.test(
      source,
    ) ||
    /\b(?:\d+|one|two|three|four|five|six|seven|a) (?:work ?)?days?(?:\s+|,\s*)(?:and )?(?:\d+|\w+)(?: crew)?[ -](?:hours?|minutes?)\b/.test(
      source,
    ) ||
    /\b(?:hours?|minutes?|hrs?|mins?) (?:max|tops|maximum|minimum|or less|or more)\b/.test(source)
  )
    return [];
  // Restrict number guards to actual time phrases. AV terms like "five
  // point one" or a 3/4-inch conduit can occur alongside legitimate hours.
  if (
    /\b(?:hundred|thousand|point|minus|negative|decimal)\s+(?:[\w-]+\s+){1,4}(?:hours?|minutes?|hrs?|mins?)\b|(?:\d\s*\/\s*|(?:^|\s)-)\d+(?:\.\d+)?(?: crew)?[ -](?:hours?|minutes?|hrs?|mins?)\b/.test(
      source,
    )
  )
    return [];
  // “Four hours and a half” is not four hours. Normalize an
  // unambiguous trailing fraction, reject incomplete qualifiers below.
  const s = source
    .replace(/\band three[- ]quarters?(?= (?:crew )?hours?\b)/g, 'and three quarters')
    .replace(
      /\b((?!another\b|additional\b|extra\b)[a-z]+|\d+) (crew )?hours? and (a half|a quarter|three quarters)\b/g,
      (_, n: string, crew: string, f: string) => (n === 'an' ? 'one' : n) + ' and ' + f + ' ' + (crew ?? '') + 'hours',
    )
    .replace(
      /\b(another|additional|extra) hour and (?:a |one )?(quarter|half)\b/g,
      (_, word: string, f: string) => word + (f === 'quarter' ? ' 1.25 hours' : ' 1.5 hours'),
    )
    .replace(/\b(another|extra|additional) hour\b/g, '$1 1 hour')
    .replace(/\b(?:one|an) hour and (?:a |one )?(quarter|half)\b/g, (_, f: string) =>
      f === 'quarter' ? '1.25 hours' : '1.5 hours',
    )
    .replace(/\b(?:a )?half[- ](?:an? )?hour\b/g, '0.5 hours')
    .replace(/\b(?:a )?quarter (?:of )?an hour\b/g, '0.25 hours')
    .replace(/\bthree[- ]quarters? of an? hour\b/g, '0.75 hours')
    .replace(/\ban hour\b/g, '1 hour');
  const found = [...s.matchAll(duration)];
  return found.map((m, i) => ({
    units: hundredths(m),
    crew: !!m[4],
    hours: m[5].startsWith('h'),
    fraction: !!m[2] || m[1].includes('.'),
    extra: !!m[3],
    before: s.slice(i ? found[i - 1].index! + found[i - 1][0].length : 0, m.index),
    after: s.slice(m.index! + m[0].length, found[i + 1]?.index ?? s.length),
  }));
}

export function oneDuration(text: string) {
  // The hyphen in a trailing 3/4 is part of the fraction, not a range.
  text = text.replace(/\band three[- ]quarters?(?= (?:crew )?hours?\b)/g, 'and three quarters');
  // A written range often has a time unit on its upper bound only.
  if (
    /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:\s+(?:to|or|through)\s+|\s*[—–-]\s*)(?:\d+(?:\.\d+)?|[a-z]+)(?:[- ][a-z]+)?(?: crew)?[- ](?:hours?|minutes?|hrs?|mins?)\b/.test(
      text.replace(
        /\b(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)-(one|two|three|four|five|six|seven|eight|nine)\b/g,
        '$1 $2',
      ),
    )
  )
    return;
  const matches = elapsedParts(text);
  const [a, b] = matches;
  if (
    matches.some(
      (m) =>
        /\b(?:to|or|through|versus)\s*$|\d\s*[–—-]\s*$/.test(m.before) ||
        /^\s+(?:and |plus )?(?:half|a half|one half|a quarter|one quarter|three quarters|[¼½¾])\b/.test(m.after),
    )
  )
    return;
  if (
    matches.length === 1 &&
    /^\s+(?:and|plus)\s+(?:[0-9]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|forty|fifty)(?=$|[.,;!?]|\s+(?:in total|total|for|on site|altogether))/.test(
      a.after,
    )
  )
    return;
  if (
    matches.length === 1 &&
    /\b(?:or|through|to) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b/.test(a.after)
  )
    return;
  if (matches.length === 1) return { units: a.units, crew: a.crew };
  if (
    matches.length !== 2 ||
    !a.hours ||
    b.hours ||
    a.fraction ||
    b.fraction ||
    a.extra ||
    b.extra ||
    !/^(?:\s+and\s+|,\s*(?:and\s+)?|\s+)$/.test(a.after) ||
    !a.units ||
    !b.units ||
    b.units >= 100
  )
    return;
  return { units: a.units + b.units, crew: a.crew || b.crew };
}
