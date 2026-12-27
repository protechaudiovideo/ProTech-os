// Device setup is priced on the product. Separate tasks cover cable routes
// and additional work supported by the consultation.
import {buildsRack} from './installation-rack';
import { spokenMeasures } from './installation-ownership';
import { deviceDefaults, defaultCatalogHours, reviewedDeviceMinutes } from '@shared/proposals/device-labor';
import { deviceHours } from '@shared/proposals/crew-plan';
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

type CreditByRoom = Map<string, number>;
type ScopeCredit = (description: string) => CreditByRoom | undefined;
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
  const { excluded, installOnly } = installationWork(plan, transcript);
  for (const line of plan.lines) {
    if (bulkWire(line) || excluded.has(line)) {
      line.laborHoursPerUnit = 0;
      delete line.deviceLabor;
      continue;
    }
    // A stored split, including a deliberate zero, takes precedence over
    // the default for a fresh catalog selection. Never infer a family time.
    if (!line.deviceLabor) {
      line.laborHoursPerUnit = defaultCatalogHours(line, line.laborHoursPerUnit);
      if (line.laborHoursPerUnit > 0.01 || reviewedDeviceMinutes(line)) {
        const split = deviceDefaults(line, line.laborHoursPerUnit);
        if (split) line.deviceLabor = split;
      }
    }
    if (line.deviceLabor) {
      // Preserve the installation component. A fixed split also prevents
      // reintroducing shared Wi-Fi setup when programming was declined.
      if (installOnly.has(line)) {
        const split = { ...line.deviceLabor, programmingMinutes: 0, fixed: true };
        line.deviceLabor = split;
      }
      line.laborHoursPerUnit = deviceHours(line.deviceLabor);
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

// A delivery in one room must not excuse installation elsewhere. This is
// only used for the review prompt and cannot change any quoted hours.
function deliveryForReview(line: DraftLine, work: RegExp, rooms: string[], source: string) {
  if (!supplyOnly.test(source)) return false;
  return source.split(/[.!;\n]|\bbut\b/i).some((s) => {
    if (/\?|\b(?:not|maybe|if|might|instead|cancel|scratch)\b/i.test(s)) return false;
    if (!supplyOnly.test(s)) return false;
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

const supplyOnly =
  /\b(?:(?:supply|equipment|delivery|deliver|drop[ -]?off)[ -]only|no (?:install(?:ation)?|labor)|install(?:ation|ed) (?:by (?:others|(?:the )?(?:client|homeowner|owner|customer))|excluded|not included)|(?:do not|don't) (?:include )?install(?:ation)?|leave (?:it |them )?(?:boxed|uninstalled))\b/i;
const installationOnly =
  /\b(?:installation[ -]only|install-only|install only(?=$| (?:in|on|for)\b)|no (?:programming|setup)|(?:programming|setup) (?:by (?:others|(?:the )?(?:client|homeowner|owner|customer))|excluded|not included)|(?:do not|don't) (?:include )?program(?:ming)?)\b/i;
const prewireOnly = /\b(?:pre[ -]?wir\w*|rough[ -]?in|wiring|cabling)[ -]only\b/i;
const wiringPart = (l: DraftLine) =>
  bulkWire(l) ||
  terminations.test(l.name) ||
  /\b(?:wall plate|blank cover|low[ -]voltage bracket|brush plate|back box|mud ring)s?\b/i.test(l.name);
const lineFamilies = [
  /\b(?:tv|television|display)s?\b/i,
  /\b(?:access points?|w?aps?)\b/i,
  /\b(?:camera|turret)s?\b/i,
  /\bdoorbells?\b/i,
  /\b(?:router|gateway)s?\b/i,
  /\bswitch(?:es)?\b/i,
  /\b(?:alarm|intrusion|proseries|proa7\w*)\b/i,
  /\bspeakers?\b/i,
  /\bsoundbars?\b/i,
  /\bprojectors?\b/i,
  /\b(?:shades?|blinds?)\b/i,
];

const fitting = /\b(?:mount|holder|bracket|adapter|stand|cable)s?\b/i;
// Match spoken dimensions to the catalog label without dropping the
// actual size, unit or model. Pricing still comes from the selected item.
const qualifiers = (text: string) => spokenMeasures(text)
  .replace(/\b(\d{1,3})(?:[ -]?inch(?:es)?\b| *["″”])/g, '$1inch ');

// A local delivery or rough-in exception cannot turn an otherwise installed
// project into a parts order. Explicit wire routes are separate from devices.
export function installationWork(plan: DraftPlan, transcript: string) {
  const supplyLines = new Set(plan.lines.filter((l) =>
    (supplyOnly.test(l.note) && !/\?|\b(?:not (?!included)|maybe|if|might|optional)\b/i.test(l.note)) || supplyOnly.test(l.name) ||
    /\b(?:shelf spare|sealed spare|spare for stock|spare only)\b/i.test(l.note),
  ));
  const installOnly = new Set<DraftLine>();
  const restored = new Set<DraftLine>();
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
    .replace(/\[(?:\d+:)*\d+(?:[.,]\d{1,3})?\]\s*/g, '')
    .replace(/\b(actually|instead),\s+/g, '$1 ')
    .replace(/’/g, "'")
    // The period within a model or version number does not end the order.
    .split(/[!;\n]|(?<!\d)\.|\.(?!\d)|(?<=\?)\s+|,\s+(?=(?:we|install|supply|provide|but|however|no|programming|delivery|drop[ -]?off)\b)|\bbut\b/)
    .map(raw => raw.trim().replace(/^[a-z]+(?: \d+)?:\s*/, ''))
    .filter(Boolean);
  let prior: { index: number; subject: string } | undefined;
  for (const [index, clause] of clauses.entries()) {
    const wire = prewireOnly.test(clause);
    const mountingOnly = /\b(?:no mounting|mounting by others)\b/;
    const noMount = mountingOnly.test(clause);
    const delivery = supplyOnly.test(clause);
    const limited = installationOnly.test(clause);
    const resume = /\b(?:actually|instead|after all)\b/.test(clause) &&
      /^(?:(?:actually|instead) )?(?:please )?(?:include |add )?(install(?:ation)?|program(?:ming)?)\b/.exec(clause);
    const instruction = wire ? prewireOnly : noMount ? mountingOnly : delivery ? supplyOnly : limited ? installationOnly : resume && resume[0];
    if (!instruction ||
      /\?|\b(?:maybe|if|could|might|optional|not (?:equipment|supply|delivery|wiring|install(?:ation)?|prewire)[ -]only)\b/.test(clause))
      continue;
    // "Supply the office TV. Install it, no programming." Keep a short
    // clarification tied to that order, never a different room or item.
    let subject = clause.replace(instruction, '').trim();
    if (resume && /^(?:it|them)?$/.test(subject) && prior?.index === index - 1) {
      subject = prior.subject;
    } else if ((delivery || limited) && /^(?:it|please(?: include)?|needed|required)?$/.test(subject)) {
      let previous = clauses[index - 1] ?? '';
      if (/^(?:please )?(?:install|program|mount) it$/.test(previous)) previous = clauses[index - 2] ?? '';
      const order = /^(?:please )?(?:supply|order|deliver|provide|quote|add|install|mount) (?:(?:a|an|the|one) )?(?:new )?([^?]+)$/.exec(previous);
      if (order && !/\b(?:or|and|if|maybe|unless|might)\b/.test(order[1])) subject = order[1];
    }
    if (delivery || limited) prior = { index, subject };
    const words = ' ' + subject.replace(/[^a-z0-9]+/g, ' ') + ' ';
    const places = rooms.filter((r) => words.includes(' ' + r.replace(/[^a-z0-9]+/g, ' ') + ' '));
    const local = places.filter(r => !places.some(other => other !== r && (' ' + other + ' ').includes(' ' + r + ' ')));
    const family = noMount ? /\b(?:tv|television|display|projector)s?\b/i : lineFamilies.find((f) => f.test(subject));
    // Require every qualifier to identify the item. A named location or
    // different product must never turn an entire room into a parts order.
    let rest = subject.replace(family ?? '', '');
    for (const room of local) rest = rest.replace(room, '');
    const terms = qualifiers(rest).replace(
      /\b(?:that|this|the|it's|it|is|a|an|are|we're|we|i|our|want|need|just|only|do|doing|whole|entire|all|everything|everywhere|please|throughout|for|job|phase|order|project|quote|estimate|scope|house|home|now|here|will|be|needed|required|include|in|on|instead|after all|actually)\b/g, '',
    ).match(/[a-z0-9]+/g) ?? [];
    if (!local.length && !family && !terms.length) {
      if (wire) wiringOnly = true;
      if (delivery && !wire) {
        supply = true;
        restored.clear();
        continue;
      }
    }
    if (terms.length && (wire || noMount) && !local.length) continue;
    for (const line of plan.lines) {
      if (local.length && !local.includes(line.room.trim().toLowerCase())) continue;
      if (family && !family.test(line.name) && !family.test(networkFamily(line) ?? '') &&
        !(family === lineFamilies[1] && accessPoint(line))) continue;
      if (noMount && !/\bmounts?\b/i.test(line.name)) continue;
      if (wire || noMount) {
        if (!wire || !wiringPart(line)) excluded.add(line);
        continue;
      }
      const identity = ' ' + qualifiers([line.name, line.manufacturer, line.model, line.sku].join(' '))
        .replace(/[^a-z0-9]+/g, ' ') + ' ';
      // A mount may repeat the complete name of the display it fits.
      if (family && !fitting.test(subject) && fitting.test(line.name.split(/\s+with\s+/i)[0])) continue;
      if (terms.some(t => !identity.includes(' ' + t + ' ') &&
          !(/^\d+$/.test(t) && identity.includes(' ' + t + 'inch ')))) continue;
      if (delivery) {
        supplyLines.add(line);
        restored.delete(line);
      } else if (limited) {
        if (!wiringPart(line)) installOnly.add(line);
      } else if (resume && resume[1].startsWith('program')) installOnly.delete(line);
      else if (supply || supplyLines.has(line)) {
        restored.add(line);
        supplyLines.delete(line);
      }
    }
  }
  for (const line of plan.lines) {
    if (wiringOnly && !wiringPart(line)) excluded.add(line);
    else if (supply && !wiringOnly && !restored.has(line)) supplyLines.add(line);
  }
  for (const line of supplyLines) excluded.add(line);
  return {
    supply: supply && !wiringOnly && !restored.size,
    installOnly,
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
  for (const line of excluded) {
    if (line.laborHoursPerUnit > 0.01 || !passive.test(line.name)) line.laborHoursPerUnit = 0;
    delete line.deviceLabor;
  }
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
    // Spend the most specific allowances first. Termination cannot
    // cover routing, and a room-specific visit cannot cover another room.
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
    const count = services.filter((s) => s.target > 0 && sameArea(s.room, l.room) && s.credit.test(l.description)).length;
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
      wiring.runs ? 'Prewire routing, termination, labeling and testing' :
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

  // An independently listed service can cover a matching task. Ordinary
  // product setup is already included in that product's own minutes.
  for (const service of services) {
    // Included setup still belongs in the scope. It contributes neither
    // hours nor credit, and cannot become an extra programming charge.
    if (service.target === 0) {
      result.push({ task: service.task, hours: 0, credit: 0, basis: service.basis });
      continue;
    }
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

  for(const l of lines){
    if(l.laborHoursPerUnit>=2 && /\brack[ -](?:kit|mount)(?!ed|able)\b/i.test(l.name) && !buildsRack(l))
      ask('Confirm labor coverage for '+l.name+'. A mounting accessory carries '+l.laborHoursPerUnit+
          ' hours per unit. Verify that it does not duplicate rack assembly.');
  }

  // Only an unlisted, explicitly client-owned display can require this
  // separate task. A selected display already carries its own minutes.
  if (!wiringOnly && !manual.size && !excluded.size) {
    const mounts = lines.filter((l) => /\bmounts?\b/i.test(l.name) &&
      /\b(?:television|tv|display|projector)s?\b/i.test(l.name) &&
      !/\b(?:apple tv|media player|soundbar|beam|arc|speaker|remote|driver|screen|stand|shelf|adapter)s?\b/i.test(l.name));
    const mount = mounts.length === 1 ? mounts[0] : undefined;
    const setup = mount && ownedSetup(mount, plan.lines, transcript, originalScope, plan);
    if (setup && mount) {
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
    if (l.deviceLabor || covered.has(l) || isBundledAccessory(l) || l.laborHoursPerUnit > 0.01 || bulkWire(l) || passive.test(l.name))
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
      if (!t.hours && !t.credit) continue;
      t.hours = 0;
      t.basis += ' Held for possible overlap with standalone labor.';
    }
  }
  reconcileWiringScope(plan, overlap ? undefined : result.find((t) => t.newRuns), manualWiring, ask);
  if (result.some((t) => t.hours))
    ask('Review additional crew-hour allowances against access, installation scope and existing labor.');
  return result;
}
