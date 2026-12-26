import type { Section, Service, Work } from './installation-scope';

const veto =
  /\b(?:no|not|never|don't|won't|can't|skip|omit|defer|postpone|cancel\w*|declin\w*|exclude|forget|scratch|leave (?:out|(?:the |this |that )?(?:\w+ ){0,3}(?:replacement|repair|work|lead|test) out)|hold off|without|instead|only if|unless|myself|ourselves|by others|(?:owner|client|electrician|builder|someone else) will)\b/;
const tentative =
  /\b(?:maybe|may|might|could|possibly|optional|later|someday|eventually|next phase|in the future|hypothetical|example|previous|last house|used to|discussed|if|assuming|considering|in theory)\b/;
const reply =
  /^(?:yes|yeah|please|great|very much|absolutely|go ahead|do that|sounds good|that's (?:right|perfect)|put (?:it|that) in)(?:,? please)?$/;
const retract =
  /^(?:(?:actually|please|instead),? )?(?:no(?:$|[, ])|never mind|hold off|not now|i changed my mind|(?:skip|cancel|forget|scratch|don't do) (?:that|it|this)\b)/;

function sentences(text: string) {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[[\d:]+\] */g, '')
    .replace(/,? (?:that way|so) if /g, '. in case ')
    .split(/[.!;\n]|(?<=\?)\s+/)
    .map((s) => s.trim().replace(/^(?!example|hypothetical|story|previous|if )[\w '-]{1,32}:\s*/, ''))
    .filter(Boolean);
}

function single(rows: Work[], role: Work['role']) {
  const matches = rows.filter((w) => w.role === role);
  const [w] = matches;
  return matches.length === 1 && w.units === 1 && !w.owned && w.line.priceCents > 0 ? w : undefined;
}

// Keep each device tied to its verified quote, even in a multi-room walkthrough.
function nearby(source: string[], row: Work, radius: number) {
  const [key] = sentences(row.evidence);
  if (!key || key.length < 8) return [];
  const terms = row.line.name.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];
  if (!terms.some((term) => key.split(/[^a-z0-9]+/).includes(term))) return [];
  const index = source.findIndex((s) => s.includes(key));
  if (index < 0 || source[index].includes('?') || tentative.test(source[index]) || veto.test(source[index])) return [];
  if (source.some((s, i) => i !== index && s.includes(key))) return [];
  return source.slice(Math.max(0, index - radius), index + radius + 1);
}

function declined(source: string[], topic: RegExp) {
  return source.some((s) => topic.test(s) && (veto.test(s) || tentative.test(s)));
}

// A suggestion needs assent. Keep any explanation between offer and reply short
// and do not carry the reply across a different question or a withdrawal.
function agreed(source: string[], action: RegExp, context: (text: string) => boolean) {
  return source.some((s, i) => {
    if (!action.test(s) || /\?/.test(s) || veto.test(s) || tentative.test(s)) return false;
    if (!context(source.slice(Math.max(0, i - 14), i + 9).join(' '))) return false;
    const next = source.slice(i + 1, i + 7);
    if (next.slice(0, 2).some((t) => retract.test(t))) return false;
    if (
      /^(?:(?:and|then|so|please|let's|we'll|we will)[, ]+)*(?:replace|swap|change|check|test|coil|secure|label|keep|leave|save|return)\b/.test(
        s,
      )
    )
      return true;
    if (!/\b(?:we can|i'd|we'd|i would|we would|i suggest)\b/.test(s)) return false;
    for (const t of next) {
      if (
        retract.test(t) ||
        (t.includes('?') &&
          !/^(?:would you|do you|does|is) .{0,12}(?:that|this) (?:helpful|work|sound good|okay)\?/.test(t))
      )
        return false;
      if (tentative.test(t)) return false;
      if (reply.test(t)) return true;
    }
    return false;
  });
}

export function takeoverHdmi(rows: Work[], service: Service, transcript: string): string | undefined {
  const cable = single(rows, 'hdmi');
  if (!cable || !service('transfer') || !service('playback') || single(rows, 'remote')?.room !== cable.room) return;
  const source = sentences(transcript);
  const local = nearby(source, cable, 12);
  if (
    source.some((s) =>
      /\b(?:skip|cancel|defer|don't|do not|omit|hold off|leave out|forget)\b.{0,50}\b(?:hdmi|jumper|playback|cable replacement)\b/.test(
        s,
      ),
    )
  )
    return;
  if (
    declined(
      source,
      /\b(?:hdmi (?:lead|cable|jumper)|cable replacement|playback test|jumper|take ?over|dealer (?:change|transfer)|project transfer|control handoff)\b/,
    ) ||
    declined(local, /\b(?:hdmi|replace|swap|change|slack|in[ -](?:the )?wall)\b/)
  )
    return;
  const replace = /\b(?:replace|change|swap)\b.{0,45}\bhdmi\b|\b(?:replace|change|swap) (?:it|that)\b/;
  const damage = /\b(?:damaged|broken|frayed|coming apart|bent|cracked)\b/;
  if (
    !local.some(
      (s) =>
        damage.test(s) &&
        /\b(?:hdmi|end|plug|connector|lead|jumper|cable)\b/.test(s) &&
        !s.includes('?') &&
        !tentative.test(s) &&
        !veto.test(s),
    )
  )
    return;
  if (
    source.some(
      (s) =>
        /\b(?:keep|retain) (?:the |our |this )?(?:current |existing |old )?hdmi\b|\bleave .{0,25}hdmi.{0,25}(?:alone|as is|untouched|in place)\b/.test(
          s,
        ) && !/in[ -](?:the )?wall/.test(s),
    )
  )
    return;
  if (local.some((s) => /\b(?:power|audio|speaker|network|usb) (?:cord|cable|lead)\b/.test(s))) return;
  if (!agreed(local, replace, (t) => /\bhdmi\b/.test(t) && damage.test(t))) return;
  const text = local.filter((s) => !s.includes('?') && !veto.test(s) && !tentative.test(s)).join(' ');
  const player = /\b(?:from|out of) (?:the |your )?(?:blu[ -]?ray|disc player)\b/.test(text);
  const slack = /\bslack\b.{0,60}\btray\b/.test(text);
  const wall = /\b(?:in[ -](?:the )?wall.{0,30}leave alone|(?:keep|leave|retain) .{0,25}in[ -](?:the )?wall)\b/.test(
    text,
  );
  return (
    'We’ll replace the damaged HDMI cable' +
    (player ? ' at the disc player' : '') +
    (slack ? ' and leave enough slack for the tray to slide out' : '') +
    '.' +
    (wall ? ' The in-wall cable will stay in place.' : '') +
    ' We’ll check picture and sound when switching inputs.'
  );
}

export function takeoverDetails(rows: Work[], add: Section, service: Service, transcript: string): void {
  const remote = single(rows, 'remote');
  if (!service('transfer') || !remote) return;
  const source = sentences(transcript);
  const local = nearby(source, remote, 24);
  if (declined(source, /\b(?:take ?over|dealer (?:change|transfer)|project transfer|control handoff)\b/)) return;
  if (
    service('rack-map') &&
    !rows.some((w) => !w.owned && (w.role === 'rack' || w.role === 'wallRack')) &&
    !declined(source, /\b(?:coiling|coil|label\w*|spare (?:leads?|cables?)|rack map)\b/) &&
    agreed(
      source,
      /\b(?:(?:coil|secure)\b.{0,45}\blabel|label\b.{0,45}\b(?:coil|secure))\b/,
      (t) => /\brack\b/.test(t) && /\b(?:loose|spare|unused|idle)\b.{0,30}\b(?:leads?|wires?|cables?)\b/.test(t),
    )
  )
    add('Existing System', 'We’ll label and secure the unused leads at the rack for future use.');
  if (
    service('backup') &&
    !declined(source, /\b(?:back ?up|project copy|final copy)\b/) &&
    agreed(
      source,
      /\b(?:save|keep) (?:a |the )?(?:(?:final|updated) (?:copy|backup)|(?:copy|backup).{0,32}(?:finished|after (?:the )?changes|what we leave))\b/,
      (t) => /\bproject\b/.test(t),
    )
  )
    add('Existing System', 'We’ll keep a copy of the finished control project for future service.');
  if (
    service('controls') &&
    !source.some((s) =>
      /\b(?:replace|swap|reassign)\b.{0,40}\b(?:other|working|existing|second|borrowed) remote\b/.test(s),
    ) &&
    !declined(source, /\b(?:other|working|existing|second|borrowed) remote\b/) &&
    agreed(
      local,
      /\b(?:keep|leave|return)\b.{0,45}\b(?:remote|one)\b.{0,30}\b(?:as is|where it was|the way it was|original room|its own room)\b/,
      (t) => /\b(?:working|other|borrowed|second) remote\b|\bother one (?:can |will )?(?:stay|live|go back)\b/.test(t),
    )
  )
    add(remote.room, 'Your other remote will stay set to its original room.');
  if (
    service('playback') &&
    !rows.some((w) => !w.owned && w.room === remote.room && (w.role === 'speaker' || w.role === 'sub')) &&
    !declined(
      source,
      /\b(?:test|check)\b.{0,40}\b(?:speakers?|sub(?:woofer)?)\b|\b(?:speaker|subwoofer) (?:check|test)\b/,
    ) &&
    !declined(local, /\b(?:speakers?|sub(?:woofer)?|channels?)\b/) &&
    agreed(local, /\b(?:check|test)\b.{0,35}\b(?:each|all)\b.{0,45}\bsub(?:woofer)?\b/, (t) => /\bspeakers?\b/.test(t))
  )
    add(remote.room, 'We’ll check that each existing speaker plays and the subwoofer comes on.');
  const port = single(rows, 'port');
  if (
    port &&
    service('audio-routing') &&
    !rows.some((w) => w.role === 'amp' && !w.owned) &&
    !declined(source, /\b(?:splitters?|input selectors?|amplifier inputs?|channel routing)\b/)
  ) {
    if (
      source.some((s) =>
        /\b(?:keep|leave|retain)\b.{0,30}\bsplitters?\b|\b(?:replace|swap)\b.{0,30}\bamp(?:lifier)?\b/.test(s),
      )
    )
      return;
    const music = nearby(source, port, 45);
    if (music.some((s, i) => /\b(?:splitters?|selectors?)\b/.test(s) && retract.test(music[i + 1] ?? ''))) return;
    const routing = music
      .filter((s) => !s.includes('?') && !tentative.test(s) && !veto.test(s.replace(/\binstead of\b/g, '')))
      .join(' ');
    if (
      /\b(?:same|existing|retain|reuse) (?:the )?amp(?:lifier)?\b/.test(routing) &&
      /\b(?:check|verify)\b.{0,40}\binputs?\b/.test(routing) &&
      /\bselectors?\b/.test(routing) &&
      /\b(?:remove|take)\b.{0,25}\bsplitters?\b/.test(routing)
    )
      add(
        'Music Playback',
        'We’ll remove the splitters and check the input selectors and channel assignments on your existing amplifier.',
      );
  }
}
