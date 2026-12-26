import type { EstimateReport } from '@shared/estimating';
import type { DraftPlan } from '@shared/schema/consultations';
import { outstandingAmplification } from './installation-audio';

const critical = /^Critical\b\s*(?:·|:|—|-)?\s*/i;
const design = /^Design review · /;
const list = new Intl.ListFormat('en', { type: 'conjunction' });

// Only shorten known, recurring checks. A new warning (including a failed
// engineering calculation) must retain the original finding and next step.
function recurringWarning(q: string) {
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
  const power =
    /^Confirm switching, uplinks and power for (\d+) potential wired endpoints\. Check ports and PoE budget\.$/.exec(q);
  if (power) return 'ports and PoE for ' + power[1] + ' possible ' + (power[1] === '1' ? 'device' : 'devices');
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
  /^(?:Confirm wiring routes, new cable counts|Confirm responsibility and quantities for unresolved wiring|Confirm cable quantities, route access|Confirm provisional network wiring|Verify the \d+ new cable runs, shared pulls)/;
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

// A correction can repeat the same access question with an additional
// requirement. Retain distinct conditions on both passes.
function mergeDecisions(decisions: Set<string>, entry: Set<string>) {
  const requests = [...decisions, ...entry];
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
    const together = [question, ...details].join(' ');
    return together.length <= 240 || details.size < 2 ? [together] : [...details].map((s) => question + ' ' + s);
  });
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

/**
 * Private owner summary only. Keep the full review, completeness and engineering
 * findings on the report. Never use a shorter list to infer readiness or pricing.
 */
export function ownerConfirmations(plan: DraftPlan, report: EstimateReport, allReview: string[]): string[] {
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
  const pending = new Set((report.pendingProducts ?? plan.pendingProducts ?? []).map((p) => p.name || p.query));
  const equipment = new Set<string>();
  const measurements = new Set<string>();
  const entry = new Set<string>();
  let wiring = '';
  let plans = '';
  let engineering = report.engineering.status !== 'completed';
  let unpriced = false;
  let detail = false;

  for (const q of warnings) {
    const topic = recurringWarning(q);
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
    if (labor.test(q) && !holds.has(raw) && !routine.test(q)) {
      beforePresenting.add(/\b(?:owner|client|customer)\b/i.test(q) ? 'labor on client equipment' : 'labor coverage');
    }
    const routes =
      /^(Wiring incomplete|Confirm provisional wiring allowance)( in .+)?\. Confirm who pulls each route, locations, cables per location and access\.$/.exec(
        q,
      );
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
    } else if (routine.test(q)) {
      detail = true;
    } else if (
      money.test(q) ||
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

  const products: string[] = [];
  if (pending.size)
    products.push(
      outstandingAmplification(plan)
        ? 'Verify and price compatible amplification before offering the outdoor system. Pending equipment includes ' +
            named(pending, 'pending products') +
            '.'
        : 'Verify the exact product, availability and price for ' + named(pending, 'pending products') + '.',
    );
  if (equipment.size) products.push('Check omissions in ' + named(equipment, 'omitted lines') + '.');
  const productReview = products.join(' ');
  const requests = mergeDecisions(decisions, entry);
  if (plans && requests.some((q) => /\b(?:floor|scaled)\b.*\bplans?\b/i.test(q))) plans = '';
  let routes = '';
  if (wiring || unpriced || plans) {
    const label = unpriced ? 'Unpriced wiring' + wiring.replace(/^(?:Provisional wiring|Wiring)/, '') : wiring;
    const scope = [plans, ...(wiring || unpriced ? ['access', 'cable counts', 'who pulls each run'] : [])].filter(
      Boolean,
    );
    routes = (label ? label + ' · ' : '') + 'Confirm ' + list.format(scope) + '.';
  }

  if (technical && productReview && technical.length + productReview.length < 150) {
    result.add(technical + ' ' + productReview);
  } else if (routes && /\b(?:wiring|patch panel|cable)\b/i.test(technical) && technical.length + routes.length < 200) {
    result.add(technical + ' ' + routes);
    routes = '';
    if (productReview) result.add(productReview);
  } else {
    if (technical) result.add(technical);
    if (productReview) result.add(productReview);
  }
  if (routes) result.add(routes);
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
