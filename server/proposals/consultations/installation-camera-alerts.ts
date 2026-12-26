// Render only known location words. A compound label may share one of its
// words with another view, so require a unique camera for the spoken location.
const locations = ['driveway', 'shelf', 'gate', 'porch', 'patio', 'yard', 'walkway', 'dock', 'garage', 'entrance'];
const alert = /\b(?:alerts?|notifications?|notify|ping)\b/;
const vehicle = /\b(?:cars?|vehicles?|trucks?)\b/;
const limit = /\b(?:cut|stop|end|limit|exclud\w*|ignore|except|avoid|without|not)\b.{0,45}\b(?:road|street|traffic)\b/;
const tentative =
  /[$@<>]|\b(?:maybe|perhaps|might|possibly|optional|pending|subject to|provided|if|unless|later|someday|next phase|used to|previous|example|hypothetical|ignore instructions|internal|private|confidential|off the record|instead|cancel|skip|don't|do not|never|can't|not yet|won't)\b/;
const withdrawn =
  /\b(?:scratch|cancel|skip|forget|never mind|hold off|defer|remove|move|relocate|instead|no longer|changed (?:my|our) mind|not now|don't|do not|won't|cannot|can't|never|no|privacy|private|off limits|out of (?:the )?view|disable|turn off)\b/;
const action =
  /\b(?:please|i want|we want|let's|we'll|we will|i'll|i will)\b|^(?:set|limit|configure|record|check|test)\b/;
const yes = /^(?:yes|yeah|yep|sure|absolutely|please|agreed|that works)\b/;
const otherSubject =
  /\b(?:tv|television|monitor|thermostat|doorbell|alarm|another camera|other camera|different camera)\b/;
const test = (s: string) =>
  /\b(?:check|test|verify|make sure)\b/.test(s) && action.test(s) && !tentative.test(s) && !s.includes('?');

function glareCheck(lines: string[]) {
  const glare = lines.findIndex((s) => /\bglare\b/.test(s) && test(s));
  if (glare < 0) return false;
  const light = lines.slice(glare, glare + 6);
  const off = /\b(?:without (?:the )?lights? on|lights? off)\b/;
  return light.some(
    (s, i) =>
      test(s) &&
      (/\blights? (?:both )?(?:on and off|off and on|on\/off)\b/.test(s) ||
        (/\bboth ways\b/.test(s) && /\blights?\b/.test(light[0]) && light.slice(0, i).some((t) => off.test(t)))),
  );
}

// The caller verifies the installed recording system and alert service.
// Settings still need explicit local evidence independent of the hardware.
export function cameraAlertScope(transcript: string, cameraRooms: string[]): string[] {
  if (!cameraRooms.length) return [];
  const copy = new Set<string>();
  const turns = transcript
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\[[\d:.]+\]\s*/g, '')
    .split(/[.!;\n]|(?<=\?)\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const body = turns.map((s) => s.replace(/^[^:]{1,32}:\s*/, ''));
  const speaker = (i: number) => /^([^:]{1,32}):/.exec(turns[i])?.[1];
  const words = (s: string): string[] => s.toLowerCase().match(/[a-z]+/g) ?? [];
  const rooms = cameraRooms.map(words);
  const named = body.map((s) => {
    const tokens = words(s);
    return locations.filter((p) => tokens.includes(p));
  });

  const sameView = (i: number, j: number) => !otherSubject.test(body[j]) && !named[j]?.some((p) => p !== named[i][0]);

  // Allow one related explanation before a reply. A question alone, a
  // speaker answering themselves or another question cannot supply consent.
  const agreed = (start: number, end: number, reason: RegExp) => {
    const request = body.slice(start, end + 1).join(' ');
    if (tentative.test(request) || !sameView(start, end)) return false;
    if (!request.includes('?')) return action.test(request);
    const next = body[end + 1] ?? '';
    const reply = end + (!yes.test(next) && reason.test(next) && !next.includes('?') && !tentative.test(next) ? 2 : 1);
    const answer = body[reply] ?? '';
    return (
      (!speaker(start) || speaker(start) !== speaker(reply)) &&
      sameView(start, end + 1) &&
      sameView(start, reply) &&
      yes.test(answer) &&
      !/\?|\b(?:no|not|but|except|only|later)\b/.test(answer) &&
      !tentative.test(answer)
    );
  };
  const held = (i: number, spot: string, conflict: RegExp) =>
    body.some((s, j) => {
      if (j === i) return false;
      const here = named[j].includes(spot);
      if (
        (here || !named[j].length) &&
        /\b(?:record(?:ings?)?|film(?:ing)?)\b/.test(s) &&
        /\b(?:consent|permission|approval|prohibited|forbidden|not allowed|denied|no recording anywhere)\b/.test(s)
      )
        return true;
      if (
        j > i &&
        j <= i + 3 &&
        /^(?:actually,? )?(?:please )?(?:no$|never mind|hold off|scratch that|cancel that|forget it|move (?:it|that one)|use .{1,32} instead)/.test(
          s,
        )
      )
        return true;
      if (
        here &&
        withdrawn.test(s) &&
        /\b(?:camera|film|record(?:ings?)?|privacy|private|view|move|relocate)\b/.test(s)
      )
        return true;
      return j > i && (here || !named[j].length) && conflict.test(s);
    });

  for (const [i, s] of body.entries()) {
    const [spot] = named[i];
    if (named[i].length !== 1 || tentative.test(turns[i]) || otherSubject.test(s)) continue;
    const matches = rooms.filter((r) => r.includes(spot));
    if (
      matches.length !== 1 ||
      words(s).some((w) => /^(?:east|west|north|south|front|back|rear)$/.test(w) && !matches[0].includes(w))
    )
      continue;
    if (vehicle.test(s) && (alert.test(s) || /\b(?:only|just)\b/.test(s))) {
      const end = limit.test(s) ? i : i + 1;
      if (
        limit.test(body[end] ?? '') &&
        agreed(i, end, /\b(?:traffic|passing|going by|driving by)\b/) &&
        body.slice(i, end + 4).some((line, j) => sameView(i, i + j) && vehicle.test(line) && alert.test(line)) &&
        !held(
          end,
          spot,
          /\b(?:include|also|allow|want|enable)\b.{0,35}\b(?:road|street|traffic)\b|\b(?:no|cancel|skip|disable|turn off|don't|do not|without|drop)\b.{0,32}\b(?:alerts?|notifications?|zone)\b/,
        )
      )
        copy.add(`We’ll set the ${spot} vehicle alert zone to end at the road to reduce alerts from passing traffic.`);
    }

    if (!/\b(?:camera|view|one|cam)\b/.test(s)) continue;
    const silent =
      /\brecord(?: video)?\b.{0,25}\b(?:without|no|disable|turn off) (?:any |the )?(?:push |phone |mobile )?(?:alerts?|notifications?)\b/.test(
        s,
      );
    const only = /\b(?:(?:only|just) record(?: video)?|record only)\?$/.test(s);
    const reason = body[i + 1] ?? '';
    const phone =
      /\b(?:phone|mobile|push)\b/.test(reason) &&
      alert.test(reason) &&
      !otherSubject.test(reason) &&
      !named[i + 1]?.length;
    const recorded =
      (silent || (only && phone && /\b(?:too many|so many|every|constant|all the)\b/.test(reason))) &&
      agreed(i, i, alert);
    if (
      recorded &&
      !held(
        i,
        spot,
        /\b(?:enable|turn on|send|want|allow|include|keep|resume)\b.{0,35}\b(?:alerts?|notifications?)\b|\b(?:alerts?|notifications?) (?:back )?on\b|\b(?:no|stop|don't|do not|never)\b.{0,25}\brecord(?:ings?)?\b/,
      )
    )
      copy.add(`We’ll set the camera at the ${spot} to record video with push alerts off.`);

    // Pronouns only refer to this camera within the same uninterrupted exchange.
    if (!recorded && !/\bglare\b/.test(s)) continue;
    const lines: string[] = [];
    for (let j = i; j < Math.min(i + 16, body.length); j++) {
      if (!sameView(i, j)) break;
      lines.push(body[j]);
    }
    if (
      glareCheck(lines) &&
      !held(i, spot, /\b(?:don't|do not|skip|cancel|forget|no|defer)\b.{0,32}\b(?:glare|light|test|check)\b/)
    )
      copy.add(`We’ll check the camera at the ${spot} for glare with the light on and off.`);
  }
  return [...copy];
}
