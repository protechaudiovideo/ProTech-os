import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import {
  changeOrderItems, changeOrders, dailyReports, lifecyclePurchaseRequests as stored, projects, purchaseRequests,
  reportIssues as issues, users,
} from '@shared/schema';
import { runsJobs } from '@shared/lifecycle';
import { projects as lists } from '@shared/schema/projects';
import type { ReportIssue, issueUpdateSchema } from '@shared/daily-reports';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { reportResolutionHolds } from './report-outcomes';
import { addChangeOrderItem, removeChangeOrderItem, updateChangeOrderItem } from './change-orders';
import { createPurchaseRequest, type PurchaseRequestResult } from './purchasing-hooks';
import { advanceDay, lockDay, reportPeople, verifyRevision, type Author, type Worker } from './report-day';
import type { Candidate, planReport } from './report-plan';
import { linkPart, linkScope } from './report-matches';

export async function listReportIssues(db: Db, actor: Worker, filter: { jobId?: string; reportId?: string; linked?: string[]; jobs?: string[] }) {
  const manager = runsJobs(actor);
  const rows = await db.select({
    issue: issues, jobName: projects.name, ownerName: users.name, lead: dailyReports.authorId,
  }).from(issues).innerJoin(projects, eq(projects.id, issues.jobId))
    .innerJoin(dailyReports, eq(issues.reportId, dailyReports.id)).innerJoin(users, eq(issues.ownerId, users.id))
    .where(and(isNull(issues.withdrawnAt),
      filter.jobId ? eq(issues.jobId, filter.jobId)
        : or(eq(issues.ownerId, actor.userId), inArray(issues.jobId, filter.jobs ?? [])),
      filter.reportId ? or(isNull(issues.resolvedAt), eq(issues.reportId, filter.reportId), inArray(issues.id, filter.linked ?? [])) : isNull(issues.resolvedAt)))
    .orderBy(asc(issues.dueDate), asc(issues.createdAt));
  const holds = await reportResolutionHolds(db, rows.map(row => row.issue));
  return rows.map(({ issue: i, ownerName, jobName, lead }): ReportIssue => ({
    id: i.id, jobId: i.jobId, reportId: i.reportId, jobName, kind: i.kind,
    description: i.description, quantity: i.quantity, note: i.note, ownerId: i.ownerId, ownerName,
    dueDate: i.dueDate, resolvedAt: i.resolvedAt?.toISOString() ?? null, revision: i.revision,
    resolutionHold: holds.get(i.id) ?? null,
    canResolve: !holds.has(i.id) && (manager || i.ownerId === actor.userId || lead === actor.userId),
    canAssign: manager || lead === actor.userId,
  }));
}

export async function updateReportIssue(db: Db, actor: Worker, input: z.infer<typeof issueUpdateSchema>) {
  if (input.resolved == null && !input.ownerId && !input.dueDate) throw badRequest('Choose what to update.');
  return db.transaction(async tx => {
    const [source] = await tx.select({ jobId: issues.jobId, date: dailyReports.reportDate, leadId: dailyReports.authorId })
      .from(issues).innerJoin(dailyReports, eq(dailyReports.id, issues.reportId)).where(eq(issues.id, input.issueId));
    if (!source) throw notFound();
    const day = await lockDay(tx, source.jobId, source.date);
    const [issue] = await tx.select().from(issues).where(and(eq(issues.id, input.issueId), isNull(issues.withdrawnAt))).for('update');
    if (!issue) throw notFound();
    const manager = runsJobs(actor);
    const canAssign = manager || source.leadId === actor.userId;
    if (!canAssign && (issue.ownerId !== actor.userId || input.ownerId || input.dueDate)) throw forbidden();
    verifyRevision(issue.revision, input.revision);
    if (input.resolved) {
      const reason = (await reportResolutionHolds(tx, [issue], true)).get(issue.id);
      if (reason) throw conflict(reason, 'report_issue_pending');
    }
    if (input.ownerId && !(await reportPeople(tx)).some(p => p.id === input.ownerId
      && (manager || p.manager || day.attendeeIds.includes(p.id)))) throw badRequest('Choose an active field worker.');
    if (input.dueDate && input.dueDate < source.date) throw badRequest('The deadline is before the visit.');
    const [saved] = await tx.update(issues).set({
      ownerId: input.ownerId, dueDate: input.dueDate, revision: issue.revision + 1,
      ...(input.resolved != null && { resolvedAt: input.resolved ? new Date() : null, resolvedBy: input.resolved ? actor.userId : null }),
    }).where(eq(issues.id, issue.id)).returning();
    await advanceDay(tx, source.jobId, source.date);
    return { id: saved!.id, revision: saved!.revision, ownerId: saved!.ownerId, dueDate: saved!.dueDate, resolvedAt: saved!.resolvedAt };
  });
}

type Issue = typeof issues.$inferSelect;
const held = () => conflict('The office has changed or acted on this item. Keep the original and ask the project manager to reconcile it.', 'issue_held');

// Preview reads the same evidence without a write or a row lock. Filing
// repeats the checks under the job lock and locks the original sources.
async function editablePart(db: Db, old: Issue, lock: boolean) {
  const storedQuery = db.select().from(stored).where(and(eq(stored.id, old.requestId!), eq(stored.jobId, old.jobId)));
  const [link] = await (lock ? storedQuery.for('update') : storedQuery);
  if (!link || link.source !== 'daily_report' || link.sourceRef !== old.id || !['needed', 'requested'].includes(link.status)
    || link.description !== old.description || link.note !== old.note || link.quantity !== old.quantity) throw held();
  if (link.externalRef) {
    const source = db.select({ request:purchaseRequests }).from(purchaseRequests)
      .innerJoin(lists, eq(lists.id, purchaseRequests.projectId)).where(and(
        eq(purchaseRequests.id, link.externalRef), eq(purchaseRequests.coreProjectId, old.jobId),
        eq(lists.coreProjectId, old.jobId), eq(lists.status, 'Active'),
      ));
    const [row] = await (lock ? source.for('update') : source);
    const request = row?.request;
    if (!request || request.source !== 'daily_report' || request.orderId || request.unitCostCents != null
      || request.issueRef !== old.id || request.purpose !== 'unexpected' || request.ancillaryCents || request.projectItemId
      || request.status !== (link.status === 'needed' ? 'flagged' : 'open')
      || request.itemName !== old.description || request.quantity !== old.quantity || request.note !== old.note) throw held();
  } else if (link.handedOffAt) throw held();
  return link;
}

async function editableScope(db: Db, old: Issue, lock: boolean) {
  const query = db.select({ item: changeOrderItems }).from(changeOrderItems)
    .innerJoin(changeOrders, eq(changeOrders.id, changeOrderItems.changeOrderId))
    .where(and(eq(changeOrderItems.id, old.changeItemId!), eq(changeOrderItems.jobId, old.jobId),
      eq(changeOrders.jobId, old.jobId), eq(changeOrders.status, 'draft'), isNull(changeOrders.field)));
  const [line] = await (lock ? query.for('update') : query);
  if (!line || line.item.kind !== 'scope' || line.item.source !== 'daily_report' || line.item.sourceRef !== old.id
    || line.item.removedAt || line.item.unitPriceCents != null || line.item.description !== old.description
    || line.item.note !== old.note || line.item.quantity !== old.quantity) throw held();
  return line.item.id;
}

async function checkEdit(db: Db, old: Issue, next: Candidate | undefined, lock: boolean) {
  if (next && old.description === next.description && old.note === next.note && old.quantity === next.quantity) return;
  if (!next) {
    if (old.resolvedAt && ['part','scope'].includes(old.kind)) throw held();
    const [otherDay] = await db.select({ id: dailyReports.id }).from(dailyReports)
      .where(and(eq(dailyReports.jobId, old.jobId), sql`${dailyReports.id} <> ${old.reportId}`,
        sql`(${dailyReports.review}->'issueIds') ? ${old.id}`)).limit(1);
    if (otherDay) throw conflict('Another report also references this issue. Reconcile it there before withdrawing it.');
  }
  if (old.kind === 'part') return { kind: 'part' as const, link:await editablePart(db, old, lock) };
  if (old.kind === 'scope') return { kind: 'scope' as const, id:await editableScope(db, old, lock) };
}

export async function previewIssueEdits(db: Db, jobId: string, plan: ReturnType<typeof planReport>) {
  const proposed = new Map(plan.items.filter(i => i.existing && !i.linked).map(item => [item.id,item]));
  const ids = [...proposed.keys(), ...plan.removed.map(item => item.id)];
  if (!ids.length) return;
  const active = await db.select().from(issues).where(and(
    eq(issues.jobId, jobId), inArray(issues.id, ids), isNull(issues.withdrawnAt),
  ));
  if (active.length !== ids.length) throw conflict('The report changed. Refresh the latest version.');
  for (const old of active) await checkEdit(db,old,proposed.get(old.id),false);
}

async function synchronize(tx: Db, userId: string, old: Issue, next?: Candidate) {
  const approved = await checkEdit(tx, old, next, true);
  if (approved?.kind === 'part') {
    if (approved.link.externalRef) await tx.update(purchaseRequests).set({
      ...(next ? { itemName: next.description, quantity: next.quantity, note: next.note } : { status: 'cancelled' as const }),
      updatedAt: new Date(),
    }).where(eq(purchaseRequests.id, approved.link.externalRef));
    await tx.update(stored).set(next
      ? { description: next.description, quantity: next.quantity, note: next.note }
      : { status: 'cancelled' }).where(eq(stored.id, approved.link.id));
  } else if (approved?.kind === 'scope') {
    if (next) await updateChangeOrderItem(tx, approved.id, { description: next.description, note: next.note });
    else await removeChangeOrderItem(tx, approved.id, userId);
  }
}

export async function applyIssues(tx: Db, author: Author, jobId: string, reportId: string, plan: ReturnType<typeof planReport>) {
  const purchase: PurchaseRequestResult[] = [];
  const changes: { id: string; deduped: boolean }[] = [];
  const active = await tx.select().from(issues).where(and(eq(issues.jobId, jobId), isNull(issues.withdrawnAt))).for('update');
  if ([...plan.items, ...plan.removed].some(i => i.kind === 'scope'))
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'change-order:' + jobId}))`);
  for (const removed of plan.removed) {
    const old = active.find(i => i.id === removed.id)!;
    await synchronize(tx, author.userId, old);
    await tx.update(issues).set({ withdrawnAt: new Date(), revision: old.revision + 1 }).where(eq(issues.id, old.id));
  }
  for (const candidate of plan.items) {
    const { id, kind, description, quantity, note, ownerId, dueDate } = candidate;
    const old = active.find(i => i.id === id);
    const details = { description, quantity, note, ownerId, dueDate };
    if (old) {
      if (!candidate.linked) {
        await synchronize(tx, author.userId, old, candidate);
        await tx.update(issues).set({ ...details, revision: old.revision + 1 }).where(eq(issues.id, id));
      }
      if (old.requestId) {
        const [link] = await tx.select().from(stored).where(eq(stored.id, old.requestId));
        if (link) purchase.push({
          id: link.externalRef ?? link.id, status: link.status === 'needed' ? 'needed' : 'requested',
          system: link.externalRef ? 'purchasing' : 'lifecycle', deduped: true,
        });
      }
      if (old.changeItemId) changes.push({ id: old.changeItemId, deduped: true });
      continue;
    }
    const common = { jobId, description, note, source: 'daily_report' as const, sourceRef: id, dedupeKey: 'daily-issue:' + id };
    const by = { userId: author.userId, name: author.name };
    let requestId: string | undefined;
    let changeItemId: string | undefined;
    if (kind === 'part') {
      const input = { ...common, quantity, requestedBy: { ...by, fieldOnly: !runsJobs(author) } };
      const result = candidate.match ? await linkPart(tx, jobId, candidate, input) : await createPurchaseRequest(tx, input);
      const [link] = await tx.select({ id: stored.id }).from(stored).where(eq(stored.dedupeKey, common.dedupeKey));
      requestId = link?.id;
      purchase.push(result);
    }
    if (kind === 'scope') {
      if (candidate.match) {
        changeItemId = await linkScope(tx,jobId,candidate);
        changes.push({ id: changeItemId, deduped:true });
      } else {
        const result = await addChangeOrderItem(tx, { ...common, kind: 'scope', by });
        changeItemId = result.item.id;
        changes.push({ id: changeItemId, deduped: result.deduped });
      }
    }
    await tx.insert(issues).values({ id, jobId, reportId, kind, ...details, requestId, changeItemId });
  }
  return { purchaseRequests: purchase, changeOrderLines: changes };
}
