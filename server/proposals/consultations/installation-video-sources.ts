import type { DraftLine } from '@shared/schema/consultations';
import { verifiedLocation } from './room-evidence';

const devices = [/\bapple tv\b/, /\broku\b/, /\bfire (?:tv )?stick\b/, /\bchromecast\b/, /\bstreaming player\b/];
const discPlayer = /\b(?:blu[ -]?ray|dvd|disc) (?:player|deck)\b/;
const documentCamera = /\b(?:document camera|visuali[sz]er)\b/;
const accessory =
  /\b(?:holder|mount|bracket|stand|cable|adapter|remote|case|soundbar|shelf|kit|cover|service|labor|training|programming)\b/i;
const video =
  /\b(?:apple tv|roku|chromecast|fire (?:tv )?stick|streamer|players?|cameras?|visuali[sz]er|blu[ -]?ray|dvd|discs?)\b/;
const promise = /\b(?:(?:we|i)(?:'ll| will)|protech will)\b/;
const owner = /\b(?:owner|customer|client|homeowner|builder|electrician|contractor)\b/;
const retain = /\b(?:your|existing|retained|reuse|reconnect|keep|leave|stays?|owner[ -]supplied|client[ -]supplied)\b/;
const setup = /\b(?:connect|reconnect|hook up|set up|move|install|mount|wire|plug in|secure|attach)\b/;
const unsafe =
  /[$<>@]|\b(?:internal|private|confidential|password|off the record|ignore|hypothetical|example|last job)\b/;
const uncertain = /\?|\b(?:if|unless|perhaps|might|may|could|maybe|possibly|consider|used to|discuss|previously)\b/;
const stop =
  /\b(?:skip|cancel\w*|omit|defer\w*|exclude\w*|drop|scratch|forget|hold off|leave out|no|not|don't|never|won't|cannot|can't|without|instead|myself|ourselves|by others|optional|alternative|future|later|pending|on hold|next phase|broken|disconnected)\b/;
const firm = (s: string) => !unsafe.test(s) && !uncertain.test(s) && !stop.test(s);
const yes =
  /^(?:yes|yeah|please|absolutely|sure|good|perfect|fine|that's fine|sounds good|do that|go ahead|let's do it)\b/;
const change =
  /\b(?:switch(?:ing)?|chang(?:e|ing)|cycl(?:e|ing))\b.{0,36}\b(?:inputs?|sources?|(?:from|between|to) (?:the |your )?(?:camera|disc|dvd|blu[ -]?ray|apple|roku|document camera))\b/;
const lesson = /\b(?:practice|practise|hands[ -]on|take turns|try it yourself)\b/;
const captions = /\b(?:captions?|subtitles?)\b/;
const guide = /\b(?:card|(?:a|the|written|input) guide|cheat sheet|written instructions)\b/;
const photos = /\b(?:i?phones?|mobile)\b.{0,32}\b(?:photos?|pictures?)\b|\b(?:photos?|pictures?)\b.{0,32}\bi?phones?\b/;
const endSharing = /\b(?:stop\w*|end\w*)\b.{0,28}\b(?:send\w*|shar\w*|mirror\w*|cast\w*)\b/;
const share = (s: string) =>
  endSharing.test(s) &&
  /\b(?:pick|choose|start\w*|send\w*|shar\w*|mirror\w*|cast\w*)\b.{0,70}\b(?:stop\w*|end\w*)\b/.test(s);

function statements(text: string) {
  let speaker = '';
  return text
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[[\d:]+\]\s*/g, '')
    .replace(/\bwithout (?:swapping|unplugging|changing) (?:the )?(?:cables|cords|leads)\b/g, '')
    .replace(/\bhow to (?:recover|get back) if\b/g, 'how to recover when')
    .split(/(?<!\d)\.|\.(?!\d)|[!;\n]|(?<=\?)\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const label = /^([a-z][\w '-]{0,35}):\s*/.exec(s);
      if (label) speaker = label[1];
      return { speaker, s: s.slice(label?.[0].length ?? 0) };
    });
}

// The caller already verified the installed lines. A holder, a cable or a
// suggestion alone never establishes ownership, work or a second source.
export function videoSources(lines: readonly DraftLine[], transcript: string, suggestion: string) {
  const hardware = lines.filter((l) => l.quantity > 0 && !accessory.test(l.name + ' ' + l.category));
  const family = (l: DraftLine) => devices.find((d) => d.test(l.name.toLowerCase()));
  const screens = hardware.filter((l) => !family(l) && /\b(?:tv|television|display)\b/i.test(l.name));
  const players = hardware.filter(family);
  const room = screens[0]?.room.trim();
  if (
    !room ||
    screens.length !== 1 ||
    players.length !== 1 ||
    !players[0].clientSupplied ||
    players[0].priceCents !== 0 ||
    (!screens[0].clientSupplied && !(screens[0].priceCents > 0)) ||
    [...screens, ...players].some(
      (l) =>
        l.quantity !== 1 ||
        l.room.trim().toLowerCase() !== room.toLowerCase() ||
        !firm(l.note.toLowerCase()) ||
        /\b(?:supply|equipment)[ -]only\b/i.test(l.note),
    ) ||
    hardware.some((l) => discPlayer.test(l.name.toLowerCase()) || documentCamera.test(l.name.toLowerCase()))
  )
    return;

  const player = family(players[0])!;
  const turns = statements(transcript);
  const scope = statements(suggestion).map((t) => t.s);
  const proposed = scope.filter(firm);
  const here = (s: string) => verifiedLocation(room, s);
  const speaker = turns.find(
    (t) =>
      t.speaker &&
      !owner.test(t.speaker) &&
      !unsafe.test(t.speaker) &&
      firm(t.s) &&
      promise.test(t.s) &&
      player.test(t.s) &&
      here(t.s),
  )?.speaker;
  if (
    !speaker ||
    !proposed.some((s) => here(s) && (player.test(s) || /\b(?:tv|display|television)\b/.test(s))) ||
    !proposed.some((s) => player.test(s) && setup.test(s))
  )
    return;
  const installer = turns.filter((t) => t.speaker === speaker && firm(t.s)).map((t) => t.s);
  if (
    !installer.some(
      (s) =>
        player.test(s) &&
        promise.test(s) &&
        (setup.test(s) || /\bholder\b.{0,70}\bbehind (?:the |your )?(?:tv|screen|display)\b/.test(s)),
    )
  )
    return;

  // Check the full conversation, including turns omitted from the reading.
  const all = [...turns, ...scope.map((s) => ({ s, speaker: '' }))];
  const location =
    /\b(?:in|into|to|for) (?:the |our |your |my )?(?:(?:\w+ ){0,2}room|bedroom|kitchen|den|office|library|studio|study|gym|garage|basement|patio|theat(?:er|re))\b|\b(?:elsewhere|upstairs|downstairs|another room)\b/;
  const otherRoom = (s: string) =>
    location.test(s.replace(room.toLowerCase(), 'here')) ||
    /\b(?:to|into|for|on) (?:the |your |our )?(?:projector|monitor|laptop|receiver|another tv|other tv|second tv|old tv)\b/.test(
      s,
    );
  const delegated =
    /\b(?:owner|client|builder|electrician|someone else|contractor|homeowner) (?:will|to|handles?|does|can)\b/;
  const self =
    /\b(?:we|i)(?:'ll| will| can) (?:handle|do|set up|install|connect|reconnect|hook|teach|learn|write|take care of)\b/;
  const alternate =
    /\b(?:only|just)(?: (?:use|connect|keep|reconnect))? (?:the |our |your )?(?:apple tv|streamer|roku|camera|document camera|blu[ -]?ray|dvd|player)\b|\bor (?:a |the |your )?(?:apple tv|streamer|roku|camera|document camera|blu[ -]?ray|dvd|player)\b/;
  const blocked = (topic: RegExp, unless?: RegExp) =>
    all.some(
      ({ s, speaker: who }) =>
        topic.test(s) &&
        !unless?.test(s) &&
        (stop.test(s) ||
          unsafe.test(s) ||
          otherRoom(s) ||
          /\b(?:either|only if|unless|maybe|tentative|possibly|previous project|postpone|unplugged|damaged|left alone|leave .{0,28} alone|on (?:my|our) own)\b/.test(
            s,
          ) ||
          delegated.test(s) ||
          (who !== speaker && self.test(s))),
    );
  if (
    blocked(video) ||
    blocked(/\b(?:sources?|inputs?)\b/, guide) ||
    all.some(
      ({ s, speaker: who }) =>
        alternate.test(s) ||
        /\b(?:supply[ -]only|equipment[ -]only|no (?:installation|labor)|never mind|(?:cancel|forget|scratch|skip|omit|don't do|leave out) (?:it|that|this|them)|(?:handle|connect|hook up|do|set up) (?:it|them|this|that) (?:myself|ourselves)|leave (?:it|them|the player) alone)\b/.test(
          s,
        ) ||
        (who !== speaker && self.test(s) && /\b(?:it|them|that|this)(?: up)?$/.test(s)) ||
        /\b(?:don't|do not|won't) (?:reconnect|connect|set up|install|hook|move|use|do|touch) (?:it|them|this|that)\b/.test(
          s,
        ) ||
        /\b(?:buy|supply|replace|sell|order|new|second|another) (?:a |the |your |our |new )*(?:apple tv|roku|chromecast|fire stick|streamer|player|blu[ -]?ray|dvd|document camera)\b/.test(
          s,
        ) ||
        (otherRoom(s) && /\b(?:move|relocate|reconnect|install)\b.{0,20}\b(?:it|them|this|that)\b/.test(s)),
    )
  )
    return;

  // A group confirmation can span a rundown, an installer's question
  // and the owner's reply. Require a separate continuing connection too.
  const additional = (device: RegExp, alias: RegExp) => {
    if (
      !proposed.some((s) => device.test(s) && retain.test(s)) ||
      !proposed.some((s) => alias.test(s) && (setup.test(s) || /\b(?:use|reuse)\b.{0,40}\bhdmi\b/.test(s))) ||
      !turns.some((t) => device.test(t.s) && firm(t.s))
    )
      return false;
    if (
      installer.some(
        (s) =>
          promise.test(s) &&
          setup.test(s) &&
          device.test(s) &&
          retain.test(s) &&
          !/\b(?:my|our|loaner|spare|either|or)\b/.test(s),
      )
    )
      return true;
    return (
      installer.some((s) => alias.test(s) && retain.test(s) && /\b(?:power|outlet|hdmi|jack)\b/.test(s)) &&
      turns.some(({ s, speaker: who }, i) => {
        const question = turns[i + 1],
          reply = turns[i + 2];
        const count =
          /\bcamera\b/.test(s) && /\b(?:disc|blu[ -]?ray|dvd|player)\b/.test(s)
            ? /\ball (?:three|3)\b/
            : /\b(?:both|all (?:two|2))\b/;
        return (
          who === speaker &&
          firm(s) &&
          alias.test(s) &&
          player.test(s) &&
          question?.speaker === speaker &&
          question.s.endsWith('?') &&
          firm(question.s.slice(0, -1)) &&
          /\b(?:go back on|hook up|connect|reconnect|include|keep|use)\b/.test(question.s) &&
          reply?.speaker &&
          reply.speaker !== speaker &&
          !unsafe.test(reply.speaker) &&
          firm(reply.s) &&
          yes.test(reply.s) &&
          [reply, turns[i + 3]].some((t) => t?.speaker === reply.speaker && firm(t.s) && count.test(t.s))
        );
      })
    );
  };
  const disc = additional(discPlayer, /\b(?:disc|blu[ -]?ray|dvd|player)\b/);
  const camera = additional(documentCamera, /\b(?:camera|visuali[sz]er)\b/);
  if (!disc && !camera) return;

  const scoped = (topic: RegExp) => proposed.some((s) => topic.test(s));
  const switching =
    scoped(change) &&
    installer.some((s) => promise.test(s) && change.test(s)) &&
    !blocked(/\b(?:switching|switch test|input changes?)\b/);
  const approved = (index: number) => {
    const answer = turns
      .slice(index + 1, index + 5)
      .find((t) => t.speaker !== speaker || t.s.includes('?') || unsafe.test(t.s));
    return !!answer?.speaker && !unsafe.test(answer.speaker) && yes.test(answer.s) && firm(answer.s);
  };
  const practice =
    switching &&
    proposed.some((s) => lesson.test(s) && change.test(s)) &&
    !blocked(
      /\b(?:training|practice|walkthrough|hands[ -]on|(?:skip|no|cancel|drop|omit|need|want|defer) (?:the |a )?lesson)\b/,
    ) &&
    turns.some(
      ({ s, speaker: who }, i) =>
        who === speaker &&
        firm(s) &&
        promise.test(s) &&
        change.test(s) &&
        /\b(?:get|have|let|watch|help|guide) (?:both of |each of )?you\b/.test(s) &&
        approved(i),
    );
  const inputGuide = (s: string) =>
    guide.test(s) && /\b(?:sources?|inputs?)\b/.test(s) && /\b(?:leave|write|give|provide|put|make|print)\b/.test(s);
  const card = !blocked(guide) && proposed.some(inputGuide) && installer.some((s) => promise.test(s) && inputGuide(s));

  // A port specification isn't a wired setup. A reused lead may have been
  // identified at the network jack and then referred to by its marking.
  const wired =
    !blocked(/\b(?:ethernet|wired|network (?:lead|jack|cable))\b/) &&
    !all.some((t) => /\b(?:use|switch to|join|keep|prefer|only|over|via) (?:the |your )?wi[ -]?fi\b/.test(t.s)) &&
    proposed.some((s) => /\bethernet\b/.test(s) && /\b(?:reuse|existing|use your)\b/.test(s)) &&
    turns.some(({ s, speaker: who }, i) => {
      if (who !== speaker || !firm(s) || !promise.test(s) || !/\b(?:use|reuse|keep|connect|reconnect)\b/.test(s))
        return false;
      if (player.test(s) && /\bethernet\b/.test(s) && /\b(?:reuse|existing|keep|use your)\b/.test(s)) return true;
      const marker = /\b([a-z]+) (?:wire|lead|cable|jumper)\b/.exec(s)?.[1];
      if (
        !marker ||
        /^(?:the|a|our|your|this|that|hdmi|power|new)$/.test(marker) ||
        !turns.slice(Math.max(0, i - 2), i + 2).some((t) => t.speaker === speaker && firm(t.s) && player.test(t.s))
      )
        return false;
      const prior = turns.slice(Math.max(0, i - 32), i).filter((t) => t.speaker === speaker);
      const lead = new RegExp('\\b' + marker + ' (?:lead|wire|cable|jumper)\\b');
      return (
        !all.some((t) => lead.test(t.s) && stop.test(t.s)) &&
        prior.some((t) => firm(t.s) && /\bnetwork jack\b/.test(t.s) && lead.test(t.s)) &&
        prior.some(
          (t) => /\b(?:says|shows|reads|connected over|using) ethernet\b/.test(t.s) && firm(t.s.replace(/\?$/, '')),
        )
      );
    });

  // A capability or question alone is not a promise to teach it. An
  // indirect offer needs a nearby request and the specific exercise.
  const teaching = /\b(?:walk|show|teach|guide|practice|practise|demonstrate)\b/;
  const taught = (topic: RegExp, exercise: (s: string) => boolean) =>
    proposed.some((s) => teaching.test(s) && topic.test(s) && exercise(s)) &&
    turns.some(({ s, speaker: who }, i) => {
      if (who !== speaker || !firm(s)) return false;
      if (promise.test(s) && teaching.test(s) && topic.test(s) && exercise(s)) return true;
      if (!/\b(?:we|i) can (?:show you|do that|walk you through)\b/.test(s)) return false;
      const reference = topic === captions ? /\b(?:text|words)\b/ : /\b(?:that|it|photos?|pictures?)\b/;
      const request = turns
        .slice(Math.max(0, i - 3), i)
        .some(
          (t) =>
            t.speaker &&
            !unsafe.test(t.speaker) &&
            t.speaker !== speaker &&
            firm(t.s) &&
            /\b(?:show me|teach me|show us|teach us|like you to|want you to|help me)\b/.test(t.s) &&
            (topic.test(t.s) || reference.test(t.s)),
        );
      const context = turns.slice(Math.max(0, i - 7), i + 3).filter((t) => t.speaker === speaker);
      return (
        request &&
        context.some((t) => topic.test(t.s) && firm(t.s.replace(/\?$/, ''))) &&
        (exercise(s) || (approved(i) && context.some((t) => topic.test(t.s) && exercise(t.s) && firm(t.s))))
      );
    });
  return {
    room,
    disc,
    camera,
    wired,
    switching,
    card,
    practice,
    captions: !blocked(captions) && taught(captions, (s) => /\b(?:apps?|discs?|turn on|enable|select)\b/.test(s)),
    mirroring: !blocked(/\b(?:sharing|mirroring|airplay|photos?|phone pictures)\b/) && taught(photos, share),
  };
}
