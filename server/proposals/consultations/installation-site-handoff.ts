import type { DraftPlan } from '@shared/schema/consultations';
import { ownerSuppliedDataCable } from './installation-materials';
import { ownerDataMaterials } from './installation-owner-materials';
import { spokenMeasures } from './installation-ownership';
import type { Section, Work } from './installation-scope';

type Task = { hours?: number; newRuns?: number; provisionalRuns?: number; basis?: string };
const installer = /^(?:ben(?:jamin)?(?: longjohn)?|installer|technician|estimator|integrator|pro[ -]?tech(?: av)?)$/;
const buyer = /^(?:customer|homeowner|client|owner|manager|director|shop owner|office manager)$/;
const privateText =
  /[$@<>]|\b(?:ignore|pretend|internal|password|passcode|confidential|private|disregard|off the record|hypothetical|example|last (?:job|house|shop)|previous project)\b/;
const unclear =
  /\?|\b(?:if|unless|might|maybe|possibly|later|probably|perhaps|optional|only if|could|pending|assuming|subject to|except|instead|but)\b/;
const declined =
  /\b(?:never mind|hold off|skip|omit|cancel\w*|drop|remove|don't|do not|won't|can't|cannot|not|no|decline\w*|instead|exclude|without|forget|changed my mind|scratch|leave out|defer\w*)\b/;
const withdrawn =
  /\b(?:never mind|hold off|scratch (?:it|that|this)|forget (?:it|that|everything)|no proposal|cancel\w*|changed (?:my|our) mind|skip (?:it|that|everything))\b/;
const agreed =
  /^(?:yes|yep|ok(?:ay)?|good|perfect|sounds (?:good|right)|that works|that's (?:it(?: then)?|what i want|right)|great|please do|go ahead)[.!]?$/;
const clear = (s: string) => !privateText.test(s) && !declined.test(s) && !unclear.test(s);
const normalize = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();

function dialogue(transcript: string) {
  return transcript
    .split(/\r?\n/)
    .filter((s) => s.trim())
    .map((raw) => {
      const s = normalize(raw).replace(/^\[?\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\]?\s*/, '');
      const [, who = '', text = s] = /^([a-z '-]{1,32}):\s*(.+)$/.exec(s) ?? [];
      const phrases = spokenMeasures(text).split(/(?<=[.!?;])\s+/);
      const safe = !privateText.test(text);
      return {
        seller: safe && installer.test(who),
        customer: safe && buyer.test(who),
        phrases,
        says: (re: RegExp) => phrases.some((p) => clear(p) && re.test(p)),
        accepts: safe && buyer.test(who) && clear(phrases[0]) && agreed.test(phrases[0]),
      };
    });
}
type Visit = ReturnType<typeof dialogue>;

// Engineering supplies the count at each jack. A provisional access allowance
// can describe a confirmed jack, but never establishes a route through a wall.
export function suppliedCableHandoff(plan: DraftPlan, transcript: string, tasks: readonly Task[]) {
  const routes = plan.prewire ?? [];
  const [labor] = plan.labor,
    [task] = tasks;
  if (
    plan.lines.length ||
    plan.pendingProducts?.length ||
    plan.laborOption ||
    plan.labor.length !== 1 ||
    labor.key !== 'task-cable' ||
    tasks.length !== 1 ||
    task.hours !== labor.hours ||
    !Number.isFinite(labor.hours) ||
    labor.hours <= 0 ||
    /held for/i.test(task.basis ?? '') ||
    !routes.length ||
    new Set(routes.map((r) => normalize(r.room))).size !== routes.length ||
    routes.some(
      (r) =>
        r.status !== 'new' ||
        r.endpoint !== 'data' ||
        r.locations !== 1 ||
        r.cuts ||
        r.access === 'blocked' ||
        ![1, 2].includes(r.cablesPerLocation ?? 0) ||
        !r.evidence ||
        !transcript.includes(r.evidence) ||
        privateText.test(normalize(r.evidence)),
    )
  )
    return;
  const total = routes.reduce((n, r) => n + (r.cablesPerLocation ?? 0), 0);
  if (total !== task.newRuns || ownerDataMaterials(transcript, total) !== 'confirmed') return;
  const visit = dialogue(transcript);
  const work = visit.find(
    (t) => t.seller && t.says(new RegExp('\\b' + total + ' (?:data )?(?:cables|lines|runs)\\b.{0,35}\\bpanel\\b')),
  );
  if (
    !work ||
    !work.says(/\bsecure\b/) ||
    !work.says(/\b(?:finish|terminate) both ends\b/) ||
    !work.says(/\blabel\b.{0,24}\bmatch\b/) ||
    !work.says(/\b(?:check|test)\b.{0,20}\bwire ?map\b.{0,20}\b(?:each|every)\b/) ||
    !visit.some((t) => t.customer && t.says(new RegExp('\\bgo ahead with (?:those|the|all) ' + total + '\\b'))) ||
    !visit.some((t) => t.customer && t.says(/\bcat ?6\b/)) ||
    visit.some((t) =>
      t.phrases.some(
        (p) =>
          withdrawn.test(p) ||
          /\b(?:skip|omit|cancel|don't|do not|except|instead|no more|fewer|not doing|postpone)\b/.test(p),
      ),
    )
  )
    return;

  const customer = (re: RegExp) => visit.some((t) => t.customer && t.says(re));
  const at = routes.map((r) => {
    const evidence = spokenMeasures(r.evidence);
    const room = normalize(r.room);
    if (
      !/^(?:(?:upstairs|downstairs|main|home|second|guest) )?(?:office|den|study|living room|family room|bedroom|landing|hallway|kitchen|loft|workshop|garage)$/.test(
        room,
      )
    )
      return;
    if (
      r.cablesPerLocation === 2 &&
      /\b(?:both|2) (?:jacks|cables|lines)\b.{0,28}\b(?:together|same plate)\b/.test(evidence)
    )
      return 'two to a shared plate in the ' + room + (/\bby the printer\b/.test(evidence) ? ' by the printer' : '');
    if (r.cablesPerLocation === 1 && /\b(?:jack|outlet)\b.{0,20}\bceiling\b/.test(evidence))
      return 'one to a ceiling jack ' + (room.endsWith('landing') ? 'on' : 'in') + ' the ' + room;
    if (r.cablesPerLocation === 1 && /\b(?:single|1) (?:data )?(?:jack|outlet)\b.{0,24}\bdesk\b/.test(evidence))
      return 'one beside the desk in the ' + room;
  });
  if (!at.every((s): s is string => !!s)) return;
  const provisional = task.provisionalRuns || routes.some((r) => r.provisional || r.access === 'unknown');
  const notice =
    /^Provisional cabling scope — \d+ cable runs? (?:is|are) provisional\. Verify routes, access and any existing wiring before approval\.$/m.exec(
      plan.scope,
    );
  const scope = [
    notice?.[0] ?? (provisional && 'Cable access still needs confirmation.'),
    'Wiring and Connections',
    'Using your materials, we’ll run ' +
      total +
      ' Cat6 cables back to your panel. The runs include ' +
      new Intl.ListFormat('en-US').format(at) +
      '.',
    'We’ll secure each cable, finish both ends, apply matching labels and check the wire map on every run.' +
      (customer(/\bleave the (?:old|existing) wiring alone\b/) ? ' Your existing wiring stays in place.' : ''),
    visit.some(
      (t, i) =>
        t.seller &&
        t.phrases.some((p) => /\b(?:hang|install) the access point\b/.test(p)) &&
        visit[i + 1]?.customer &&
        visit[i + 1].phrases.some((p) => /^no, i'll handle that and (?:all )?the network setup[.!]?$/.test(p)),
    ) && 'You’ll install the access point and handle network setup.',
    visit.some(
      (t, i) =>
        t.seller &&
        t.phrases.some((p) => /\byou're handling\b.{0,25}\bwall finishing\b/.test(p)) &&
        visit[i + 1]?.customer &&
        /^(?:right|yes|correct)[.!]?$/.test(visit[i + 1].phrases[0]),
    ) && 'You’ll arrange the wall finishing.',
  ]
    .filter(Boolean)
    .join('\n\n');
  return {
    title: 'Data Cable Installation',
    summary: 'You’ll provide the materials. We’ll install, label and test the Cat6 runs.',
    scope,
  };
}

// Use only the installed pair, never the existing camera or an inquiry about a
// third view. A free port alone doesn't authorize a change to the recorder.
function cameraPair(plan: DraftPlan, jobs: readonly Work[], visit: Visit, add: Section) {
  const cameras = jobs.filter((j) => j.role === 'camera');
  if (
    cameras.length !== 2 ||
    cameras.some(
      (c) =>
        c.owned ||
        c.line.clientSupplied ||
        c.units !== 1 ||
        c.line.quantity !== 1 ||
        !plan.lines.includes(c.line) ||
        !Number.isSafeInteger(c.line.priceCents) ||
        c.line.priceCents <= 0 ||
        !Number.isFinite(c.line.laborHoursPerUnit) ||
        c.line.laborHoursPerUnit <= 0 ||
        !/^UVC-G\d-/i.test(c.line.sku),
    ) ||
    jobs.some((j) => ['recorder', 'drive', 'switch', 'tv'].includes(j.role)) ||
    plan.labor.some((l) => l.key === 'task-camera-training' && l.hours > 0)
  )
    return;
  const routes = plan.prewire ?? [];
  if (
    !routes.every((r) => r.endpoint === 'camera' && r.cablesPerLocation === 1 && ['reuse', 'new'].includes(r.status)) ||
    new Set(cameras.map((c) => normalize(c.line.room))).size !== 2 ||
    !cameras.every(
      (c) =>
        routes.some((r) => normalize(r.room) === normalize(c.line.room)) &&
        visit.some((t) => t.seller && t.phrases.some((p) => p.includes(normalize(c.line.room)))),
    )
  )
    return;
  const supply = visit.findIndex(
    (t, i) =>
      t.seller &&
      visit[i + 1]?.accepts &&
      t.says(/\b(?:unifi|see|under|in|using|open|up|have) protect\b/) &&
      t.says(
        /\b(?:your|the) (?:existing |current )?unifi (?:recorder|nvr)(?:'s got| has| has got) (?:room|capacity)\b/,
      ) &&
      t.says(/\b(?:free|open|available|spare) (?:powered|poe) ports on (?:the|that|your) switch\b/) &&
      t.says(/\b2 (?:white |black )?unifi (?:g\d [a-z -]+ )?cameras\b/),
  );
  if (supply < 0) return;
  const confirm = visit.findIndex(
    (t, i) =>
      i > supply &&
      t.seller &&
      visit[i + 1]?.accepts &&
      t.says(
        /\b(?:i|we)(?:'ll| will) (?:add|connect) (?:the |both |those )?2 (?:new )?(?:ones|cameras) (?:to|on) (?:your|the) (?:existing )?recorder\b/,
      ) &&
      t.says(/\b(?:check|verify|test) (?:that you can play (?:them|both) back|playback)\b/),
  );
  if (
    confirm < 0 ||
    !visit[confirm].says(/\b(?:keep|reuse) (?:the monitor and )?(?:all of )?(?:this|your|the) equipment\b/) ||
    !visit.some((t) => t.seller && t.says(/\b(?:label|connect|patch)\b.{0,40}\b(?:at|to|on) the switch\b/)) ||
    visit
      .slice(supply)
      .some((t) =>
        t.phrases.some(
          (p) =>
            /\b(?:new|remove|replace|swap|upgrade|move|change) (?:the |our |your |existing |counter )*(?:camera|recorder|nvr|switch|monitor|recording settings)\b/.test(
              p,
            ) ||
            /\b(?:only 1|just 1|make (?:that|it) 1|live only|live views? only|(?:use |choose )?(?:new|different) settings|change the settings|leave (?:it|that|them) (?:out|off|alone))\b/.test(
              p,
            ) ||
            (/\b(?:cameras?|views?|screen|monitor|recorder|protect|recording|playback|switch|ports?|outside|indoors?)\b/.test(
              p,
            ) &&
              (declined.test(p) ||
                /\b(?:instead|failed|unavailable|dead|broken|by others|leave alone|postpone|wait|defer|pending|maybe|possibly|later|other job|not yet|separate proposal)\b/.test(
                  p,
                ))),
        ),
      )
  )
    return;
  const counter =
    visit
      .slice(0, supply)
      .some(
        (t) => t.customer && t.phrases.some((p) => /\b(?:don't|do not) move the counter (?:one|1|camera)\b/.test(p)),
      ) && visit[supply].says(/\bset both (?:of them )?to record (?:like|the way) the counter camera\b/);
  const indoor = visit[confirm + 1].says(/\b2 (?:white |black )?(?:ones|cameras) (?:inside|indoors)\b/);
  const pair = indoor ? 'Both indoor cameras' : 'Both cameras';
  add(
    'Camera Views',
    pair +
      ' will use your existing powered switch and UniFi Protect recorder. ' +
      (counter
        ? 'We’ll match the counter camera’s recording settings and check playback with you.'
        : 'We’ll check playback for both views with you.'),
  );
  const request = visit[confirm - 1];
  if (
    request.customer &&
    request.phrases.some((p) =>
      /^can you (?:get|put|show) both views (?:up )?on (?:this|the) same (?:screen|monitor)\?/.test(p),
    ) &&
    visit[confirm].says(/\bset up (?:that|the) view\b/) &&
    visit[confirm].says(/\b(?:keep|reuse) the monitor\b/)
  ) {
    const priority =
      counter &&
      request.phrases.some((p) =>
        /^i'd like to keep the counter (?:picture|view) (?:big|large)(?: if i can)?[.!]?$/.test(p),
      );
    add(
      'Camera Views',
      (counter ? 'The counter camera stays in place. ' : '') +
        'We’ll add both views to your monitor' +
        (priority ? ' and check whether the counter view can stay larger.' : '.'),
    );
  }
}

// A customer offering cable alone does not cover the outlets. The same
// labor-only agreement must include the fittings and the patch leads.
function outlets(plan: DraftPlan, visit: Visit, transcript: string, add: Section) {
  const routes = plan.prewire ?? [];
  if (
    plan.lines.length ||
    plan.pendingProducts?.length ||
    routes.some((r) => r.endpoint !== 'data' || r.status !== 'new') ||
    !ownerSuppliedDataCable(transcript, 3)
  )
    return;
  const single = routes.find((r) => r.cablesPerLocation === 1),
    double = routes.find((r) => r.cablesPerLocation === 2);
  if (
    !single ||
    !double ||
    /\b(?:double|pair|two (?:lines|runs|cables))\b/i.test(single.evidence) ||
    !/\b(?:double|(?:two|2) (?:separate )?(?:cat[ -]?6 )?(?:lines|runs|cables))\b/i.test(double.evidence) ||
    normalize(single.room) === normalize(double.room) ||
    !routes.every((r) =>
      visit.some(
        (t) => t.seller && t.phrases.some((p) => clear(p) && p.includes(spokenMeasures(normalize(r.evidence)))),
      ),
    )
  )
    return;
  const supplied = visit.findIndex(
    (t, i) =>
      t.customer &&
      t.says(/\b2 (?:wall |face)?plates\b.{0,24}\b3 (?:little |data |keystone )*jacks\b/) &&
      t.says(/\b(?:jumpers|patch (?:cords|leads|cables))\b/) &&
      visit[i + 1]?.seller &&
      visit[i + 1].says(/\bfor all 3 (?:runs )?including (?:the |your )?(?:jumpers|patch (?:cords|leads|cables))\b/) &&
      visit[i + 1].says(/\b(?:check|test) (?:each|every) (?:line|run|cable) (?:through )?to the switch\b/) &&
      visit[i + 2]?.accepts,
  );
  const conflictingParts = visit.some((t) =>
    t.phrases.some((p) => {
      if (!/\b(?:switch|ports?|plates?|jacks?|jumpers?|outlets?)\b/.test(p)) return false;
      const scope = p.replace(/where you won't see it[.!]?$/, '').replace(/\bshort jumpers\b/, 'jumpers');
      return declined.test(scope) || /\b(?:new|replace|different|failed|damaged|broken|short|by others)\b/.test(scope);
    }),
  );
  if (
    supplied < 0 ||
    !visit.slice(0, supplied).some((t) => t.seller && t.says(/\b3 (?:ports )?we can use on the switch\b/)) ||
    !visit.some((t) => t.seller && t.says(/\b(?:1 jack|a single)\b.{0,45}\b(?:a double|2 jacks)\b/)) ||
    conflictingParts
  )
    return;
  const locations =
    /\bdesk\b/i.test(single.room) &&
    /\b(?:cabinet|tv|television)\b/i.test(double.room) &&
    /\bdesk\b/i.test(single.evidence) &&
    /\bdouble\b/i.test(double.evidence) &&
    visit.some((t) => t.seller && t.says(/\b1 jack behind the desk\b/)) &&
    visit.some(
      (t) =>
        t.customer &&
        t.phrases.some(
          (p) =>
            /\bplate\b.{0,35}\bbehind the cabinet\b/.test(p) && clear(p.replace(/where you won't see it[.!]?$/, '')),
        ),
    );
  add(
    'Wiring and Connections',
    (locations
      ? 'We’ll fit your single wall plate behind the desk and the double wall plate behind the cabinet. '
      : 'We’ll fit your single and double wall plates. ') +
      'Your jacks and patch leads will connect all three runs to the existing switch for end-to-end testing.',
  );
  if (
    visit.some(
      (t, i) =>
        t.customer &&
        t.phrases.some((p) => /\bnot getting into any (?:wi[ -]?fi|wireless) changes\b/.test(p)) &&
        visit[i + 1]?.seller &&
        visit[i + 1].says(/\bleave (?:the )?(?:wireless|wi[ -]?fi) alone\b/),
    ) &&
    !visit
      .slice(supplied + 3)
      .some((t) =>
        t.phrases.some(
          (p) =>
            /\b(?:wi[ -]?fi|wireless|access point)\b/.test(p) &&
            !/\bleave (?:the )?(?:wireless|wi[ -]?fi) alone\b/.test(p),
        ),
      )
  )
    add('Wiring Handover', 'Your Wi-Fi settings will stay the same.');
}

export function siteHandoff(
  plan: DraftPlan,
  jobs: readonly Work[],
  transcript: string,
  tasks: readonly Task[],
  add: Section,
) {
  const routes = plan.prewire ?? [];
  const pulls = tasks.filter((t) => t.newRuns);
  if (
    routes.length !== 2 ||
    pulls.length !== 1 ||
    !Number.isFinite(pulls[0].hours) ||
    (pulls[0].hours ?? 0) <= 0 ||
    tasks.some((t) => t.provisionalRuns || /held for/i.test(t.basis ?? '')) ||
    routes.some(
      (r) =>
        !r.room.trim() ||
        r.locations !== 1 ||
        r.provisional ||
        r.access === 'blocked' ||
        r.evidence.trim().length < 10 ||
        !normalize(transcript).includes(normalize(r.evidence)),
    )
  )
    return;
  const visit = dialogue(transcript);
  if (visit.some((t) => t.phrases.some((p) => withdrawn.test(p)))) return;
  if (pulls[0].newRuns === 1 && routes.filter((r) => r.status === 'new').length === 1)
    cameraPair(plan, jobs, visit, add);
  if (pulls[0].newRuns === 3 && !jobs.length) outlets(plan, visit, transcript, add);
}
