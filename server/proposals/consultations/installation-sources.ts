import type { DraftLine } from '@shared/schema/consultations';
import { verifiedLocation } from './room-evidence';

const players = [
  { type: 'turntable', unit: /\b(?:turntable|record player)\b/, media: /\b(?:records?|vinyl|turntable)\b/ },
  { type: 'cd', unit: /\b(?:cd (?:player|deck)|(?:cd|disc) changer)\b/, media: /\b(?:cds?|compact discs?)\b/ },
  { type: 'tape', unit: /\b(?:tape|cassette) deck\b/, media: /\b(?:cassettes?|tapes?)\b/ },
];
const outside = /\b(?:owner|homeowner|client|customer|electrician|builder|contractor|internal|private)\b/;
const unsure =
  /\?|[$@<>]|\b(?:optional|alternative|alternate|perhaps|if|unless|maybe|later|future|might|could|hypothetical|example|internal|private|confidential|off the record|ignore|instead|previously|last job)\b/;
const stop =
  /\b(?:skip|cancel\w*|omit|exclude\w*|defer\w*|decline\w*|by others|myself|ourselves|on (?:my|our) own|on hold|don't|do not|no longer|won't|not|never|no|without|cannot|can't|leave out)\b/;
const fixed = (s: string) => !unsure.test(s) && !stop.test(s);
const assignment =
  /\b(?:(?:the )?(?:homeowner|owner|customer|client|builder|electrician) (?:will|to|can|handles?)|(?:we|i)(?:'ll| will| can) (?:handle|(?:re)?connect|(?:hook|set) (?:them |it )?up|do|teach|learn|figure out))\b/;
const setup =
  /\b(?:players?|turntable|changer|tape deck|sources?|inputs?|level matching|hookup|setup|(?:hook|set) (?:them|it) up|(?:re)?connect (?:it|them)|amps?|amplifiers?)\b/;
const lesson = /\b(?:group\w*|ungroup\w*|training|lesson|practice|phone\w*|instruction|teach|walkthrough)\b/;
const labels = /\b(?:name|label|rename) (?:the |both |two |those )*(?:line[ -]?)?(?:inputs|sources)\b/;
const levels = /\b(?:balance|match|equalize|adjust|bring|get|set)\b.{0,50}(?<!line[ -])\blevels?\b/;
const promise = /\b(?:(?:we|i)(?:'ll| will)|protech will)\b/;
const pair = /\b(?:both|two|2|pair of) (?:standard |regular |new )?(?:sonos )?amps?\b/;
const manual = /\b(?:auto[ -]?play|automatic playback|automatic switching)\b/;

function statements(text: string) {
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[(?:\d+:)*\d+\]\s*/g, '')
    .split(/[.!;\n]|(?<=\?)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

type Turn = { speaker: string; s: string };

// The listener asks to do the exercise, then the installer promises both
// listeners a turn. A generic "we'll show you" or playback test isn't a lesson.
function guidedPlayback(scope: string[], turns: Turn[], installer: string) {
  const audio = (s: string) => !/\b(?:shades?|cameras?|security|alarm|lights?|lighting|blinds?|thermostats?)\b/.test(s);
  const exercise = (s: string) =>
    audio(s) &&
    /\b(?:group(?:ing)?|link(?:ing)?|add(?:ing)?|join(?:ing)?)\b/.test(s) &&
    /\b(?:ungroup(?:ing)?|unlink(?:ing)?|remov(?:e|ing)|separat(?:e|ing)|split(?:ting)?|take .{1,30} (?:away|out))\b/.test(
      s,
    ) &&
    /\b(?:play\w*|music|records?|cds?|vinyl|cassettes?|stream\w*)\b/.test(s);
  const phones = (s: string) => /\b(?:both|each)\b/.test(s) && /\bphones?\b/.test(s);
  if (
    !scope.some((s) => fixed(s) && /\b(?:practice|hands[ -]on|take turns)\b/.test(s) && exercise(s)) ||
    !scope.some((s) => fixed(s) && phones(s) && /\b(?:show|walk|guide|practice|teach|help)\b/.test(s))
  )
    return false;
  const request =
    /\b(?:(?:make|let|have) (?:me|us) (?:do|try|practice)|(?:show|teach|guide) (?:me|us)|(?:want|need) to practice)\b/;
  const supervise =
    /\b(?:have|let|watch|help|guide) (?:both of |each of )?you\b.{0,35}\b(?:try|practice|use|do|take turns|group)\b/;
  return turns.some(({ s, speaker }, i) => {
    if (
      !speaker ||
      speaker === installer ||
      !request.test(s) ||
      !audio(s) ||
      /\b(?:internal|private|electrician|builder|contractor)\b/.test(speaker) ||
      !fixed(s.replace(/^(?:if you can |(?:can|could|will|would) you )(.+?)\??$/, '$1'))
    )
      return false;
    const previous = turns[i - 1];
    if (!exercise(s) && !(previous?.speaker === speaker && fixed(previous.s) && exercise(previous.s))) return false;
    for (const reply of turns.slice(i + 1, i + 4)) {
      if (reply.speaker !== installer || !fixed(reply.s) || !audio(reply.s)) return false;
      if (promise.test(reply.s) && phones(reply.s) && supervise.test(reply.s)) return true;
    }
    return false;
  });
}

// Only confirm setup beyond the ordinary amp and cable tasks. No equipment,
// cable sale or wiring work is inferred from an analog connection.
export function retainedSources(lines: readonly DraftLine[], transcript: string, originalScope: string) {
  const hardware = lines.filter(
    (l) => l.quantity > 0 && !/\b(?:service|labor|programming|training)\b/i.test(l.category + ' ' + l.name),
  );
  const amps = hardware.filter(
    (l) =>
      /\bsonos amp\b/i.test(l.name) &&
      !/\b(?:multi|mount|shelf|bracket|adapter|cable|stand|case|plate|kit)\b/i.test(l.name),
  );
  const room = amps[0]?.room.trim();
  if (
    !room ||
    amps.reduce((total, l) => total + l.quantity, 0) !== 2 ||
    amps.some(
      (l) =>
        !Number.isSafeInteger(l.quantity) ||
        l.room.trim().toLowerCase() !== room.toLowerCase() ||
        l.clientSupplied ||
        !(l.priceCents > 0) ||
        !fixed(l.note.toLowerCase()) ||
        assignment.test(l.note.toLowerCase()) ||
        /\b(?:pending|supply[ -]only|equipment[ -]only|excluded|deferred|already included)\b/i.test(l.note),
    ) ||
    hardware.some((l) => players.some((p) => p.unit.test(l.name.toLowerCase())))
  )
    return;

  const scope = statements(originalScope);
  let speaker = '';
  const turns = statements(transcript).map((s) => {
    const tag = /^([a-z][\w '-]{0,35}):\s*/.exec(s);
    if (tag) speaker = tag[1];
    return { speaker, s: s.slice(tag?.[0].length ?? 0) };
  });
  const work = scope.filter(fixed);
  const connected = players.filter(
    ({ unit }) =>
      work.some(
        (s) =>
          unit.test(s) &&
          /\b(?:existing|retained|your|current|owner[ -]supplied)\b/.test(s) &&
          /\b(?:connect|reconnect|hook up|feed|route|wire)\b/.test(s) &&
          /\b(?:rca|analog(?:ue)?|line[ -]?(?:out|output|input|level))\b/.test(s) &&
          /\b(?:amp|amplifier)\b/.test(s),
      ) && turns.some(({ s }) => unit.test(s)),
  );
  if (
    connected.length !== 2 ||
    !work.some((s) => pair.test(s) && verifiedLocation(room, s)) ||
    !work.some((s) => labels.test(s)) ||
    !work.some((s) => levels.test(s) && /\b(?:sources?|players?|inputs?|record|cd|tape)\b/.test(s))
  )
    return;

  const destinations = work.flatMap((s) => {
    if (!connected.some((p) => p.unit.test(s))) return [];
    const target = /\b(?:to|into) (?:the |your )?([a-z][a-z -]{0,32}?) (?:amp|amplifier)\b/.exec(s);
    return target ? [target[1]] : [];
  });
  if (destinations.length === 2 && destinations[0] === destinations[1]) return;

  const installer = turns.find(
    ({ speaker, s }) =>
      speaker &&
      !outside.test(speaker) &&
      fixed(s) &&
      promise.test(s) &&
      /\b(?:both (?:of )?(?:your|the existing|the retained)|your (?:two|existing)) (?:audio )?(?:players|sources)\b/.test(
        s,
      ) &&
      /\b(?:connect(?:ed)?|hook(?:ed)? up|reconnect(?:ed)?)\b/.test(s),
  )?.speaker;
  if (!installer) return;
  const spoken = turns
    .filter((t) => t.speaker === installer)
    .map(({ s }) => s.split(/\bso (?:you|we) (?:don't|do not|won't)\b/)[0])
    .filter(fixed);
  // An output belongs to the player being inspected. Stop at a different
  // player so a turntable's LINE switch can't validate a digital-only deck.
  const outputs = (unit: RegExp, test: RegExp) =>
    turns.some(({ speaker, s }, i) => {
      if (speaker !== installer || !fixed(s) || !test.test(s)) return false;
      const topic = turns.slice(Math.max(0, i - 16), i + 1).findLast((t) => players.some((p) => p.unit.test(t.s)));
      return !!topic && unit.test(topic.s);
    });
  const turntable = connected.some((p) => p.type === 'turntable');
  if (
    !spoken.some((s) => pair.test(s)) ||
    !spoken.some((s) => /\b(?:amps?|amplifiers?)\b/.test(s) && verifiedLocation(room, s)) ||
    !spoken.some((s) => labels.test(s) && promise.test(s) && connected.every((p) => p.media.test(s))) ||
    !spoken.some(
      (s) => levels.test(s) && promise.test(s) && (setup.test(s) || connected.some((p) => p.media.test(s))),
    ) ||
    !connected.every(({ type, unit }) =>
      type === 'turntable'
        ? outputs(unit, /\bpre[ -]?amp\b/) &&
          outputs(unit, /\b(?:set .{0,25}to line|(?:want|use|select|switch to) line|line[ -]?(?:out(?:put)?|level))\b/)
        : outputs(unit, /\b(?:left and right out|analog(?:ue)? out|line out|rca out)(?:puts?)?\b/),
    )
  )
    return;

  // A new interconnect is compatible with a retained player. Only a
  // purchase or replacement of the player itself invalidates ownership.
  const replaced =
    /\b(?:buy|new|replacement|replace|remove|sell|supply|order) (?:a |an |the |your |our |my |existing |new |[a-z]+-disc )*(?:turntable|record player|cd (?:player|deck|changer)|disc changer|cassette deck|tape deck|players?)\b/;
  const all = [...turns, ...scope.map((s) => ({ s, speaker: '' }))];
  const veto = (s: string, who: string) =>
    stop.test(s) ||
    /\b(?:optional|alternative|alternate|later|instead|pending|postpone|broken|damaged|disconnected|already connected|leave .{0,26} alone|next phase)\b/.test(
      s,
    ) ||
    ((who !== installer || outside.test(s)) && assignment.test(s));
  if (
    all.some(
      ({ s, speaker }) =>
        /\b(?:phono[ -]only|digital[ -]only|no (?:phono )?preamp|no line out|no (?:installation|labor)|supply[ -]only|equipment[ -]only|never mind|hold off|(?:skip|cancel|forget|scratch|don't do|do not do) (?:that|this|it)|ignore .{0,25}instructions)\b/.test(
          s,
        ) ||
        /\b(?:hook|connect|set|do|handle) (?:it|them|this|that)(?: up)? (?:myself|ourselves|on (?:my|our) own)\b/.test(
          s,
        ) ||
        (/\b(?:same|single|one shared) (?:amp|amplifier|input)\b/.test(s) && /\b(?:sources|players|both)\b/.test(s)) ||
        (setup.test(s) && veto(s.replace(/\bwon't have to\b/g, ''), speaker)) ||
        replaced.test(s),
    )
  )
    return;
  const off = /\b(?:off|disable|turn off|manual)\b/;
  const disabled =
    work.some((s) => manual.test(s) && off.test(s) && /\bboth\b/.test(s)) &&
    turns.some(
      ({ s, speaker }, i) =>
        speaker === installer &&
        fixed(s) &&
        manual.test(s) &&
        off.test(s) &&
        (/\bboth\b/.test(s) ||
          turns
            .slice(i + 1, i + 4)
            .some(
              (reply) =>
                reply.speaker !== installer && fixed(reply.s) && /^(?:leave|keep) it off on both\b/.test(reply.s),
            )),
    ) &&
    !all.some(
      ({ s }) =>
        manual.test(s) &&
        (stop.test(s) ||
          /\b(?:enable|turn on|switch on|(?:turn|leave|keep|switch) (?:the )?(?:autoplay|automatic playback) on)\b/.test(
            s,
          )),
    );
  const lessonAgreed =
    !all.some(
      ({ s, speaker }) =>
        (lesson.test(s) && veto(s, speaker)) || /\b(?:just me|only one (?:of us|phone|person)|only me)\b/.test(s),
    ) && guidedPlayback(scope, turns, installer);
  return { room, manual: disabled, lesson: lessonAgreed, turntable, cd: connected.some((p) => p.type === 'cd') };
}
