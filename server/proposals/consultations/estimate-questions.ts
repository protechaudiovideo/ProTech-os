import type { EstimateReport } from '@shared/estimating';
import { formatCents } from '@shared/proposals/money';
import type { DraftPlan } from '@shared/schema/consultations';
import { outstandingAmplification } from './installation-audio';
import { bulkWire } from './prewire';
import { noSelectedEquipment } from './estimate-completeness';
import { verifiedOwnedPlayerVisit } from './owned-setup';

const critical = /^Critical\b\s*(?:·|:|—|-)?\s*/i;
const design = /^Design review · /;
const list = new Intl.ListFormat('en', { type: 'conjunction' });

// Only shorten known, recurring checks. A new warning (including a failed
// engineering calculation) must retain the original finding and next step.
function recurringWarning(q: string, supplied: Set<string>) {
  const count =
    /^Check requested (.+?)\. The consultation indicates (\d+) or more and the estimate lists (\d+)\. (Verify units and package sizes\.|Confirm whether the video doorbell is one of those views or an additional device\.)$/.exec(
      q,
    );
  if (count)
    return (
      count[1] +
      ' (' +
      count[2] +
      '+ requested, ' +
      count[3] +
      ' listed' +
      (count[4].includes('doorbell') ? ', check doorbell count' : '') +
      ')'
    );
  const system =
    /^Reconcile (.+?)\. The draft describes this work without matching equipment\. (?:Confirm the required models and counts, or document reuse|Remove the promise or document how it is covered before quoting)\.$/.exec(
      q,
    );
  if (system) return system[1] + ' (no matching equipment)';
  if (
    /^VESA pattern — Display unknown · Mount unknown Check the complete supported pattern list and adapters\.$/.test(q)
  )
    return 'TV mounting pattern and adapters';
  if (
    /^Display weight — Display unknown · Mount capacity unknown Confirm rated capacity including attached accessories\.$/.test(
      q,
    )
  )
    return 'mount capacity with all attached equipment';
  if (
    q ===
    'Pair each TV with its mount — The room does not identify a unique TV and mount combination in matching quantities. Match exact models and quantities, including existing or client-supplied equipment. Confirm whether mounting is required.'
  )
    return 'TV mount fit';
  if (
    q ===
    'Hardware and clearance — Matching specifications alone do not establish physical fit. Confirm screw type, mounting surface, outlet or recessed box position, plate clearance and any spacers.'
  )
    return 'mount hardware and clearance';
  if (q === 'Identify the router or confirm an existing gateway covers this network.') return 'gateway';
  if (
    supplied.has('recorder') &&
    q ===
      'Identify the UniFi Protect recording host and verify camera capacity, retention and storage. Check for an existing recorder first.'
  )
    return 'the current or supplied recorder’s model, UniFi Protect compatibility, camera capacity, storage and retention';
  const power =
    /^Confirm switching, uplinks and power for (\d+) potential wired endpoints\. Check ports and PoE budget\.$/.exec(q);
  if (power) {
    const equipment = supplied.has('switch') ? 'spare switch ports, uplink and PoE budget' : 'ports and PoE';
    return equipment + ' for ' + power[1] + ' possible ' + (power[1] === '1' ? 'device' : 'devices');
  }
  if (q === 'Confirm the equipment rack, usable depth, mounting style and expansion space.')
    return 'rack fit and capacity';
  if (q === 'Confirm the requested additional control location, compatibility and power.')
    return 'additional control location and power';
  if (q === 'Confirm the requested glass-break coverage.') return 'glass-break coverage';
  const media =
    /^Confirm compatible recording media for the (.+)\. Size for the requested retention and credit existing or bundled drives\.$/.exec(
      q,
    );
  if (media) return media[1] + ' retention';
  if (
    q ===
    'The blank patch panel needs compatible inserts. Confirm the count and source or remove the panel from the design.'
  )
    return 'inserts for the blank patch panel';
  return null;
}

const wiringReminder =
  /^(?:Confirm wiring routes, new cable counts|Confirm responsibility and quantities for unresolved wiring|Confirm cable quantities, route access|Confirm provisional network wiring|Verify the \d+ new cable runs?, shared pulls)/;
const routine =
  /^(?:Verify existing or separately supplied .* and any contracted installation labor\.$|Review the scope against the recording after filtering|Review additional crew-hour allowances|Confirm excluded cable routes in .* Verify reuse, deferrals and work by others before pricing any additional pulls\.$)/;
const consent =
  /\b(?:approv\w*|permission|consent|sign[- ]?off|conflict\w*|contradict\w*|substitut\w*|authoriz\w*|responsib\w*|who|before (?:cutting|drilling|booking)|must|safe|safety|unsafe|hazard\w*|exceeds?|insurer|do not (?!match)|cannot|disagree\w*|change order|summary.only|recap.only)\b/i;
const money =
  /\b(?:terms|payment(?! provider)|deposit|monthly|discount|price|pricing|budget|charges?|costs?|monitoring agreement|billing|fees?|refunds?|invoices?|financing|surcharges?)\b|\$\d/i;
const access =
  /\b(?:access(?! points?\b)|stay online|downtime|keyholder|walkthrough|rough-in|inspection|before .{0,40}closes)\b/i;
const site =
  /\b(?:fit|clearance|measurements?|dimensions?|backing|mounting height|power|reception|ceiling|wall|location|glass|outlets?|where should)\b/i;
const choice =
  /^(?:Which|When|What|Where|Should we|Should the|Choose|Decide|Correct|Resolve conflicting|Confirm whether|Confirm if)\b/i;
const condition =
  /\b(?:if|unless|until|after|only|before (?!(?:installation|scheduling)\b)|depending|except|without|instead|restricted|not permitted|with the (?:client|owner|customer))\b/i;
const labor = /\b(?:labor (?:allowance|coverage|for)|separate labor)\b/i;

// Separate a real decision from routine steps appended to it. Preserve the
// whole question when shortening it would lose a condition, scope or approval.
function decisionText(text: string) {
  const [question, ...rest] = text.split(/(?<=[.?])\s+(?=Check |Verify |Confirm |Review |Identify |Flag |Is |Are )/);
  const keep = rest.filter(
    (s) =>
      consent.test(s) ||
      money.test(s) ||
      access.test(s) ||
      condition.test(s) ||
      (/\blabor\b/i.test(s) && !labor.test(s)) ||
      s.includes('?'),
  );
  return [question, ...keep].join(' ');
}

// A second pass can rephrase a request for the same site visit. Normalize
// only the scheduling language. A different location, deadline, price or
// restriction still generates a separate decision.
function siteRequest(q: string) {
  if (money.test(q)) return q;
  const [lead, ...tail] = q.split(/(?<=\?)\s+/);
  if (consent.test(lead)) return q;
  if (/\b(?:sprinklers?|irrigation|utilities|gas lines?)\b/i.test(lead))
    return q.replace(/\bbe flagged for (?=(?:the |a )?(?:cable|trench|conduit) route\b)/i, 'be marked for ');
  const framing =
    /^When will (?:the builder release the framing|framing be available) (before (?:insulation|drywall|wall closure))(?: and allow a return for finishing|,? and when can we return for trim and testing)\?$/i.exec(
      lead,
    );
  if (framing) {
    return [
      'When can the builder release the framing ' + framing[1] + ' and allow a return for trim and testing?',
      ...tail,
    ].join(' ');
  }
  const plans =
    /^(Can we get (?:the )?(?:revised )?(?:scaled )?)floor (?:plans?, reflected ceiling plan|and ceiling plans) and (?:the )?([^?]+? date) to (.+) before (rough-in|framing|drywall)\?$/i.exec(
      lead,
    );
  if (plans) {
    const action = plans[3];
    return [
      plans[1] + 'floor and ceiling plans and the ' + plans[2] + ' before ' + plans[4] + '?',
      (/reflected ceiling/i.test(lead) ? 'Include the reflected ceiling plan. ' : '') +
        action[0].toUpperCase() +
        action.slice(1) +
        '.',
      ...tail,
    ].join(' ');
  }
  return q;
}

// A correction can ask for the same supplied equipment again, omitting
// the room and the reason for the check. Merge only matching model requests.
// Keep any other dimensions, safety conditions and approval decisions intact.
function suppliedModels(decisions: Set<string>, measurements: Set<string>) {
  const detail =
    /^What are the (?:exact )?model numbers (?:of|for) the existing ((\d{2,3})[ -]inch (?:[\p{L}-]+ ){0,3}(?:TV|television)) and the (?:family|client|owner|customer)['’]s ((?:spare|existing) (?:Apple TV(?: 4K)?|Roku(?: Ultra)?|streaming player)) so the TV mounting and player setup labor can be matched to the supplied equipment\?$/iu;
  const simple =
    /^Which (\d{2,3})[ -]inch (?:TV|television) and (?:the )?((?:spare|existing) (?:Apple TV(?: 4K)?|Roku(?: Ultra)?|streaming player)) models? (?:will|can) (?:the )?(?:family|client|owner|customer|you) (?:supply|provide) for mounting and setup\?$/i;
  const modelCheck =
    'Verify supplied equipment models, mounting compatibility and provisional setup time before approval.';
  const requests = [...decisions, ...measurements];
  const details = requests.map((q) => detail.exec(q)).filter(Boolean);
  if (details.length !== 1) return;
  const full = details[0]!;
  const repeat = requests.find((q) => {
    const brief = simple.exec(q);
    return brief && brief[1] === full[2] && brief[2].toLowerCase() === full[3].toLowerCase();
  });
  if (!repeat) return;
  for (const group of [decisions, measurements]) {
    group.delete(repeat);
    group.delete(full[0]);
  }
  const hold = decisions.delete(modelCheck);
  decisions.add(
    'Confirm the exact models of the existing ' +
      full[1] +
      ' and ' +
      full[3] +
      '. ' +
      (hold
        ? 'Check mount compatibility and provisional setup labor before approval.'
        : 'Check mounting and player setup labor against the supplied models.'),
  );
}

// A model request and the generated move allowance can be the same
// decision. Keep unrelated checks and the original review untouched.
function moveReview(plan: DraftPlan, prompts: string[]) {
  const task = plan.labor.find((l) => l.key === 'task-display-reconnect' && l.hours > 0);
  if (!task?.room || !/^[\p{L} \d-]{1,55}$/u.test(task.room)) return prompts;
  const size = /\b(\d{2})-inch TV\b/.exec(task.description)?.[1];
  if (!size || !/\bFire TV Stick\b/i.test(task.description)) return prompts;
  const check = 'Verify access, supplied models and provisional setup time in ' + task.room + ' before approval.';
  const rows = prompts.filter(
    (q) =>
      /\b(?:model numbers|exact models)\b/i.test(q) &&
      /\bFire (?:TV )?Stick\b/i.test(q) &&
      new RegExp('\\b' + size + '[- ]inch (?:TV|television)\\b', 'i').test(q) &&
      new RegExp('\\b' + task.room + '\\b', 'i').test(q),
  );
  if (!prompts.includes(check) || rows.length !== 1) return prompts;
  const replacement = rows[0] + ' Check access and the ' + task.hours + ' hours already allowed in ' + task.room + '.';
  return prompts.filter((q) => q !== check).map((q) => (q === rows[0] ? replacement : q));
}

// The installation allowance already covers a reconnect. When the sole
// open choice is the player's model, state the allowance once alongside it.
function playerReview(plan: DraftPlan, prompts: string[]) {
  const tasks = plan.labor.filter((t) => t.key === 'task-apple-reconnect' && t.hours > 0);
  if (tasks.length !== 1) return prompts;
  const { room, hours } = tasks[0];
  const check =
    'Verify the supplied Apple TV 4K model, connections and provisional setup time in ' + room + ' before approval.';
  if (!prompts.includes(check) || !/^[\p{L}\d &'’-]{1,70}$/u.test(room)) return prompts;
  const questions = prompts.filter((q) => {
    const model =
      /^(?:what|which) model (?:number|version) is on the (?:owner|client|customer)['’]s (?:existing )?apple tv 4k(?: so the (.+?) installation and setup labor can be matched to the correct version)?\?$/i.exec(
        q,
      );
    return model && (!model[1] || model[1].toLowerCase() === room.toLowerCase());
  });
  if (questions.length > 1) return prompts;
  const minutes = Math.round(hours * 60);
  if (!Number.isFinite(minutes) || minutes < 1) return prompts;
  const reminder =
    'Check the owner’s Apple TV 4K model and connections in ' +
    room +
    '. Confirm that ' +
    minutes +
    (minutes === 1 ? ' minute is' : ' minutes is') +
    ' enough for setup and remote testing.';
  return prompts.filter((q) => q !== questions[0]).map((q) => (q === check ? reminder : q));
}

// Match the full pricing request before decisionText can shorten any
// follow-up. A retained-sources task can also cover a different player pair.
const sourceModels =
  /^(?:Which|What) (?:exact )?(?:turntable|record player) and ((?:(?:one|two|three|four|five|six|[1-9]\d?)[ -]disc (?:CD )?(?:player|changer)|CD (?:player|changer))) model(?:s| numbers) (?:should (?:we use|be used)|are needed) to (?:record|price|estimate|confirm) (?:the )?(?:(?:owner|customer|client)[ -]supplied|existing) (?:connection and )?setup labor in (?:the )?([\p{L}\d &'’-]{1,70})\?/iu;

function retainedSourceReview(plan: DraftPlan, report: EstimateReport, changer: string, location: string) {
  const tasks = plan.labor.filter((t) => t.key === 'task-retained-sources');
  if (tasks.length !== 1) return;
  const { room, description, hours, note } = tasks[0];
  const charged = report.laborTasks?.filter((t) => t.task === description);
  const minutes = Math.round(hours * 60);
  if (
    room.toLowerCase() !== location.toLowerCase() ||
    note ||
    description !== 'Connect both existing players, name their inputs and balance playback levels' ||
    charged?.length !== 1 ||
    charged[0].hours !== hours ||
    charged[0].credit !== 0 ||
    !Number.isSafeInteger(minutes) ||
    minutes < 1 ||
    !(report.hours >= hours && report.rateCents > 0 && report.laborCents > 0) ||
    !report.scope.includes(
      'We’ll check the LINE setting on your turntable and connect it to one amplifier. Your CD player will feed the other.',
    )
  )
    return;
  return (
    'the owner’s turntable and ' +
    changer +
    ' models in ' +
    room +
    ' (' +
    minutes +
    (minutes === 1 ? ' minute' : ' minutes') +
    ' allowed for both setups)'
  );
}

// A correction can repeat the same access question with an additional
// requirement. Retain distinct conditions on both passes.
function mergeDecisions(decisions: Set<string>, entry: Set<string>) {
  const originals = [...decisions, ...entry];
  const rewritten = originals.map(siteRequest);
  const wordings = new Map<string, Set<string>>();
  const topic = (q: string) => q.split('?')[0];
  for (const [i, q] of rewritten.entries()) {
    const variants = wordings.get(topic(q)) ?? new Set<string>();
    variants.add(topic(originals[i]));
    wordings.set(topic(q), variants);
  }
  const requests = rewritten.map((q, i) => (wordings.get(topic(q))!.size > 1 ? q : originals[i]));
  const grouped = new Map<string, Set<string>>();
  for (const q of requests) {
    // A site sample and a physical clearance check are one decision when
    // repeated across correction passes. Keep all conditions and exceptions.
    if (
      /\bfabric\b/i.test(q) &&
      /\bfinish\b/i.test(q) &&
      /\b(?:recess|trim)\w*\b/i.test(q) &&
      /\b(?:rod|drapery|curtain)\b/i.test(q) &&
      !money.test(q) &&
      !consent.test(q) &&
      !/\d|\b(?:if|unless|except|different|separate|motor|bracket)\b/i.test(q)
    ) {
      grouped.set(
        'Confirm shade fabric and finish from samples, then check the recess and trim against the drapery hardware.',
        new Set(),
      );
      continue;
    }
    const lead = q.match(/^([^?]{25,}?)\?(?:\s+|$)/)?.[1];
    if (lead && entry.has(q) && q === lead + '?' && requests.some((other) => other.startsWith(lead + ' for ')))
      continue;
    const question = lead ? lead + '?' : q;
    const details = grouped.get(question) ?? new Set<string>();
    const detail = q.slice(question.length).trim();
    if (detail) details.add(detail);
    grouped.set(question, details);
  }
  return [...grouped].flatMap(([question, details]) => {
    if (details.size > 1) {
      for (const note of details) {
        if (
          note.startsWith('Confirm locations and measure ') &&
          [...details].some((d) => /Confirm the [^.]+ locations\./.test(d))
        ) {
          details.delete(note);
          details.add(note.replace(/^Confirm locations and measure /, 'Measure '));
        }
        const supplied = /^Confirm the builder's (.+) before pulling\.$/.exec(note);
        if (supplied && details.has('Confirm the approved ' + supplied[1] + '.')) {
          details.delete(note);
          details.delete('Confirm the approved ' + supplied[1] + '.');
          details.add('Confirm the builder’s approved ' + supplied[1] + ' before pulling.');
        }
      }
    }
    const together = [question, ...details].join(' ');
    return together.length <= 300 || details.size < 2 ? [together] : [...details].map((s) => question + ' ' + s);
  });
}

// A pending search can refer to items already on the estimate in a bulk
// unit. Prompt a comparison, never assume equivalence or clear the hold.
function possibleOverlap(report: EstimateReport, pending: Set<string>) {
  const compare = new Set<string>();
  for (const request of pending) {
    const jacks = /\bcat[ -]?6\b/i.test(request) && /\bjacks?\b/i.test(request);
    const gauge = /\b(1[246]\/[24])\b/.exec(request)?.[1];
    const burial = gauge && /\bdirect[ -]burial\b/i.test(request) && /\bspeaker\b/i.test(request);
    if (!jacks && !burial) continue;
    for (const item of report.items) {
      if (!(item.equipmentCents > 0 && item.quantity > 0)) continue;
      if (
        jacks &&
        /\bcat[ -]?6\b/i.test(item.name) &&
        /\bjacks?\b/i.test(item.name) &&
        /\b\d+[ -]pack\b/i.test(item.name)
      )
        compare.add('jack pack');
      if (
        burial &&
        gauge &&
        /\b(1[246]\/[24])\b/.exec(item.name)?.[1] === gauge &&
        /\bdirect[ -]burial\b/i.test(item.name) &&
        /\bspeaker\b/i.test(item.name) &&
        /\b(?:roll|spool|\d+ (?:ft|feet))\b/i.test(item.name)
      )
        compare.add('speaker wire roll');
    }
  }
  return compare.size
    ? 'Check the type and quantity in the priced ' + list.format(compare) + ' before adding materials.'
    : '';
}

// A priced pair may already cover a search expressed as two singles. Do
// not equate the model numbers, close the search or add another pair.
function speakerPackChecks(report: EstimateReport) {
  const prompts = new Set<string>();
  for (const product of report.pendingProducts ?? []) {
    if (!product.room?.trim() || product.quantity !== 2) continue;
    const speaker = /^Origin Acoustics Composer C(?:IW)?(\d{2,3}) in[ -]wall speakers?$/i.exec(product.name);
    if (!speaker) continue;
    const sku = 'CIW' + speaker[1];
    const pair = report.items.find(
      (item) =>
        item.sku.toUpperCase() === sku &&
        item.room.trim().toLowerCase() === product.room!.trim().toLowerCase() &&
        !item.clientSupplied &&
        item.equipmentCents > 0 &&
        item.quantity === 1 &&
        /\bOrigin Acoustics Composer in[ -]wall speakers?\b.*\bpair\b/i.test(item.name),
    );
    if (pair)
      prompts.add(
        'Check whether the priced ' +
          sku +
          ' pair in ' +
          pair.room +
          ' covers the two pending in-wall speakers before sourcing another pair.',
      );
  }
  return [...prompts];
}

// A length may be described in meters and sold in feet. A similar cable is
// worth checking before ordering, but length alone cannot confirm its ends.
function interconnectChecks(report: EstimateReport) {
  const meters = (text: string) => {
    const length = /\b(\d{1,3}(?:\.\d{1,2})?)\s*(m|meters?|metres?|ft|feet|foot)\b/i.exec(text);
    if (!length) return 0;
    return Number(length[1]) * (/^m/i.test(length[2]) ? 1 : 0.3048);
  };
  const messages = new Set<string>();
  for (const request of report.pendingProducts ?? []) {
    if (!request.room || !request.quantity) continue;
    const type = /\b(RCA|XLR|HDMI)\b/i.exec(request.query)?.[1].toUpperCase();
    const size = meters(request.query);
    if (!type || !size || !/\b(?:lead|cable|cord)s?\b/i.test(request.query)) continue;
    const same = report.items.filter(
      (item) =>
        item.equipmentCents > 0 &&
        !item.clientSupplied &&
        item.room.trim().toLowerCase() === request.room!.trim().toLowerCase() &&
        item.quantity === request.quantity &&
        new RegExp('\\b' + type + '\\b', 'i').test(item.name) &&
        /\b(?:lead|cable|cord)s?\b/i.test(item.name) &&
        !/\b(?:adapter|extender|converter|spool|reel)\b/i.test(item.name) &&
        Math.abs(meters(item.name) - size) <= 0.02,
    );
    if (same.length === 1)
      messages.add(
        'Check the length and connectors on the priced ' +
          type +
          ' cable in ' +
          same[0].room +
          ' before adding another.',
      );
  }
  return [...messages];
}

// Group short repeated findings, breaking only between complete issues.
function warningLines(topics: Set<string>) {
  const lines: string[] = [];
  let batch: string[] = [];
  for (const topic of topics) {
    if (batch.length && list.format([...batch, topic]).length > 180) {
      lines.push('Critical · Verify ' + list.format(batch) + '.');
      batch = [];
    }
    batch.push(topic);
  }
  if (batch.length) lines.push('Critical · Verify ' + list.format(batch) + '.');
  return lines;
}

function named(items: Set<string>, plural: string) {
  const names = list.format(items);
  return names.length > 115 && items.size > 1 ? items.size + ' ' + plural + ' in the estimate' : names;
}

// Report amounts already include quantity. Count each priced stock line once,
// even when several rooms or technical checks refer to the same rolls.
function wireStockReview(report: EstimateReport, text: string, subtotalLimit: number) {
  const stockUnit =
    /\b(?:bulk|spools?|rolls?|reels?|drums?|(?:pull|cable|wire|cat ?[5-8][ea]?)[ (–-]+box(?:es)?|(?:250|500|1,?000)[ -]?(?:ft|feet|foot))\b/i;
  const cutUnit = /(?:\b(?:per|by the)[ -]+|\/\s*)(?:foot|ft)\b|\bcut[ -]to[ -]length\b/i;
  let cents = 0;
  for (const { name, quantity, clientSupplied, equipmentCents } of report.items) {
    if (clientSupplied || !Number.isFinite(quantity) || quantity <= 0) continue;
    if (!Number.isSafeInteger(equipmentCents) || equipmentCents <= 0) continue;
    if (!stockUnit.test(name) || cutUnit.test(name) || !bulkWire({ name, quantity, category: '' })) continue;
    cents += equipmentCents;
  }
  if (!cents) return text;
  const check = text + ' Check cut footage vs. full rolls';
  const budget = ' (' + formatCents(cents) + ' in bulk wire).';
  return check + (Number.isSafeInteger(cents) && check.length + budget.length <= subtotalLimit ? budget : '.');
}

// A handoff check is appropriate only when every route is explicitly
// supplied by others. Any unknown or billable route keeps the original hold.
function wiringHandoff(plan: DraftPlan) {
  const routes = plan.prewire ?? [];
  if (
    !routes.length ||
    routes.some(
      (r) =>
        r.status !== 'others' ||
        r.provisional ||
        r.cuts ||
        r.transition ||
        r.access === 'blocked' ||
        !r.room ||
        !r.evidence,
    )
  )
    return '';
  const runs = routes.every((r) => r.locations && r.cablesPerLocation)
    ? routes.reduce((n, r) => n + r.locations! * r.cablesPerLocation!, 0)
    : 0;
  const counts = runs ? 'the ' + runs + ' cable run' + (runs === 1 ? '' : 's') : 'cable counts by location';
  return counts + ', site access and handoff tests with the separate installer';
}

/**
 * Private owner summary only. Keep the full review, completeness and engineering
 * findings on the report. Never use a shorter list to infer readiness or pricing.
 */
export function ownerConfirmations(plan: DraftPlan, report: EstimateReport, allReview: string[], suppliedJob=false): string[] {
  const completeness = report.completeness;
  const holds = new Set(completeness?.blockers ?? []);
  const review = new Set([...holds, ...allReview]);
  const warnings = new Set(
    [
      ...(report.gaps ?? []).filter((g) => g.critical).map((g) => g.question),
      ...report.engineering.findings.filter((q) => critical.test(q)),
      ...[...review].filter((q) => critical.test(q)),
    ].map((q) => q.replace(critical, '').trim()),
  );
  const checks = new Set(report.checks);
  const decisions = new Set<string>();
  const criticalTopics = new Set<string>();
  const result = new Set<string>();
  const beforePresenting = new Set<string>();
  const margins = new Set<string>();
  const pendingRows = report.pendingProducts ?? plan.pendingProducts ?? [];
  const pending = new Set(pendingRows.map((p) => p.name || p.query));
  const equipment = new Set<string>();
  const measurements = new Set<string>();
  const entry = new Set<string>();
  let wiring = '';
  let plans = '';
  let engineering = report.engineering.status !== 'completed';
  let unpriced = false;
  let detail = false;
  const laborOnly = 'Labor only. Confirm who supplies equipment and materials before quoting.';
  const ownedVisit = verifiedOwnedPlayerVisit(plan, report.hours) || suppliedJob;
  const wireOnly =
    !plan.lines.length &&
    report.hours > 0 &&
    !!completeness?.wiring?.runs &&
    review.has(laborOnly) &&
    warnings.has(noSelectedEquipment);
  // The design compiler emits these reminders only for retained equipment
  // or separate suppliers. Neither establishes a verified model or capacity.
  const supplied = new Set<string>();
  for (const item of review) {
    const match =
      /^Verify existing or separately supplied (switch|recorder) in .+ and any contracted installation labor\.$/.exec(
        item,
      );
    if (match) supplied.add(match[1]);
  }

  for (const q of warnings) {
    if (ownedVisit && q === noSelectedEquipment) continue;
    if (wireOnly && q === noSelectedEquipment) {
      result.add(
        'Critical · Labor only. Confirm who supplies materials for the wiring, add missing items and verify the existing equipment.',
      );
      continue;
    }
    const topic = recurringWarning(q, supplied);
    if (topic) criticalTopics.add(topic);
    else result.add('Critical · ' + q);
  }
  const lines = warningLines(criticalTopics);
  const technical = lines.pop() ?? '';
  for (const line of lines) result.add(line);

  // Only include checks supplied in allReview. The report may also carry
  // private site lookup notes and links, which stay on the report.
  for (const raw of review) {
    const text = raw.replace(critical, '').trim();
    if (!text || warnings.has(text)) continue;
    const q = text.replace(design, '');
    if (wireOnly && q === laborOnly) continue;
    // A verified split visit with an explicit separate line answers this
    // base/option count question. Preserve it in technicalReview for audit.
    if (suppliedJob && plan.laborOption && plan.labor.some(l=>l.key==='task-owned-network' && l.hours>0) &&
      /^does the labor-only estimate count\b/i.test(q) && /\bcrew hours\b.*\bpriced separately\?$/i.test(q)) continue;
    if (labor.test(q) && !holds.has(raw) && !routine.test(q)) {
      beforePresenting.add(/\b(?:owner|client|customer)\b/i.test(q) ? 'labor on client equipment' : 'labor coverage');
    }
    const routes =
      /^(Wiring incomplete|Confirm provisional wiring allowance)( in .+)?\. Confirm who pulls each route, locations, cables per location and access\.$/.exec(
        q,
      );
    const sources = sourceModels.exec(q);
    if (routes) {
      wiring = (routes[1].includes('provisional') ? 'Provisional wiring' : 'Wiring') + (routes[2] ?? '');
    } else if (q.startsWith('Reconcile unpriced wiring')) {
      unpriced = true;
    } else if (wiringReminder.test(q)) {
      const reuse = plan.prewire?.length && plan.prewire.every((r) => r.status === 'reuse' || r.status === 'others');
      if (!reuse || completeness?.wiring?.unresolved || completeness?.wiring?.runs) wiring ||= 'Wiring';
      else detail = true;
    } else if (/^(?:Attach the current scaled floor plans|Provide a floor plan or approximate home size)/.test(q)) {
      plans = q.startsWith('Attach') ? 'scaled plans' : 'a floor plan or size and route sketch';
    } else if (q.startsWith('Confirm outstanding equipment for ') && q.includes(' · ')) {
      for (const name of q.split(' · ').slice(1)) {
        if (!report.pendingProducts?.some((p) => p.query === name && pending.has(p.name))) pending.add(name);
      }
    } else if (q.startsWith('Review omitted equipment, evidence and quantity in ')) {
      equipment.add(q.replace('Review omitted equipment, evidence and quantity in ', '').replace(/\.$/, ''));
    } else if (q.startsWith('Match or remove pending equipment ') && pending.size) {
      continue;
    } else if (q === 'Confirm whether this is new construction before presenting the payment schedule.') {
      if (!plan.constructionType && !report.commercial?.construction)
        beforePresenting.add('whether new construction terms apply');
    } else if (
      q === 'No confirmed tax jurisdiction. Review tax before presentation.' ||
      q === 'Verify site jurisdiction and equipment tax before presentation.'
    ) {
      beforePresenting.add('tax jurisdiction');
    } else if (q.startsWith('Verify catalog margin for ')) {
      margins.add(q.replace('Verify catalog margin for ', '').replace(/\.$/, ''));
    } else if (/^(?:Engineering requires review \(|No cited online product evidence\.)/.test(q)) {
      engineering = true;
    } else if (checks.has(raw)) {
      // Pricing exceptions and customer/site conflicts always need a decision.
      decisions.add(q);
    } else if (sources) {
      const models =
        q === sources[0] &&
        !holds.has(raw) &&
        ![...review].some((other) => other !== raw && other.startsWith(q)) &&
        retainedSourceReview(plan, report, sources[1], sources[2]);
      if (models) beforePresenting.add(models);
      else decisions.add(q);
    } else if (routine.test(q)) {
      detail = true;
    } else if (
      money.test(q) ||
      /\b(?:bill cut cable|billing unit|before charging for)\b/i.test(q) ||
      consent.test(q) ||
      /^(?:Missing (?:equipment|products?)|No verified items|Labor only)\b/i.test(q)
    ) {
      decisions.add(decisionText(q));
    } else if (
      access.test(q) &&
      !/\b(?:power|connector|outlet) access\b/i.test(q) &&
      (!site.test(q) || access.test(q.split('?')[0]) || /\b(?:access to|access window|site access|locked)\b/i.test(q))
    ) {
      entry.add(decisionText(q));
    } else if (design.test(text) || report.gaps?.some((g) => g.question === text)) {
      detail = true;
    } else if (holds.has(raw)) {
      decisions.add(q);
    } else if (/\b(?:owner|customer|client)\b.*\b(?:want|prefer|choose|allow)\w*\b/i.test(q)) {
      decisions.add(decisionText(q));
    } else if (labor.test(q)) {
      continue;
    } else if (
      /\b(?:shortcut|preset|playlist|favou?rite)s?\b/i.test(q) &&
      /\b(?:stations?|music|playlist|channels?)\b/i.test(q)
    ) {
      // Keep programming preferences in the full handoff notes.
      detail = true;
    } else if (site.test(q) && q.includes('?')) {
      measurements.add(decisionText(q));
    } else if (choice.test(q)) {
      decisions.add(decisionText(q));
    } else {
      detail = true;
    }
  }

  const products = [...speakerPackChecks(report), ...interconnectChecks(report)];
  const overlap = possibleOverlap(report, pending);
  if (overlap) products.push(overlap);
  if (pending.size) {
    // A single model may still need a different decision in each room.
    // Preserve additional outstanding names from the full review as well.
    const names = new Set(pendingRows.map(p => p.name || p.query));
    let description = named(pending, 'pending products');
    if (pendingRows.some(p => p.room || p.quantity) || pendingRows.length > names.size) {
      const rows = pendingRows.map(p =>
        (p.quantity ? p.quantity + ' × ' : '') + (p.name || p.query) + (p.room ? ' in ' + p.room : ''));
      rows.push(...[...pending].filter(n => !names.has(n)));
      const detail = list.format(rows);
      if (detail.length <= 115) description = detail;
      else if (pendingRows.length > names.size) description = rows.length + ' pending requests in the estimate';
    }
    products.push(
      outstandingAmplification(plan)
        ? 'Verify and price compatible amplification before offering the outdoor system. Pending equipment includes ' +
            description +
            '.'
        : 'Verify the exact product, availability and price for ' + description + '.',
    );
  }
  if (equipment.size) products.push('Check omissions in ' + named(equipment, 'omitted lines') + '.');
  const productReview = products.join(' ');
  suppliedModels(decisions, measurements);
  const requests = playerReview(plan, moveReview(plan, mergeDecisions(decisions, entry)));
  if (plans && requests.some((q) => /\b(?:floor|scaled)\b.*\bplans?\b/i.test(q))) plans = '';
  let routes = '';
  let checkStock = false;
  const handoff =
    (wiring ||
      [...review].some(
        (q) => wiringReminder.test(q) || /^Verify existing or separately supplied dataWire in /.test(q),
      )) &&
    !unpriced &&
    !completeness?.wiring?.runs &&
    !wiring.startsWith('Provisional') &&
    wiringHandoff(plan);
  if (handoff) {
    routes = (wiring || 'Wiring by others') + ' · Confirm ' + (plans ? plans + ' and ' : '') + handoff + '.';
  } else if (wiring || unpriced || plans) {
    const label = unpriced ? 'Unpriced wiring' + wiring.replace(/^(?:Provisional wiring|Wiring)/, '') : wiring;
    const pull=report.laborTasks?.find(t=>t.newRuns && t.hours>0 && !t.provisionalRuns);
    const agreedCount=pull?.newRuns && pull.newRuns===completeness?.wiring?.runs &&
      !unpriced && !completeness.wiring.unresolved && !wiring.startsWith('Provisional') &&
      plan.prewire?.every(r=>['reuse','new','others'].includes(r.status) && !r.provisional && r.endpoint==='data') &&
      plan.prewire.filter(r=>r.status==='new').reduce((n,r)=>n+(r.locations??0)*(r.cablesPerLocation??0),0)===pull.newRuns &&
      (suppliedJob||/Installer schedule for separate pulls/.test(pull.basis) ||
       plan.pendingProducts?.some(p=>p.name==='Individual data jack'));
    const routeChecks=agreedCount ? ['access', 'measured lengths for '+pull!.newRuns+' agreed run'+(pull!.newRuns===1?'':'s')] :
       ['access', 'cable counts', 'who pulls each run'];
    const allowance = report.laborTasks?.filter(t => t.newRuns);
    const task = allowance?.length === 1 ? allowance[0] : undefined;
    const summary = completeness?.wiring;
    const runs = task?.newRuns;
    const budget = !unpriced && wiring.startsWith('Provisional') && task && runs &&
      runs === task.provisionalRuns && runs === summary?.runs && runs === summary.provisionalRuns &&
      task.hours === summary.crewHours && task.hours > 0 && task.credit === 0
      ? runs + (runs === 1 ? ' run' : ' runs') + ' and ' + task.hours +
        (task.hours === 1 ? ' crew hour' : ' crew hours') + ' allowed. '
      : '';
    const scope = [plans, ...(wiring || unpriced ? routeChecks : [])].filter(
      Boolean,
    );
    routes = (label ? label + ' · ' : '') + budget + 'Confirm ' + list.format(scope) + '.';
    // A priced lead does not establish that its installation was allowed.
    // Keep the route review, and point out a concrete gap on that line.
    const missingTime = report.items.filter(item =>
      !item.clientSupplied && item.equipmentCents > 0 && item.installMinutes === 0 && !item.hours &&
      /\bin[ -]wall hdmi\b/i.test(item.name) && /\bcable\b/i.test(item.name) &&
      plan.prewire?.some(r => r.status === 'unknown' && r.endpoint === 'display' && r.room === item.room));
    if (wiring && !unpriced && !plans && !completeness?.wiring?.runs && missingTime.length === 1)
      routes += ' The in-wall HDMI line has no installation time. Check that pulling and testing it are covered.';
    // A confirmed multi-input setup may only need verification of the
    // installed paths. Retain the wiring hold without assuming a new pull.
    const video = plan.labor.find((t) => t.key === 'task-video-inputs' && t.hours > 0);
    if (
      video?.room &&
      wiring &&
      !unpriced &&
      !plans &&
      !wiring.startsWith('Provisional') &&
      !completeness?.wiring?.runs &&
      !completeness?.wiring?.bulkCable &&
      plan.prewire?.length &&
      plan.prewire.every(
        (r) =>
          r.room === video.room &&
          (r.endpoint === 'display' || r.endpoint === 'data') &&
          (r.status === 'unknown' || r.status === 'reuse') &&
          !r.cuts &&
          !r.transition &&
          !r.provisional &&
          r.access !== 'blocked',
      )
    ) {
      const lesson = plan.labor.some((t) => t.key === 'task-video-training' && t.hours > 0 && t.room === video.room);
      routes =
        label +
        ' · Check access, cable counts and connections for each input. Verify ' +
        (lesson ? 'setup and practice time' : 'setup time') +
        ' and who handles any new runs.';
    }
    checkStock =
      !!wiring &&
      !!completeness?.wiring?.bulkCable &&
      (wiring.startsWith('Provisional') ||
        (completeness.wiring.provisionalRuns ?? 0) > 0 ||
        [...review].some(
          (q) =>
            q.startsWith('Confirm provisional network wiring.') ||
            q.includes('Stock quantity is a provisional minimum.'),
        )) &&
      ![...requests, ...warnings].some((q) => /\bcut footage\b.*\b(?:whole|full) rolls?\b/i.test(q));
  }

  if (technical && productReview && technical.length + productReview.length < 150) {
    result.add(technical + ' ' + productReview);
  } else if (routes && /\b(?:wiring|patch panel|cable)\b/i.test(technical) && technical.length + routes.length < 200) {
    const combined = technical + ' ' + routes;
    result.add(checkStock ? wireStockReview(report, combined, 200) : combined);
    routes = '';
    if (productReview) result.add(productReview);
  } else {
    if (technical) result.add(technical);
    if (productReview) result.add(productReview);
  }
  if (routes) result.add(checkStock ? wireStockReview(report, routes, 300) : routes);
  for (const q of requests) result.add(q);
  if (measurements.size && !requests.some((q) => site.test(q) || access.test(q) || /before drilling/i.test(q))) {
    // A measured fit check is more useful than another general design reminder.
    const questions = [...measurements];
    result.add(questions.find((q) => /\d|\bmeasure|\bclearance/i.test(q)) ?? questions[0]);
  }
  if (margins.size) beforePresenting.add('margin on ' + named(margins, 'catalog items'));
  if (engineering || detail || warnings.size || measurements.size > 1)
    beforePresenting.add('engineering details in the estimate');
  const incomplete = completeness?.status === 'incomplete';
  if (beforePresenting.size || incomplete) {
    const verify = beforePresenting.size ? 'Verify ' + list.format(beforePresenting) : 'Resolve all blockers';
    result.add((incomplete ? 'Incomplete estimate · ' : '') + verify + ' before presenting.');
  }
  return [...result];
}
