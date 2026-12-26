import { hasMaxDecimals, laborHundredths, hoursToHundredths } from '@shared/proposals/money';
import type { DraftPlan } from '@shared/schema/consultations';
import { agreedBlocks, spokenTurns, type VisitBlocks } from './crew-blocks';
import type { VisitScope } from './crew-visits';
import type { Work } from './installation-scope';
import { verifiedLocation } from './room-evidence';
import { replacementAmp, replacementReceiver, displayAudio } from './installation-component-handoff';

type Task = {
  task?: string;
  hours?: number;
  credit?: number;
  basis?: string;
  newRuns?: number;
  provisionalRuns?: number;
};
const sensitive =
  /\b(?:internal|private|confidential|password|passcode|secret|ignore|off the record|hypothetical|example|last job)\b|[$@<>]/;
const uncertain =
  /\?|\b(?:if|unless|maybe|might|could|optional|later|not|won't|don't|never|pending|possibly|assuming|suppose)\b/;
const changed =
  /\b(?:cancel\w*|skip|scratch|hold off|never ?mind|defer\w*|leave out|remove|omit|instead|decline\w*|forget about|changed (?:my|our) mind|no longer|on hold|by others|supply only|equipment only|(?:do|handle|install|set up) .{0,27}(?:myself|ourselves))\b/;
const conflict =
  /\b(?:no|not|don't|do not|won't|can't|doesn't|didn't|without(?! affecting)|never|leave .{0,35}(?:off|alone|out|as is|for later)|postpone\w*|for another day|failed|faulty|broken|bad|missing|dead|damaged|unavailable|unreliable|untested|intermittent|replace|replacement)\b/;
const forecast = /\b(?:should|would|expect|hope|think|likely|probably|used to)\b/;
const buyer = /^(?:client|customer|owner|homeowner|buyer|manager)\s*:\s*/;
const lower = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'");
const all = (s: string, ...patterns: RegExp[]) => patterns.every((p) => p.test(s));

function dialogue(turns: ReturnType<typeof spokenTurns>) {
  const parts = turns.flatMap(({ seller, text }) =>
    text
      .replace(buyer, '')
      .split(/(?<=[.!?;])\s+/)
      .map((s) => ({
        seller,
        owner: !seller && buyer.test(text),
        text: s,
        safe: !sensitive.test(text),
      })),
  );
  const firm = parts.filter(
    (p) =>
      p.safe &&
      !uncertain.test(
        p.text.replace(/(show you how to (?:group|join|link).{1,50}) if you (?:ever )?want to[.!]?$/, '$1'),
      ),
  );
  const installer = firm.filter((p) => p.seller).map((p) => p.text);
  const owner = firm.filter((p) => p.owner).map((p) => p.text);
  const says = (...proofs: RegExp[]) => installer.some((s) => all(s, ...proofs));
  const veto = (topic: RegExp) =>
    parts.some(({ text }) => {
      if (changed.test(text)) return true;
      const decision = text
        .replace(/^no, (?:i|we)'ll /, '')
        .replace(
          /\b(?:don't|do not) (?:see any reason to |need to )?replace (?:the |that |this |existing )*(?:cable|hdmi|wiring)\b/,
          '',
        );
      return topic.test(decision) && conflict.test(decision);
    });
  // Questions are useful only when the other party gives an immediate,
  // unambiguous answer. Never infer consent from a requirement in the reading.
  const exchange = (seller: boolean, question: RegExp, reply: RegExp) =>
    turns.some((t, i) => {
      const a = turns[i + 1];
      if (!a || t.seller !== seller || a.seller === seller || !buyer.test(seller ? a.text : t.text)) return false;
      return (
        !sensitive.test(t.text + ' ' + a.text) &&
        question.test(t.text) &&
        reply.test(a.text.replace(buyer, '').split(/(?<=[.!?;])\s+/)[0])
      );
    });
  return { says, installer, owner, veto, turns, exchange };
}
export type Dialogue = ReturnType<typeof dialogue>;

function display(v: Dialogue, visit: VisitBlocks, reading: string): VisitScope | undefined {
  const [crew, setup] = visit.blocks;
  if (
    !setup ||
    !all(
      crew.sentence,
      /\b(?:mount|bracket)\b/,
      /\b(?:hang|mount|secure) (?:the |your |that )?(?:tv|set|screen|display|television)\b/,
      /\b(?:reconnect|hook .{1,20}back up)\b/,
    ) ||
    !all(
      setup.sentence,
      /\b(?:set up|configure|program) (?:the |your )?(?:apple tv )?remote\b/,
      /\b(?:check|test|verify) the picture\b/,
      /\b(?:show you|walk you through|teach you)\b/,
    ) ||
    !all(reading, /\btilt(?:ing)?\b/, /\bapple tv\b/, /\bhdmi\b/, /\bremote\b/) ||
    !v.says(/\b(?:your|existing|current) (?:tv|display|television)\b(?! (?:bracket|mount|remote))/) ||
    !v.says(/\b(?:your|existing) apple tv\b/, /\bhdmi\b/) ||
    !v.says(/\btilt(?:ing)?\b/, /\b(?:bring|supply|provide|from us)\b/) ||
    !v.installer.some(
      (s) =>
        !forecast.test(s) &&
        /\b(?:cable|hdmi|lead)\b.{0,30}\bin[- ](?:the )?wall\b.{0,25}\b(?:good|working|works|passed|checks out)\b|\bin[- ]wall hdmi\b.{0,27}\b(?:good|working|works|passed|checks out)\b/.test(
          s,
        ),
    ) ||
    v.veto(
      /\b(?:mount|bracket|screen|display|tv|hdmi|cable|remote|volume|lesson|picture|training|hookup|setup|show me|cords)\b/,
    )
  )
    return;
  const studs = v.says(/\b(?:find|locate|check) (?:the )?studs\b/);
  const tidy = v.says(
    /\b(?:tidy|dress|neaten|organize) (?:what's coming through|(?:the |your )?(?:cords|cables|wires|connections))\b/,
  );
  const keep = v.says(/\b(?:leave|save|set aside)\b.{0,25}\bfeet\b.{0,22}\bscrews\b/) && !v.veto(/\b(?:feet|screws)\b/);
  const remote = v.says(/\bapple tv remote\b/) ? 'your Apple TV remote' : 'the remote';
  const controls = v.says(/\bapple tv remote\b/, /\bpower\b/, /\bvolume\b/);
  const mount = [
    'We’ll check the fit of the tilting mount and ' + (studs ? 'locate the studs.' : 'check the wall support.'),
    'Then we’ll hang your existing TV and reconnect your Apple TV using the existing in-wall HDMI cable.',
    tidy && keep
      ? 'We’ll tidy the cords and save the TV feet and screws for you.'
      : tidy
        ? 'We’ll tidy the cords.'
        : keep && 'We’ll set aside the TV feet and screws for you.',
  ]
    .filter(Boolean)
    .join(' ');
  const lesson =
    'Once the TV is in place, we’ll set up ' +
    remote +
    (controls ? ' for power and volume' : '') +
    ', check the picture and walk you through the controls.';
  return {
    title: 'TV Mounting and Remote Setup',
    summary: 'We’ll mount your TV and show you how to use ' + remote + '.',
    scope: ['TV Mounting', mount, 'Testing and Handover', lesson].join('\n\n'),
  };
}

// A test proposal or labels alone do not establish a working pair. Look for
// the result, or a witnessed left/right check followed by a decision to reuse.
function workingPair(v: Dialogue, room: string) {
  const sameRoom = (s: string) => verifiedLocation(room, s);
  if (
    v.installer.some(
      (s) =>
        sameRoom(s) &&
        !forecast.test(s) &&
        /\b(?:both|two|2|pair of)\b.{0,34}\bspeakers (?:work|are working|tested good|checked out|sound good)\b/.test(s),
    )
  )
    return true;
  return v.turns.some(({ seller, text }, i, a) => {
    if (!seller || !sameRoom(text) || !/\btest\w*\b.{0,45}\b(?:leads|speakers|wires)\b/.test(text)) return false;
    const [yes, channels, response, keep] = a.slice(i + 1, i + 5);
    return (
      keep?.seller &&
      channels.seller &&
      buyer.test(yes.text) &&
      buyer.test(response.text) &&
      ![channels, response, keep].some((t) =>
        /\b(?:not|no|maybe|might|failed|dead|broken|didn't|never|can't)\b/.test(t.text),
      ) &&
      !sensitive.test(
        a
          .slice(i, i + 5)
          .map((t) => t.text)
          .join(' '),
      ) &&
      /\b(?:sure|yes|okay|go ahead)\b/.test(yes.text) &&
      /\b(?:here goes|playing|testing|there's) (?:the )?left\b.{0,45}\b(?:now|next|there's) (?:the )?right\b/.test(
        channels.text,
      ) &&
      /\b(?:they|those|these)\b.{0,27}\b(?:nice|sound good|sound great|working)\b/.test(response.text) &&
      /\b(?:keep|reuse|use) (?:them|these|those|that pair)\b/.test(keep.text)
    );
  });
}

function audio(v: Dialogue, room: string, paid: string, reading: string): VisitScope | undefined {
  if (
    !all(
      paid,
      /\bamp\b/,
      /\b(?:connect\w*|hook\w*)\b.{0,23}\b(?:existing|current) (?:speaker )?pair\b/,
      /\bapp\b/,
      /\b(?:going through|show\w*|walk\w* .{0,25}through|demonstrat\w*)\b/,
    ) ||
    !all(reading, /\bsonos amp\b/, /\bexisting\b/, /\bspeakers?\b/) ||
    !v.installer.some(
      (s) =>
        verifiedLocation(room, s) &&
        all(
          s,
          /\bsonos amp\b/,
          /\b(?:connect|land|hook up)\b.{0,32}\bexisting\b.{0,32}\bspeaker (?:wires|leads|cables)\b/,
        ),
    ) ||
    !workingPair(v, room) ||
    v.veto(
      /\b(?:amp|amplifier|speaker|wires?|pair|app|phones?|volume|limit|group\w*|join|lesson|training|playback|setup|sonos|wi[- ]?fi)\b/,
    )
  )
    return;
  const shelf = v.says(/\bsonos amp\b.{0,35}\bon\b.{0,22}\bshelf\b/) && !v.veto(/\bshelf\b/);
  const household =
    (v.owner.some((s) => /\bsonos\b/.test(s)) || v.says(/\b(?:existing|your) sonos system\b/)) &&
    v.installer.some(
      (s) =>
        verifiedLocation(room, s) &&
        /\badd\b.{0,39}\b(?:existing (?:sonos )?system|system you already have|your sonos system)\b/.test(s),
    );
  const wifi = v.says(/\buse (?:the |your )?(?:house |home |existing )?wi[- ]?fi\b/);
  const phones = v.says(
    /\b(?:i|we)(?:'ll| will) (?:check|test|verify|try)\b.{0,30}\b(?:each phone|both phones|two phones)\b/,
  );
  const both =
    phones &&
    /\b(?:both|two) phones\b/.test(reading) &&
    (v.says(/\b(?:both|two) phones\b/) ||
      (v.says(/\bon both\b/) && v.turns.some((t) => buyer.test(t.text) && /\b(?:both|two) phones\b/.test(t.text))));
  const limit = v.says(/\bset\b.{0,24}\bvolume limit\b/);
  const group = household && v.says(/\bshow you how to (?:join|group|link)\b.{0,33}\bwith\b/);
  const other = v.installer.filter((s) =>
    /\b(?:keep|leave) (?:the |your )?.{1,24}\b(?:pair|speakers) disconnected\b/.test(s),
  );
  if (other.some((s) => verifiedLocation(room, s))) return;
  const connect =
    (shelf ? 'We’ll place the Sonos Amp on the shelf and connect it' : 'We’ll connect the Sonos Amp') +
    ' to your existing pair of speakers.' +
    (household ? ' We’ll add this room to your Sonos system' + (wifi ? ' over your Wi-Fi.' : '.') : '') +
    (other.length === 1 && /\bdisconnected\b/.test(reading) ? ' The other pair will stay disconnected.' : '');
  const checks = [
    'check the app' + (phones ? ' on ' + (both ? 'both phones' : 'each phone') : ''),
    v.says(/\bplay (?:something|music|a song)\b/) && 'test playback through both speakers',
    limit && 'set a volume limit with you',
  ].filter((s): s is string => !!s);
  const test =
    'We’ll ' +
    new Intl.ListFormat('en-US').format(checks) +
    '. We’ll show you how to select music in the app' +
    (group ? ' and group this room with another room.' : '.');
  return {
    title: 'Sonos Amp Setup',
    summary: 'We’ll set up your existing speakers so you can play music from the Sonos app.',
    scope: ['Speaker Connections', connect, 'Testing and Handover', test].join('\n\n'),
  };
}

/** Only replace generic copy for one sold item and its entire agreed visit.
 * A reading helps identify the job. Neither it nor a route marked unknown
 * can establish a working hookup, a sale, or a paid lesson. */
export function visitHandoff(
  plan: DraftPlan,
  jobs: readonly Work[],
  tasks: readonly Task[],
  transcript: string,
  suggestion: string,
): (VisitScope & { verifiedAmpReuse?: true }) | undefined {
  const [job] = jobs,
    [labor] = plan.labor,
    [task] = tasks,
    [route] = plan.prewire ?? [];
  if (
    jobs.length !== 1 ||
    plan.lines.length !== 1 ||
    plan.lines[0] !== job.line ||
    plan.pendingProducts?.length ||
    plan.laborOption ||
    job.owned ||
    job.line.clientSupplied ||
    job.units !== 1 ||
    job.line.quantity !== 1 ||
    !job.line.productId ||
    !Number.isSafeInteger(job.line.priceCents) ||
    job.line.priceCents <= 0 ||
    /\b(?:optional|alternative|excluded|deferred|pending|future|supply[- ]only|no installation)\b/i.test(
      job.line.note,
    ) ||
    !job.evidence ||
    !transcript.includes(job.evidence) ||
    !['mount', 'amp', 'receiver'].includes(job.role)
  )
    return;
  const hours = job.line.laborHoursPerUnit;
  if (!(hours > 0) || !hasMaxDecimals(hours, 3)) return;
  const turns = spokenTurns(transcript);
  const reading = lower(suggestion);
  const v = dialogue(turns);
  const cited = (quote: string, topic: RegExp) => {
    const [first, extra] = spokenTurns(quote);
    return !extra && topic.test(first.text) && v.installer.some((s) => s.includes(first.text));
  };
  if (
    v.owner.some((s) =>
      /\b(?:i|we)(?:'ll| will| already)? (?:own|have|buy|bring|supply|provide|bought|ordered)\b.{0,32}\b(?:mount|bracket|amp|amplifier|new receiver)\b/.test(
        s,
      ),
    )
  )
    return;
  if (
    job.role === 'amp' &&
    !plan.labor.length &&
    !tasks.length &&
    /^sonos amp$/i.test(job.line.name) &&
    cited(job.evidence, /\bsonos amp\b/)
  ) {
    const swap = replacementAmp(v, job, plan.prewire ?? [], reading, transcript);
    return swap && { ...swap, verifiedAmpReuse: true };
  }
  if (
    plan.labor.length !== 1 ||
    labor.key !== 'task-crew-total' ||
    labor.hours <= 0 ||
    (labor.room && labor.room !== job.line.room) ||
    tasks.length !== 1 ||
    task.task !== labor.description ||
    task.hours !== labor.hours ||
    !task.credit ||
    !task.basis ||
    /held for/i.test(task.basis) ||
    task.newRuns ||
    task.provisionalRuns ||
    !route ||
    plan.prewire?.length !== 1 ||
    route.room !== job.line.room ||
    !route.evidence ||
    !transcript.includes(route.evidence) ||
    !['reuse', 'unknown'].includes(route.status) ||
    route.provisional ||
    route.path ||
    route.cuts ||
    route.transition ||
    route.access === 'blocked' ||
    ((route.cablesPerLocation ?? 1) !== 1 && !(job.role === 'mount' && route.cablesPerLocation === 2))
  )
    return;
  const visit = agreedBlocks(turns);
  if (
    !visit ||
    hours > visit.units / 100 ||
    labor.hours > visit.units / 100 ||
    !hasMaxDecimals(labor.hours, 2) ||
    laborHundredths(1, hours) / 100 !== task.credit ||
    (visit.units - hoursToHundredths(labor.hours)) / 100 !== task.credit
  )
    return;
  if (
    job.role === 'receiver' &&
    /\breceiver\b/i.test(job.line.name) &&
    route.endpoint === 'speaker' &&
    cited(job.evidence, /\breceiver\b/) &&
    cited(route.evidence, /\b(?:wires?|leads|cables?)\b/)
  )
    return replacementReceiver(v, visit, reading);
  if (
    job.role === 'mount' &&
    route.endpoint === 'display' &&
    (route.locations ?? 1) === 1 &&
    /\btilt(?:ing)?\b/i.test(job.line.name) &&
    cited(job.evidence, /\btilt(?:ing)?\b/) &&
    !/\b(?:full[- ]motion|articulating)\b/i.test(job.line.name)
  ) {
    if (visit.blocks.length === 1 && route.status === 'reuse' && (route.cablesPerLocation ?? 2) === 2)
      return displayAudio(v, visit, route.evidence, reading);
    if ((route.cablesPerLocation ?? 1) === 1 && cited(route.evidence, /\b(?:cable|hdmi|lead)\b/))
      return display(v, visit, reading);
  }
  if (
    job.role === 'amp' &&
    route.endpoint === 'speaker' &&
    (route.locations ?? 2) === 2 &&
    visit.blocks.length === 1 &&
    /^sonos amp$/i.test(job.line.name) &&
    cited(job.evidence, /\bsonos amp\b/) &&
    cited(route.evidence, /\b(?:speaker (?:wires|leads|cables)|left.{1,36}right)\b/)
  )
    return audio(v, job.line.room, turns[visit.index].text, reading);
}
