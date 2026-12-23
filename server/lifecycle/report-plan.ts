import { randomUUID } from 'node:crypto';
import type { ReportIssueKind, DailyReportInput, ReportDay } from '@shared/daily-reports';
import { needsFollowUp, reportItemName as normalize } from '@shared/daily-reports';
import type { Choice } from './report-evidence';
import { verifyMatch } from './report-matches';
import { isCatchAll } from '@shared/lifecycle';
import { badRequest, conflict, forbidden } from '../lib/http';
import { addDays } from './store';
import { verifyRevision } from './report-day';

export type Candidate = {
  choice?: Choice;
  id: string; kind: ReportIssueKind; description: string; note: string | null; quantity: number;
  ownerId: string; dueDate: string; existing: boolean; linked: boolean; match?: { id: string; version: string };
};
type Entry = {
  reviewReason?: string; sourceIds?: string[];
  issueId?: string; separate?: boolean; match?: Candidate['match']; quantity?: number; note?: string; ownerId?: string; dueDate?: string;
};

export function planReport(day: ReportDay, input: DailyReportInput) {
  if (!day.canFile || !day.lead) throw forbidden('Only the confirmed lead on site can file or correct this report.');
  verifyRevision(day.revision, input.revision);
  if (input.date !== day.date) throw conflict('Check the work date.');
  if (input.draftId && day.draft?.id !== input.draftId && day.report?.review?.draftId !== input.draftId)
    throw conflict('This draft has changed or belongs to a different job. Check the latest version.');
  const { toOrder, changeOrders, scopeChanges } = input.decisions;
  if ((toOrder === 'yes') !== !!input.toOrder.length) throw badRequest('Check the parts answer and the items listed.');
  if ((scopeChanges === 'yes') !== !!input.scopeChanges.length) throw badRequest('Check the scope answer and the changes listed.');
  if ((changeOrders === 'yes') !== !!input.changeOrders) throw badRequest('Check the change order answer and the details.');
  if (![input.done, input.left, input.wentWell, input.didntGoWell, input.notes, input.changeOrders].some(Boolean)
    && !input.toOrder.length && !input.scopeChanges.length && !day.engineering.length)
    throw badRequest('Describe what happened on site before filing.');

  const priorIds = new Set(day.report?.review?.issueIds);
  const items: Candidate[] = [];
  const withdrawn = new Set(input.withdrawIssueIds);
  const matches = (kind: ReportIssueKind, text: string) => (i: { kind: string; description: string }) =>
    i.kind === kind && normalize(i.description) === normalize(text);
  function add(kind: ReportIssueKind, text: string, line: Entry = {}) {
    const asLine = kind === 'part' || kind === 'scope';
    if (kind === 'scope' && isCatchAll(text)) throw badRequest('Name the specific work that changed.');
    if (line.match && (line.issueId || line.separate)) throw badRequest('Choose a matching item or a separate need.');
    if (line.issueId && line.separate) throw badRequest('Use an existing issue or add a separate one.');
    const explicit = line.match || line.separate;
    if (!explicit && (line.reviewReason || line.sourceIds?.length))
      throw badRequest('Attach a reason and sources only to a confirmed match or separate item.');
    const match = matches(kind, text);
    const prior = day.issues.filter(i => priorIds.has(i.id) && !withdrawn.has(i.id));
    const existing = line.issueId ? prior.find(i => i.id === line.issueId && i.kind === kind)
      : line.separate ? undefined
      : asLine ? prior.find(match) ?? day.issues.find(i => match(i) && !i.resolvedAt && !withdrawn.has(i.id))
      : prior.find(i => i.kind === kind);
    if (line.issueId && !existing) throw conflict('Use the current issue from this job and report.');
    const duplicate = items.find(i => i.id === existing?.id || (asLine && !line.issueId && !line.separate && match(i)));
    const quantity = line.quantity ?? 1;
    const note = line.note || null;
    if (duplicate) {
      if ((line.match && line.match.id !== duplicate.match?.id) || quantity !== duplicate.quantity || note !== duplicate.note || normalize(text) !== normalize(duplicate.description) ||
        (line.ownerId && line.ownerId !== duplicate.ownerId) || (line.dueDate && line.dueDate !== duplicate.dueDate))
        throw conflict('These lines may describe the same issue. Combine them or mark one as separate.');
      return;
    }
    if (line.match) {
      if (existing) throw conflict('This item already has a report issue. Review that issue instead.');
      verifyMatch({ kind, description: text, quantity, match:line.match }, day.openItems.find(item => item.id === line.match!.id));
    } else if (asLine && !existing && !line.separate && day.openItems.some(match)) {
      throw conflict('A matching item is already open. Confirm the match and quantity or mark a separate need.', 'report_match_required');
    }
    if (explicit && !line.reviewReason) throw badRequest('Explain why this is the same item or a separate need.');
    const choice: Choice | undefined = explicit ? {
      action: line.match ? 'match' : 'separate', reason: line.reviewReason!, sourceIds: [...new Set(line.sourceIds)],
    } : undefined;
    const linked = !!existing && existing.reportId !== day.report?.id;
    const ownerId = linked ? existing.ownerId : line.ownerId ?? existing?.ownerId ?? day.lead!.id;
    const dueDate = linked ? existing.dueDate : line.dueDate ?? existing?.dueDate ?? addDays(day.date, 1);
    if (!day.people.some(p => p.id === ownerId) && ownerId !== existing?.ownerId)
      throw badRequest('Pick an active person for each follow-up.');
    if (dueDate < day.date && dueDate !== existing?.dueDate) throw badRequest('A follow-up cannot be due before the visit.');
    if (existing && (linked || existing.resolvedAt) &&
      ((linked ? normalize(text) !== normalize(existing.description) : text !== existing.description || note !== existing.note) ||
       quantity !== existing.quantity || ownerId !== existing.ownerId || dueDate !== existing.dueDate))
      throw conflict(linked ? 'This issue belongs to another day. Correct it there or mark a separate item.'
        : 'This issue is already done. Reopen it before editing.');
    items.push({ id: existing?.id ?? randomUUID(), kind, description: text, quantity, note,
      ownerId, dueDate, existing: !!existing, linked, match:line.match, choice });
  }
  for (const line of input.toOrder) add('part', line.item, line);
  for (const line of input.scopeChanges) add('scope', line.description, line);
  if (needsFollowUp(input.left)) add('work', input.left, input.followUp?.work);
  if (needsFollowUp(input.didntGoWell)) add('trouble', input.didntGoWell, input.followUp?.trouble);
  if (changeOrders !== 'none') add('change', input.changeOrders || 'Check whether a change order is needed.', input.followUp?.change);
  if (toOrder === 'unsure') add('parts_review', 'Check whether parts are needed.', input.followUp?.parts_review);
  if (scopeChanges === 'unsure') add('scope_review', 'Check whether the scope changed.', input.followUp?.scope_review);

  const removed = day.issues.filter(i => priorIds.has(i.id) && !items.some(x => x.id === i.id));
  if (removed.some(i => ['part', 'scope'].includes(i.kind) && !withdrawn.has(i.id)) ||
    [...withdrawn].some(id => !removed.some(i => i.id === id && ['part', 'scope'].includes(i.kind))))
    throw conflict('Review the existing lines. Remove each withdrawn request or change explicitly.');
  return { items, removed: removed.filter(i => i.reportId === day.report?.id) };
}
