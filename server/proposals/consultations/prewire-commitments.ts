import type { PrewireRoute } from '@shared/schema/consultations';

type Reading = PrewireRoute & { cites?: number[] };
type Requirement = {
  role: string;
  state: string;
  room: string;
  quantity: number | null;
  anchor?: string;
  cites: number[];
};

// A drop can be identified by an end or plug already fitted to the
// cable. Its tag, the port number and the AP model never establish counts.
export function terminatedDrop(r: Pick<PrewireRoute, 'endpoint' | 'evidence'>) {
  return (
    r.endpoint === 'ap' &&
    /\b(?:(?:cable|wire|drop|line) (?:with|has|has got) (?:an? |the )?(?:plug|end|connector) on it|(?:plug|end|connector)(?:['’]s| is) already on|already has (?:an? |the )?(?:plug|end|connector) on it)\b/i.test(
      r.evidence,
    )
  );
}

const wallHdmi = /\b(?:a|an|one|1) (?:(?:\w+[ -]){1,3}(?:foot|ft)[ -])?in[ -]wall hdmi\b/i;
const outlet = /\b(register|computer|printer|workstation|desk)s?\b/gi;
const decline =
  /\b(?:cancel|remove|forget|skip|omit|drop the|exclude|defer|delay|hold off|leave out|don['’]t|do not|won['’]t|no (?:new |more |additional )?|not (?:now|yet|needed)|later|instead|optional|separately|reuse|already (?:wired|installed|run|pulled)|by others|(?:electrician|owner|client|builder|contractor) (?:has |will |is |to )?(?:pull|run|wire|install|handle)\w*)\b/i;
const names = (s: string) => [...s.toLowerCase().matchAll(outlet)].map((m) => m[1]);
// A desk exception can use the cable type, a pull verb or the purpose
// of the outlet. Use the same scope for billing and AP/camera inferences.
export function workstationWithdrawal(s: string) {
  return (decline.test(s) ||
    /\b(?:cannot|can['’]t|does not|doesn['’]t|blocked|inaccessible|pulled already)\b/i.test(s)) &&
    /\b(?:cat(?:egory)?[ -]?(?:six|[5-8][ae]?)|ethernet|drops?|jacks?|lines?|cables?|cabling|wires?|wiring|runs?|running|pulls?|pulling)\b/i.test(
      s,
    )
    ? names(s)
    : [];
}
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const numbers = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const number = (n: number) => (numbers[n] ? '(?:' + numbers[n] + '|' + n + ')' : String(n));
const acceptedCount = new RegExp(
  '\\b(?:do|run|pull|add) (?:all |those |these |the )*(\\d{1,3}|' + numbers.join('|') + ')\\b',
  'i',
);

// A passage through the wall can be classified as either the display or
// a separate signal route. Require a decision about that passage locally.
// An unrelated earlier approval in the reader's citations isn't consent.
export function agreedWallHdmi(
  first: string,
  transcript: string[],
  index: number,
  end: number,
  approved: (s: string) => boolean,
) {
  if (
    !wallHdmi.test(first) ||
    !/\b(?:do|put in|route|pull|fish|run|install|add)\b/i.test(first) ||
    /\b(?:adapters?|extenders?|splitters?|ports?|wall plates?|spares?|kits?|or|either|option|another)\b/i.test(first)
  )
    return false;
  // One direct command naming one display supplies its own count.
  // A separate command to another room cannot approve this proposal.
  if (
    approved(first) &&
    /\b(?:pull|run|fish|route|install) (?:a|an|one|1) in[ -]wall hdmi (?:cable )?to (?:the |my |your |our )?(?:[a-z]+ ){0,3}(?:tv|display|screen|projector)[.!]?$/i.test(
      first,
    ) &&
    !/\b(?:both|each|every|per|and|two|three|four|five|six|several|many)\b/i.test(first)
  )
    return true;
  const nearby = transcript.slice(index, end + 9);
  const answer = nearby.findIndex(
    (s, i) =>
      i > end - index &&
      approved(s) &&
      /\b(?:do that|(?:run|pull|install|route|add|do) (?:it|that|the (?:cable|hdmi)))\b/i.test(s),
  );
  if (answer < 0) return false;
  const context = nearby.slice(0, answer + 1);
  return (
    context.every((s) => s && !decline.test(s)) &&
    (/\bhdmi\b/i.test(nearby[answer]) ||
      /\b(?:through|hole|brush plates?|behind|hdmi|(?:tv|display|screen) side|both sides)\b/i.test(nearby[answer - 1]))
  );
}

// A reader can split a jointly counted bank of outlets into one row per
// position, then cite the same later walkthrough for every row. Recombine
// only if every member also cites the exact, named earlier schedule. This
// is still a reading, subject to the ordinary acceptance, ownership, total,
// access, cancellation and duplicate checks in verifyPrewire.
export function reconcileCommitments(
  rows: Reading[],
  safe: string[],
  requirements: Requirement[],
  restricted: RegExp,
  reject: (s: string) => boolean,
) {
  const consistent = (s: string) =>
    !reject(s) &&
    !decline.test(s) &&
    !/\?|\b(?:maybe|if|might|unless|existing|could|or|not|cannot|can['’]t|blocked|inaccessible|already|previously)\b/i.test(
      s,
    );
  for (const req of requirements) {
    const { room, anchor, quantity: n } = req;
    if (req.role !== 'dataWire' || req.state !== 'include' || !anchor || !n || n < 2 || !normalize(room)) continue;
    if (restricted.test(room) || anchor.length > 400) continue;
    const local = (name: string) => (normalize(name) + ' ').startsWith(normalize(room) + ' ');
    const members = rows.filter((r) => r.endpoint === 'data' && local(r.room));
    if (
      members.length !== n ||
      new Set(members.map((r) => normalize(r.room))).size !== n ||
      requirements.some((r) => r !== req && r.role === 'dataWire' && local(r.room)) ||
      !req.cites.every((i) => safe[i - 1])
    )
      continue;
    const schedule = req.cites.filter((i) => safe[i - 1].includes(anchor));
    if (schedule.length !== 1) continue;
    const sentence = safe[schedule[0] - 1];
    // A floor number, length or product count is not the bank size.
    const bank = new RegExp(
      '\\b' +
        number(n) +
        '(?: (?:new|data|network|drops?|lines?|up|down|over|out|here|there|in|for|at|to|the)){0,7} ' +
        normalize(room) +
        ' one (?:at|for|to) each (register|computer|printer|workstation|desk|jack)\\b',
    );
    const kind = bank.exec(normalize(anchor))?.[1];
    if (!kind || !consistent(sentence)) continue;
    const noun = new RegExp('\\b' + kind + 's?\\b', 'i');
    if (
      !members.every(
        (r) =>
          r.status === 'new' &&
          r.locations === 1 &&
          r.cablesPerLocation === 1 &&
          !r.path &&
          !r.cuts &&
          !r.transition &&
          r.access !== 'blocked' &&
          r.access === members[0].access &&
          !restricted.test(r.room) &&
          noun.test(r.room) &&
          noun.test(r.evidence) &&
          r.cites?.includes(schedule[0]) &&
          r.cites.every((i) => safe[i - 1]) &&
          r.cites.some((i) => safe[i - 1].includes(r.evidence)) &&
          r.cites.every((i) => !safe[i - 1].includes(r.evidence) || consistent(safe[i - 1])),
      )
    )
      continue;
    const first = members[0];
    const combined: Reading = {
      ...first,
      room,
      evidence: anchor,
      cites: req.cites,
      locations: n,
    };
    rows = rows.flatMap((r) => (r === first ? [combined] : members.includes(r) ? [] : [r]));
  }
  return rows;
}

// Check withdrawals after the approved schedule is counted. An exception
// for one destination must not invalidate the independent rows. Use raw
// text only to veto work, even when a price makes it unsafe to quote.
export function withdrawnCommitment(
  r: Reading,
  at: number,
  raw: string[],
  group: boolean,
  spokenRoom: (s: string) => string,
) {
  const hdmi =
    (r.endpoint === 'display' || r.endpoint === 'other') && (wallHdmi.test(r.evidence) || wallHdmi.test(raw[at]));
  if (!hdmi && !(group && r.endpoint === 'data')) return false;
  const next = raw.slice(at + 1);
  const room = normalize(r.room.split(/\s+[-–—]\s+|\s*\(/)[0]);
  const here = names(r.room + ' ' + r.evidence);
  const count = r.locations ?? 0;
  const inRoom = new RegExp(
    '\\b(?:the |those |these )?(?:' +
      number(count) +
      (count === 2 ? '|both' : '') +
      ') (?:in|for|at|to) (?:the )?' +
      room +
      '\\b',
  );
  const accepted = next
    .slice(0, 30)
    .map((s) => acceptedCount.exec(s)?.[1])
    .find(Boolean);
  const n = accepted ? Number(accepted) || numbers.indexOf(accepted.toLowerCase()) : 0;
  const these = new RegExp(
    '\\b(?:those|these|the) ' + number(n) + '(?: (?:data |network )?drops?)?(?: after all)?[.!]?$',
    'i',
  );
  const tally = new RegExp('\\b' + number(n) + ' (?:new )?(?:data|network) drops?\\b', 'i');
  return next.some((s) => {
    if (hdmi) {
      const destination = normalize(spokenRoom(s));
      if (
        destination &&
        !/^(?:tv|display)$/.test(destination) &&
        !(' ' + room + ' ').includes(' ' + destination + ' ') &&
        normalize(spokenRoom(raw[at])) !== destination
      )
        return false;
      return (
        decline.test(s) &&
        /\bhdmi\b/i.test(s) &&
        (/\b(?:in[ -]wall|both|all)\b/i.test(s) || !/\b(?:short|patch|jumper)\b/i.test(s))
      );
    }
    if (
      n &&
      /\b(?:make (?:that|it)|change (?:that|it) to|only|instead|correction)\b/i.test(s) &&
      /\b(?:data|network) drops?\b/i.test(s) &&
      !tally.test(s)
    )
      return true;
    const endpoints = workstationWithdrawal(s);
    if (!decline.test(s) && !endpoints.length) return false;
    if (/\b(?:no new|skip all|cancel all|omit all) (?:wiring|cables?|cabling|pulls?|drops?|runs?)\b/i.test(s))
      return true;
    if (n && these.test(s)) return true;
    if (count && room && inRoom.test(normalize(s))) return true;
    if (endpoints.length) return endpoints.some((kind) => here.includes(kind));
    return (
      /\b(?:data|network) (?:drops?|lines?|cables?|jacks?|wiring)\b/i.test(s) ||
      /\b(?:all|those|these) (?:drops?|cabling|wiring|pulls?)\b/i.test(s)
    );
  });
}
