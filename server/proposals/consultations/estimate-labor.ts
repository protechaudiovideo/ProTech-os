// Local planning allowances in crew hours, never technician timecards or dollars.
// The task floors are provisional estimates, not company-approved production rates.
import {buildsRack} from './installation-rack';
import { deviceDefaults, unpricedDeviceMinutes } from '@shared/proposals/device-labor';
import {
  bulkWire,
  networkCable as cable,
  cameraEndpoint,
  networkFamily,
  networkStock,
  plannedRoutes,
  prewireAllowance,
  routeDemand,
  roomKey,
  shadeCable,
} from './prewire';
import { burialEstimate, installationLabor } from './installation-labor';
import { ownedSetup } from './owned-setup';
import { applyBundledLabor, isBundledAccessory } from './standards-checks';
import { applyPrewireScope, reconcileWiringScope } from './prewire-scope';
import type { EstimateHistory } from '@shared/estimating';
import { laborHundredths } from '@shared/proposals/money';
import { hasWirePackage } from '@shared/proposals/bulk-wire';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';

type Part = Pick<DraftLine, 'name' | 'category' | 'quantity'> & Partial<Pick<DraftLine, 'sku' | 'model'>>;
type Task = { task: string; hours: number; credit: number; basis: string; newRuns?: number; provisionalRuns?: number };
const round = (hours: number) => Math.round(hours * 100) / 100;
const total = (parts: Part[]) => parts.reduce((n, p) => n + p.quantity, 0);
const allowance = (parts: DraftLine[]) =>
  parts.reduce((h, l) => h + laborHundredths(l.quantity, l.laborHoursPerUnit), 0) / 100;

// Keep the larger of each individual installation allowance and its
// family minimum. A complex switch cannot cover an unpriced AP elsewhere.
type CreditByRoom = Map<string, number>;
type ScopeCredit = (description: string) => CreditByRoom | undefined;
function deviceLabor(
  parts: DraftLine[],
  floor: (line: DraftLine) => number,
  scopes: [RegExp, (line: DraftLine) => boolean][] = [],
) {
  const byRoom = new Map<string, number>();
  const groups = scopes.map(([pattern, applies]) => ({ pattern, applies, budget: new Map<string, number>() }));
  let target = 0;
  for (const line of parts) {
    const catalog = allowance([line]);
    // Once a specific model is timed the family estimate is a fallback only.
    const minimum = line.deviceLabor && catalog > 0 ? catalog : laborHundredths(line.quantity, floor(line)) / 100;
    const remaining = Math.max(0, round(minimum - catalog));
    const key = roomKey(line.room);
    byRoom.set(key, (byRoom.get(key) ?? 0) + remaining);
    for (const { applies, budget } of groups)
      if (applies(line)) budget.set(key, (budget.get(key) ?? 0) + remaining);
    target += catalog + remaining;
  }
  const scoped: ScopeCredit = (description) => {
    const specific = groups.filter(({ pattern }) => pattern.test(description));
    return specific.length === 1 ? specific[0].budget : undefined;
  };
  return { target: round(target), byRoom, scoped };
}

// Use a credit at most once. A location-specific task cannot pay for work
// elsewhere, even if both tasks will be sold as one combined allowance.
function spend(remaining: CreditByRoom, area: string, hours: number, scope?: CreditByRoom) {
  let left = hours;
  for (const key of area ? [area] : remaining.keys()) {
    const used = Math.min(remaining.get(key) ?? 0, scope ? scope.get(key) ?? 0 : left, left);
    if (!used) continue;
    remaining.set(key, round(remaining.get(key)! - used));
    if (scope) scope.set(key, round(scope.get(key)! - used));
    left = round(left - used);
    if (!left) break;
  }
  return round(hours - left);
}

// Newly selected catalog stock carries no labor. This happens on the
// independent draft copy, before any one-off reviewed allowances exist.
export function prepareCatalogLabor(plan: DraftPlan, transcript = '') {
  // A placeholder on every patch lead adds real hours on a large order.
  // Clear it for delivery-only items without altering old reviewed drafts.
  const excluded = plan.lines.some((l) => l.laborHoursPerUnit === 0.01)
    ? installationWork(plan, transcript).excluded : undefined;
  for (const line of plan.lines) {
    if (bulkWire(line) || excluded?.has(line)) line.laborHoursPerUnit = 0;
    else if (!line.laborHoursPerUnit) {
      const provisional = unpricedDeviceMinutes(line);
      if (provisional) line.laborHoursPerUnit = round((provisional[0] + provisional[1]) / 60);
    }
    if (line.laborHoursPerUnit > 0.01) {
      const split = deviceDefaults(line, line.laborHoursPerUnit);
      if (split) line.deviceLabor = split;
    }
  }
}

const terminations = /\b(?:keystone|jack|termination|patch panel|connector)s?\b/i;
const passive =
  /\b(?:mount|adapter|bracket|cover|enclosure|housing|injector|license|shelf|plate|case|panel|cable|cord)s?\b/i;
// These assemblies have been sold with installation, but the archived times
// are too sparse to assign a rate. Match old catalog identifiers as well as
// today's names. Only explicit work on the same assembly can cover the hold.
const checkInstall = [
  { product: /\bpowerg (?:wireless )?(?:magnetic )?contacts?\b/i, work: /\bcontacts?\b/i },
  { product: /\b(?:5800rp|(?:wireless )?alarm repeaters?)\b/i, work: /\b(?:5800rp|repeaters?)\b/i },
  { product: /\b(?:ring retrofit kit|retrofit kit with (?:five|5)[ -]piece alarm bundle)\b/i, work: /\bretrofit (?:kits?|bundles?|alarm)|(?:ring|alarm) retrofit\b/i },
  { product: /\bgolf (?:room|simulator) kits?\b/i, work: /\bgolf (?:room|simulator) (?:kits?|enclosures?)\b/i },
];
const coverageSuffix = '. Verify included installation, programming and final tests before presenting. No additional labor was assumed.';
const deliveryOnly = /\b(?:delivery|deliver|drop[ -]?off)[ -]only\b/i;

// A delivery in one room must not excuse installation elsewhere. This is
// only used for the review prompt and cannot change any quoted hours.
function deliveryForReview(line: DraftLine, work: RegExp, rooms: string[], source: string) {
  if (deliveryOnly.test(line.note)) return true;
  if (!deliveryOnly.test(source) && !supplyOnly.test(source)) return false;
  return source.split(/[.!;\n]|\bbut\b/i).some((s) => {
    if (/\?|\b(?:not|maybe|if|might|instead|cancel|scratch)\b/i.test(s)) return false;
    if (!deliveryOnly.test(s) && !supplyOnly.test(s)) return false;
    if (/^(?:delivery|deliver|drop[ -]?off)[ -]only$/i.test(s.replace(/^.*?:\s*/, '').trim())) return true;
    if (!work.test(s)) return false;
    const local = rooms.map(roomKey).filter((r) => r && (' ' + roomKey(s) + ' ').includes(' ' + r + ' '));
    return !local.length || local.includes(roomKey(line.room));
  });
}
const wireTask = /\b(?:wir(?:e|ing)|pre[ -]?wir\w*|cables?|cabling|drops?|terminat\w*)\b/i;
const dataFinishOnly = (description: string) =>
  /\b(?:cat\s*[5-8][ae]?|keystone|patch panel|rj-?45|ethernet|data|network)\b/i.test(description) &&
  /\b(?:terminat\w*|punch[ -]?down|jacks?|keystones?)\b/i.test(description) &&
  !/\b(?:runs?|pull\w*|drops?|rout\w*|pre[ -]?wir\w*)\b/i.test(description);

const openingWork = /\baccess (?:cuts?|openings?|holes?)\b/i;
// A separately sold trim visit or documentation task can cover only
// the stated work. Keep the pull, initial access and paid jacks separate.
function priorStageWork(
  wiring: ReturnType<typeof prewireAllowance>,
  manual: Set<DraftPlan['labor'][number]>,
) {
  const { returns, records } = wiring.staged;
  if (!returns.size && !wiring.openings.size) return 0;
  let credit = 0;
  for (const line of [...manual].sort((a, b) => Number(!!b.room) - Number(!!a.room))) {
    const text = line.description;
    if (/\b(?:routing|runs?|pull\w*|camera|speaker|display|television|programming|access points?)\b/i.test(text))
      continue;
    const trim = /\b(?:trim (?:visit|trip)|(?:network|data|cable|wiring|cat ?6) trim|return\b.{0,50}\b(?:trim|plates?|jacks?|terminat\w*))\b/i.test(text);
    const record = /\b(?:measured (?:location )?(?:records?|photos?)|(?:wire|location|cable|wiring) (?:photos?|documentation)|concealed records?)\b/i.test(text);
    const opening = wiring.openings.size > 0 && openingWork.test(text);
    if (!trim && !record && !opening) continue;
    const area = roomKey(line.room);
    if (area && !wiring.byRoom.has(area) && wiring.byRoom.has('')) continue;
    let left = line.hours;
    if (opening) left -= spend(wiring.byRoom, area, left, wiring.openings);
    if (record) left -= spend(wiring.byRoom, area, left, records);
    if (trim) left -= spend(wiring.byRoom, area, left, returns);
    if (trim && /\b(?:terminat\w*|punch[ -]?down)\b/i.test(text))
      left -= spend(wiring.byRoom, area, left, wiring.dataFinishes);
    credit += line.hours - left;
    manual.delete(line);
  }
  return round(credit);
}

const accessPoint = (line: Part) =>
  /\b(?:access points?|waps?|aps?|(?:unifi|ubiquiti) (?:u[67]|e7)\b|AN-\d+-AP-)\b/i.test(line.name) ||
  networkFamily(line) === 'access point';
export function networkWork<T extends Part>(parts: T[]) {
  const bulk = parts.filter(networkStock);
  const endpoints = parts.filter(
    (l) =>
      !passive.test(l.name.split(/\s+with\s+/i)[0]) &&
      !/\b(?:injector|skin|sleeve|repeater|extender|junction box|housing|switch|fixture|arm|shroud|protector|shield|license|cable|poe adapter|hardware|service|subscription|warranty|spare|mounting kit)s?\b/i.test(
        l.name.split(/\s+with\s+/i)[0],
      ) &&
      (accessPoint(l) ||
        (cameraEndpoint(l) &&
          // A wired doorbell may use only the existing low-voltage transformer.
          (!/\bdoorbells?\b/i.test(l.name) || /\b(?:poe|ethernet)\b/i.test(l.name)) &&
          (networkFamily(l) === 'camera' || /\b(?:poe|ip|wired|ethernet|(?:unifi|ubiquiti) g[3-9] (?:pro )?(?:turret|dome|bullet|flex|entry|180))\b/i.test(
            l.name + ' ' + l.category,
          )) &&
          !/\b(?:battery|wi[ -]?fi|wireless)\b/i.test(l.name))),
  );
  return { bulk, endpoints, runs: total(endpoints) };
}

// Use only identifiable cabling work. Never attribute a project's entire time or
// a technician's recorded hours to one installation activity.
export function historicalWiringRate(
  lines: (Part & { laborHours: number })[],
  labor: { name: string; quantity: number }[],
) {
  const { bulk, runs } = networkWork(lines);
  if (
    !runs ||
    !bulk.length ||
    lines.some((l) => /\b(?:speaker|display|television|projector|wall outlet|data drop)s?\b/i.test(l.name))
  )
    return null;
  // Do not learn from a stock quantity multiplied by catalog labor. Even
  // separate cabling hours may only be a remainder after that credit.
  if (bulk.some((l) => l.laborHours > 0.01)) return null;
  const tagged = labor.filter((l) => wireTask.test(l.name) && cable.test(l.name));
  if (tagged.length !== 1 ||
    !/\b(?:runs?|pull(?:s|ing)?|drops?|routing|cabling|(?:pre[ -]?)?wiring|pre[ -]?wire)\b/i.test(tagged[0].name) ||
    /\b(?:service|repair|troubleshoot\w*|programming|training|speaker|alarm)\b/i.test(tagged[0].name))
    return null;
  const hours = tagged[0].quantity;
  const rate = hours / runs;
  return rate >= 0.25 && rate <= 3 ? round(rate) : null;
}

const tasks = {
  cable: 'Prewire routing, termination, labeling and testing',
  rack: 'Equipment rack assembly and organization',
  network: 'Network installation, configuration and coverage checks',
  alarm: 'Alarm installation, programming and functional testing',
  camera: 'Camera setup and verification',
  av: 'Display mounting and setup',
} as const;

const supplyOnly =
  /\b(?:supply[ -]only|equipment[ -]only|no installation|installation (?:by others|excluded|not included)|no labor)\b/i;
const prewireOnly = /\b(?:pre[ -]?wir\w*|rough[ -]?in|wiring|cabling)[ -]only\b/i;
const wiringPart = (l: DraftLine) =>
  bulkWire(l) ||
  terminations.test(l.name) ||
  /\b(?:wall plate|blank cover|low[ -]voltage bracket|brush plate|back box|mud ring)s?\b/i.test(l.name);
const lineFamilies = [
  /\b(?:tv|television|display|projector)s?\b/i,
  /\b(?:access points?|w?aps?)\b/i,
  /\b(?:camera|turret)s?\b/i,
  /\bdoorbells?\b/i,
  /\b(?:router|gateway)s?\b/i,
  /\bswitch(?:es)?\b/i,
  /\b(?:alarm|intrusion|proseries|proa7\w*)\b/i,
  /\b(?:speakers?|soundbars?)\b/i,
  /\b(?:shades?|blinds?)\b/i,
];

// A local delivery or rough-in exception cannot turn an otherwise installed
// project into a parts order. Explicit wire routes are separate from devices.
export function installationWork(plan: DraftPlan, transcript: string) {
  const supplyLines = new Set(plan.lines.filter((l) =>
    supplyOnly.test(l.note) || supplyOnly.test(l.name) ||
    /\b(?:shelf spare|sealed spare|spare for stock|spare only|leave (?:it |them )?(?:boxed|uninstalled))\b/i.test(l.note),
  ));
  const excluded = new Set(plan.lines.filter((l) => prewireOnly.test(l.note) && !wiringPart(l)));
  const rooms = [
    ...new Set([...plan.rooms, ...plan.lines.map((l) => l.room), ...(plan.prewire ?? []).map((r) => r.room)]),
  ]
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  let supply = false,
    wiringOnly = false;
  const text = transcript.trim() || [plan.scope, ...plan.assumptions].join('\n');
  const clauses = text
    .toLowerCase()
    .replace(/\[(?:\d+:)*\d+\]\s*/g, '')
    .split(/[.!;\n]|(?<=\?)\s+|,\s+(?=(?:we|install|supply|provide|but|however)\b)|\bbut\b/);
  for (const clause of clauses) {
    const wire = prewireOnly.test(clause);
    const mountingOnly = /\b(?:no mounting|mounting by others)\b/;
    const noMount = mountingOnly.test(clause);
    if (
      (!wire && !noMount && !supplyOnly.test(clause)) ||
      /\?|\b(?:maybe|if|could|might|optional|not (?:equipment|supply|wiring|prewire)[ -]only)\b/.test(clause)
    )
      continue;
    const words = ' ' + clause.replace(/[^a-z0-9]+/g, ' ') + ' ';
    const local = rooms.filter((r) => words.includes(' ' + r.replace(/[^a-z0-9]+/g, ' ') + ' '));
    const family = noMount ? lineFamilies[0] : lineFamilies.find((f) => f.test(clause));
    if (!local.length) {
      // A named room can disappear when the purchase was excluded upstream.
      // Promote only an unqualified or explicitly project-wide restriction.
      const rest = clause
        .replace(/^[a-z]+(?: \d+)?:\s*/, '')
        .replace(wire ? prewireOnly : noMount ? mountingOnly : supplyOnly, '')
        .replace(family ?? '', '')
        .replace(
          /\b(?:that|this|the|it's|it|is|a|an|are|we're|we|i|our|want|need|just|only|do|doing|whole|entire|all|everything|everywhere|please|throughout|for|job|phase|order|project|quote|estimate|scope|house|home|now|here|will|be)\b/g,
          '',
        )
        .replace(/[^a-z0-9]+/g, '');
      if (rest) continue;
      if (!family) {
        if (wire) wiringOnly = true;
        else supply = true;
        continue;
      }
    }
    for (const line of plan.lines) {
      if (local.length && !local.includes(line.room.trim().toLowerCase())) continue;
      if (family && !family.test(line.name) && !family.test(networkFamily(line) ?? '') &&
        !(family === lineFamilies[1] && accessPoint(line))) continue;
      if (noMount && !/\bmounts?\b/i.test(line.name)) continue;
      if (!wire && !noMount) supplyLines.add(line);
      else if (!wire || !wiringPart(line)) excluded.add(line);
    }
  }
  for (const line of plan.lines) {
    if (wiringOnly && !wiringPart(line)) excluded.add(line);
    else if (supply && !wiringOnly) supplyLines.add(line);
  }
  for (const line of supplyLines) excluded.add(line);
  return {
    supply: supply && !wiringOnly,
    wiringOnly,
    excluded,
    supplyLines,
    lines: plan.lines.filter((l) => !excluded.has(l)),
  };
}

export function wiringDemand(plan: DraftPlan, transcript: string) {
  const { lines, supply } = installationWork(plan, transcript);
  if (supply) return routeDemand([]);
  const { endpoints } = networkWork(lines);
  return routeDemand(plannedRoutes({ ...plan, lines }, transcript, endpoints, () => {}));
}

export function estimateLabor(
  plan: DraftPlan,
  history: EstimateHistory,
  transcript: string,
  originalScope = plan.scope,
): Task[] {
  const result: Task[] = [];
  const ask = (question: string) => {
    if (!plan.openQuestions.includes(question)) plan.openQuestions.push(question);
    plan.finished = false;
  };
  applyBundledLabor(plan);
  // Recompute only our own additions after a design changes.
  plan.openQuestions = plan.openQuestions.filter(
    (q) => !(q.startsWith('Confirm labor coverage for ') && q.endsWith(coverageSuffix)),
  );
  plan.labor = plan.labor.filter((l) => !l.key.startsWith('task-'));
  // Legacy reviews can have one flat allowance on a single material line.
  // Never multiply that allowance by boxes or footage. Fresh drafts have
  // already removed all such catalog values in prepareCatalogLabor.
  for (const line of plan.lines)
    if (bulkWire(line) && (line.quantity !== 1 || line.laborHoursPerUnit <= 0.01 || hasWirePackage(line)))
      line.laborHoursPerUnit = 0;
  // A previously calculated provisional allowance never becomes source evidence.
  plan.assumptions = plan.assumptions.filter((a) => !a.startsWith('Provisional wiring allowance for '));
  const manualWiring = plan.labor.some((l) => wireTask.test(l.description));
  const { lines, supply, wiringOnly, excluded } = installationWork(plan, transcript);
  // Preserve legacy 0.01 catalog placeholders on non-bulk accessories.
  for (const line of excluded)
    if (line.laborHoursPerUnit > 0.01 || !passive.test(line.name)) line.laborHoursPerUnit = 0;
  if (supply) {
    if (plan.labor.length) ask('Reconcile existing standalone labor with the supply-only scope.');
    reconcileWiringScope(plan, undefined, manualWiring, ask);
    return result;
  }

  const covered = new Set<DraftLine>();
  const manual = new Set(plan.labor);
  // A manual or catalog service may already cover this task. A separate
  // installation elsewhere in the home is not credit toward a room visit.
  const sameArea = (room: string | undefined, actual: string) =>
    !room || !actual.trim() || actual.trim().toLowerCase() === room.trim().toLowerCase();
  const add = (
    key: string,
    task: string,
    target: number,
    parts: DraftLine[],
    pattern: RegExp,
    basis: string,
    { newRuns, provisionalRuns, included = 0, room = '', byRoom, scoped, verifiedLargeScope }: {
      newRuns?: number;
      provisionalRuns?: number;
      included?: number;
      room?: string;
      byRoom?: CreditByRoom;
      scoped?: ScopeCredit;
      verifiedLargeScope?: boolean;
    } = {},
  ) => {
    if (!target) return;
    let credit = allowance(parts) + included;
    // Spend the most specific allowances first. A switch setup cannot
    // erase AP labor, and termination cannot cover cable routing.
    const existing = [...manual]
      .filter((l) => sameArea(room, l.room) && pattern.test(l.description))
      .map((l) => ({ l, area: roomKey(l.room), scope: scoped?.(l.description) }))
      .sort((a, b) => Number(!!b.scope) - Number(!!a.scope) || Number(!!b.area) - Number(!!a.area));
    for (const { l, area, scope } of existing) {
      if (byRoom && area && !byRoom.has(area) && byRoom.has('')) continue;
      credit += byRoom && (area || scope) ? spend(byRoom, area, l.hours, scope) : l.hours;
      manual.delete(l);
    }
    credit = round(credit);
    const hours = Math.max(0, round(target - credit));
    if (hours > 40 || !Number.isFinite(hours)) {
      // A commercial pull can exceed a crew week. Retain priced, cited
      // work for review. Hold inferred quantities and extreme workloads.
      const retain = verifiedLargeScope && hours <= 160;
      const duration = Number.isFinite(hours) ? ' (' + hours + ' crew hours)' : '';
      ask('Confirm crew size and duration for ' + task.toLowerCase() + duration +
        (retain ? ' before presenting this large allowance.' : ' before adding a large allowance.'));
      if (!retain) return;
    }
    for (const part of parts) covered.add(part);
    result.push({
      task,
      hours,
      credit,
      basis,
      ...(newRuns !== undefined ? { newRuns } : {}),
      ...(provisionalRuns ? { provisionalRuns } : {}),
    });
    if (hours) plan.labor.push({ key: 'task-' + key, description: task, hours, room, note: '' });
  };

  const active = { ...plan, lines };
  const { endpoints } = networkWork(lines);
  const installedRooms = new Set(lines.filter((l) => !wiringPart(l)).map((l) => l.room.trim().toLowerCase()));
  const excludedRooms = [...new Set([...excluded].map((l) => l.room.trim().toLowerCase()))].filter(
    (room) => !installedRooms.has(room),
  );
  const wiring = prewireAllowance(active, history, transcript, endpoints, ask);
  if (!wiring.runs) for (const part of wiring.materials) part.laborHoursPerUnit = 0;
  const services = wiringOnly ? [] : installationLabor(active, transcript, originalScope, excludedRooms, ask, wiring.basis, wiring.staged.records);
  // A lump-sum row can describe more than one task. Never spend its credit
  // twice or allocate it arbitrarily and then bill the remaining task in full.
  const ambiguous = plan.labor.some((l) => {
    const count = services.filter((s) => sameArea(s.room, l.room) && s.credit.test(l.description)).length;
    return count > 1 || (count > 0 && wiring.target > 0 && wireTask.test(l.description));
  });
  plan.assumptions = active.assumptions;
  applyPrewireScope(plan, transcript, wiring);
  if (wiring.target) {
    const term = lines.filter(
      (l) =>
        terminations.test(l.name) &&
        // Mounting an empty frame or its bracket does not terminate a cable.
        !/\b(?:blank|unloaded|vertical|bracket|panel rack)\b/i.test(l.name) &&
        !wiring.materials.includes(l) &&
        /\b(?:cat\s*[5-8][ae]?|keystone|patch panel|rj-?45|ethernet|data)\b/i.test(l.name),
    );
    // Credit each class of installed material once. An allowance on shade
    // control cable cannot make the separate network work disappear.
    const shade = wiring.materials.filter(shadeCable);
    const other = wiring.materials.filter((l) => !shade.includes(l));
    // Bound prior jack labor by the finish time of the matching data
    // outlets. Leave unrelated rack assembly and other cable types alone.
    let finishCredit = 0;
    for (const part of term.sort((a, b) => Number(!!b.room) - Number(!!a.room)))
      finishCredit += spend(wiring.byRoom, roomKey(part.room), allowance([part]), wiring.dataFinishes);
    // Some price lists sell documentation as its own service. Only a
    // named data room and an explicit service can consume that allowance.
    // Leave ordinary photos, mixed tasks and concealed speakers alone.
    for (const part of lines) {
      const area = roomKey(part.room);
      const record = /^(?:data |cable |wiring )?measured (?:location )?(?:photos?|records?)$/i.test(part.name.trim());
      const scope = record ? wiring.staged.records : openingWork.test(part.name) ? wiring.openings : undefined;
      if (!area || !scope?.has(area) || !/\b(?:labor|service|services)\b/i.test(part.category) ||
          part.laborHoursPerUnit <= 0.01 || part.priceCents <= 0 || term.includes(part) ||
          wiring.materials.includes(part)) continue;
      const credit = spend(wiring.byRoom, area, allowance([part]), scope);
      if (credit > 0) {
        finishCredit += credit;
        covered.add(part);
      }
    }
    finishCredit += priorStageWork(wiring, manual);
    const target = round(
      Math.max(wiring.shadeHours, allowance(shade)) +
        Math.max(wiring.target - wiring.shadeHours, allowance(other) + finishCredit),
    );
    add(
      'cable',
      wiring.runs ? tasks.cable :
        wiring.delegated ? 'Cable termination, labeling and testing' : 'Existing wiring termination, labeling and testing',
      target,
      [...other, ...shade],
      wireTask,
      wiring.basis,
      {
        newRuns: wiring.runs, provisionalRuns: wiring.provisional, included: finishCredit,
        byRoom: wiring.byRoom, verifiedLargeScope: wiring.verifiedLargeScope,
        scoped: (description) => dataFinishOnly(description) ? wiring.dataFinishes : undefined,
      },
    );

    const cableTask = result.find((t) => t.newRuns);
    const field = cableTask && !cableTask.credit && burialEstimate(active, transcript, originalScope);
    if (field && cableTask) {
      // Reuse exactly the same routing calculator, including shared trunks,
      // branches and ends. Exclude all other rooms and inferred device runs.
      const isolated = prewireAllowance(
        { ...active, lines: [], prewire: [field.route], assumptions: [] },
        history,
        transcript,
        [],
        () => {},
      );
      if (isolated.target > 0 && isolated.target <= cableTask.hours && isolated.target <= field.high) {
        add(
          'burial',
          'Provisional cable burial and surface restoration',
          field.low,
          [],
          /\b(?:trench|excavation|burial)\b/i,
          'Use the low end of the stated ' +
            field.low +
            ' to ' +
            field.high +
            ' crew hours for this combined pull, burial and cleanup. ' +
            'Credit ' +
            isolated.target +
            ' crew h already included for ' +
            isolated.runs +
            ' cable runs on the same route. ' +
            'Subject to review of ground conditions, utility marking and restoration before approval.',
          { included: isolated.target },
        );
        if (plan.labor.some((l) => l.key === 'task-burial')) {
          plan.openQuestions = plan.openQuestions.filter((q) =>
            !q.startsWith('Confirm labor coverage for trenching, utility clearance, surface protection and restoration. The wiring allowance covers cable work only.'));
          ask('Confirm labor coverage for trenching, utility clearance, access and surface restoration. The provisional site allowance already credits the cable pull.');
        }
      }
    }
  }

  if (wiringOnly && plan.lines.some((l) => !wiringPart(l)))
    ask('Review omitted equipment and any device labor for prewire-only scope.');

  // Reserve narrowly described service credits before broad equipment
  // categories (e.g. "alarm user training" is distinct from panel setup).
  for (const service of services) {
    const parts = lines.filter(
      (l) =>
        !covered.has(l) &&
        sameArea(service.room, l.room) &&
        (/\b(?:service|labor|programming|training)\b/i.test(l.category + ' ' + l.name) ||
          (service.key === 'display-reconnect' && l.clientSupplied === true && !!l.room.trim())) &&
        service.credit.test(l.name),
    );
    add(service.key, service.task, service.target, parts, service.credit, service.basis, { room: service.room });
  }

  const racks = lines.filter(buildsRack);
  for(const l of lines){
    if(l.laborHoursPerUnit>=2 && /\brack[ -](?:kit|mount)(?!ed|able)\b/i.test(l.name) && !buildsRack(l))
      ask('Confirm labor coverage for '+l.name+'. A mounting accessory carries '+l.laborHoursPerUnit+
          ' hours per unit. Verify that it does not duplicate rack assembly.');
  }
  const trim = lines.filter(
    (l) => !racks.includes(l) && /\b(?:lacing bars?|vented panels?|cable bars?)\b/i.test(l.name),
  );
  add(
    'rack',
    tasks.rack,
    2 * total(racks),
    [...racks, ...trim],
    /\brack\b/i,
    'Preliminary 2 crew h per rack for assembly, dressing and organization.',
  );

  const network = lines.filter(
    (l) =>
      !passive.test(l.name) &&
      !endpoints.includes(l) &&
      (['switch', 'router'].includes(networkFamily(l) ?? '') || /\b(?:router|gateway)s?\b/i.test(l.name) ||
        (/\bswitch(es)?\b/i.test(l.name) &&
          /\b(?:network\w*|poe|ethernet|gigabit|managed)\b/i.test(l.name + ' ' + l.category))),
  );
  const aps = endpoints.filter((l) => !cameraEndpoint(l));
  const cameras = endpoints.filter((l) => !aps.includes(l));
  const networkParts = [...network, ...aps];
  const networkHours = deviceLabor(networkParts, (l) => aps.includes(l) ? 0.5 : 0.75, [
    [/\b(?:access points?|w?aps?)\b/i, (l) => aps.includes(l)],
    [/\b(?:switch(?:es)?|routers?|gateways?)\b/i, (l) => network.includes(l)],
  ]);
  add(
    'network',
    tasks.network,
    networkHours.target,
    networkParts,
    /\b(?:network|wi[ -]?fi|routers?|gateways?|access points?|w?aps?|poe switch(?:es)?)\b/i,
    'Preliminary 0.5 crew h per access point and 0.75 per router, gateway or switch including configuration and checks.',
    networkHours,
  );
  const cameraHours = deviceLabor(cameras, () => 0.75);
  add(
    'camera',
    tasks.camera,
    cameraHours.target,
    cameras,
    /\bcamera/i,
    'Preliminary 0.75 crew h per wired camera including setup and verification.',
    { byRoom: cameraHours.byRoom },
  );

  const alarm = lines.filter(
    (l) =>
      /\b(?:alarm panel|security panel|keypad|contact sensor|glass[ -]?break|motion detector|alarm communicator|alarm system)s?\b/i.test(
        l.name,
      ) && !/\b(?:mount|adapter|bracket|cover|enclosure|housing|plate|case|cable)s?\b/i.test(l.name),
  );
  const panel = (l: DraftLine) => /\b(?:panel|system)s?\b/i.test(l.name);
  const alarmHours = deviceLabor(alarm, (l) => panel(l) ? 1 : 0.25, [
    [/\bpanels?\b/i, panel],
    [/\b(?:sensors?|contacts?|detectors?|keypads?)\b/i, (l) => !panel(l)],
  ]);
  add(
    'alarm',
    tasks.alarm,
    alarmHours.target,
    alarm,
    /\b(?:alarm|security|sensor)\b/i,
    'Preliminary 1 crew h per alarm panel and 0.25 per device including programming and testing.',
    alarmHours,
  );

  // A streamer or soundbar bracket is not a display or its mount. Keep the
  // hours on one installed pair from covering another room's installation.
  const pairs = new Map<string, { screens: DraftLine[]; mounts: DraftLine[] }>();
  for (const line of lines) {
    if (
      !/\b(?:television|tv|display|projector)s?\b/i.test(line.name) ||
      /\b(?:apple tv|media player|soundbar|beam|arc|speaker|remote|driver|screen|stand|shelf|adapter)s?\b/i.test(
        line.name,
      )
    )
      continue;
    const mount = /\bmounts?\b/i.test(line.name);
    if (!mount && passive.test(line.name)) continue;
    const room = line.room.trim().toLowerCase();
    const group = pairs.get(room) ?? { screens: [], mounts: [] };
    (mount ? group.mounts : group.screens).push(line);
    pairs.set(room, group);
  }
  const matched = [...pairs.values()].filter((p) => p.screens.length && p.mounts.length);
  if (matched.length) {
    const target = matched.reduce(
      (sum, p) =>
        sum + Math.max(allowance([...p.screens, ...p.mounts]), Math.min(total(p.screens), total(p.mounts)) * 1.5),
      0,
    );
    add(
      'av',
      tasks.av,
      target,
      matched.flatMap((p) => [...p.screens, ...p.mounts]),
      /\b(?:display|mount|television|projector|tv)\b/i,
      'Preliminary 1.5 crew h per display and mount pair in the same room including setup.',
    );
  } else if (!wiringOnly && pairs.size === 1 && !manual.size && !excluded.size) {
    const [mount] = [...pairs.values()][0].mounts;
    const setup = mount && ownedSetup(mount, plan.lines, transcript, originalScope, plan);
    if (setup) {
      // Same display-pair floor as above. Include the mount's full credit.
      add(
        'owned-screen',
        'Mount and check the existing ' + setup.size + '-inch TV',
        1.5,
        [mount],
        /\b(?:display|mount|television|tv)\b/i,
        'Preliminary 1.5 crew h for the existing TV and new tilt mount together. Verify model and fit before approval.',
        { room: mount.room },
      );
      if (setup.player)
        add(
          'owned-player',
          'Connect the existing Apple TV 4K and set up the remote',
          0.58,
          [],
          /\b(?:player|apple tv|remote)\b/i,
          'Preliminary 35 minutes for the supplied player and remote, matching the catalog setup time. Verify the model and connections.',
        );
      ask('Design review · Verify supplied equipment models, mounting compatibility and provisional setup time before approval.');
    }
  }
  // Catalog hours come first. Do not silently bid uncalibrated installation,
  // or add a guessed hourly minimum on every accessory in a bundle.
  const unpriced = lines.filter((l) => {
    if (covered.has(l) || isBundledAccessory(l) || l.laborHoursPerUnit > 0.01 || bulkWire(l) || passive.test(l.name))
      return false;
    const check = checkInstall.find(({ product }) => [l.name, l.sku, l.model].some((s) => product.test(s)));
    if (check) {
      if (
        /\b(?:parts|replacement|spare|hardware|battery|trim|screws?)\b/i.test(l.name) ||
        deliveryForReview(l, check.work, plan.rooms, transcript.trim() || plan.scope)
      ) return false;
      const included = (text: string, room: string) =>
        (!room.trim() || roomKey(room) === roomKey(l.room)) && check.work.test(text) &&
        /\b(?:install\w*|assembl\w*|mount\w*|fit(?:ting)?|setup|set up)\b/i.test(text);
      return !plan.labor.some((a) => a.hours > 0 && included(a.description, a.room)) &&
        !lines.some((a) => a.laborHoursPerUnit > 0.01 && /\b(?:labor|service)\b/i.test(a.category + ' ' + a.name) &&
          included(a.name, a.room));
    }
    return (
      /\b(?:speaker|soundbar|subwoofer|amplifier|receiver|display|television|tv|projector|doorbell|camera|thermostat|touchscreen|lock|controller|processor|multiviewer|ipad|sensor|keypad|dimmer)s?\b/i.test(
        l.name,
      ) &&
      !/\b(?:remote|control module|kit|grille|stand|trim|battery pack|replacement|preconstruction|ring|parts|screw|hardware|power supply)s?\b/i.test(
        l.name.replace(/^ring /i, ''),
      )
    );
  });
  if (unpriced.length) {
    const names = Array.from(new Set(unpriced.map((l) => l.name))).join(', ');
    ask(
      'Confirm labor coverage for ' +
        names.slice(0, 240) +
        (names.length > 240 ? '…' : '') +
        coverageSuffix,
    );
  }
  const overlap = (manual.size || ambiguous) && result.some((t) => t.hours);
  if (overlap) {
    plan.labor = plan.labor.filter((l) => !l.key.startsWith('task-'));
    ask('Reconcile existing standalone labor with the proposed installation tasks before adding hours.');
    for (const t of result) {
      t.hours = 0;
      t.basis += ' Held for possible overlap with standalone labor.';
    }
  }
  reconcileWiringScope(plan, overlap ? undefined : result.find((t) => t.newRuns), manualWiring, ask);
  if (result.some((t) => t.hours))
    ask('Review additional crew-hour allowances against access, installation scope and existing labor.');
  return result;
}
