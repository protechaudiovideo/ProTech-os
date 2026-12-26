import type { DraftPlan } from '@shared/schema/consultations';
import { excerpts } from './openai-draft';

export const changedWire =
  'Confirm labor coverage for wiring after a change of instructions. Check the original recording before including the affected pulls.';

// The catalog reader never sees sentences with private or financial
// information. A reversal there can veto a route, never substantiate one.
// Do not change any sentence numbers or copy the private words into a draft.
export function holdUnseenChanges(plan: DraftPlan, source: string) {
  const removed = source
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(
      (s) =>
        s &&
        /\b(?:wir(?:es?|ing)|pre[- ]?wir\w*|cabl(?:es?|ing)|cat[- ]?[5-8][ae]?|(?:ethernet|network|data) (?:runs?|lines?|drops?))\b/i.test(
          s,
        ) &&
        /\b(?:skip|forget|cancel\w*|withdraw\w*|hold off|changed? my mind|omit|defer\w*|instead|scratch|by others|failed|no longer|do not|don['’]t|will not|won['’]t|not needed|remove|(?:electrician|builder|owner|contractor|myself|ourselves) (?:will|can|is going to) (?:run|pull|install|handle)|(?:pull|run) .{0,40}(?:myself|ourselves))\b/i.test(
          s,
        ) &&
        !excerpts(s).length,
    );
  if (!removed.length) return;
  const routes = plan.prewire ?? [];
  for (const sentence of removed) {
    const words = ' ' + sentence.toLowerCase().replace(/[^a-z0-9]+/g, ' ') + ' ';
    const named = routes.filter((r) => {
      const room = r.room
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      return room.length > 2 && words.includes(' ' + room + ' ');
    });
    for (const r of named.length ? named : routes) {
      if (r.status !== 'new' && r.status !== 'reuse') continue;
      r.status = 'unknown';
      r.locations = null;
      r.cablesPerLocation = null;
      r.path = '';
      r.evidence = '';
      r.cuts = false;
      r.transition = false;
      delete r.provisional;
    }
  }
  if (!plan.openQuestions.includes(changedWire)) plan.openQuestions.push(changedWire);
  plan.finished = false;
}
