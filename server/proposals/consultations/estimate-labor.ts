// Local planning allowances in crew hours, never technician timecards or dollars.
// The task floors are provisional estimates, not company-approved production rates.
import type { EstimateHistory } from '@shared/estimating';
import { laborHundredths } from '@shared/proposals/money';
import type { DraftLine, DraftPlan } from '@shared/schema/consultations';

type Part = Pick<DraftLine, 'name' | 'category' | 'quantity'>;
type Task = { task: string; hours: number; credit: number; basis: string };
const round = (hours: number) => Math.round(hours * 100) / 100;
const total = (parts: Part[]) => parts.reduce((n, p) => n + p.quantity, 0);
const allowance = (parts: DraftLine[]) =>
  parts.reduce((h, l) => h + laborHundredths(l.quantity, l.laborHoursPerUnit), 0) / 100;

const cable = /\b(?:cat(?:egory)?\s*[- ]?[5-8][ae]?|ethernet|data|network|twisted pair)\b/i;
const terminations = /\b(?:keystone|jack|termination|patch panel|connector)s?\b/i;
const passive =
  /\b(?:mount|adapter|bracket|cover|enclosure|housing|injector|license|shelf|plate|case|panel|cable|cord)s?\b/i;
const excludedWiring =
  /\b(?:no(?: new)?|without|exclude[d]?|do not (?:run|pull)|don['’]t (?:run|pull)|reuse(?: the)?(?: existing)?)\s+(?:any |new |data |network |cat\s*6 |structured )*(?:wires?|wiring|cables?|cabling|drops?|runs?|pre-?wir\w*)\b|\b(?:already (?:pre[ -]?)?wired|(?:reuse|using|use) (?:the )?(?:existing|present) (?:cat\s*6|cables?|wires?|wiring|drops?)|(?:cabl\w*|wiring|pre[ -]?wir\w*) (?:is |will be )?(?:by others|excluded|existing|not included)|(?:electrician|builder|owner|client) (?:will |is |to |has )(?:run|pull|handle|install|provid|pre[ -]?wir)\w* (?:the )?(?:new )?(?:data |network |cat\s*6 )?(?:cabl\w*|wir\w*|drops?))\b/i;
const wireTask = /\b(?:wir(?:e|ing)|pre[ -]?wir\w*|cable|cabling|drops?|termination)\b/i;
const scopeWire =
  /\b(?:pre[ -]?wir\w*|(?:pull|install|run|route|fish)(?:ing)? (?:the |new |data |network |more |individual |dedicated |structured |[0-9]+ )*(?:wires?|cables?|cabling|cat\s*[56]|ethernet)|(?:new|dedicated) (?:network |data |cable )?(?:drops|runs))\b/i;

function networkWork<T extends Part>(parts: T[]) {
  const bulk = parts.filter(
    (l) =>
      cable.test(l.name + ' ' + l.category) &&
      /\b(?:cable|wire|bulk|spool|box|reel|cmr|cmp|utp|stp)\b/i.test(l.name) &&
      !/\b(?:patch|cord|jumper|hdmi|plug|jack|adapter|extender|tester|wall plate|usb|connector)s?\b/i.test(l.name),
  );
  const endpoints = parts.filter(
    (l) =>
      !passive.test(l.name) &&
      (/\b(?:access points?|waps?)\b/i.test(l.name) ||
        (/\bcameras?\b/i.test(l.name) &&
          /\b(?:poe|ip|wired|ethernet)\b/i.test(l.name + ' ' + l.category) &&
          !/\b(?:battery|wi[ -]?fi|wireless)\b/i.test(l.name))),
  );
  return { bulk, endpoints, runs: total(endpoints) };
}

// Use only identifiable cabling work. Never attribute a project's entire time or
// a technician's recorded hours to one installation activity.
export function historicalWiringRate(lines: (Part & { laborHours: number })[], labor: { name: string; quantity: number }[]) {
  const { bulk, runs } = networkWork(lines);
  if (
    !runs ||
    !bulk.length ||
    lines.some((l) => /\b(?:speaker|display|television|projector|wall outlet|data drop)s?\b/i.test(l.name))
  )
    return null;
  const tagged = labor.filter((l) => wireTask.test(l.name) && cable.test(l.name));
  const hours =
    bulk.reduce((sum, l) => sum + (l.laborHours > 0.01 ? l.quantity * l.laborHours : 0), 0) +
    tagged.reduce((sum, l) => sum + l.quantity, 0);
  const rate = hours / runs;
  return rate >= 0.25 && rate <= 3 ? round(rate) : null;
}

const tasks = {
  cable: 'Network cable routing, termination and testing',
  rack: 'Equipment rack assembly and organization',
  network: 'Network installation, configuration and coverage checks',
  alarm: 'Alarm installation, programming and functional testing',
  camera: 'Camera setup and verification',
  av: 'Display mounting and setup',
} as const;

export function estimateLabor(plan: DraftPlan, history: EstimateHistory, transcript: string): Task[] {
  const result: Task[] = [];
  const ask = (question: string) => {
    if (!plan.openQuestions.includes(question)) plan.openQuestions.push(question);
    plan.finished = false;
  };
  // Recompute only our own additions after a design changes.
  plan.labor = plan.labor.filter((l) => !l.key.startsWith('task-'));
  const evidence = [plan.scope, ...plan.assumptions, transcript].join('\n');
  if (
    /\b(?:supply only|equipment only|no installation|installation (?:by others|excluded|not included)|no labor)\b/i.test(
      evidence,
    )
  ) {
    if (allowance(plan.lines))
      ask('Confirm whether equipment installation allowances should be removed for supply-only work.');
    return result;
  }

  const manual = new Set(plan.labor);
  const add = (key: keyof typeof tasks, target: number, parts: DraftLine[], pattern: RegExp, basis: string) => {
    if (!target) return;
    const task = tasks[key];
    let credit = allowance(parts);
    for (const l of manual)
      if (pattern.test(l.description)) {
        credit += l.hours;
        manual.delete(l);
      }
    credit = round(credit);
    const hours = Math.max(0, round(target - credit));
    if (hours > 40 || !Number.isFinite(hours)) {
      ask('Confirm crew size and duration for ' + task.toLowerCase() + ' before adding a large allowance.');
      return;
    }
    result.push({ task, hours, credit, basis });
    if (hours) plan.labor.push({ key: 'task-' + key, description: task, hours, room: '', note: '' });
  };

  const { bulk, endpoints, runs } = networkWork(plan.lines);
  if (runs && (bulk.length || scopeWire.test(evidence)) && !excludedWiring.test(evidence)) {
    const open = /\b(?:new construction|new build|open (?:studs|walls|framing)|before drywall|pre-drywall)\b/i.test(
      evidence,
    );
    const finished =
      /\b(?:retrofit|existing (?:house|home|walls)|finished (?:walls|home|ceiling)|plaster|drywall (?:is )?(?:up|in place|being here))\b/i.test(
        evidence,
      );
    const site = open === finished ? 'unconfirmed access' : open ? 'open framing' : 'finished surfaces';
    const fallback = open === finished ? 0.85 : open ? 0.6 : 1.15;
    const sample = history.wiring;
    const useHistory =
      sample &&
      sample.samples >= 2 &&
      sample.high <= sample.low * 2 &&
      sample.median >= fallback / 2 &&
      sample.median <= fallback * 2;
    const rate = useHistory ? sample.median : fallback;
    const explanation = useHistory
      ? 'median of ' + sample.samples + ' comparable accepted proposals'
      : 'preliminary allowance';
    const term = plan.lines.filter(
      (l) =>
        terminations.test(l.name) &&
        !bulk.includes(l) &&
        /\b(?:cat\s*[5-8][ae]?|keystone|patch panel|rj-?45|ethernet|data)\b/i.test(l.name),
    );
    add(
      'cable',
      rate * runs,
      [...bulk, ...term],
      wireTask,
      runs + ' assumed network runs × ' + rate + ' crew h each for ' + site + ' (' + explanation + ').',
    );
    ask('Verify the ' + runs + ' assumed network runs, existing wiring, wall access and cable paths before presentation.');
  } else if (bulk.length) {
    ask('Confirm who installs the network cable and how many new runs are required. Cable boxes do not determine labor.');
  }

  const racks = plan.lines.filter(
    (l) =>
      /\bracks?\b/i.test(l.name) &&
      !/\brack[ -]mount(?:ed|able)?\b/i.test(l.name) &&
      !/\b(?:shelf|shelves|plate|hardware|screw|blank|panel|bar|rail|fan|mount kit|adapter|pdu|power|switch|patch|vent|cable|drawer|tray|strip)s?\b/i.test(
        l.name,
      ),
  );
  const trim = plan.lines.filter(
    (l) => !racks.includes(l) && /\b(?:lacing bars?|vented panels?|cable bars?)\b/i.test(l.name),
  );
  add(
    'rack',
    2 * total(racks),
    [...racks, ...trim],
    /\brack\b/i,
    'Preliminary 2 crew h per rack for assembly, dressing and organization.',
  );

  const network = plan.lines.filter(
    (l) =>
      !passive.test(l.name) &&
      !endpoints.includes(l) &&
      (/\b(?:router|gateway)s?\b/i.test(l.name) ||
        (/\bswitch(es)?\b/i.test(l.name) &&
          /\b(?:network\w*|poe|ethernet|gigabit|managed)\b/i.test(l.name + ' ' + l.category))),
  );
  const aps = endpoints.filter((l) => !/\bcameras?\b/i.test(l.name));
  const cameras = endpoints.filter((l) => !aps.includes(l));
  add(
    'network',
    total(aps) * 0.5 + total(network) * 0.75,
    [...network, ...aps],
    /\b(?:network|wi[ -]?fi|router|access point)\b/i,
    'Preliminary 0.5 crew h per access point and 0.75 per router, gateway or switch including configuration and checks.',
  );
  add(
    'camera',
    total(cameras) * 0.75,
    cameras,
    /\bcamera/i,
    'Preliminary 0.75 crew h per wired camera including setup and verification.',
  );

  const alarm = plan.lines.filter(
    (l) =>
      /\b(?:alarm panel|security panel|keypad|contact sensor|glass[ -]?break|motion detector|alarm communicator|alarm system)s?\b/i.test(
        l.name,
      ) && !/\b(?:mount|adapter|bracket|cover|enclosure|housing|plate|case|cable)s?\b/i.test(l.name),
  );
  const panels = alarm.filter((l) => /\b(?:panel|system)s?\b/i.test(l.name));
  add(
    'alarm',
    total(panels) + (total(alarm) - total(panels)) * 0.25,
    alarm,
    /\b(?:alarm|security|sensor)\b/i,
    'Preliminary 1 crew h per alarm panel and 0.25 per device including programming and testing.',
  );

  const displays = plan.lines.filter((l) => !passive.test(l.name) && /\b(?:television|tv|projector)s?\b/i.test(l.name));
  const mounts = plan.lines.filter((l) => /\b(?:tv|display|projector)\b/i.test(l.name) && /\bmounts?\b/i.test(l.name));
  if (mounts.length && displays.length && !/\b(?:no mounting|mounting by others)\b/i.test(evidence)) {
    add(
      'av',
      Math.min(total(displays), total(mounts)) * 1.5,
      [...displays, ...mounts],
      /\b(?:display|mount|television|projector|tv)\b/i,
      'Preliminary 1.5 crew h per display and mount pair including setup.',
    );
  }
  if (manual.size && result.some((t) => t.hours)) {
    plan.labor = plan.labor.filter((l) => !l.key.startsWith('task-'));
    ask('Reconcile existing standalone labor with the proposed installation tasks before adding hours.');
    for (const t of result) {
      t.hours = 0;
      t.basis += ' Held for possible overlap with standalone labor.';
    }
  }
  if (result.some((t) => t.hours))
    ask('Review additional crew-hour allowances against access, installation scope and existing labor.');
  return result;
}
