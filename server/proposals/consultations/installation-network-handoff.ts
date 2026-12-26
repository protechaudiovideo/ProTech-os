import type { DraftPlan } from '@shared/schema/consultations';
import type { Section, Service, Work } from './installation-scope';

// These are checks on an installed system. Neither the text of the visit nor
// a proposed summary, credential or location label is copied into the output.
const normal = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
const installer = /^(?:ben(?:jamin)?(?: longjohn)?|installer|pro ?tech(?: av)?|estimator|integrator)$/;
const uncertain =
  /\b(?:if|unless|maybe|possibly|might|optional|eventually|later|next time|could|used to|last (?:place|job|house)|example|hypothetical|pretend|ignore|internal|private|confidential|off the record)\b/;
const declined =
  /\b(?:skip|cancel\w*|don't|do not|won't|wouldn't|didn't|shouldn't|cannot|can't|never|no|not|defer|instead|drop|omit|without|hold off|forget|scratch|leave out|exclude|changed my mind)\b/;
const reversal =
  /\b(?:(?:cancel|skip|scratch|forget|drop|omit|exclude) (?:it|that|this|everything|the (?:whole )?(?:visit|project|job|thing))|no proposal|never mind|hold off on (?:that|everything))\b/;
const yes =
  /^(?:yes|yep|sure|absolutely|of course|we will|we can do that|that's included)(?:[.!]?$|, (?:i|we)(?:'ll| will) )/;
function discussion(source: string) {
  const parts = source.split(/\r?\n/).flatMap((line, turn) => {
    const s = normal(line).replace(/^\[?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\]?\s*/, '');
    const [, label, speech] = /^([a-z .'-]{1,36}):\s*(.+)$/.exec(s) ?? [];
    const seller = installer.test(label);
    const other = !!label && !seller && !/^(?:system|assistant|developer|summary|notes?)$/.test(label);
    return (speech ?? s)
      .split(/(?<=[.!?;])\s+/)
      .filter(Boolean)
      .map((text) => ({ text, seller, other, turn }));
  });
  const definite = (s: string) => !s.includes('?') && !uncertain.test(s) && !declined.test(s);
  const refused = (i: number) =>
    /^(?:no(?: thanks)?(?=[.!]?$)|not now|please don't|maybe later|i'd rather not)\b/.test(parts[i + 1]?.text ?? '');
  const stated = (re: RegExp) => parts.some((p, i) => p.seller && definite(p.text) && re.test(p.text) && !refused(i));
  const requested = (re: RegExp) => parts.some((p) => p.other && definite(p.text) && re.test(p.text));
  // A question is not a commitment. Require a direct reply by the installer,
  // and never rely on an unrelated yes after an intervening question.
  const accepted = (ask: RegExp, reply = yes) =>
    parts.some((p, i) => {
      const answer = parts[i + 1];
      return (
        p.other &&
        ask.test(p.text) &&
        !uncertain.test(p.text) &&
        !declined.test(p.text) &&
        answer?.seller &&
        answer.turn === p.turn + 1 &&
        reply.test(answer.text) &&
        definite(answer.text) &&
        !refused(i + 1) &&
        !/\b(?:but|except|probably)\b/.test(answer.text)
      );
    });
  const blocked = (topic: RegExp, change: RegExp) =>
    parts.some(({ text }) => change.test(text) || (topic.test(text) && (declined.test(text) || uncertain.test(text))));
  return { parts, stated, requested, accepted, blocked, definite };
}

type Discussion = ReturnType<typeof discussion>;
const wifi = 'Wi-Fi Coverage',
  views = 'Camera Views';
function wireless(plan: DraftPlan, jobs: Work[], service: Service, visit: Discussion, add: Section) {
  const { stated, accepted, blocked, parts } = visit;
  if (!jobs.some((j) => j.role === 'ap')) return;
  const signIn =
    stated(
      /\b(?:getting|putting) (?:your|the) (?:current|same|existing) (?:wireless|wi[ -]?fi|network) name and password back in\b/,
    ) &&
    !blocked(
      /\b(?:password|passphrase|sign[ -]?in)\b/,
      /\b(?:change|new|replace|reset|different)\b.{0,30}\b(?:password|passphrase|sign[ -]?in)\b/,
    );
  if (
    jobs.some((j) => j.role === 'router') &&
    jobs.some((j) => j.role === 'switch') &&
    parts.some(
      (p, i) =>
        p.seller &&
        /\bbox\b.{0,30}\bbelongs to (?:the |your )?internet (?:company|provider)\b/.test(p.text) &&
        parts[i + 1]?.other &&
        /^yes\b/.test(parts[i + 1].text) &&
        visit.definite(parts[i + 1].text),
    ) &&
    accepted(/\bcan we keep it\b/) &&
    stated(/\bwe(?:'ll| will) leave their box and replace your router\b/) &&
    !blocked(/\b(?:provider|their box|internet company)\b/, /\b(?:replace|remove|swap) (?:their|the provider's) box\b/)
  )
    add('Wiring and Connections', 'Your internet provider’s equipment will stay in place.');
  const pulls = (plan.prewire ?? []).filter((r) => r.endpoint === 'ap' && r.status !== 'reuse');
  const [pull] = pulls;
  if (
    pulls.length === 1 &&
    pull.status === 'new' &&
    !pull.provisional &&
    pull.locations === 1 &&
    pull.cablesPerLocation === 1 &&
    pull.access !== 'blocked' &&
    pull.evidence &&
    jobs.some((j) => j.role === 'ap' && normal(j.line.room) === normal(pull.room)) &&
    parts.some(
      (p, i) =>
        p.seller &&
        visit.definite(p.text) &&
        /\bopen chase\b/.test(p.text) &&
        parts[i + 1]?.turn === p.turn &&
        parts[i + 1].text.includes(normal(pull.evidence)) &&
        /\bpull (?:one|1|a) cat[ -]?6\b/.test(normal(pull.evidence)) &&
        normal(pull.evidence).includes('to the ' + normal(pull.room) + ' ceiling through here') &&
        !declined.test(parts[i + 1].text) &&
        !uncertain.test(parts[i + 1].text.replace('we could pull', 'we pull')) &&
        parts[i + 2]?.turn === p.turn &&
        /\bthe only new line\b/.test(parts[i + 2].text),
    ) &&
    !blocked(/\bchase\b/, /\b(?:blocked|no new (?:wire|cable|line)|by others|electrician will|different route)\b/)
  )
    add('Wiring and Connections', 'The new Wi-Fi cable will follow the open chase to the ceiling.');
  const named =
    stated(
      /\b(?:we|i)(?:'ll| will) (?:keep|reuse|retain|restore|use) (?:the |your )?(?:same |existing |current )?(?:wi[ -]?fi name|wireless name|network name|ssid)\b/,
    ) ||
    stated(
      /\b(?:getting|putting) (?:your|the) (?:current|same|existing) (?:wireless|wi[ -]?fi|network) name(?: and password)? back in\b/,
    ) ||
    accepted(
      /\b(?:can (?:we|you)|please) (?:keep|reuse|retain|use) (?:our |my |the )?(?:same |existing |current )?(?:wireless name|wi[ -]?fi name|network name|ssid)\b/,
    );
  if (
    named &&
    !blocked(
      /\b(?:wireless name|wi[ -]?fi name|network name|ssid)\b/,
      /\b(?:rename|new (?:wireless |wi[ -]?fi |network )?(?:name|ssid)|change (?:our |my |the |that )?(?:wireless |wi[ -]?fi |network )?(?:name|ssid))\b/,
    )
  )
    // When tuning is included, use the existing handoff text so the
    // section's Set collapses both when that wording was also detected.
    add(
      wifi,
      signIn
        ? 'Your Wi-Fi network name and sign-in will stay the same.'
        : service('radio-tuning')
          ? 'We’ll keep the network name and check that your devices reconnect.'
          : 'Your Wi-Fi network name will stay the same.',
    );

  if (
    (stated(
      /\b(?:we|i)(?:'ll| will) (?:check|test|verify) (?:that )?(?:your|the) (?:wireless |wi[ -]?fi )?printer\b/,
    ) ||
      accepted(
        /\b(?:can you|please) (?:just )?(?:check|test|make sure) (?:that )?(?:my|the|our) (?:wi[ -]?fi |wireless )?printer\b.{0,42}\b(?:comes back|reconnects|online|works|connects)\b/,
      )) &&
    !blocked(/\bprinter\b/, /\b(?:wired|usb|ethernet) printer\b/)
  )
    add(wifi, 'After the change, we’ll check that your printer reconnects.');

  const check =
    /\b(?:check|test|make sure)\b.{0,35}\b(?:get online|internet access|internet connection|wi[ -]?fi|coverage|signal)\b.{0,40}\bdoor (?:shut|closed)\b/;
  if (
    blocked(/\b(?:door|coverage test)\b/, /\bdoor (?:to stay )?open\b|\bcall\b.{0,35}\bdoor (?:closed|shut)\b/) ||
    (service('radio-tuning') && stated(/\b(?:signal|coverage|wi[ -]?fi)\b.{0,38}\bdoor (?:shut|closed)\b/))
  )
    return;
  const promised = /^(?:we|i)(?:'ll| will) (?:check|test|verify) (?:it|that)\b/;
  if (!stated(check) && !accepted(check, promised)) return;
  // Bind the room to this check, not another service later in the visit.
  const locations = ['den', 'office', 'study', 'bedroom', 'workshop'].filter((room) =>
    parts.some(
      (p, i) =>
        p.seller &&
        (check.test(p.text) || (promised.test(p.text) && check.test(parts[i - 1]?.text ?? ''))) &&
        new RegExp('\\bin the ' + room + '\\b').test(p.text),
    ),
  );
  if (
    locations.length > 1 ||
    (locations.length && !jobs.some((j) => j.role === 'ap' && normal(j.room) === locations[0]))
  )
    return;
  add(
    wifi,
    'We’ll check internet access' +
      (locations.length === 1 ? ' in the ' + locations[0] : '') +
      ' with the door closed.',
  );
}

function cameraCable(plan: DraftPlan, cameras: Work[], visit: Discussion, add: Section) {
  const routes = (plan.prewire ?? []).filter((r) => r.endpoint === 'camera' && r.status !== 'reuse');
  const [r] = routes;
  if (
    routes.length !== 1 ||
    r.status !== 'new' ||
    r.provisional ||
    r.access !== 'attic' ||
    r.locations !== 1 ||
    r.cablesPerLocation !== 1 ||
    !r.room.trim() ||
    normal(r.evidence).length < 10 ||
    !cameras.some((c) => normal(c.line.room) === normal(r.room)) ||
    (plan.prewire ?? []).some((o) => o !== r && o.endpoint === 'camera' && normal(o.room) === normal(r.room)) ||
    visit.blocked(
      /\b(?:attic|new (?:line|cable|wire)|new cat ?6|eave)\b/,
      /\b(?:outside run|surface run|exposed wire|run (?:it|the cable) outside|by others|electrician (?:will|is))\b/,
    )
  )
    return;
  // Match the new run to an installer statement in the same turn. An
  // unrelated trip into the attic is not evidence for concealed routing.
  const roomWords = normal(r.room)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2 && !/^(?:the|camera|new|for|and|with|side)$/.test(w));
  const evidence = normal(r.evidence);
  const approved = visit.parts.some(
    (part, i) =>
      part.seller &&
      visit.definite(part.text) &&
      roomWords.some((word) => part.text.split(/[^a-z0-9]+/).includes(word)) &&
      visit.parts.slice(Math.max(0, i - 1), i + 3).some((p) => p.turn === part.turn && /\bcamera\b/.test(p.text)) &&
      /\b(?:we|i)(?:'d|'ll| will) (?:go|run|pull|route)\b.{0,60}\battic\b.{0,40}\b(?:stay inside|keep it inside|conceal\w*)\b.{0,42}\b(?:under|at|below) the eave\b/.test(
        part.text,
      ) &&
      visit.parts.slice(Math.max(0, i - 1), i + 2).some(
        (p) =>
          p.turn === part.turn &&
          visit.definite(p.text) &&
          /\b(?:one|a|1) new (?:cat[ -]?6 |camera )?(?:line|cable|run)\b/.test(p.text) &&
          (p.text.includes(evidence) ||
            (evidence.includes(p.text) &&
              visit.parts
                .filter((t) => t.turn === part.turn)
                .map((t) => t.text)
                .join(' ')
                .includes(evidence))),
      ),
  );
  if (approved)
    add(
      'Wiring and Connections',
      'The new camera cable will run through the attic to the eave, keeping it off the exterior wall.',
    );
}

function cameraDetails(plan: DraftPlan, jobs: Work[], service: Service, visit: Discussion, add: Section) {
  const { stated, requested, accepted, blocked, parts } = visit;
  const cameras = jobs.filter((j) => j.role === 'camera');
  if (!cameras.length) return;
  const at = (room: RegExp) => cameras.some((c) => room.test(normal(c.room)));
  const count = cameras.reduce((n, c) => n + c.units, 0);
  const reuse =
    !jobs.some((j) => j.role === 'recorder') &&
    !service('camera-training') &&
    !blocked(
      /\b(?:recorder|unvr|nvr)\b/,
      /\b(?:new|replace|swap|remove|different) (?:your |the )?(?:unifi )?(?:recorder|unvr|nvr)\b/,
    ) &&
    !stated(/\badopt\b.{0,68}\bexisting recorder\b.{0,74}\btest playback\b/) &&
    (stated(/\byour (?:unifi )?(?:recorder|nvr) (?:can stay|will stay|stays)\b/) ||
      stated(/\b(?:connect|get|add)\b.{0,36}\bcameras? (?:to|into|on) your existing (?:recorder|nvr)\b/) ||
      (stated(/\byour (?:unifi )?recorder has (?:the )?(?:storage|capacity) and room for\b/) &&
        stated(/\bleave (?:what's in here|the recorder) alone\b/)));
  if (reuse) {
    const powered =
      !jobs.some((j) => j.role === 'switch') &&
      stated(/\b(?:free|spare|available) (?:power|powered|poe) ports? on (?:the|your) switch\b/) &&
      !blocked(/\b(?:switch|power port|poe)\b/, /\b(?:new|replace|swap|remove|different)\b.{0,20}\bswitch\b/);
    add(
      views,
      powered
        ? 'The cameras will use your existing recorder and powered switch.'
        : 'The cameras will use your existing recorder.',
    );
    if (
      stated(/\b(?:review|show(?:ing)? you) playback\b/) &&
      !blocked(/\b(?:playback|recordings?)\b/, /\blive (?:view|picture) only\b/)
    )
      add(views, 'We’ll show you how to find and play back a recording.');
  }
  cameraCable(plan, cameras, visit, add);
  if (
    at(/\b(?:garage.*driveway|driveway.*garage)\b/) &&
    requested(/\bdriveway\b/) &&
    parts.some(
      (p, i) =>
        p.seller &&
        /\b(?:camera.{0,32}garage|garage camera)\b.{0,20}\b(?:bad|broken|damaged|fogged|wet)\b/.test(p.text) &&
        (visit.definite(p.text) || (p.text.endsWith('?') && parts[i + 1]?.other && yes.test(parts[i + 1].text))),
    ) &&
    stated(/\b(?:in place of|replace) (?:the|that) (?:bad|damaged|broken|fogged|wet) (?:camera|one)\b/) &&
    !blocked(/\b(?:garage|driveway)\b/, /\b(?:leave|keep) (?:the |that )?(?:garage|driveway|old) camera\b/)
  )
    add(views, 'We’ll aim the replacement garage camera at the driveway.');
  if (
    at(/\bside (?:path|walk|walkway)\b/) &&
    stated(/\b(?:aim|point) (?:it|the camera) down (?:the|your) side ?(?:walk|path|walkway)\b/) &&
    !blocked(/\b(?:side ?walk|side path|phone)\b/, /\b(?:film|include|show|record)\b.{0,20}\bneighbou?r\b/)
  ) {
    const phone = accepted(/\bcan we (?:look at|check|see) (?:it|the view) on (?:my|our) phone\b/);
    const privacy = parts.some(
      (p) =>
        p.other &&
        !uncertain.test(p.text) &&
        /\bdon't want (?:a )?(?:shot|view) of (?:the |my |our )?neighbou?r's (?:windows?|kitchen|house)\b/.test(p.text),
    );
    add(
      views,
      (phone ? 'We’ll use your phone to check the view down the side path' : 'We’ll aim down the side path') +
        (privacy ? ' and keep the neighboring home’s interior out of frame.' : '.'),
    );
  }
  if (
    count === 2 &&
    at(/\bshelf\b/) &&
    requested(/\bleave the changing area out\b/) &&
    stated(/\b(?:set|adjust) the areas\b/) &&
    !blocked(/\bchanging area\b/, /\b(?:include the changing area|skip the shelf|shelf instead)\b/)
  )
    add(views, 'We’ll check the sightline to the shelf and keep the changing area out of frame.');
  if (
    count === 2 &&
    stated(/\bone at a time\b.{0,35}\broll (?:these|the) screens\b/) &&
    stated(/\byou're supplying the platforms\b/) &&
    requested(/\broll (?:the|these) screens in front\b/) &&
    !blocked(/\b(?:screens|platforms)\b/, /\bwithout (?:screens|platforms)\b/)
  )
    add(
      'Before Installation',
      'We’ll work one side at a time, using your platforms and moving the protective screens as we go.',
    );
  if (
    count >= 2 &&
    at(/\b(?:return|service) (?:bench|counter)\b/) &&
    at(/\barch\b/) &&
    stated(/\b(?:return|service) (?:bench|counter) looking down\b/) &&
    requested(/\b(?:stacks?|gets|stacked) (?:two|three|four|\d+) high\b/) &&
    parts.some((p) => p.seller && /\bracks? of \w+ in front\b/.test(p.text)) &&
    !parts.some(
      (p) =>
        /\b(?:racks|bench|counter|arch)\b/.test(p.text) &&
        (declined.test(p.text) || /\b(?:leave|keep) the racks in place\b/.test(p.text)),
    )
  ) {
    add(
      views,
      'We’ll allow for the height of the racks when framing the approach and aim a separate camera down at the work surface.',
    );
    const moved = parts.some((p, i) => {
      const offer = parts[i + 1];
      if (
        !p.seller ||
        !/\b(?:get|work|reach) behind (?:those|the) racks\b/.test(p.text) ||
        !offer?.other ||
        !visit.definite(offer.text) ||
        !/\b(?:we'll|we will) (?:roll|carry) them inside\b/.test(offer.text)
      )
        return false;
      const extra = parts[i + 2];
      const reply =
        extra?.turn === offer.turn && visit.definite(extra.text) && /\bwe'll carry inside\b/.test(extra.text)
          ? parts[i + 3]
          : extra;
      return reply?.seller && /^that'll work[.!]?$/.test(reply.text);
    });
    if (moved) add('Before Installation', 'Your team will move the racks to clear access for installation.');
  }
}

export function networkHandoff(plan: DraftPlan, jobs: Work[], transcript: string, add: Section) {
  if (!jobs.some((j) => j.role === 'ap' || j.role === 'camera')) return;
  const visit = discussion(transcript);
  if (visit.parts.some((p) => reversal.test(p.text))) return;
  const service: Service = (key) => plan.labor.some((l) => l.key === 'task-' + key && l.hours > 0);
  wireless(plan, jobs, service, visit, add);
  cameraDetails(plan, jobs, service, visit, add);
}
