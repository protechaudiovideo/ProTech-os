import type { PrewireRoute } from '@shared/schema/consultations';

type Row = PrewireRoute & { cites?: number[] };
type Requirement = {
  role: string;
  state: string;
  room: string;
  quantity: number | null;
  anchor?: string;
  cites: number[];
};
type Turn = { i: number; words: string; text: string; installer: boolean; client: boolean };
type Reading = { row: Row; anchor: Turn; cites: Turn[] };
type Change = { room?: string; endpoint?: 'data' };
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const includes = (s: string, term: string) => !!term && (' ' + key(s) + ' ').includes(' ' + term + ' ');
const doubtful = /\?|\b(?:if|unless|maybe|possibly|probably|might|could|when available|optional|tentative|not|never|don't|won't|no|cannot|can't|instead|later|example|before we decide|only if|or|either|old job|last job|roughly|about|approximately)\b/;
const positive = (t: Turn) => t.installer && !!t.text && !doubtful.test(t.text);
const consent = (t?: Turn) => !!t?.client && /^(?:perfect|yes|sure|right|okay|ok|good|great|agreed|go ahead|sounds (?:good|right)|that's (?:fine|it|what i want))[.!]?$/.test(t.text);
const cable = /\b(?:wire|wiring|cable|cabling|run|line|pull|drop|jack|plate|lead|plug|feed|hdmi|ethernet|cat ?6)s?\b/;
const fault = /\b(?:bad (?:cable|wire|pair|end|line|feed)|failed|damaged|faulty|incorrect|defective|intermittent|broken|unusable|didn't pass|doesn't work|won't work|failed test|wrong (?:wire|line|one)|not good|can't use|cannot use)\b/;
const revoked = /\b(?:cancel|skip|omit|withdraw|hold off|leave out|forget|instead|take over|exclude|disregard|defer|remove|do not|don't|won't|no longer|not now|not needed|no (?:more |new )?(?:wires?|wiring|cables?|runs?)|by others|(?:builder|electrician|contractor|owner|homeowner) (?:will|to|can|is) (?:run|pull|wire|handl|do|finish|install)\w*)\b/;
const correction = /\b(?:scratch that|never mind|make (?:that|it) \d+|(?:change|reduce|increase) (?:that|it|the count) to|(?:cancel|skip|forget|hold off on) (?:it|everything|that|both|all))\b/;
const reviseOutlets = /\b(?:leave (?:that|it|the (?:pair|double|triple|third|fourth|fifth)) out|(?:change|reduce|replace|switch) the (?:double|triple|quad)|(?:cancel|skip|drop) \d+ of (?:the |those )?\d+|(?:not doing|don't do) (?:that|the|any) (?:wiring|cabling|pulls?))\b/;
const own = /\b(?:we|i)(?:'ll| will| am going to| are going to)\b/;
const feeds = /\b(?:cat(?:egory)?[ -]?[5-8][ea]?|ethernet|network|data)\b/;

// If a location-specific stock or reuse decision was disputed, leave it
// on hold. The presence of a device alone must not reauthorize that pull.
export function unresolvedFeed(evidence: string) {
  const s = evidence.toLowerCase();
  return (/\b(?:coiled|spare)\b/.test(s) && /\b(?:wire|cable|line|drop)\b/.test(s)) ||
    (feeds.test(s) && /\bcut\b.*\b(?:feet|ft|metres?|meters?)\b/.test(s) &&
      /\b(?:box|stock|roll|spool)\b/.test(s) && /\b(?:run|line|drop|pull)\b/.test(s));
}

// Raw speech can veto, never establish a count or an approval. Include
// reversals outside the reader's citations and later trade handoffs.
function changed(turns: Turn[], at: number, rooms: string[], customer: Set<number>, keep?: Turn) {
  return turns.slice(at + 1).some(t => {
    if (t === keep) return false;
    const s = t.words;
    if (customer.has(t.i) || correction.test(s) || reviseOutlets.test(s) || fault.test(s)) return true;
    if (t.client && own.test(s) && /\b(?:terminate|finish|label|mark|test)\b.*\b(?:ends?|lines?|wires?|cables?|them|those)\b/.test(s)) return true;
    if (!revoked.test(s) && !/\b(?:replace|add another|only \d+|(?:pull|run|add) (?:a |1 )?new)\b/.test(s)) return false;
    return cable.test(s) || /\b(?:ends?|terminations?|the (?:pair|double|triple|quad|third|fourth|fifth)|(?:cancel|skip|replace|use|pull|do|run) (?:them|these|those))\b/.test(s) ||
      rooms.some(r => includes(s, r));
  });
}

// A cable run can be specified by its ordinal in a group. Prove the
// first outlet's count and the next outlet independently. A box, number
// of ports, number of technicians or length of wire cannot supply either.
function splitOutlets(
  pair: Reading[], requirements: Requirement[], turns: Turn[], customer: Set<number>,
  result: Map<Row, Change>,
) {
  if (pair.length !== 2 || pair[0].anchor !== pair[1].anchor || !positive(pair[0].anchor)) return;
  const at = pair[0].anchor.i;
  const text = pair[0].anchor.text;
  if (!/\b(?:we|i)(?:'d|'ll| will| can) (?:run|fish|pull)\b/.test(text) ||
      !feeds.test(text) || /\b(?:cords?|spools?|boxes?|feet|ft|hdmi|speaker|adapter|jackets?|already|existing)\b/.test(text)) return;
  const branches = text.split(/\s+(?:and|then|and then)\s+(?=(?:pull|run|fish)\b)/);
  if (branches.length !== 2) return;
  const group = /\b(\d+) (?:separate |dedicated |new )*(?:cat(?:egory)?[ -]?[5-8][ae]?|ethernet|network|data) (?:cables|wires|lines|runs|drops)\b/.exec(branches[0]);
  const opening = /\b(?:for|to|at|in) (?:this |the |that |a )?(double|triple|quad)\b/.exec(branches[0]);
  const tail = /\b(?:pull|run|fish) (?:the )?(third|fourth|fifth)\b.*\b(?:to|for|at) (?:the |that |this )?([a-z]+)\b/.exec(branches[1]);
  if (!group || !opening || !tail) return;
  const n = Number(group[1]);
  if (n !== ['double', 'triple', 'quad'].indexOf(opening[1]) + 2 ||
      n + 1 !== ['third', 'fourth', 'fifth'].indexOf(tail[1]) + 3) return;
  const main = pair.find(r => r.row.cablesPerLocation === n);
  const single = pair.find(r => r.row.cablesPerLocation === 1);
  if (!main || !single || !/\b(?:run|pull|fish)\b/i.test(main.row.evidence) ||
      !feeds.test(main.row.evidence.toLowerCase()) || !includes(single.row.evidence, tail[1]) ||
      !includes(single.row.evidence, tail[2]) || (main.row.path && key(main.row.path) === key(single.row.path))) return;
  const addresses = new Set<string>();
  for (const { row, cites } of pair) {
    const name = key(row.room);
    const candidates = requirements.filter(v => v.role === 'dataWire' &&
      [name, name.replace(/ (?:desk|workstation|counter|cabinet|console|outlet|plate|tv|display)$/, '')].includes(key(v.room)));
    if (candidates.length !== 1) return;
    const [req] = candidates;
    const room = key(req.room);
    const suffix = name.slice(room.length).trim();
    if (!room || req.state !== 'include' || req.quantity !== row.cablesPerLocation ||
        !req.cites.includes(at + 1) || !cites.some(t => req.cites.includes(t.i + 1) && includes(t.text, room)) ||
        (suffix && !cites.some(t => includes(t.text, suffix))) ||
        (row === single.row && !includes(name, tail[2])) || addresses.has(room)) return;
    addresses.add(room);
  }
  if (changed(turns, at, [...addresses], customer) ||
      turns.slice(at).some(t => /\b(?:(?:separate|different) (?:routes|paths|pulls|plates)|not together|1 at a time|split the|already wired|pull only)\b/.test(t.words))) return;
  const common = main.cites.filter(t => single.cites.includes(t) && positive(t));
  // Separate the customer's ownership of material from the installer's
  // commitment to deliver, finish and test the complete group.
  const ports = common.some(t => t.i < at && /\b1 (?:jack|drop|outlet)\b/.test(t.text) &&
    includes(t.text, tail[2]) && includes(t.text, opening[1]));
  const source = common.find(t => t.i > at && own.test(t.text) &&
    /\buse your (?:materials?|parts|cable|wire|stuff|supplies)\b/.test(t.text) && includes(t.text, 'all ' + (n + 1)));
  const finish = source && turns.slice(source.i, source.i + 4).find(t => positive(t) && own.test(t.text) &&
    /\b(?:finish|terminate|do) both ends\b/.test(t.text) && /\b(?:label|number|mark)\b/.test(t.text) &&
    /\b(?:test|check|verify) (?:each|every|all)\b/.test(t.text));
  const total = finish && common.find(t => t.i > finish.i && own.test(t.text) &&
    /\blabou?r[ -]only\b/.test(t.text) && new RegExp('\\b' + (n + 1) + ' (?:runs|lines|drops|cables)\\b').test(t.text));
  if (!ports || !total || !consent(turns[total.i + 1])) return;
  for (const { row } of pair) result.set(row, { endpoint: 'data' });
}

// Tie the tag to a unique destination, a complete tester result and
// connectors at both ends. A coil, port count or a "spare" tag alone
// cannot prove an installed feed. The separately cut run stays distinct.
function mixedFeeds(
  devices: Reading[], requirements: Requirement[], turns: Turn[], customer: Set<number>,
  result: Map<Row, Change>,
) {
  if (devices.length !== 2) return;
  const old = devices.find(r => r.row.status === 'reuse');
  const next = devices.find(r => r.row.status === 'new');
  if (!old || !next || old.row.endpoint !== next.row.endpoint || old.anchor.i >= next.anchor.i) return;
  const room = key(old.row.room), destination = key(next.row.room);
  if (!room || !destination || room === destination) return;
  const family = requirements.filter(v => v.role === old.row.endpoint && v.state === 'include');
  if (family.length !== devices.length) return;
  const common = old.cites.filter(t => next.cites.includes(t) &&
    family.every(v => v.cites.includes(t.i + 1)));
  const layout = common.find(t => t.installer && includes(t.text, room) && includes(t.text, destination) &&
    (t.text.match(/\b1\b/g) ?? []).length === devices.length && !/\b(?:maybe|optional|later|outside only)\b/.test(t.text));
  if (!layout || !consent(turns[layout.i + 1])) return;
  for (const { row, anchor } of devices) {
    if (row.locations !== 1 || row.cablesPerLocation !== 1 || row.transition || row.path ||
        !family.some(v => key(v.room) === key(row.room) && v.quantity === 1) ||
        requirements.some(v => v.role === 'dataWire' && key(v.room) === key(row.room) &&
          (v.quantity !== 1 || v.state !== (row === old.row ? 'existing' : 'include') || !v.cites.includes(anchor.i + 1)))) return;
  }
  const t = old.anchor;
  if (!/\b(?:wire|cable|line|drop)\b/.test(t.text) || !/\b(?:left|existing|coiled|already)\b/.test(t.text) ||
      doubtful.test(t.text) || changed(turns, t.i, [room, destination], customer)) return;
  const markers = room.split(' ').filter(word => word.length > 2 &&
    !/^(?:the|room|wall|cable|spare|camera|line)$/.test(word) &&
    !includes(destination, word) && includes(t.text, word));
  const label = old.cites.find(v => v.i > t.i && v.i < next.anchor.i && positive(v) &&
    /\b(?:spare|unused|extra)\b/.test(v.text) && markers.some(word => includes(v.text, word)));
  const read = label && old.cites.find(v => v.i > label.i && v.i <= label.i + 12 && positive(v) &&
    /\b(?:got|have|passed|reads?|showing) all 8\b/.test(v.text) && !/\b(?:ports?|cameras?|devices?)\b/.test(v.text));
  if (!label || !read || !turns.slice(label.i, read.i + 1).some(v => v.installer && /\b(?:tester|meter|wire map)\b/.test(v.text)) ||
      !old.cites.some(v => v.i >= read.i && v.i < next.anchor.i && positive(v) &&
        /\bboth ends\b.*\b(?:plugs|connectors|terminated)\b/.test(v.text))) return;
  result.set(old.row, {});
  const cut = next.anchor;
  if (!positive(cut) || !own.test(cut.text) || !feeds.test(cut.text) ||
      !/\bcut [1-9]\d* (?:feet|ft|metres?|meters?)\b/.test(cut.text) ||
      !/\b(?:from|out of|off) (?:our|my) (?:roll|box|spool|stock)\b/.test(cut.text) ||
      !/\bfor (?:that |the |this )?1 (?:run|line|drop|pull)\b/.test(cut.text) ||
      /\b(?:patch|cord|jumper|deliver|only|loose|spare)\b/.test(cut.text)) return;
  const finish = next.cites.find(v => v.i >= cut.i && v.i <= cut.i + 4 && positive(v) && own.test(v.text) &&
    /\b(?:put (?:the )?ends on|terminate|finish both ends)\b/.test(v.text) &&
    /\b(?:label|mark|number)\b/.test(v.text) && /\btest\b/.test(v.text));
  if (!finish || !next.cites.some(v => v.i === finish.i + 1 && consent(v))) return;
  const recap = /\b(?:wire|cable|line) (?:you need )?(?:to|for) (.+)/;
  if (turns.some(v => v.i >= cut.i && markers.some(word => includes(recap.exec(v.words)?.[1] ?? '', word)))) return;
  if (common.some(v => v.client && v.i > finish.i && !doubtful.test(v.text) && recap.test(v.text)))
    result.set(next.row, {});
}

// For installed cable, verify the original device, physical test and
// decision to keep the line separately. This does not authorize a new
// device, a new termination or a second route for a room suffix.
function inspectedLocation(
  { row, anchor, cites }: Reading, requirements: Requirement[], turns: Turn[], customer: Set<number>,
): Change | undefined {
  if (row.status !== 'reuse' || row.transition || row.path || row.cablesPerLocation !== 1 ||
      !positive(anchor)) return;
  const room = key(row.room);
  const inRoom = (role: string) => requirements.filter(r => r.role === role && key(r.room) === room);
  const installer = cites.filter(positive);
  if (row.endpoint === 'display' && row.locations === 1) {
    const mount = requirements.filter(v => /mount$/i.test(v.role) && v.state === 'include');
    if (mount.length !== 1 || mount[0].quantity !== 1 || key(mount[0].room) !== room ||
        !/\b(?:cable|hdmi|lead) in (?:the|that) wall(?:'s| is| tested) (?:good|working|fine)\b/.test(anchor.text)) return;
    const test = installer.find(t => t.i < anchor.i && anchor.i - t.i <= 10 &&
      /\bhdmi\b/.test(t.text) && /\b(?:check|test|verify)\b.*\bwall\b/.test(t.text));
    const keep = cites.find(t => t.i > anchor.i && t.installer &&
      /^(?:(?:we|i) don't see any reason to|(?:there's )?no (?:need|reason) to) replace (?:the |that )?(?:cable|hdmi|lead)(?: or touch the electrical)?[.!]?$/.test(t.text));
    if (test && keep && !changed(turns, test.i, [room], customer, keep)) return {};
  }
  if (row.endpoint === 'speaker' && row.locations === 2) {
    const existing = inRoom('ceilingSpeaker');
    if (existing.length !== 1 || existing[0].quantity !== 2 || existing[0].state !== 'existing') return;
    const labels = installer.find(t => [room + ' left', room + ' right'].every(v => includes(t.text, v)) &&
      existing[0].cites.includes(t.i + 1));
    const connection = installer.find(t => includes(t.text, room) &&
      /\b(?:land|connect|use|hook up) (?:the )?existing\b.*\bspeaker (?:wires|leads|cables)\b/.test(t.text) &&
      existing[0].cites.includes(t.i + 1));
    if (!labels || !connection || (anchor !== labels && anchor !== connection) ||
        changed(turns, labels.i, [room], customer)) return;
    const test = cites.find(t => t.installer && t.i > labels.i && t.i < connection.i && includes(t.text, room) &&
      /\btest(?:er| unit)?\b.*\b(?:each|both)\b/.test(t.text) &&
      (positive(t) || consent(turns[t.i + 1])));
    if (!test || !['left', 'right'].every(channel => installer.some(t => t.i > test.i && t.i < connection.i &&
        includes(t.text, channel)))) return;
    if (installer.some(t => t.i > connection.i && /\bconnect\w* (?:the )?existing pair\b/.test(t.text))) return {};
  }
  if (row.endpoint === 'ap' && row.locations === 1) {
    const named = room.replace(/ (?:ceiling|wall)$/, '');
    const parts = requirements.filter(r => ['ap', 'dataWire'].includes(r.role) &&
      (key(r.room) === room || key(r.room) === named));
    const unit = parts.find(v => v.role === 'ap' && v.state === 'include');
    const wire = parts.find(v => v.role === 'dataWire' && v.state === 'existing');
    if (!unit || !wire || parts.length !== 2 || key(unit.room) !== key(wire.room) ||
        !parts.every(v => v.cites.includes(anchor.i + 1) && v.quantity === 1) ||
        !/\b1\b.*\b(?:on|using|with) (?:the |that )?existing (?:wire|line|cable|feed)\b/.test(anchor.text)) return;
    const test = installer.find(t => t.i < anchor.i && /\btest(?:er)?\b.*\b(?:line|wire|feed|cable)\b/.test(t.text));
    const power = test && installer.find(t => t.i > test.i && t.i < anchor.i &&
      /\b(?:power|poe)\b.*\b(?:at |out )?(?:the )?(?:other|far) end\b/.test(t.text));
    if (!test || !power || changed(turns, test.i, [named], customer)) return;
    const agreement = cites.some(t => t.i > power.i && t.i < anchor.i && t.client && includes(t.text, named) &&
      !doubtful.test(t.text) && /\b(?:go (?:right )?ahead|approve|do it|put it in)\b/.test(t.text));
    if (agreement && installer.some(t => t.i < test.i && /\b(?:ethernet|network) (?:plug|connector|jack)\b/.test(t.text)))
      return { room: key(unit.room) === room ? row.room : row.room.replace(/\s+(?:ceiling|wall)$/i, '') };
  }
}

export function evidenceLocations(
  rows: Row[], requirements: Requirement[], turns: Turn[], safe: string[], customer: Set<number>,
) {
  const result = new Map<Row, Change>();
  const proof: Reading[] = [];
  for (const row of rows) {
    if (!row.cites?.length || !row.evidence || !row.room || row.provisional || row.cuts ||
        row.access === 'blocked' || !row.locations || !row.cablesPerLocation ||
        !row.cites.every(id => !!safe[id - 1])) continue;
    const cites = turns.filter(t => row.cites!.includes(t.i + 1));
    const matches = turns.filter(t => safe[t.i]?.includes(row.evidence));
    if (matches.length !== 1 || !cites.includes(matches[0])) continue;
    proof.push({ row, anchor: matches[0], cites });
  }
  if (rows.length === 1 && proof.length === 1) {
    const change = inspectedLocation(proof[0], requirements, turns, customer);
    if (change) result.set(proof[0].row, change);
  }
  const lines = proof.filter(({ row }) => row.status === 'new' && row.locations === 1 && ['data', 'display'].includes(row.endpoint));
  if (lines.length === rows.length) splitOutlets(lines, requirements, turns, customer, result);
  const devices = proof.filter(({ row }) => row.endpoint === 'camera' || row.endpoint === 'ap');
  if (devices.length === rows.length) mixedFeeds(devices, requirements, turns, customer, result);
  return result;
}
