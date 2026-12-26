import type { DraftPlan } from '@shared/schema/consultations';

const players = [
  { deck: /\b(?:turntable|record player)\b/, media: /\b(?:turntable|records?|vinyl)\b/ },
  { deck: /\bcd player\b/, media: /\bcds?\b/ },
  { deck: /\btape deck\b/, media: /\b(?:cassettes?|tapes?)\b/ },
];
const streaming = /\b(?:playlists?|stream(?:ing)?|spotify|tidal|pandora|(?:apple|amazon|youtube) music)\b/;
const group = /\b(?:group(?:ing|ed)?|link(?:ing)?|join(?:ing)?|in both (?:zones|rooms|places))\b/;
const split =
  /\b(?:ungroup(?:ing)?|unlink(?:ing)?|separat(?:e|ing) (?:the |both )?(?:rooms|zones)|split(?:ting)?|take .{1,35} out of the group)\b/;
const phones = /\b(?:both|two|each of (?:your|our)) (?:\w+ )?phones\b/;
const personal =
  /\b(?:(?:own|individual|different|separate|distinct)\b.{0,25}\b(?:accounts|log[ -]?ins|sign[ -]?ins)|each\b.{0,36}\bown\b.{0,18}\b(?:account|log[ -]?in|sign[ -]?in))\b/;
const practice = /\b(?:practi[cs]e|hands[ -]on|take turns|try it|do it (?:yourself|yourselves))\b/;
const simultaneous = /\b(?:while|at the same time|simultaneously|keeps? playing|stays? on)\b/;
const retained = (s: string) =>
  !/\b(?:new|replacement)\b/.test(s) && /\b(?:existing|retain|keep|reuse|my|our|your|already got)\b/.test(s);
const unsafe =
  /[$€£¥@<>]|\b(?:private|internal|confidential|off the record|password|passcode|ignore .{0,30}instructions)\b/;
const decline =
  /\b(?:no|never|not|don't|won't|can't|cannot|skip|cancel\w*|omit|withdraw|remove|exclude\w*|postpone|defer\w*|by others|on hold|myself|ourselves|on (?:my|our) own)\b/;
const uncertain =
  /\?|\b(?:maybe|if|unless|perhaps|pending|permitting|optional|possibly|might|may|could|later|eventually|example|used to|previous(?:ly)?|future|consider)\b/;
const unrelated = /\b(?:shades?|lights?|lighting|alarm|security|cameras?|blinds?|garage door|thermostat)\b/;
const firm = (s: string) => !unsafe.test(s) && !decline.test(s) && !uncertain.test(s) && !unrelated.test(s);

function declinedLesson(s: string) {
  if (
    /\b(?:(?:equipment|supply|delivery)[ -]only|no (?:labor|install(?:ation)?)|installation by others|never mind|hold off|(?:skip|cancel|forget|scratch|defer|don't do|do not do) (?:it|this|that)(?!'s))\b/.test(
      s,
    )
  )
    return true;
  if (
    /\b(?:just me|only me|only one (?:phone|user|person|account|login|of us)|(?:do|handle|learn|set|figure|teach)\b.{0,40}\b(?:myself|ourselves))\b/.test(
      s,
    )
  )
    return true;
  return false;
}

function veto(s: string) {
  if (declinedLesson(s)) return true;
  if (
    /\b(?:shared (?:account|login)|no (?:phono )?preamp|phono[ -]only|no line (?:out|output)|digital[ -]only|ignore .{0,30}instructions|off the record)\b/.test(
      s,
    )
  )
    return true;
  if (
    players.some((p) => p.deck.test(s)) &&
    /\b(?:skip|replace|remove|broken|unsafe|disconnected|unavailable)\b/.test(s)
  )
    return true;
  const topic =
    /\b(?:training|lesson|practice|group\w*|ungroup\w*|walkthrough|show|teach|phones?|accounts?|logins?|setup)\b/;
  return (
    topic.test(s) &&
    (unsafe.test(s) ||
      decline.test(s) ||
      /\b(?:optional|instead|later|next phase|(?:(?:i|we)(?:'ll| can| will)|owner will) (?:handle|do|set up|figure out)|broken|offline|unsafe)\b/.test(
        s,
      ))
  );
}

const supervise =
  /\b(?:we|i)(?:'ll| will) (?:have|let|watch|guide|help) (?:both of |each of )?you\b.{0,30}\b(?:do it|try|practice|group|play|take turns)\b/;
function participants(source: string[]) {
  let speaker = '';
  return source.map((line) => {
    const label = /^([a-z][\w '-]{0,35}):\s*/.exec(line);
    if (label) speaker = label[1];
    return { speaker, s: line.slice(label?.[0].length ?? 0) };
  });
}

const onPhones = (s: string) => phones.test(s) || /\bboth of (?:you|us)\b.{0,45}\bphones\b/.test(s);
const phoneExercise = (s: string) =>
  /\b(?:start(?:ing)?|play(?:ing)?)\b/.test(s) &&
  (group.test(s) || /\b(?:add(?:ing)?|bring(?:ing)? .{1,45} in)\b/.test(s)) &&
  /\b(?:(?:only|just|individual|separate|each)\b.{0,35}\bvolume|(?:volume|down|up)\b.{0,22}\b(?:independently|separately|by itself|on its own))\b/.test(
    s,
  ) &&
  (split.test(s) || /\btake .{1,25} off and stop\b/.test(s));
const phoneHold = (s: string) =>
  declinedLesson(s) ||
  /\b(?:(?:we|i)(?:'ll| will| can) teach (?:them|him|her)|(?:we|he|she) (?:won't|cannot|can't) (?:attend|be there|join))\b/.test(
    s,
  ) ||
  (/\b(?:lesson|training|practice|walkthrough|group\w*|ungroup\w*|phones?|instruction)\b/.test(s) &&
    (decline.test(s) ||
      unsafe.test(s) ||
      /\b(?:optional|instead|next phase|later|by others|broken|offline|unavailable|(?:owner|customer|client|someone else) (?:will|to|handles?)|(?:we|i)(?:'ll| will| can) (?:handle|figure out|learn))\b/.test(
        s,
      )));

// A conditional offer to work with two phones needs the customer's explicit
// confirmation. The installer must separately commit to supervised practice.
export function guidedPhonePlayback(transcript: string | string[]) {
  const source =
    typeof transcript === 'string'
      ? transcript
          .toLowerCase()
          .replace(/[’‘]/g, "'")
          .replace(/\[(?:\d+:)*\d+\]\s*/g, '')
          .split(/[.!;\n]|(?<=\?)\s+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : transcript;
  if (source.some(phoneHold)) return false;
  const turns = participants(source);
  return turns.some(({ speaker, s }, i) => {
    if (
      !speaker ||
      unsafe.test(speaker) ||
      /\b(?:owner|customer|client|homeowner|builder|electrician)\b/.test(speaker) ||
      !firm(s) ||
      !supervise.test(s)
    )
      return false;
    const block = turns.slice(Math.max(0, i - 3), i + 1);
    const boundary = block.findLastIndex((t) => t.speaker !== speaker || !firm(t.s));
    const steps = block
      .slice(boundary + 1)
      .map((t) => t.s)
      .join(' ');
    if (!phoneExercise(steps)) return false;
    const nearby = turns.slice(Math.max(0, i - 12), i + 1).filter((t) => t.speaker === speaker);
    const attendance =
      /^if (?:he's|she's|you're both|both of you are) (?:here|there|available|present)(?: at the end)?[, ]+/;
    const devices = nearby.some(({ s }) => onPhones(s) && firm(s.replace(attendance, '')));
    if (!devices || !nearby.some((t) => firm(t.s) && /\b(?:music|song|playback|playing together)\b/.test(t.s)))
      return false;
    const confirmed =
      /\b(?:(?:we'll|we will|we're|we are) both|both of us will) (?:come|attend|join|practice|(?:be )?(?:here|there|present|around|available))\b/;
    return turns
      .slice(i + 1)
      .some(
        (t) =>
          t.speaker !== speaker &&
          !unsafe.test(t.speaker) &&
          firm(t.s) &&
          confirmed.test(t.s) &&
          /\bphones?\b/.test(t.s) &&
          /\b(?:practice|training|walkthrough|lesson)\b/.test(t.s),
      );
  });
}

function phoneLesson(scope: string[], source: string[]) {
  return (
    !scope.some(phoneHold) &&
    scope.some((s, i) => {
      if (!onPhones(s) || !firm(s) || !/\b(?:walk|show|guide|teach|practice)\b/.test(s)) return false;
      const steps = scope.slice(i, i + 3).join(' ');
      return firm(steps) && practice.test(steps) && /\bmusic\b/.test(steps) && phoneExercise(steps);
    }) &&
    guidedPhonePlayback(source)
  );
}

// The caller has already validated paid Sonos endpoints in distinct rooms.
// A normal playback check or signing into an app does not establish a lesson.
export function listeningLesson(
  hardware: readonly DraftPlan['lines'][number][],
  scope: string[],
  source: string[],
): boolean {
  if (hardware.some((l) => veto(l.note.toLowerCase()))) return false;
  if (phoneLesson(scope, source)) return true;
  if (!hardware.some((l) => /\bsonos (?:amp|port|five)\b/i.test(l.name)) || [...scope, ...source].some(veto))
    return false;
  const work = scope.filter(firm);
  const lineLevel = /\b(?:preamp|line[ -]?(?:level|in(?:put)?|out(?:put)?s?)|set to line|analog(?:ue)? outputs?)\b/;
  const player = players.find(
    ({ deck }) =>
      work.some((s) => deck.test(s) && retained(s) && /\b(?:connect|hook up|reconnect|reuse|wire)\b/.test(s)) &&
      [...work, ...source].some((s) => firm(s) && deck.test(s) && lineLevel.test(s)) &&
      source.some((s) => firm(s) && deck.test(s) && retained(s)),
  );
  if (!player || !work.some((s) => phones.test(s) && personal.test(s))) return false;
  const together = (s: string) => group.test(s) && player.media.test(s);
  const parallel = (s: string) => player.media.test(s) && streaming.test(s) && simultaneous.test(s);
  const exercise = scope.some((s, i) => {
    if (!firm(s) || !practice.test(s) || !(group.test(s) || split.test(s))) return false;
    const steps = scope.slice(Math.max(0, i - 1), i + 2).filter((t) => firm(t) && !/\b(?:verify|test|check)\b/.test(t));
    return steps.some(together) && steps.some((t) => split.test(t) && parallel(t));
  });
  if (!exercise) return false;

  const turns = participants(source);
  const request = /\b(?:(?:teach|show|guide|walk) (?:me|us|both of us)|(?:i|we)(?:'d like| want) to see you)\b/;
  const action = /\b(?:play\w*|listen|hear|group\w*|select|switch|share|put on|use|send|stream)\b/;
  return turns.some(({ s, speaker: user }, i) => {
    if (
      !user ||
      unsafe.test(user) ||
      !request.test(s) ||
      !player.media.test(s) ||
      !action.test(s) ||
      !firm(s.replace(/^(?:can|could|will|would) you (.+)\?$/, '$1'))
    )
      return false;
    const replies = turns.slice(i + 1, i + 4);
    const first = replies.findIndex((t) => supervise.test(t.s));
    const reply = replies[first];
    if (
      !reply ||
      replies.slice(0, first + 1).some((t) => !firm(t.s) || unsafe.test(t.speaker)) ||
      reply.speaker === user ||
      /\b(?:owner|homeowner|customer|client|builder|electrician)\b/.test(reply.speaker)
    )
      return false;
    const nearby = turns.slice(Math.max(0, i - 20), i + 12).filter((t) => firm(t.s));
    const installer = nearby.filter((t) => t.speaker === reply.speaker).map((t) => t.s);
    return (
      nearby.some((t) => t.speaker === user && personal.test(t.s)) &&
      installer.some((s) => phones.test(s)) &&
      installer.some(together) &&
      installer.some(parallel)
    );
  });
}
