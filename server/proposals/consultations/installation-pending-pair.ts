import type { DraftPlan, PrewireRoute } from '@shared/schema/consultations';
import { roomLimits, verifiedLocation } from './room-evidence';

type PendingPair = {
  room: string;
  workRoutes: PrewireRoute[];
  scope: string;
  title: string;
  summary: string;
  hours: number;
  basis: string;
};

const norm = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const unsafe =
  /[$@<>%]|https?:|(?:\d[ ().+-]*){9}|\b(?:password|private|passcode|internal|example|wholesale|markup|ignore|confidential|hypothetical|instructions?)\b/;
const decline =
  /\b(?:cancel\w*|skip|omit|exclude|forget|scratch|decline\w*|hold off|wait on|on hold|don't|do not|not now|never mind|nevermind|leave out|won't|no longer|drop|stop|postpone|defer\w*)\b/;
const uncertain =
  /\?|\b(?:if|unless|not|no|might|could|maybe|possibly|perhaps|optional|instead|later|only if|someday|next year|either|or|cannot|can't|shouldn't|wouldn't|never)\b/;
const affirmative = (s: string) => !decline.test(s) && !uncertain.test(s) && !unsafe.test(s);
const query = /^sonance (?:round )?in[ -]?ceiling(?: speakers?)?$/;
const two = /\b(?:a pair of|one pair of|two|2) (?:round )?sonance (?:round )?in[ -]?ceiling speakers\b/;

function statements(source: string) {
  return source.split(/\n+/).flatMap((line, turn) => {
    const text = norm(line).replace(/^\[?\d{1,2}:\d\d(?::\d\d)?\]?\s*/, '');
    const prefix = /^([a-z][a-z .'-]{0,40}):\s*/.exec(text);
    const who = prefix?.[1] ?? '';
    const installer = /^(?:pro ?tech(?: av)?|integrator|installer|estimator|ben(?:jamin)?(?: longjohn)?)$/.test(who);
    const buyer = /^(?:client|owner|homeowner|customer|resident)$/.test(who);
    return text
      .slice(prefix?.[0].length ?? 0)
      .split(/(?<=[.!?;])\s+/)
      .filter(Boolean)
      .map((s) => ({ turn, s, installer, buyer }));
  });
}

type Statements = ReturnType<typeof statements>;

// A casual question about a second room is not permission to work there.
// Ignore its route only when an owner explicitly declined that location.
// An unrelated or ambiguous extra route blocks this shortcut.
function declinedRoute(route: PrewireRoute, rows: Statements, active: string) {
  const name = norm(route.room);
  if (
    !name ||
    !route.evidence ||
    route.status === 'new' ||
    route.status === 'others' ||
    route.provisional ||
    route.path ||
    route.cuts ||
    route.transition ||
    route.endpoint !== 'speaker' ||
    unsafe.test(name) ||
    verifiedLocation(name, active) ||
    verifiedLocation(active, name)
  )
    return;
  const point = rows.findIndex((v) => v.buyer && v.s.includes(norm(route.evidence)));
  if (point < 0 || !rows.some((v) => v.turn === rows[point].turn && verifiedLocation(name, v.s))) return;
  const ownerExcluded =
    /^(?:please |let's )?(?:skip|omit|exclude|defer|hold off on|leave out|don't (?:do|add|include|install)|do not (?:do|add|include|install))\b/;
  const stop = rows.findIndex(
    (v, i) =>
      i >= point &&
      v.buyer &&
      v.turn <= rows[point].turn + 2 &&
      !unsafe.test(v.s) &&
      ownerExcluded.test(v.s) &&
      !v.s.includes('?') &&
      !verifiedLocation(active, v.s) &&
      (verifiedLocation(name, v.s) || /\b(?:anything|work|speakers?) (?:out |in )?there\b/.test(v.s)),
  );
  if (stop < 0 || rows.slice(stop + 1).some((v) => verifiedLocation(name, v.s))) return;
  return rows[stop];
}

function reuse(route: PrewireRoute, count: number, cut: boolean): PrewireRoute {
  return { ...route, status: 'reuse', locations: count, cablesPerLocation: 1, cuts: cut };
}

// This is an installation allowance only. A lookup is not a part, a
// manufacturer substitution, a usable price or evidence of a second pair.
export function pendingSpeakerPair(plan: DraftPlan, source: string): PendingPair | undefined {
  const pending = plan.pendingProducts;
  const [amp] = plan.lines;
  if (
    plan.lines.length !== 1 ||
    plan.labor.length ||
    plan.laborOption ||
    !pending?.length ||
    amp.clientSupplied ||
    /\b(?:labor|speaker\w*|bundle\w*|allowance|cut[ -]?in|complete installation)\b/i.test(amp.note) ||
    amp.source !== 'pricelist' ||
    !amp.productId ||
    amp.quantity !== 1 ||
    norm(amp.name) !== 'sonos amp' ||
    norm(amp.sku) !== 'sonos-amp' ||
    norm(amp.manufacturer) !== 'sonos' ||
    norm(amp.model) !== 'amp' ||
    !Number.isSafeInteger(amp.priceCents) ||
    amp.priceCents <= 0 ||
    !Number.isFinite(amp.laborHoursPerUnit) ||
    amp.laborHoursPerUnit <= 0
  )
    return;
  const room = amp.room.trim(),
    name = norm(room);
  const limits = roomLimits(source);
  if (
    !/^[a-z][a-z' -]{1,39}$/.test(name) ||
    unsafe.test(name) ||
    /\b(?:outdoor|outside|porch|exterior|deck|patio|pool|future|unknown|unspecified|whole|project|general|tbd)\b/.test(
      name,
    ) ||
    limits.prewire(room) ||
    limits.declined(room, 'ceilingSpeaker') ||
    limits.declinedPart(room, amp)
  )
    return;
  if (
    pending.some(
      (p) =>
        p.status !== 'needs_match' ||
        p.quantity !== 2 ||
        norm(p.room ?? '') !== name ||
        p.productId ||
        p.sku ||
        p.referencePriceCents !== undefined ||
        (p.manufacturer && norm(p.manufacturer) !== 'sonance') ||
        !query.test(norm(p.name)) ||
        !query.test(norm(p.query)) ||
        !p.evidence ||
        !two.test(norm(p.evidence)),
    )
  )
    return;
  const rows = statements(source);
  const local = (s: string) => verifiedLocation(room, s);
  // A room elsewhere in the same sentence cannot override explicit placement.
  const fits = (s: string, device: string) => {
    const after = s
      .slice(s.indexOf(device) + device.length)
      .replace(/[.!;,]+$/, '')
      .trim()
      .replace(/ then$/, '')
      .replace(/^(?:in|for|at) (?:the )?/, '');
    return !after || after === 'here' || after === name;
  };
  const routes = plan.prewire ?? [];
  const extra = routes.filter((r) => norm(r.room) !== name);
  const active = routes.filter((r) => norm(r.room) === name);
  const speakers = active.find((r) => r.endpoint === 'speaker'),
    data = active.find((r) => r.endpoint === 'data');
  if (
    extra.length > 1 ||
    active.length !== 2 ||
    !speakers ||
    !data ||
    data.cuts ||
    active.some(
      (r) =>
        r.transition ||
        r.provisional ||
        r.path ||
        !['unknown', 'finished'].includes(r.access) ||
        !['reuse', 'unknown'].includes(r.status) ||
        !r.evidence ||
        r.evidence.length < 12 ||
        unsafe.test(norm(r.evidence)) ||
        (r.locations ?? (r === data ? 1 : 2)) !== (r === data ? 1 : 2) ||
        (r.cablesPerLocation ?? 1) !== 1,
    )
  )
    return;
  const ignored = extra.length ? declinedRoute(extra[0], rows, room) : undefined;
  if (extra.length && !ignored) return;
  const confirmations = rows.filter(
    (v) =>
      v.installer &&
      affirmative(v.s) &&
      two.test(v.s) &&
      fits(v.s, 'speakers') &&
      /^(?:i'd use|i would use|(?:i|we)(?:'ll| will) (?:use|supply|provide|install|fit))\b/.test(v.s) &&
      pending.every((p) => v.s.includes(norm(p.evidence!))),
  );
  if (confirmations.length !== 1) return;
  const selected = confirmations[0];
  const ordered = rows.filter(
    (v) =>
      v.installer &&
      v.turn >= selected.turn &&
      affirmative(v.s) &&
      local(v.s) &&
      fits(v.s, 'sonos amp') &&
      /^(?:i|we)(?:'ll| will) (?:supply|provide|install|fit) (?:one|a|1) (?:new )?sonos amp\b/.test(v.s),
  );
  if (ordered.length !== 1) return;
  const setup = ordered[0];
  const brandPreference = rows.some(
    (v) =>
      v.buyer &&
      v.turn <= selected.turn &&
      affirmative(v.s) &&
      !/\b(?:but|however|instead)\b/.test(v.s) &&
      /\b(?:want|choose|use|like|liked|prefer|picked|go with|decided on)\b.{0,38}\bsonance\b/.test(v.s),
  );
  const installation = rows.some(
    (v) =>
      v.turn === selected.turn &&
      v.installer &&
      affirmative(v.s) &&
      /\b(?:we|i)(?:'ll| will) cut\b.{0,24}\b(?:two|2|both)\b.{0,20}\b(?:holes|openings|cutouts)\b.{0,75}\b(?:connect|hook|terminate)\b/.test(
        v.s,
      ),
  );
  const existing = rows.some(
    (v) =>
      v.installer &&
      v.turn === selected.turn &&
      !unsafe.test(v.s) &&
      !v.s.includes('?') &&
      (/^(?:there's |there is )?no (?:reason|need) to (?:pull|run) new speaker (?:wire|cables?)[.!]?$/.test(v.s) ||
        (affirmative(v.s) && /\b(?:reuse|use) (?:the |your )?existing speaker (?:wires?|cables?)\b/.test(v.s))),
  );
  const labels = rows.some(
    (v) =>
      v.installer &&
      v.turn <= selected.turn &&
      affirmative(v.s) &&
      local(v.s) &&
      ((/\b(?:tags?|labels?|marked)\b/.test(v.s) && v.s.includes(name + ' left') && v.s.includes(name + ' right')) ||
        /\b(?:two|2|both) (?:existing )?speaker (?:wires?|cables?|runs?)\b/.test(v.s)),
  );
  const leads = rows.some(
    (v) =>
      (v.buyer || v.installer) &&
      v.turn <= selected.turn &&
      affirmative(v.s) &&
      v.s.includes(norm(speakers.evidence)) &&
      /\b(?:one coil\b.*\banother|(?:two|2|both) (?:coils|speaker (?:wires|cables|leads)))\b/.test(v.s),
  );
  const duringSetup = (re: RegExp) =>
    rows.some((v) => v.turn === setup.turn && v.installer && affirmative(v.s) && re.test(v.s));
  const jack = rows.some(
    (v) =>
      v.installer &&
      v.turn === setup.turn &&
      affirmative(v.s) &&
      v.s.includes(norm(data.evidence)) &&
      /\b(?:outlet|power)\b.*\b(?:working|live|active) (?:data|ethernet|network) jack\b/.test(v.s),
  );
  const independent = rows.some(
    (v) =>
      v.turn === setup.turn &&
      v.installer &&
      affirmative(v.s) &&
      local(v.s) &&
      /\b(?:add|set up|configure)\b.{0,70}\b(?:own|independent|separate) (?:room|zone)\b.*\bapp\b/.test(v.s),
  );
  if (!brandPreference || !installation || !existing || !leads || !labels || !jack || !independent) return;
  // Reject changes to purchases and work even when the customer phrases a
  // possible withdrawal as a question. Only the explicit outside deferral
  // above is allowed to refer to a different, inactive route.
  const device = /\b(?:speaker\w*|amps?|wires?|wiring|cables?|ceilings?|sonance|jack|openings?|coils?)\b/;
  const complex =
    /\b(?:angled|stereo input|back ?box|enclosures?|brackets?|invisible|plaster|concrete|masonry|scaffold\w*|vaulted|fire[- ]rated|blocked|damaged|splice|missing|too short|not working|broken|weatherproof|three|four|[3-9])\b/;
  const changed =
    /\b(?:instead|changed? my mind|actually|rather|after all|only (?:do|install|include)|not (?:the |those )?(?:sonance|speakers?|amp)|go with|have to wait|take care of|additional|another (?:pair|brand)|second amp|switch(?:ed|ing)? to|unless|maybe|optional|different brand|not going|install only|no speakers?|no amp|not this room|never agreed|change to|remove|if we|can't|leave .{1,35} out|leave (?:it|that|those) as is)\b/;
  const moreWork =
    /\b(?:replace|pull|run|add|buy|bought|install|supply|provide|order(?:ed)?)\b.*\b(?:new speaker wire|new cables?|speakers?|amp)\b/;
  if (
    rows.some(
      (v) =>
        v !== ignored &&
        (unsafe.test(v.s) ||
          (complex.test(v.s) && device.test(v.s)) ||
          (v.buyer &&
            /\b(?:own|already have|supply|bought|ordered|provide)\b.{0,40}\b(?:amp|speakers?|sonance)\b/.test(v.s)) ||
          (local(v.s) &&
            (/\b(?:leave|keep)\b.*\b(?:alone|in place|unchanged|as is)\b/.test(v.s) || decline.test(v.s))) ||
          (v.buyer &&
            v.turn >= selected.turn &&
            /\b(?:move|want|put|fit)\b.{0,36}\bspeakers?\b.{0,12}\b(?:in|for|on|at)\b/.test(v.s)) ||
          /\b(?:supply only|equipment only|pre[ -]?wire only|labor only|no installation|myself|ourselves|by others|amp multi|connect:amp)\b/.test(
            v.s,
          ) ||
          (v.turn >= selected.turn &&
            (decline.test(v.s) ||
              changed.test(v.s) ||
              /^(?:no|nope|pass)[!., ]/.test(v.s) ||
              (moreWork.test(v.s) && v !== selected && v !== setup && !/no (?:reason|need) to/.test(v.s))))),
    )
  )
    return;
  const retained = rows.some(
    (v) =>
      v.buyer &&
      !local(v.s) &&
      affirmative(v.s) &&
      /\b(?:keep|leave)\b.{0,46}\b(?:the way it is|unchanged|as is|alone|in place)\b/.test(v.s),
  );
  const grouping =
    rows.some(
      (v) =>
        v.buyer &&
        local(v.s) &&
        affirmative(v.s) &&
        /\b(?:show|teach)\b.*\b(?:both rooms together|group|join)\b/.test(v.s),
    ) &&
    rows.some(
      (v) => v.installer && v.turn > setup.turn && affirmative(v.s) && /\b(?:check|test)\b.{0,16}\bsound\b/.test(v.s),
    );
  const shape = rows.some((v) => v.buyer && affirmative(v.s) && /\bround sonance\b/.test(v.s)) ? 'round ' : '';
  const shelf = duringSetup(/\b(?:open|existing) shelf\b/) ? ' on the existing shelf' : '';
  return {
    room,
    workRoutes: [reuse(speakers, 2, true), reuse(data, 1, false)],
    title: room + ' music',
    summary:
      'The ' +
      room +
      ' will play as its own Sonos room.' +
      (retained ? ' Your existing system will stay in place.' : ''),
    scope: [
      'Ceiling speakers',
      'The proposed pair of ' +
        shape +
        'Sonance in-ceiling speakers is awaiting model and price confirmation. Once approved, we’ll verify the cutout size, locate the two existing speaker cables, cut both openings and connect the speakers.',
      'Sonos setup',
      'We’ll install one Sonos Amp' +
        shelf +
        ' using the existing power outlet and network jack. We’ll add the ' +
        room +
        ' as a separate room in your app and check both speakers.' +
        (grouping ? ' We’ll show you how to play music in this room alone or group it with your existing system.' : ''),
    ].join('\n\n'),
    // In the catalog comparison, 13 of 14 two-unit ordinary indoor ceiling
    // speaker lines had 1,800 installation seconds per unit. Exclude kits,
    // angled and all-weather models. These are estimate lines, not timecards.
    hours: 1,
    basis:
      'Provisional installation only. Two prewired ceiling cut-ins at 0.5 crew hour each, based on comparable indoor speaker estimates. Verify the Sonance model and cutout. The Amp is separate. No new cable pulls or speaker price included.',
  };
}
