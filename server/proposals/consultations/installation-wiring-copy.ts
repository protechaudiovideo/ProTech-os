// Remove only a trailing cable legend. The caller still validates the
// remaining location, including any earlier qualifiers or unsafe content.
export function wiringDestination(raw: string): string {
  if (raw.length > 100) return raw;
  return raw.replace(
    / +[-–—] +(?:(?:(?:12|14|16|18|20|22)[/-][24]|cat ?[5-8][ae]?) +)?(?:(?:speaker|alarm|contact|data|network|shade) +)?(?:wires?|cables?|runs?|drops?)$/i,
    '',
  );
}

// Call only for verified wiring-only work. A transcript may qualify a
// handoff or describe a constraint. It never supplies client-facing copy,
// additional quantities, labor, product selections, or equipment promises.
export function wiringHandover(transcript: string): string[] {
  const turns = transcript
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .split(/(?<=[.!?;])\s+|\n+/)
    .map((s) => s.trim().replace(/^(?:\[[\d:.]+\] *)?[\p{L} '-]{1,30}: */u, ''))
    .filter(Boolean);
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
