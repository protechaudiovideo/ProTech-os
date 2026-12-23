// The job closeout (plan 5.3 "closeout package"; MNY-070..MNY-077), on the job page's Closeout tab, between the
// lifecycle's "Punch list"/"Complete" and "Final invoice"/"Service" stages:
//   1. every line confirmed installed — by a person, line by line (never automatic);
//   2. no open change orders (drafts with lines, waiting for Ben, approved but not sent) — or acknowledged;
//   3. the installed lines copied into the client site's equipment register (service desk);
//   4. the as-built and client guide PDF;
//   5. service plan: enrolled, or declined (six finished clients who chose a plan were never set up);
//   6. the handover installment is due on verified client training and use. The office can be notified separately.
// The lifecycle reads 4–6 back: "Final invoice" is done once the final milestone is invoiced, "Service" once the plan
// step is done (registerStageAuto in index.ts).
import { eq, sql } from 'drizzle-orm';
import { jobCloseout, type CloseoutMark, type JobCloseout } from '@shared/schema';
import { CLOSEOUT_STEPS, type CloseoutStepKey } from '@shared/money';
import { productCheckHold } from '@shared/product-checks';
import { planTier } from '@shared/service';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { notify } from '../platform/notifications';
import { adminIds } from '../lifecycle/approvals';
import { unsentChangeOrders } from '../lifecycle/change-orders';
import { clientGuide } from '../service/owner-guide';
import { jobOr404, localDate } from '../lifecycle/store';
import { jobLines } from '../lifecycle/readiness';
import { lockItem } from '../purchasing/fulfillment-data';
import { openProductChecks } from '../purchasing/product-check-data';
import { currentSiteProof } from './handover-proof';
import { installationLines } from './installed';
import { activePlan } from '../service/plans';
import { ensureSiteForJob, installedLines, syncRegisterFromJob } from '../service/sites';
import { lockBillingJob } from './evidence';
import { finalMilestone, getSchedule, lockMilestone, milestoneEvidence, requireEarned, updateMilestone } from './milestones';
import { renderClientGuidePdf } from './guide-pdf';
import { runInvoiceAutomation } from './automation';

type Row = Record<string, unknown>;
const s = (v: unknown) => (v == null || v === '' ? null : String(v));

export async function getCloseout(db: Db, jobId: string): Promise<JobCloseout> {
  const [row] = await db.select().from(jobCloseout).where(eq(jobCloseout.jobId, jobId));
  return row ?? { jobId, planDecision: null, guideMadeAt: null, registerSynced: null, finalInvoice: null, changeOrdersAck: null, updatedAt: new Date(0) };
}

export async function saveCloseout(db: Db, jobId: string, patch: Partial<typeof jobCloseout.$inferInsert>) {
  await db.insert(jobCloseout).values({ jobId, ...patch, updatedAt: new Date() }).onConflictDoUpdate({ target: jobCloseout.jobId, set: { ...patch, updatedAt: new Date() } });
}

export const mark = (p: { userId: string | null; name: string }, note?: string): CloseoutMark => ({ at: new Date().toISOString(), byId: p.userId, byName: p.name, ...(note ? { note } : {}) });

export interface CloseoutView {
  steps: Array<{ key: CloseoutStepKey; label: string; done: boolean; detail: string | null }>;
  lines: Array<{ id: string; name: string; location: string | null; required: number; installed: number; tracked: boolean; hold: boolean; done: boolean; checkProjectId?: string }>;
  openChangeOrders: Array<{ id: string; seq: number; status: string; lines: number }>;
  site: { id: string; name: string } | null;
  plan: { tier: string; tierName: string; billingPeriod: string; renewalDate: string } | null;
  planDecision: JobCloseout['planDecision'];
  finalEligible: boolean;
  finalMilestone: { id: string; label: string; invoiced: boolean; triggeredAt: string | null; state: string } | null;
  racks: Array<{ id: string; name: string }>;
  ready: boolean;
}

export async function closeoutView(db: Db, jobId: string, finance = false): Promise<CloseoutView> {
  const job = await jobOr404(db, jobId);
  const [c, { rows }, unsent, plan, { milestones }] = await Promise.all([getCloseout(db, jobId), installationLines(db, jobId), unsentChangeOrders(db), activePlan(db, job?.customerId ?? null, null, jobId), getSchedule(db, jobId)]);
  const lines = rows.map(({ line: r, ...counts }) => ({
    id: String(r.id), name: String(r.item_name ?? r.model_part_sku ?? 'Item'), location: s(r.location), ...counts,
  }));
  const open = unsent.filter((u) => u.jobId === jobId).map((u) => ({ id: u.id, seq: u.seq, status: u.status, lines: u.lines }));
  const [siteRow] = c.registerSynced?.siteId ? (await db.execute(sql`select id, name from core.service_sites where id = ${c.registerSynced.siteId}`)).rows as Row[] : [];
  const fm = finalMilestone(milestones);
  const due = fm ? await milestoneEvidence(db, fm) : null;
  const finalEligible = !!due?.date && due.date <= localDate() && due.trigger === 'substantial_completion';
  const state = !fm ? 'Review the payment schedule with the office' : fm.paidAt ? 'Paid' : fm?.invoicedAt ? 'Sent' : fm?.invoiceNumber
    ? (fm.approvalStatus === 'pending' ? 'Issued, pending approval' : 'Issued, awaiting delivery')
    : finalEligible ? 'Earned at handover' : 'Waiting for handover';
  const triggered = !!fm && (!!fm.invoiceNumber || !!fm.invoicedAt || !!fm.paidAt ||
    (finalEligible && c.finalInvoice?.milestoneId === fm.id && fm.triggeredAt === due?.date));
  const racks = ((await db.execute(sql`select pr.id, coalesce(v.doc->'rack'->>'name', 'Rack') as name from rackbuilder.project_racks pr join rackbuilder.projects p on p.id = pr.project_id
    left join rackbuilder.rack_versions v on v.rack_id = pr.id and v.version = coalesce(pr.approved_version, pr.current_version)
    where p.core_project_id = ${jobId} and p.archived = false order by name`)).rows as Row[]).map((r) => ({ id: String(r.id), name: String(r.name) }));

  const operationallyClosed = (await db.execute(sql`select 1 from core.job_handovers h
    join core.projects j on j.id=h.job_id where h.job_id = ${jobId}
    and ${currentSiteProof('training')} and ${currentSiteProof('programming')}
    and ${currentSiteProof('handover')} and ${currentSiteProof('support')}
    and h.handover_on is not null and h.punch_complete_on is not null and h.support_on is not null
    and not exists (select 1 from core.job_punch_items i where i.job_id = h.job_id and i.resolved_on is null)`)).rows.length > 0;
  const notInstalled = lines.filter((l) => !l.done);
  const checkOpen = lines.some(l => l.checkProjectId !== undefined);
  const planDone = !!c.planDecision || !!plan;
  const steps: CloseoutView['steps'] = CLOSEOUT_STEPS.map((st) => {
    if (checkOpen && (st.key === 'register' || st.key === 'guide'))
      return { ...st, done: false, detail: productCheckHold };
    switch (st.key) {
      case 'installed':
        return { ...st, done: lines.length > 0 && notInstalled.length === 0, detail: !lines.length ? 'No materials list is linked to this job.' : notInstalled.length ? `${notInstalled.length} of ${lines.length} lines not confirmed installed.` : `All ${lines.length} lines confirmed installed.` };
      case 'change_orders':
        return { ...st, done: open.length === 0 || !!c.changeOrdersAck, detail: open.length ? (c.changeOrdersAck ? `Acknowledged by ${c.changeOrdersAck.byName}${finance && c.changeOrdersAck.note ? ' · ' + c.changeOrdersAck.note : ''}`.trim() : `${open.length} change order${open.length === 1 ? '' : 's'} not sent to the client yet.`) : 'None open.' };
      case 'register':
        return { ...st, done: !!c.registerSynced, detail: c.registerSynced ? `${c.registerSynced.added} added to ${String(siteRow?.name ?? 'the site')} by ${c.registerSynced.byName}` : null };
      case 'guide':
        return { ...st, done: !!c.guideMadeAt, detail: c.guideMadeAt ? `Made by ${c.guideMadeAt.byName}, ${localDate(new Date(c.guideMadeAt.at))}` : null };
      case 'plan':
        return { ...st, done: planDone, detail: plan ? `${planTier(plan.tier)?.name ?? plan.tier} plan, ${plan.billingPeriod}` : c.planDecision?.decision === 'declined' ? `Declined (${c.planDecision.byName}${finance && c.planDecision.note ? `: ${c.planDecision.note}` : ''})` : null };
      case 'final_invoice':
        return { ...st, done: triggered, detail: finance ? state : finalEligible
          ? 'Handover confirmed. The office can review the agreed installment.' : 'Confirm installation, training and client use first.' };
    }
  });
  return {
    steps, lines, openChangeOrders: open,
    site: siteRow ? { id: String(siteRow.id), name: String(siteRow.name) } : null,
    plan: plan ? { tier: plan.tier, tierName: planTier(plan.tier)?.name ?? plan.tier, billingPeriod: plan.billingPeriod, renewalDate: plan.renewalDate } : null,
    planDecision: !finance && c.planDecision ? { ...c.planDecision, note: undefined } : c.planDecision,
    finalEligible,
    finalMilestone: fm && finance ? { id: fm.id, label: fm.label, invoiced: !!fm.invoicedAt, triggeredAt: fm.triggeredAt, state } : null,
    racks,
    ready: operationallyClosed && steps.every((x) => x.done),
  };
}

/** A person confirms one line installed (MNY-071). Never done by a bot or automatically (SPN-041). */
export async function confirmLineInstalled(db: Db, jobId: string, itemId: string, by: { userId: string; name: string }, installed = true) {
  await db.transaction(async tx => {
    // Use the same list then item lock order as product review. An old job
    // cannot confirm or undo an item while its list is being reassigned.
    const [list] = (await tx.execute<{ id: string }>(sql`select p.id from projects.projects p
      join projects.items i on i.project_id=p.id where p.core_project_id=${jobId} and i.id=${itemId} for share of p`)).rows;
    if (!list) throw notFound('That line is not on this job’s materials list.');
    await lockItem(tx, itemId);
    const { rows } = await jobLines(tx, jobId);
    const line = rows.find((r) => String(r.id) === itemId && r.project_id === list.id);
    if (!line) throw notFound('That line is not on this job’s materials list.');
    const tracked = await tx.execute(sql`select 1 from purchasing.room_requirements
      where item_id=${itemId} and archived_at is null limit 1`);
    if (tracked.rowCount) throw conflict('Record installation for these units in Inventory staging.', 'tracked_installation');
    // Opening and resolving a discrepancy use the same item lock. An undo
    // can still correct a mistaken observation without clearing the check.
    if (installed && (await openProductChecks(tx, [itemId])).has(itemId))
      throw conflict(productCheckHold, 'product_check');
    const qty = Number(line.qty_required ?? 0);
    const next = installed ? { qty: qty || 1, flag: 'Yes', status: 'Installed' } : { qty: 0, flag: 'No', status: String(line.status ?? 'Onsite') === 'Installed' ? 'Onsite' : String(line.status ?? 'Onsite') };
    const changed = await tx.execute(sql`update projects.items set qty_installed = ${next.qty}, installed = ${next.flag}, last_updated_status_1 = ${next.status}, status_1_updated_at = now(),
      updated_by_user_id = ${by.userId}, updated_at = now() where id = ${itemId} and project_id = ${list.id}`);
    if (!changed.rowCount) throw conflict('The equipment list changed. Refresh the job and review this item.');
    await tx.execute(sql`insert into projects.item_activity_log (item_id, user_id, user_name, field_name, old_value, new_value, change_type)
      values (${itemId}, ${by.userId}, ${by.name}, 'installed', ${String(line.installed ?? 'No')}, ${next.flag}, 'update')`);
  });
  return closeoutView(db, jobId);
}

/** Step 3: the job's site, and its installed lines in the register (once per line). */
export async function syncRegister(db: Db, jobId: string, by: { userId: string; name: string }) {
  return db.transaction(async tx => {
    const site = await ensureSiteForJob(tx, jobId, by.userId);
    const out = await syncRegisterFromJob(tx, jobId, site.id);
    await saveCloseout(tx, jobId, { registerSynced: { ...mark(by), siteId: site.id, added: out.added } });
    return { site, ...out };
  });
}

/**
 * Optional office handoff. This button cannot attest to training, turn a scheduled date into work,
 * or invoice unrelated installments. Automatic schedules also run independently on the daily worker.
 */
export async function triggerFinalInvoice(db: Db, jobId: string, by: { userId: string; name: string; isAdmin: boolean }, override?: string) {
  const result = await db.transaction(async tx => {
    await lockBillingJob(tx, jobId);
    const { milestones } = await getSchedule(tx, jobId);
    const candidate = finalMilestone(milestones);
    if (!candidate) throw conflict('Review the signed schedule with the office. No handover installment is defined.', 'no_final_milestone');
    const fm = await lockMilestone(tx, candidate.id);
    const earned = await requireEarned(tx, fm);
    if (earned.trigger !== 'substantial_completion') throw conflict('The signed terms specify a different event.', 'no_final_milestone');
    const existing = await getCloseout(tx, jobId);
    if (fm.invoicedAt || fm.paidAt || fm.invoiceNumber) return null;
    if (existing.finalInvoice?.milestoneId === fm.id && fm.triggeredAt === earned.date) return null;
    await updateMilestone(tx, fm.id, { triggeredAt: earned.date });
    await saveCloseout(tx, jobId, { finalInvoice: { ...mark(by, override), milestoneId: fm.id } });
    return { fm, due: earned.date };
  });
  if (result) {
    const { fm, due } = result;
    await runInvoiceAutomation(db, { jobId, milestoneId: fm.id });
    const job = await jobOr404(db, jobId);
    await notify(db, {
      userIds: await adminIds(db), module: 'crm', kind: 'final_invoice_due',
      title: 'Final invoice due for ' + (job.customerName ?? job.name),
      body: job.name + ' reached handover on ' + due + '. Review the agreed installment on the job.',
      url: '/projects/' + jobId + '?tab=invoices', dedupeKey: 'final-invoice:' + fm.id,
    });
  }
  return closeoutView(db, jobId);
}

/** Generate only the client-safe projection. Technical records stay in Service. */
export async function buildClientGuide(db: Db, jobId: string) {
  return renderClientGuidePdf(await clientGuide(db, jobId));
}

export { installedLines };
