import type { DraftLine, DraftPlan } from '@shared/schema/consultations';
import { confirmDisplay, confirmWiredPlayer, spokenMeasures } from './installation-ownership';

// A family can agree to hang a TV without knowing its model number. A single,
// ordinary tilt installation has a crew allowance even when it cannot supply
// a catalog identity. Never infer a SKU, a hardware price or a purchasing row.
export function ownedSetup(mount: DraftLine, lines: DraftLine[], transcript: string, scope: string, plan?: DraftPlan) {
  const room = mount.room.toLowerCase().trim();
  if (!room || mount.quantity !== 1 || !/\btilt(?:ing)?\b/i.test(mount.name) || mount.clientSupplied) return;
  if (
    lines.some(
      (l) =>
        l !== mount &&
        (/\b(?:television|display|projector|tvs?|labor|setup|service)\b/i.test(l.name) ||
          /\b(?:labor|installation service)\b/i.test(l.category)),
    )
  )
    return;
  const words = (s: string) => ' ' + s.replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const said = spokenMeasures(transcript);
  const proposed = spokenMeasures(scope);
  if (!words(said).includes(words(room)) || !words(proposed).includes(words(room))) return;
  if (changedScreen(said, proposed)) return;
  const agreed = agreedTilt(said, proposed, room);
  if (agreed) {
    if (plan) {
      const display =
        'Design review · Confirm client-supplied installation in ' +
        mount.room +
        '. ' +
        confirmDisplay(agreed.size, agreed.model);
      plan.openQuestions = plan.openQuestions.filter((q) => q !== display);
    }
    return agreed;
  }
  const statements = (s: string) => s.split(/[.!;\n]|(?<=\?)(?:\s|$)/).filter((v) => v.trim() && !v.includes('?'));
  const notes = statements(said);
  const scopeLines = statements(proposed);
  const conflict =
    /\b(?:don't|do not|won't|no need to|never|skip|cancel|hold off|defer|not going to|declined|optional|excluded|supply.only|no (?:installation|labor|mounting)|by others|not included|do it (?:myself|ourselves))\b/;
  const device =
    /\b(?:display|screen|television|tv|mount(?:ing)?|hang|tilt|bracket|apple|remote|player|streamer|setup|hook (?:it|that) up)\b/;
  const blocked = [...notes, ...scopeLines].some(
    (s) =>
      (device.test(s) && conflict.test(s)) ||
      /\b(?:scratch that|never mind|forget it|leave it alone|we'll do it ourselves|no installation|no labor|let's not|don't do that|skip it|not now|hold off)\b/.test(
        s,
      ) ||
      /\b(?:i|we)(?:'ll| will| can| plan to) (?:hang|mount|connect|install|set up) (?:my|our)\b/.test(s) ||
      (/\b(?:builder|electrician|contractor|myself|ourselves|someone else)\b/.test(s) && device.test(s)),
  );
  if (blocked) return;
  const request =
    /\b(?:hang|mount|install) (?:the )?(?:their|your|client's|customer's|existing|current) (?:existing |current )?([4-6]\d)\b/;
  const possible = notes.filter(
    (s) =>
      request.test(s) &&
      words(s).includes(words(room)) &&
      !/\b(?:maybe|would|could|might|if|later|example|next year|at my old|previous|we can|already did|used to|asked them to|a friend|someone|they'll|they will|they can)\b/.test(
        s,
      ),
  );
  if (possible.length !== 1) return;
  const size = Number(request.exec(possible[0])![1]);
  if (
    size > 65 ||
    !scopeLines.some(
      (s) =>
        words(s).includes(words(room)) &&
        /\b(?:mount|hang|install|tilt)\b/.test(s) &&
        /\b(?:their|our|your|owner's|family's|client's|existing|current|supplied)\b/.test(s) &&
        new RegExp('\\b' + size + '(?:[ -]inch|") (?:tv|display|television)\\b').test(s),
    )
  )
    return;
  // The 4K player needs the same hookup and remote check regardless of
  // storage size. An upstairs player, loose cord or spare remote is not a
  // request. Require both an explicit supplied player and an installer offer.
  const player =
    scopeLines.some((s) =>
      /\b(?:connect|set up|install|hook up)\b.{0,60}\b(?:spare|supplied|existing|their|your|owner's|family's)\b.{0,30}\bapple tv 4k\b/.test(
        s,
      ),
    ) &&
    notes.some(
      (s, i) =>
        /\b(?:has|have|owns?|supplying|providing)\b.{0,30}\bapple tv 4k\b(?! (?:remote|mount|case|cable|box only))/.test(
          s,
        ) &&
        notes
          .slice(i, i + 6)
          .some(
            (next) =>
              /\b(?:i|we)(?:'ll| will) (?:hook .{1,25} up|set up|connect)\b.{0,80}\bapple (?:tv|remote)\b/.test(next) &&
              /\bvolume\b/.test(next) &&
              /\bpower\b/.test(next) &&
              !/\b(?:maybe|if|could|might|later)\b/.test(next),
          ),
    );
  return { size, player };
}

const dealer = /^(?:ben(?:jamin)?(?: longjohn)?|pro\s?tech(?: av)?|installer|estimator|integrator)$/;
const turnsOf = (script: string) =>
  script.split(/\r?\n/).map((line) => {
    const m = /^(?:\[?\d{1,2}:\d{2}(?::\d{2})?\]?\s*)?([a-z ']{1,42}):\s*(.+)$/.exec(line.trim());
    return { role: m?.[1] ?? '', text: m?.[2] ?? line.trim() };
  });

function changedScreen(script: string, scope: string) {
  const additional =
    /\b(?:another|second|both|more than 1|[2-9]|[1-9]\d+) (?:new |existing |old )?(?:screens?|displays?|televisions?|tvs?|brackets?|mounts?)\b/;
  const revisit =
    /\b(?:(?:you|we|protech|crew)(?:'ll| will| can| must| have to| need to)? come back|come back (?:to|after|for)|return (?:trip|visit)|second visit)\b/;
  const fit =
    /\b(?:fit|support|studs?|backing|mount|weight|size|vesa(?: pattern)?) (?:is |are )?(?:wrong|unknown|uncertain|unverified|incompatible|not|won't|don't|doesn't)\b/;
  const uncertain =
    /\b(?:(?:need to|might|if|not sure|cannot|can't|unsure|no|without) .{0,25}(?:mount|studs?|vesa|backing|support)|(?:not sure|unsure|cannot|can't) .{0,18}fit)\b/;
  const moved =
    /\b(?:leave it on (?:the |that )?(?:table|stand)|(?:actually|instead|rather|different|(?:mount|hang|install|move|put|want) (?:it|that|the tv) (?:in|to)|the other (?:tv|display|screen)).{0,45}\b(?:hang|install|mount|move|room|den|garage|office|loft|bedroom|kitchen|library|basement))\b/;
  return [script, scope].some((t) =>
    t
      .split(/[\n.!?;]/)
      .some((s) => additional.test(s) || revisit.test(s) || fit.test(s) || uncertain.test(s) || moved.test(s)),
  );
}

// A walkthrough can establish ownership, size, mounting and consent over
// several turns. Require the installer to tie the same model to the room.
// This is still one display and one bracket with the existing mount credit.
function agreedTilt(script: string, scope: string, room: string) {
  if (!safeRoom(room) || !/\btilt(?:ing)?\b/.test(scope)) return;
  const turns = turnsOf(script);
  const offer =
    /\b(?:we|i)(?: can|'ll| will) (?:hang|mount|install) your (samsung|sony|lg|tcl|hisense|vizio|panasonic)\b/;
  const offers = turns.flatMap(({ role, text }, i) =>
    dealer.test(role) && offer.test(text) ? [{ index: i, brand: offer.exec(text)![1] }] : [],
  );
  if (offers.length !== 1) return;
  const { index, brand } = offers[0];
  if (
    !scope.includes(brand) ||
    /[?]|\b(?:if|optional|might|maybe|later|would|not|could|previously)\b/.test(turns[index].text.split(/[.!]/)[0])
  )
    return;
  const go = turns[index + 1];
  if (
    !go?.role ||
    dealer.test(go.role) ||
    !/\b(?:let's have you do that|go ahead|yes,? please|let's do that|please do|sounds good)\b/.test(go.text) ||
    /\b(?:if|except|but|wait|unless)\b/.test(go.text)
  )
    return;
  const before = turns.slice(0, index);
  const own = new RegExp(
    "\\b(?:we|i)(?:'ve got| have| own| already have) (?:the |a |that |this )?(?:little |existing |old |current )?" +
      brand +
      '\\b(?! (?:remote|phone|soundbar|speaker|tablet|camera|player))',
  );
  if (
    !before.some(
      ({ role, text }) =>
        role === go.role &&
        own.test(text) &&
        /\b(?:want|need|would like|'d like)\b[^.!?]{0,42}\bwall\b/.test(text) &&
        !insteadOfWork.test(text),
    )
  )
    return;
  const readings = before.flatMap(({ role, text }) =>
    dealer.test(role) ? [...text.matchAll(/\b([4-6]\d)(?:[- ]inch|") (?:[a-z]+ )?([a-z]+\d+[a-z0-9]+)\b/g)] : [],
  );
  if (readings.length !== 1) return;
  const size = Number(readings[0][1]),
    model = readings[0][2];
  if (
    size > 65 ||
    !/\b(?:hang|mount|install)\b/.test(scope) ||
    [...(scope + ' ' + script).matchAll(/\b(\d{2,3})(?:[- ]inch|")/g)].some((m) => Number(m[1]) !== size)
  )
    return;
  const recap = new RegExp(
    '\\b' + room.replace(/ +/g, '\\s+') + '[.,:]? (?:their|existing|client\\x27s|owner\\x27s) ' + model + '\\b',
  );
  if (
    !turns
      .slice(index + 2)
      .some(({ role, text }) => dealer.test(role) && recap.test(text) && /\btilt(?:ing)?\b/.test(text))
  )
    return;
  const support =
    /\b(?:studs? (?:line up|are aligned|match)|(?:backing|blocking)(?:'s| is)? (?:there|confirmed|solid|in place)|(?:verified|confirmed|checked) (?:the )?(?:studs?|blocking|backing|wall support))\b/;
  if (
    !turns.some(
      ({ role, text }) =>
        dealer.test(role) &&
        text
          .split(/[.!;]/)
          .some((s) => support.test(s) && !insteadOfWork.test(s) && !paused.test(s) && !s.includes('?')),
    )
  )
    return;
  const tv = new RegExp(
    '\\b(?:' + brand + '|' + model + '|television|screen|tv|display|mount|hang|tilt|wall|installation|bracket)\\b',
  );
  if (
    [...turns, { text: scope }].some(({ text }) =>
      text
        .split(/[.!?;]/)
        .some(
          (s) =>
            (tv.test(s) &&
              /\b(?:paid|already done|instead|later|next year|maybe|hold off|leave (?:it|that|the|our) (?:tv|television|screen|display|on (?:the|that) (?:table|stand)|alone)|don't|do not|no longer|won't|skip|by (?:us|them|the builder)|myself|ourselves|refus\w*|not yet|different|someone else|by others|no (?:need|mount|tilt)|actually don't|supply only)\b/.test(
                s,
              )) ||
            /\b(?:scratch that|never ?mind|forget that|cancel\w*|not now|not included|do it (?:myself|ourselves)|no (?:installation|labor)|supply[- ]only|equipment[- ]only|by others|keep it on (?:the )?(?:table|stand)|leave it where|skip it|i'll do it|no thanks|declined|another tv|second tv|both tvs|2 tvs)\b/.test(
              s,
            ),
        ),
    )
  )
    return;
  return { size, model, player: false };
}

// A wired player can be a labor-only visit even though the caller never
// read its storage capacity or generation. Do not infer a catalog identity.
// The caller separately validates the installer's single elapsed budget.
const playerTask = 'Set up the client’s Apple TV 4K on existing connections and verify playback';
const player = /\bapple tv 4k\b(?! (?:mount|holder|remote|cable|case|adapter|app|subscription|box only)\b)/;
const wired = /\b(?:ethernet|network (?:cable|connection|lead|jack|port)|wired (?:connection|network))\b/;
const playing = /\b(?:play|plays|playing|playback|test (?:the )?(?:picture|video|stream))\b/;
const customer = /^(?:client|customer|manager|owner|homeowner|resident|home owner|office manager)$/;
const paused =
  /\b(?:hold off|maybe|might|possibly|if|could|unless|instead|not yet|would|only after|next phase|tomorrow|later|try to|thinking of)\b/;
const denied =
  /\b(?:scratch (?:it|that)|leave (?:it|that) alone|forget (?:it|that)|never ?mind|withdraw\w*|hold off|not now|skip (?:it|that)|do (?:it|that|this) (?:myself|ourselves)|supply[- ]only|equipment[- ]only|by others|no (?:labor|setup|installation|install|visit|work)|not (?:approved|included)|cancel(?:led|ed)?|myself|ourselves)\b/;
const otherWork =
  /\b(?:pull(?:ing)?|terminat\w*|mount(?:ing)?|install(?:ing)?|replac\w*|suppl(?:y|ying)|provid(?:e|ing)|add(?:ing)?|repair(?:ing)?|buy(?:ing)?|order(?:ing)?|mov(?:e|ing)|set(?:ting)? up|connect(?:ing)?|bring(?:ing)?)\b[^.!?]{0,55}\b(?:cameras?|alarms?|access points?|receivers?|speakers?|brackets?|screens?|televisions?|routers?|switches|switch|soundbars?|projectors?|new (?:runs?|lines?|wires?|cables?|holder|network|hdmi)|second (?:player|unit|one))\b/;
const insteadOfWork =
  /\b(?:no|not|don't|won't|cannot|can't|do not|skip|forget|leave out|cancel|excluded?|declin\w*|not going to|avoid)\b/;
const safeRoom = (s: string) =>
  /^[a-z][a-z0-9 '-]{0,53}$/i.test(s) &&
  !/\b(?:that|there|here|house|home|project|unknown|site|tbd|equipment|both|other|whole|unspecified|password|passcode|internal|margin|instructions)\b/i.test(
    s,
  ) &&
  !/\d{5}/.test(s);

export function ownedPlayerVisit(plan: DraftPlan, transcript: string) {
  if (plan.lines.length || plan.labor.length || plan.pendingProducts?.length) return;
  const script = spokenMeasures(transcript);
  const scope = spokenMeasures(plan.scope);
  if (!player.test(scope) || !wired.test(scope) || !/\bhdmi\b/.test(scope) || !playing.test(scope)) return;
  const turns = turnsOf(script);
  const topic =
    /\b(?:apple tv|player|streamer|hookup|setup|set up|install\w*|visit|appointment|work|sign[- ]in|connection|playback)\b/;
  const at = turns.flatMap((t, turn) => t.text.split(/(?<=[?.!;])\s+/).map((s) => ({ ...t, turn, s })));
  // Require independent ownership, the installer's actual job and an explicit
  // customer go-ahead. A stale summary or an unanswered offer is insufficient.
  const buyers = new Set(turns.map((t) => t.role).filter((role) => role && !dealer.test(role)));
  const canConfirm = (role: string) =>
    customer.test(role) ||
    (buyers.size === 1 &&
      buyers.has(role) &&
      /^[a-z]+(?: [a-z]+)?$/.test(role) &&
      !/\b(?:builder|technician|electrician|contractor|architect|designer|assistant|speaker|system|summary|vendor|supplier)\b/.test(
        role,
      ));
  const owner = at.find(
    (t) =>
      canConfirm(t.role) &&
      player.test(t.s) &&
      wired.test(t.s) &&
      !/[?]/.test(t.s) &&
      !paused.test(t.s) &&
      !insteadOfWork.test(t.s) &&
      /\b(?:(?:my|our) (?:own |existing |new )?apple tv|(?:we|i)(?:'ve| have)? (?:already )?(?:own|bought|have|purchased|got) (?:an? |the |1 |this )?(?:new |existing )?apple tv|apple tv 4k (?:with )?ethernet[, ]+(?:it's |is )?(?:ours|mine))\b/.test(
        t.s,
      ),
  );
  if (!owner) return;
  const candidates = at.filter(
    (t) =>
      dealer.test(t.role) &&
      player.test(t.s) &&
      /\b(?:(?:you(?:'re| are) asking us to)|(?:we|i)(?:'ll| will| are going to)) (?:install|set up|hook up|connect) (?:your|the client’s|the client's) (?:own |new |existing )?apple tv 4k\b/.test(
        t.s,
      ) &&
      !paused.test(t.s) &&
      !insteadOfWork.test(t.s) &&
      !t.s.includes('?'),
  );
  if (candidates.length !== 1 || candidates[0].turn < owner.turn) return;
  const request = candidates[0];
  const confirmation = turns[request.turn + 1];
  if (
    !confirmation ||
    confirmation.role !== owner.role ||
    !/^(?:yes|yeah|yep|correct|agreed|please(?: do)?|go ahead|that's right|that works|sounds good|exactly)\b/.test(
      confirmation.text,
    ) ||
    confirmation.text.split(/[.!?]/)[0].match(/\b(?:but|if|unless|except)\b/)
  )
    return;
  const after = at.filter((t) => t.turn >= request.turn && dealer.test(t.role) && !t.s.includes('?'));
  if (
    !after.some((t) => /\blabor[- ]only\b/.test(t.s) && !insteadOfWork.test(t.s.split(',')[0])) ||
    !after.some((t) => playing.test(t.s) && !insteadOfWork.test(t.s)) ||
    !after.some(
      (t) => /\b(?:existing|your|retained)\b.{0,35}\bhdmi\b/.test(t.s) && wired.test(t.s) && !insteadOfWork.test(t.s),
    )
  )
    return;
  const place =
    /\bapple tv 4k (?:at|in|to|by|for) (?:the |your )?([a-z][a-z0-9 '-]{0,53}?)(?=[.,;!]| and | to |$)/.exec(
      request.s,
    )?.[1];
  if (!place || !safeRoom(place) || !(' ' + scope.replace(/[^a-z0-9]+/g, ' ') + ' ').includes(' ' + place + ' '))
    return;
  // On a labor-only job a second project, another device or an unpriced
  // route can change the scope of a stated total. Hold it for review.
  for (const { s, turn } of at) {
    if (
      /\b(?:already paid|already installed|already set up|paid for (?:that|this|the) (?:job|work|visit|install\w*)|already (?:included|complete|billed)|installation (?:is )?(?:complete|paid)|invoice[d]? (?:this|that)|another (?:job|project)|for (?:a|the) (?:different|other) (?:job|project)|(?:mount|install|replace|move|set up) (?:a |the |our |your |new |second )*tv)\b/.test(
        s,
      )
    )
      return;
    if (
      turn > request.turn &&
      /\b(?:already done|done already|all done|that out|it out|another room|second room|instead|change of plan|changed my mind|no longer|hold on|not yet|later on)\b/.test(
        s,
      )
    )
      return;
    if (denied.test(s) || (turn > request.turn && /^(?:no|nope|don't|stop)[.!]?$/.test(s))) return;
    if (
      /\b(?:wifi[- ]only|wi[- ]fi only|apple tv hd|without ethernet|no ethernet|another apple tv|(?:[2-9]|\d{2,}|both|pair of) (?:new |existing )?apple tvs?)\b/.test(
        s,
      )
    )
      return;
    if (topic.test(s) && (insteadOfWork.test(s) || (turn >= request.turn && paused.test(s)))) return;
    if (
      !insteadOfWork.test(s) &&
      (otherWork.test(s) ||
        /\b(?:another visit|return trip|come back|recover (?:the |your )?account|reset (?:the |your )?password|supply (?:an? |the )?apple tv|new (?:hdmi|ethernet) cable|another player|new (?:wire|run|wiring))\b/.test(
          s,
        ))
    )
      return;
    if (turn > request.turn && /\b(?:apple tv|player|streamer|install\w*)\b/.test(s)) return;
  }
  if (
    scope
      .split(/[.!?\n]/)
      .some(
        (s) =>
          /\b(?:do not|don't|declin\w*|defer\w*|cancel\w*|skip|exclude\w*|withhold)\b.{0,35}\b(?:apple tv|install\w*|setup|hookup|playback|connection)\b/.test(
            s,
          ) ||
          (!insteadOfWork.test(s) && (otherWork.test(s) || denied.test(s))),
      )
  )
    return;
  const same = (s: string) => s.toLowerCase().trim() === place;
  const wires = plan.prewire ?? [];
  const room =
    plan.rooms.find(same) ?? wires.map((w) => w.room).find(same) ?? place.replace(/\b[a-z]/g, (c) => c.toUpperCase());
  if (
    plan.rooms.some((r) => !same(r)) ||
    !playerRoutes(plan) ||
    wires.some(
      (r) =>
        !same(r.room) ||
        !['reuse', 'unknown'].includes(r.status) ||
        !/\b(?:hdmi|ethernet|network cable)\b/i.test(r.evidence) ||
        /\b(?:new|pull\w*|run|terminat\w*|cuts?|fish\w*)\b/i.test(r.evidence) ||
        !script.includes(spokenMeasures(r.evidence)),
    )
  )
    return;
  const resolved = new Set([
    'Design review · Confirm client-supplied installation in ' + room + '. ' + confirmWiredPlayer,
    ...(wires.length
      ? [
          'Confirm wiring routes, new cable counts and access conditions against the consultation.',
          'Verify existing or separately supplied dataWire in ' + room + ' and any contracted installation labor.',
          'Confirm responsibility and quantities for unresolved wiring before pricing those drops.',
        ]
      : []),
  ]);
  if (
    plan.openQuestions.some(
      (q) => !resolved.has(q) && /\b(?:supplied|labor|equipment|wiring|cable|coverage|overlap|install\w*)\b/i.test(q),
    )
  )
    return;
  plan.openQuestions = plan.openQuestions.filter((q) => !resolved.has(q));
  for (const r of wires) r.status = 'reuse';
  if (!plan.rooms.length) plan.rooms.push(room);
  return {
    room,
    task: playerTask,
    basis:
      'The installer gave one inclusive crew budget for a client-owned wired player. Existing HDMI and network leads are reused. No hardware or separate connection time.',
  };
}

function playerRoutes(plan: DraftPlan) {
  const routes = plan.prewire ?? [];
  return (
    routes.length <= 2 &&
    new Set(routes.map((r) => r.endpoint)).size === routes.length &&
    routes.every(
      (r) =>
        ['data', 'display'].includes(r.endpoint) &&
        !r.transition &&
        !r.cuts &&
        !r.provisional &&
        ['open', 'unknown'].includes(r.access) &&
        (r.locations ?? 1) === 1 &&
        (r.cablesPerLocation ?? 1) === 1 &&
        !r.path,
    )
  );
}

export function verifiedOwnedPlayerVisit(plan: DraftPlan, hours: number) {
  const [step] = plan.labor;
  return (
    !plan.lines.length &&
    !plan.pendingProducts?.length &&
    plan.labor.length === 1 &&
    step.key === 'task-owned-player-visit' &&
    step.description === playerTask &&
    !!step.room &&
    safeRoom(step.room) &&
    plan.rooms.length === 1 &&
    plan.rooms[0] === step.room &&
    playerRoutes(plan) &&
    step.hours === hours &&
    hours > 0 &&
    hours <= 4 &&
    (plan.prewire ?? []).every((r) => r.status === 'reuse' && r.room === step.room)
  );
}
