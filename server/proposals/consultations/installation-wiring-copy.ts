// Remove only a trailing cable legend. The caller still validates the
// remaining location, including any earlier qualifiers or unsafe content.
export function wiringDestination(raw: string): string {
  if (raw.length > 100) return raw;
  return raw.replace(
    / +[-–—] +(?:(?:(?:12|14|16|18|20|22)[/-][24]|cat ?[5-8][ae]?) +)?(?:(?:speaker|alarm|contact|data|network|shade) +)?(?:wires?|cables?|runs?|drops?)$/i,
    '',
  );
}

const normalize = (text: string) => text.toLowerCase().replace(/[’‘]/g, "'").trim();
function wiringTurns(transcript: string) {
  return normalize(transcript)
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim().replace(/^(?:\[[\d:.]+\] *)?[\p{L} '-]{1,30}: */u, ''))
    .filter(Boolean);
}

// These checks may qualify the destination or finish of an approved run.
// They never authorize a new run or put a speaker's words in a proposal.
export function wiringDetails(transcript: string) {
  const turns = wiringTurns(transcript);
  const cited = (evidence?: string) => {
    const excerpt = normalize(evidence ?? '');
    if (!excerpt) return -1;
    const index = turns.findIndex((t) => t.includes(excerpt));
    return index >= 0 && !turns.slice(index + 1).some((t) => t.includes(excerpt)) ? index : -1;
  };
  const uncertain =
    /\?|\b(?:if|might|could|maybe|possibly|example|consider|optional|instead|ignore|private|previous|used to|cancel|don't|do not|skip|never)\b/;
  return {
    fiberHandoff(evidence?: string) {
      const index = cited(evidence);
      if (index < 0) return false;
      const local = turns.slice(Math.max(0, index - 1), index + 1).join(' ');
      return (
        /\b(?:fiber (?:provider|people|company)|internet provider|isp)\b/.test(local) &&
        /\b(?:their (?:line|cable|fiber)|bring(?:ing)? (?:the )?(?:line|fiber|internet))\b/.test(turns[index]) &&
        !uncertain.test(local) &&
        !/\b(?:no|not|won't|power|electrician|speaker|alarm)\b/.test(local)
      );
    },
    printerOutlet(evidence?: string) {
      const index = cited(evidence);
      if (
        index < 0 ||
        !/\b(?:data (?:jack|line)|hard line|network (?:drop|cable)|ethernet)\b.{0,35}\bprinter\b/.test(turns[index])
      )
        return false;
      if (
        turns.some(
          (t) =>
            /\bprinter\b/.test(t) &&
            /\b(?:no|not|skip|cancel|wireless only|wi-?fi instead|don't|do not|won't)\b/.test(t),
        )
      )
        return false;
      const request = turns[index];
      if (!uncertain.test(request)) return /\b(?:run|include|add|install|connect)\b/.test(request);
      if (!/\b(?:do we need|would you like|do you want|should we add)\b/.test(request) || !request.includes('?'))
        return false;
      const answer = turns.slice(index + 1, index + 3).find((t) => !/\bwi-?fi now\b/.test(t));
      return (
        !!answer &&
        /^(?:yes|yeah|please do|i'd like one|let's do that)\b/.test(answer) &&
        !uncertain.test(answer) &&
        !/\b(?:but|unless|not|later)\b/.test(answer)
      );
    },
    disconnectedRuns(room: string, quantity: number) {
      const count = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'][quantity];
      if (!count || room.length < 3) return false;
      const place = normalize(room);
      const mentions = (text: string) => (' ' + text.replace(/[.,!?;:]/g, ' ') + ' ').includes(' ' + place + ' ');
      const units = new RegExp(
        '\\b(?:' + count + '|' + quantity + ') (?:data |network |cat ?6 )?(?:lines?|cables?|runs?|drops?)\\b',
      );
      const index = turns.findIndex(
        (t) =>
          mentions(t) &&
          units.test(t) &&
          !uncertain.test(t) &&
          !/\b(?:no|not|won't (?:leave|keep)|avoid|actually)\b/.test(t) &&
          /\b(?:(?:leave|keep)\b.{0,75}\b(?:unpatched|disconnected|off the switch)|won't (?:have them )?(?:use|using) up (?:spots|ports))\b/.test(
            t,
          ),
      );
      return (
        index >= 0 &&
        !turns
          .slice(index + 1)
          .some(
            (t) =>
              (mentions(t) || /\b(?:them|those|both|all (?:of )?(?:the )?lines)\b/.test(t)) &&
              /\b(?:connect|patch|activate|plug|use|live|change|cancel|instead|skip|scratch that)\b/.test(t),
          )
      );
    },
  };
}

// Call only for verified wiring-only work. A transcript may qualify a
// handoff or describe a constraint. It never supplies client-facing copy,
// additional quantities, labor, product selections, or equipment promises.
export function wiringHandover(transcript: string): string[] {
  const turns = wiringTurns(transcript);
  const agreed = (s: string) =>
    !/\?|\b(?:if|maybe|might|could|unless|optional|possibly|example|typically|at our last|used to|not|don't|won't|never|skip|cancel|ignore|instead|exclude|no|confidential|internal|private|password|passcode|previous job|other site)\b/.test(
      s,
    );
  const accepts = (s: string) =>
    agreed(s) && /^(?:yes|yeah|correct|absolutely|great|perfect|do that|that sounds (?:great|good))\b/.test(s);
  const dropped = (topic: RegExp) =>
    turns.some(
      (s) =>
        topic.test(s) &&
        /\b(?:skip|cancel|forget|omit|exclude|don't|do not|won't|not doing|no need|no more|leave out|hold off|instead|by others|remove|drop the|no (?:more |new |white |speaker |alarm |video )?(?:jacks?|plates?|testing|test results|reports?|doorbell|wiring|wires?|map|continuity|coordination))\b/.test(
          s,
        ),
    );
  const nearby = (i: number, before: number, after: number) => turns.slice(Math.max(0, i - before), i + after + 1);
  const result: string[] = [];
  if (
    !dropped(/\b(?:map|list|results|numbers|report)\b/) &&
    turns.some(
      (s) =>
        agreed(s) &&
        /\b(?:we|i)(?:'ll| will) (?:give|send|provide|leave|share)\b/.test(s) &&
        /\b(?:locations?|map)\b/.test(s) &&
        /\b(?:numbers?|numbered|labels?)\b/.test(s) &&
        /\b(?:test results|tested out|testing results)\b/.test(s),
    )
  )
    result.push('You’ll receive a list matching each cable number to its location and test result.');

  if (
    !dropped(/\bcontinuity\b|\b(?:speaker|alarm) wires?(?: at all| throughout)?[.!]?$/) &&
    turns.some(
      (s, i) =>
        agreed(s) &&
        /\bcontinuity\b/.test(s) &&
        /\balarm\b/.test(s) &&
        /\bspeaker\b/.test(s) &&
        /\bbefore\b.*\b(?:clos\w*|covered|drywall|insulation)\b/.test(s) &&
        (/\bwe(?:'ll| will)\b/.test(s) || (/\bwe would\b/.test(s) && nearby(i, 0, 2).some(accepts))),
    )
  )
    result.push('Before the walls close, we’ll check the speaker and alarm wires for continuity.');

  if (
    turns.some(
      (s, i) =>
        !s.includes('?') &&
        /\bno (?:rings|cutouts|holes)\b/.test(s) &&
        /\b(?:holes|cutouts)\b/.test(s) &&
        accepts(turns[i + 1] ?? '') &&
        nearby(i, 4, 3).some((v) => /\bspeakers?\b/.test(v)) &&
        nearby(i, 4, 3).some((v) => agreed(v) && /\bwires?\b.*\bceiling\b/.test(v)),
    ) &&
    !turns.some((s) => agreed(s) && /\b(?:make|cut|add|install)\b.*\b(?:speaker holes|cutouts|rings)\b/.test(s))
  )
    result.push('The speaker wires will stay concealed above the ceiling, with no speaker cutouts.');
  if (
    turns.some((s) => !s.includes('?') && /\b(?:don't|do not|never)\b.*\bdoor\b.*\bdrill\b.*\bframes?\b/.test(s)) &&
    !turns.some((s) => agreed(s) && /\bdrill\b.*\bframes?\b/.test(s))
  )
    result.push('We’ll route the wiring without drilling into the doors or frames.');
  if (
    !dropped(/\b(?:electrician|neutrals?|box depth)\b/) &&
    turns.some(
      (s, i) =>
        /\b(?:go over|review|coordinate)\b.*\belectrician\b/.test(s) &&
        nearby(i, 0, 2).some((v) => accepts(v) && /\b(?:go through|review|coordinate|go over)\b/.test(v)) &&
        nearby(i, 0, 4).some(
          (v) => agreed(v) && /\bbox depth\b/.test(v) && /\bneutrals?\b/.test(v) && /\bloads?\b/.test(v),
        ),
    )
  )
    result.push('We’ll review box depth, neutral wires and lighting loads with your electrician.');
  if (
    !dropped(/\b(?:doorbell|bell|closet jack)\b/) &&
    turns.some(
      (s, i) =>
        agreed(s) &&
        /\b(?:i|we)(?:'ll| will)\b.*\bjack\b.*\bcover\b.*\bcloset\b/.test(s) &&
        nearby(i, 5, 0).some((v) => accepts(v) && /\badd\b/.test(v)) &&
        nearby(i, 0, 3).some((v) => agreed(v) && /\b(?:ready|future|later)\b.*\bvideo doorbell\b/.test(v)),
    )
  )
    result.push('The covered jack in the closet is for a future video doorbell.');
  if (
    !dropped(/\b(?:plate|jacks?)\b/) &&
    turns.some(
      (s, i) =>
        /\bwhite (?:wall )?plate\b/.test(s) &&
        accepts(turns[i + 1] ?? '') &&
        nearby(i, 20, 0).some((v) => agreed(v) && /\btwo (?:working )?(?:jacks|cat ?(?:6|six) cables)\b/.test(v)) &&
        nearby(i, 20, 0).some((v) => agreed(v) && /\b(?:same (?:spot|plate)|two together)\b/.test(v)),
    )
  )
    result.push('We’ll confirm the white wall plate and fittings for the paired data jacks before trim.');
  return result;
}
