import { isLineIncluded } from '@shared/proposals/calc';
import type { QuoteContent, QuoteLine } from '@shared/proposals/schemas';

type Design = Pick<QuoteContent, 'lines' | 'scope' | 'summary'>;
export type WireRun = {
  endpoint: QuoteLine;
  room: string;
  cableIds: string[];
  fixed: boolean;
};
const words = (s: string) =>
  ' ' +
  s
    .toLowerCase()
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim() +
  ' ';
const wire = /\b(?:cat[ -]?[5-8][ae]?|cables?|wir(?:e|es|ing)|ethernet|fiber|coax(?:ial)?|pre[ -]?wire)\b/i;
const length =
  /\b\d+(?:[.,]\d+)?[ -]*(?:ft|feet|foot|met(?:er|re)s?|m)\b|\bper (?:linear )?(?:foot|ft|meter)\b/i;
const spool = /\b(?:box(?:es)?|spools?|reels?|bulk|rolls?)\b|\b1,?000[ -]*(?:ft|feet|foot)\b/i;
const provisional =
  /\b(?:allowances?|estimat\w*|provisional|approx\w*|budget(?:ary)?|subject to measurement|to be measured)\b/i;
const skip =
  /\b(?:battery(?:[ -]?(?:powered|only))?|wireless|cordless|wire[ -]?free|no (?:new )?(?:wiring|wire|cable)|(?:existing|reuse|reusing|retain) (?:the )?(?:existing )?(?:cat[ -]?[56]a?|wiring|wires?|cable)|pre[ -]?wired|(?:wire|cable|wiring) by others|(?:owner|builder|electrician) (?:will |to )?(?:run|pull|wire|provide)|do not (?:wire|run|pull)|without (?:a )?(?:new )?(?:wire|cable))\b/i;
const accessory =
  /\b(?:cable box(?:es)?|patch (?:cords?|cables?)|patch panels?|jumpers?|pigtails?|adapters?|connectors?|mounts?|plates?|brackets?|keystones?|jacks?|couplers?|plugs?|terminations?|extenders?|switch(?:es)?|power supplies|testers?|ties|covers?|management|trays?|power cords?)\b/i;
const access =
  /\b(?:door[ -]?(?:access|bells?|stations?|strikes?|readers?|controllers?|hubs?)|access (?:doors?|hubs?)|electric strikes?|access control|entry systems?|keypads?|(?:card|access) readers?|intercoms?)\b/i;
const source = /\b(?:closet|head[ -]?end|rack|panel)\b/i;
const doorDevice = (line: QuoteLine) =>
  access.test(line.name) ||
  (/\b(?:readers?|controllers?|strikes?|hubs?)\b/i.test(line.name) &&
    /\b(?:access|door entry)\b/i.test([line.system, line.category].join(' ')));
const endpoint =
  /\b(?:speakers?|cameras?|access points?|shades?|displays?|TVs?|televisions?|projectors?|network drops?|outlets?|sensors?)\b/i;
const run =
  /\b(?:pre[ -]?wir(?:e|ing)|hard[ -]?wir(?:e|ed|ing)|wired|home[ -]?runs?|cable (?:runs?|routes?|drops?)|wire (?:runs?|routes?)|wire (?:the |a |each |to )|(?:pull|run|route|install|add)(?:ing)?\b.{0,45}\b(?:cat[ -]?[5-8][ae]?|wire|wiring|cables?|ethernet|fiber|coax)|(?:closet|head[ -]?end|rack|panel)\s+(?:to|→|->)\s+)\b/i;

function runCable(name: string) {
  return (
    wire.test(name) &&
    !accessory.test(name) &&
    !skip.test(name) &&
    !/\b(?:routers?|cameras?|doorbells?|readers?|speakers?|keypads?|access points?|servers?|players?|remotes?|interfaces?|injectors?)\b/i.test(
      name.replace(/\b(?:speaker|doorbell|camera) (?:wire|cable)\b/i, ''),
    )
  );
}

// Possible connections stay advisory. A selected physical run or an explicit
// wiring instruction creates field work. A product's box size or a floor plan
// never supplies evidence of a measured path.
export function wireRuns(content: Design): WireRun[] {
  const selected = content.lines.filter((l) => l.kind === 'equipment' && l.quantity > 0 && isLineIncluded(l));
  const rooms = new Set(selected.map((l) => l.location.trim()).filter(Boolean));
  const statements = [content.scope, content.summary]
    .join('\n')
    .split(/\n|[;!?]|[.]\s+/)
    .filter((s) => wire.test(s) || run.test(s));
  const instructions = statements.map((text) => {
    const normalized = words(text);
    return {
      text,
      door: access.test(text) || /\bdoors?\b/i.test(text),
      rooms: Array.from(rooms).filter((room) => normalized.includes(words(room))),
    };
  });
  const candidates = selected.filter(
    (l) => !accessory.test(l.name) && !skip.test([l.name, l.description].join(' ')),
  );
  const cables = candidates.filter((l) => runCable(l.name));
  const devices = candidates.filter(
    (l) => !cables.includes(l) && (doorDevice(l) || endpoint.test(l.name) || run.test(l.description)),
  );
  // “Closet to front door” may describe the only reader in a room named
  // Entry. Never choose among doors or override an explicit destination.
  const doors = devices.filter(doorDevice);
  const soleDoor = (line: QuoteLine, s: (typeof instructions)[number]) =>
    s.door && doors.length === 1 && doors[0] === line && s.rooms.every((room) => source.test(room));
  const textAt = (line: QuoteLine) => {
    const matched = instructions.filter((s) => {
      // A door run in the same room as a TV is not a second run to the TV.
      if (!cables.includes(line) && s.door && !doorDevice(line) && !endpoint.test(s.text)) return false;
      if (soleDoor(line, s)) return true;
      return s.rooms.length ? s.rooms.includes(line.location.trim()) : rooms.size <= 1;
    });
    return [line.name, line.description, ...matched.map((s) => s.text)].join('\n');
  };
  const applies = (line: QuoteLine) => {
    const text = textAt(line);
    if (skip.test(text)) return false;
    return (
      run.test(text) ||
      (doorDevice(line) && !access.test(line.name)) ||
      /\b(?:door[ -]?(?:access|hubs?|controllers?)|access (?:doors?|hubs?)|door strikes?|electric strikes?|access control|door stations?|(?:door|access|card) readers?)\b/i.test(
        line.name,
      ) ||
      (doorDevice(line) && /\b(?:PoE|cat[ -]?[56]a?|ethernet)\b/i.test(text))
    );
  };
  const requirements: WireRun[] = [];
  const used = new Set<string>();
  const add = (line: QuoteLine, supplies: QuoteLine[]) => {
    const text = textAt(line);
    const committed = (s: string) =>
      !provisional.test(s) &&
      !spool.test(s) &&
      (length.test(s) || /\b(?:fixed|cut to length|pre[ -]?cut)\b/i.test(s));
    const fixed =
      !provisional.test(text) &&
      (committed(text) || supplies.some((l) => committed([l.name, l.description].join(' '))));
    requirements.push({
      endpoint: line,
      room: line.location.trim() || 'Whole project',
      cableIds: supplies.map((c) => c.id),
      fixed,
    });
    for (const cable of supplies) used.add(cable.id);
  };
  for (const device of devices) {
    const local = cables.filter((l) => {
      if (words(l.location) === words(device.location)) return true;
      // A cable can be listed at the closet. Group it only when the same
      // instruction expressly connects the source and the endpoint room.
      return (
        source.test(l.location) &&
        instructions.some(
          (s) =>
            run.test(s.text) &&
            s.rooms.includes(l.location.trim()) &&
            (s.rooms.includes(device.location.trim()) || soleDoor(device, s)),
        )
      );
    });
    const paired = local.filter(
      (l) =>
        words(l.system) === words(device.system) ||
        !l.system ||
        !device.system ||
        /\b(?:wiring|pre[ -]?wire|cabl(?:es?|ing))\b/i.test(l.system),
    );
    if (!applies(device) && !(paired.length && doorDevice(device) && !skip.test(textAt(device)))) continue;
    add(device, paired);
  }
  for (const cable of cables) {
    if (used.has(cable.id) || skip.test(textAt(cable))) continue;
    if (
      (spool.test(cable.name) || /\b(?:HDMI|USB|RCA|audio) cable\b/i.test(cable.name)) &&
      !run.test(textAt(cable))
    )
      continue;
    add(cable, [cable]);
  }
  return requirements;
}
