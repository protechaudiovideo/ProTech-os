import type { DraftPlan } from '@shared/schema/consultations';
import type { EstimateReport } from '@shared/estimating';
import { ownerDataMaterials } from './installation-owner-materials';
import { pairedPanel } from './installation-panel-routing';
import { dataFittings } from './installation-visit-scope';

// An allowance for termination time does not buy the parts. The supplier
// must match complete outlets and selling units (e.g. a 25-pack is not one
// jack). Track required pieces without adding a charge or a second labor line.
export function sourceOutletParts(
  plan: DraftPlan,
  transcript: string,
  tasks: NonNullable<EstimateReport['laborTasks']>,
) {
  // A labor-only offer, including one held for clarification, cannot
  // authorize a new dealer purchase or another product search.
  if (ownerDataMaterials(transcript)) return;
  const confirmed = dataFittings(plan, transcript, tasks);
  if (confirmed) holdOutletParts(plan, confirmed);
  else if (tasks.some(t => t.newRuns === 2 && !t.provisionalRuns) && pairedPanel(plan, transcript))
    holdOutletParts(plan, {jacks:2, plates:1, boxes:0});
}

export function holdOutletParts(plan: DraftPlan, counts: { jacks: number; plates: number; boxes: number }) {
  const parts = [
    {
      count: counts.jacks,
      kind: /\b(?:keystone|data|category ?[56]a?|cat ?[56]a?|ethernet|rj-?45|modular)\s+(?:punch[- ]?down )?(?:jacks?|connectors?|inserts?|modules?)\b|\bkeystone\b/i,
      name: 'Individual data jack',
    },
    {
      count: counts.plates,
      kind: /\b(?:(?:wall|face)[- ]?plate|[12](?:[- ]?port)? plate)s?\b/i,
      name: 'Complete two-port wall plate',
    },
    {
      count: counts.boxes,
      kind: /\b(?:surface(?:[- ]mount)?|outlet|back|wall)[- ](?:mounting )?box(?:es)?\b/i,
      name: 'Surface outlet box',
    },
  ];
  const prior = plan.pendingProducts ?? [];
  const hold: string[] = [];
  for (const { count, kind, name } of parts) {
    if (!Number.isSafeInteger(count) || count <= 0 || count > 1000) continue;
    if (prior.some((p) => p.name === name || kind.test(p.name + ' ' + p.query))) continue;
    const priced = plan.lines.filter((l) => kind.test(l.name + ' ' + l.model));
    if (priced.length) {
      // Bundles, inserts, partial quantities and kits need an explicit check,
      // never an automatic additional order.
      if (
        priced.reduce((qty, l) => qty + l.quantity, 0) !== count ||
        priced.some((l) => /\b(?:kit|pack|insert|assorted|bundle)\b/i.test(l.name))
      )
        hold.push(count + ' × ' + name + ' (check coverage)');
      continue;
    }
    hold.push(name);
    if (prior.length < 20) prior.push({ name, query: name, quantity: count, status: 'needs_match' });
  }
  if (!hold.length) return;
  plan.pendingProducts = prior;
  const check = 'Confirm outstanding equipment for data outlets · ' + hold.join(' · ');
  if (!plan.openQuestions.includes(check)) plan.openQuestions.push(check);
  plan.finished = false;
}
