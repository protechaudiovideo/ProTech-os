// The job closeout (plan 5.3 "closeout package"; MNY-070..MNY-077), on the job page's Closeout tab, between the
// lifecycle's "Punch list"/"Complete" and "Final invoice"/"Service" stages:
//   1. every line confirmed installed — by a person, line by line (never automatic);
//   2. no open change orders (drafts with lines, waiting for Ben, approved but not sent) — or acknowledged;
//   3. the installed lines copied into the client site's equipment register (service desk);
//   4. the as-built and client guide PDF;
//   5. service plan: enrolled, or declined (six finished clients who chose a plan were never set up);
//   6. the final invoice triggered: the final milestone becomes due today and the office is told.
// The lifecycle reads 4–6 back: "Final invoice" is done once the final milestone is invoiced, "Service" once the plan
// step is done (registerStageAuto in index.ts).
import { eq, sql } from 'drizzle-orm';
import { jobCloseout, type CloseoutMark, type JobCloseout } from '@shared/schema';
import { CLOSEOUT_STEPS, type CloseoutStepKey } from '@shared/money';
import { planTier, splitSerialMac } from '@shared/service';
import type { Db } from '../db';
import { conflict, notFound } from '../lib/http';
import { notify } from '../platform/notifications';
import { adminIds } from '../lifecycle/approvals';
import { unsentChangeOrders } from '../lifecycle/change-orders';
import { listLogins, revealLogin } from '../lifecycle/logins';
import { jobOr404, localDate } from '../lifecycle/store';
import { jobLines } from '../lifecycle/readiness';
import { activePlan } from '../service/plans';
import { ensureSiteForJob, installedLines, syncRegisterFromJob } from '../service/sites';
import { finalMilestone, getSchedule, updateMilestone } from './milestones';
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

const isInstalled = (r: Row) => String(r.installed ?? '') === 'Yes' || (Number(r.qty_installed ?? 0) > 0 && Number(r.qty_installed ?? 0) >= Number(r.qty_required ?? 0));

export interface CloseoutView {
  steps: Array<{ key: CloseoutStepKey; label: string; done: boolean; detail: string | null }>;
  lines: Array<{ id: string; name: string; location: string | null; required: number; installed: number; done: boolean }>;
  openChangeOrders: Array<{ id: string; seq: number; status: string; lines: number }>;
  site: { id: string; name: string } | null;
  plan: { tier: string; tierName: string; billingPeriod: string; renewalDate: string } | null;
  planDecision: JobCloseout['planDecision'];
  finalMilestone: { id: string; label: string; invoiced: boolean; triggeredAt: string | null } | null;
  racks: Array<{ id: string; name: string }>;
  ready: boolean;
}

export async function closeoutView(db: Db, jobId: string): Promise<CloseoutView> {
  const job = await jobOr404(db, jobId);
  const [c, { rows }, unsent, plan, { milestones }] = await Promise.all([getCloseout(db, jobId), jobLines(db, jobId), unsentChangeOrders(db), activePlan(db, job?.customerId ?? null, null, jobId), getSchedule(db, jobId)]);
  const lines = rows.map((r) => ({
    id: String(r.id), name: String(r.item_name ?? r.model_part_sku ?? 'Item'), location: s(r.location), required: Number(r.qty_required ?? 0),
    installed: Number(r.qty_installed ?? (String(r.installed) === 'Yes' ? r.qty_required : 0) ?? 0), done: isInstalled(r),
  }));
  const open = unsent.filter((u) => u.jobId === jobId).map((u) => ({ id: u.id, seq: u.seq, status: u.status, lines: u.lines }));
  const [siteRow] = c.registerSynced?.siteId ? (await db.execute(sql`select id, name from core.service_sites where id = ${c.registerSynced.siteId}`)).rows as Row[] : [];
  const fm = finalMilestone(milestones);
  const racks = ((await db.execute(sql`select pr.id, coalesce(v.doc->'rack'->>'name', 'Rack') as name from rackbuilder.project_racks pr join rackbuilder.projects p on p.id = pr.project_id
    left join rackbuilder.rack_versions v on v.rack_id = pr.id and v.version = coalesce(pr.approved_version, pr.current_version)
    where p.core_project_id = ${jobId} and p.archived = false order by name`)).rows as Row[]).map((r) => ({ id: String(r.id), name: String(r.name) }));

  const notInstalled = lines.filter((l) => !l.done);
  const planDone = !!c.planDecision || !!plan;
  const steps: CloseoutView['steps'] = CLOSEOUT_STEPS.map((st) => {
    switch (st.key) {
      case 'installed':
        return { ...st, done: lines.length > 0 && notInstalled.length === 0, detail: !lines.length ? 'No materials list is linked to this job.' : notInstalled.length ? `${notInstalled.length} of ${lines.length} lines not confirmed installed.` : `All ${lines.length} lines confirmed installed.` };
      case 'change_orders':
        return { ...st, done: open.length === 0 || !!c.changeOrdersAck, detail: open.length ? (c.changeOrdersAck ? `Acknowledged by ${c.changeOrdersAck.byName}: ${c.changeOrdersAck.note ?? ''}`.trim() : `${open.length} change order${open.length === 1 ? '' : 's'} not sent to the client yet.`) : 'None open.' };
      case 'register':
        return { ...st, done: !!c.registerSynced, detail: c.registerSynced ? `${c.registerSynced.added} added to ${String(siteRow?.name ?? 'the site')} by ${c.registerSynced.byName}` : null };
      case 'guide':
        return { ...st, done: !!c.guideMadeAt, detail: c.guideMadeAt ? `Made by ${c.guideMadeAt.byName}, ${localDate(new Date(c.guideMadeAt.at))}` : null };
      case 'plan':
        return { ...st, done: planDone, detail: plan ? `${planTier(plan.tier)?.name ?? plan.tier} plan, ${plan.billingPeriod}` : c.planDecision?.decision === 'declined' ? `Declined (${c.planDecision.byName}${c.planDecision.note ? `: ${c.planDecision.note}` : ''})` : null };
      case 'final_invoice':
        return { ...st, done: !!c.finalInvoice, detail: c.finalInvoice ? `Triggered by ${c.finalInvoice.byName}, ${localDate(new Date(c.finalInvoice.at))}` : null };
    }
  });
  return {
    steps, lines, openChangeOrders: open,
    site: siteRow ? { id: String(siteRow.id), name: String(siteRow.name) } : null,
    plan: plan ? { tier: plan.tier, tierName: planTier(plan.tier)?.name ?? plan.tier, billingPeriod: plan.billingPeriod, renewalDate: plan.renewalDate } : null,
    planDecision: c.planDecision,
    finalMilestone: fm ? { id: fm.id, label: fm.label, invoiced: !!fm.invoicedAt, triggeredAt: fm.triggeredAt } : null,
    racks,
    ready: steps.every((x) => x.done),
  };
}

/** A person confirms one line installed (MNY-071). Never done by a bot or automatically (SPN-041). */
export async function confirmLineInstalled(db: Db, jobId: string, itemId: string, by: { userId: string; name: string }, installed = true) {
  const { rows } = await jobLines(db, jobId);
  const line = rows.find((r) => String(r.id) === itemId);
  if (!line) throw notFound('That line is not on this job’s materials list.');
  const qty = Number(line.qty_required ?? 0);
  const next = installed ? { qty: qty || 1, flag: 'Yes', status: 'Installed' } : { qty: 0, flag: 'No', status: String(line.status ?? 'Onsite') === 'Installed' ? 'Onsite' : String(line.status ?? 'Onsite') };
  await db.execute(sql`update projects.items set qty_installed = ${next.qty}, installed = ${next.flag}, last_updated_status_1 = ${next.status}, status_1_updated_at = now(),
    updated_by_user_id = ${by.userId}, updated_at = now() where id = ${itemId}`);
  await db.execute(sql`insert into projects.item_activity_log (item_id, user_id, user_name, field_name, old_value, new_value, change_type)
    values (${itemId}, ${by.userId}, ${by.name}, 'installed', ${String(line.installed ?? 'No')}, ${next.flag}, 'update')`);
  return closeoutView(db, jobId);
}

/** Step 3: the job's site, and its installed lines in the register (once per line). */
export async function syncRegister(db: Db, jobId: string, by: { userId: string; name: string }) {
  const site = await ensureSiteForJob(db, jobId, by.userId);
  const out = await syncRegisterFromJob(db, jobId, site.id);
  await saveCloseout(db, jobId, { registerSynced: { ...mark(by), siteId: site.id, added: out.added } });
  return { site, ...out };
}

/** Step 6: the final milestone is due today; admins (the office) are told. Needs steps 1 and 2 unless an admin overrides. */
export async function triggerFinalInvoice(db: Db, jobId: string, by: { userId: string; name: string; isAdmin: boolean }, override?: string) {
  const view = await closeoutView(db, jobId);
  const blocking = view.steps.filter((st) => (st.key === 'installed' || st.key === 'change_orders') && !st.done);
  if (blocking.length && !(by.isAdmin && override)) throw conflict(`Not yet: ${blocking.map((b) => b.detail ?? b.label).join(' ')}`, 'closeout_blocked');
  const { milestones } = await getSchedule(db, jobId);
  const fm = finalMilestone(milestones);
  const today = localDate();
  if (fm && !fm.invoicedAt && !fm.triggeredAt) await updateMilestone(db, fm.id, { triggeredAt: today });
  await saveCloseout(db, jobId, { finalInvoice: { ...mark(by, override), milestoneId: fm?.id ?? null } });
  // Schedules that invoice by themselves issue the final invoice now (PAY-042).
  await runInvoiceAutomation(db, { jobId, today }).catch((err) => console.error('final invoice automation failed', err instanceof Error ? err.message : err));
  const job = await jobOr404(db, jobId);
  await notify(db, {
    userIds: await adminIds(db), module: 'crm', kind: 'final_invoice_due',
    title: `Final invoice due: ${job.customerName ?? job.name}`,
    body: fm ? `${job.name}: ${fm.label} is due today (substantial completion). Run the pre-send check on the job.` : `${job.name} is closed out but has no invoice schedule yet. Set one up on the job's Invoices tab.`,
    url: `/projects/${jobId}?tab=invoices`, dedupeKey: `final-invoice:${jobId}`,
  });
  return closeoutView(db, jobId);
}

/** Step 4: the guide PDF. Usernames and passwords only when `withSecrets` (the caller checks who may). */
export async function buildClientGuide(db: Db, jobId: string, withSecrets: boolean) {
  const job = await jobOr404(db, jobId);
  const [addr] = (await db.execute(sql`select pr.* from core.projects p join core.properties pr on pr.id = p.property_id where p.id = ${jobId}
    union all select pr.* from core.properties pr where pr.customer_id = ${job.customerId}::uuid limit 1`)).rows as Row[];
  const address = addr ? [addr.address1, addr.address2, [addr.city, [addr.state, addr.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ') : null;
  const equipment = (await installedLines(db, jobId)).map((l) => ({
    location: s(l.location), name: String(l.item_name ?? 'Item'), brand: s(l.brand), model: s(l.model_part_sku),
    quantity: Number(l.qty_installed ?? 0) || Number(l.qty_required ?? 1) || 1, ...splitSerialMac(s(l.serial_mac_ip)),
  }));
  const rackRows = (await db.execute(sql`select v.doc from rackbuilder.project_racks pr join rackbuilder.projects p on p.id = pr.project_id
    join rackbuilder.rack_versions v on v.rack_id = pr.id and v.version = coalesce(pr.approved_version, pr.current_version)
    where p.core_project_id = ${jobId} and p.archived = false`)).rows as Array<{ doc: { rack?: { name?: string; heightU?: number; type?: string }; devices?: Array<{ name?: string; uBottom?: number }> } }>;
  const racks = rackRows.map((r) => ({
    name: String(r.doc?.rack?.name ?? 'Rack'), size: `${r.doc?.rack?.heightU ?? '?'}U ${r.doc?.rack?.type ?? ''}`.trim(),
    devices: (r.doc?.devices ?? []).map((d) => ({ u: Number(d.uBottom ?? 0), name: String(d.name ?? 'Device') })).sort((a, b) => b.u - a.u),
  }));
  const logins = (await listLogins(db, jobId)).map((l) => {
    const secret = withSecrets ? revealLogin(l) : null;
    return { label: l.label, kind: l.kind, url: l.url, username: secret?.username ?? null, password: secret?.password ?? null };
  });
  const plan = await activePlan(db, job?.customerId ?? null, null, jobId);
  return renderClientGuidePdf({
    job: { name: job.name, customerName: job.customerName, address }, madeOn: localDate(), equipment, racks, logins, withSecrets,
    plan: plan ? { tier: planTier(plan.tier)?.name ?? plan.tier, renewalDate: plan.renewalDate } : null,
  });
}

export { installedLines };
