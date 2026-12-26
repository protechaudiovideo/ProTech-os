import type { PrewireRoute } from '@shared/schema/consultations';

type Destination = Pick<PrewireRoute, 'room' | 'endpoint'>;
type Reading = PrewireRoute & { cites?: number[] };
const key = (room: string) => room.toLowerCase().replace(/\W/g, '');
const detail = /^(.+?)(?:\s+[-–—]\s+(.+)|\s+\(([^()]+)\))$/;
const devices: Partial<Record<Destination['endpoint'], RegExp>> = {
  display: /^(?:projector|television|tv|display|screen)$/i,
  data: /^(?:printer|computer|workstation|desk|projector|television|tv|display)$/i,
  speaker:
    /^(?:front|side|rear|back|overhead|ceiling|surround|left|right|center|lcr)(?: (?:walls?|speakers?|surrounds?))?$/i,
};

// A device suffix can qualify a room without naming another space. Retain
// the full label for scope, cable selection and exact ownership checks.
export function routeRoom(route: Destination) {
  const match = detail.exec(route.room);
  return match && devices[route.endpoint]?.test(match[2] ?? match[3]) ? match[1] : route.room;
}

export function matchesRouteRoom(route: Destination, room: string) {
  return key(route.room) === key(room) || key(routeRoom(route)) === key(room);
}

function subLocation(r: Reading) {
  if (r.endpoint !== 'other' && r.endpoint !== 'speaker') return;
  const parts = detail.exec(r.room);
  if (!parts) return;
  const label = parts[2] ?? parts[3];
  if (
    /^(?:(?:front|rear|back|left|right)(?: (?:left|right|short|long|wall|corner)){0,2} sub(?:woofer)?|sub(?:woofer)? #?[12])$/i.test(
      label,
    )
  )
    return parts[1];
}

const signal = /\b(?:separate|dedicated) (?:line|cable|run) to each\b/i;
const sub = /\bsub(?:woofer)?s?\b/i;
function withdrawnSignal(s: string) {
  if (!sub.test(s)) return false;
  // Buying a third sub later or keeping an existing unit says nothing
  // about who pulls the two agreed signal cables.
  if (
    /\b(?:only one|one instead|wireless instead|(?:no|cancel|skip|remove|omit|defer) (?:both |the |those )?sub(?:woofer)?s?)\b/i.test(
      s,
    )
  )
    return true;
  return (
    /\b(?:wires?|wiring|lines?|cables?|runs?|pulls?|leads?)\b/i.test(s) &&
    /\b(?:cancel|skip|omit|remove|decline|defer|hold off|leave out|no|not now|later|reuse|existing|by others|don['’]t|do not|(?:electrician|owner|builder|contractor) (?:will |is |to )?(?:pull|run|wir|install|handl)\w*)\b/i.test(
      s,
    )
  );
}

// A reader may split "a separate line to each" into two 1 × 1 rows.
// Reassemble only matching singletons from the same statement. The ordinary
// walkthrough must still verify ownership, assent, the pair count and access.
export function reconcileSubwooferRows(routes: Reading[], safe: string[], raw = safe): Reading[] {
  const paired = new Map<Reading, Reading | null>();
  for (const row of routes) {
    if (
      row.status !== 'new' ||
      paired.has(row) ||
      (row.endpoint !== 'speaker' && row.endpoint !== 'other') ||
      !signal.test(row.evidence) ||
      !/\breceiver\b/i.test(row.evidence)
    )
      continue;
    const at = safe.findIndex((s) => s.includes(row.evidence));
    if (at < 0) continue;
    // A redacted line cannot prove work but may still reverse a decision.
    if (raw.slice(at + 1).some(withdrawnSignal)) {
      paired.set(row, { ...row, status: 'unknown', locations: null, cablesPerLocation: null });
      continue;
    }
    const room = subLocation(row);
    if (!room || safe.some((s, i) => i !== at && s.includes(row.evidence))) continue;
    const members = routes.filter((r) => r.evidence === row.evidence);
    if (members.length !== 2 || members[0] !== row) continue;
    const [first, second] = members;
    if (
      subLocation(second) !== room ||
      key(first.room) === key(second.room) ||
      first.path !== second.path ||
      first.access !== second.access ||
      first.transition !== second.transition ||
      first.cuts !== second.cuts ||
      !members.every(
        (r) =>
          r.status === 'new' &&
          r.locations === 1 &&
          r.cablesPerLocation === 1 &&
          (!r.cites?.length || (r.cites.includes(at + 1) && r.cites.every((id) => safe[id - 1]))),
      )
    )
      continue;
    paired.set(first, { ...first, room, endpoint: 'other', locations: 2 });
    paired.set(second, null);
  }
  return routes.flatMap((r) => (paired.has(r) ? (paired.get(r) ?? []) : r));
}
