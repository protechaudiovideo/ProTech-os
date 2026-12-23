// Rule "Proposal accepted: set up the job" (AUT-010..AUT-016). When a client accepts a proposal (offline approval
// recorded in Proposals, or a ProTech Sign signature), and the switch is on:
//   1. the project is created if there is none, by the same command as the "Create project" button
//      (opportunity.win), and handOffProject makes or links the CRM job for the customer and its equipment list;
//   2. the job's invoice schedule is built from the accepted proposal (createMilestoneSchedule; normally already done
//      by the proposals → money wiring, so this only fills a gap);
//   3. the deposit milestone runs the pre-send check: passed → it is sent to Ben for approval (his inbox), the same
//      as the Invoices tab's "Send for approval"; failed → one inbox item saying what is missing;
//   4. the job is marked Accepted on its lifecycle (the kickoff checklist is next);
//   5. Ben and the project managers get one notification.
// Never sends anything to the client. Once per quote (a repeat does nothing); a failure is recorded on the
// Automations page and retried by the next scheduled run, and never undoes or blocks the acceptance.
import { and, eq, isNull } from 'drizzle-orm';
import { automationFirings, invoiceMilestones } from '@shared/schema';
import { KICKOFF_ITEMS } from '@shared/lifecycle';
import type { Db } from '../db';
import { getDb } from '../db';
import { notify } from '../platform/notifications';
import { postInboxItem } from '../inbox/store';
import { checkMilestone, createMilestoneSchedule, getSchedule, updateMilestone } from '../money/milestones';
import { lockBillingJob } from '../money/evidence';
import { requireSignedCustomer } from '../money/identity';
import { requestInvoiceApproval } from '../money/approvals';
import { jobRef, updateLifecycle } from '../lifecycle/store';
import { os, systemPrincipal } from '../proposals/os/context';
import { handOffProject } from '../proposals/os/handoff';
import { onQuoteAccepted, type QuoteAcceptedEvent } from '../proposals/os/accepted';
import { executeCommand } from '../proposals/services/workspace';
import { getQuote, projectForQuote } from '../proposals/services/repo';
import { benAndManagers, isRuleOn, runSafely, type FiringOutcome } from './store';

const RULE = 'proposal_accepted' as const;
export const acceptanceKey = (quoteId: string) => `quote:${quoteId}`;

export async function runAcceptanceAutomation(db: Db, e: QuoteAcceptedEvent): Promise<void> {
  if (!(await isRuleOn(db, RULE))) return;
  await runSafely(db, RULE, acceptanceKey(e.quoteId), { id: null, name: null }, async (firing) => setUpJob(db, e, firing.id), { quoteId: e.quoteId, method: e.method, signerName: e.signerName ?? null });
}

async function setUpJob(db: Db, e: QuoteAcceptedEvent, firingId: string): Promise<FiringOutcome> {
  const { ctx, tenantId } = await os();
  const quote = await getQuote(ctx.db, tenantId, e.quoteId);
  if (!quote) return { status: 'skipped', summary: 'The proposal no longer exists.' };
  // Imported D-Tools history never runs the acceptance automation (D-43).
  if (quote.importedFrom === 'dtools') return { status: 'skipped', summary: `${quote.number} was imported: nothing to set up.` };
  if (quote.status !== 'accepted') return { status: 'skipped', summary: `${quote.number} is not Accepted any more.` };
  const done: string[] = [];

  // 1. The project (same command as the "Create project" button), then the job and its equipment list.
  let project = await projectForQuote(ctx.db, tenantId, quote.id);
  if (!project) {
    const t = await ctx.db.prepare('SELECT revision FROM tenants WHERE id = ?').get(tenantId) as { revision: number };
    await executeCommand(ctx, systemPrincipal(tenantId, 'Automation: proposal accepted'), {
      command: { type: 'opportunity.win', quoteId: quote.id }, revision: Number(t.revision), requestId: `automation-accept-${quote.id}`,
    });
    project = await projectForQuote(ctx.db, tenantId, quote.id);
    if (!project) throw new Error('The project could not be created from the proposal.');
    done.push(`project ${project.number} created`);
  }
  const handoff = await handOffProject(ctx, tenantId, project.id, { method: e.method, actorName: e.actorName, signerName: e.signerName }, db);
  const jobId = handoff.coreProjectId;
  const job = await jobRef(db, jobId);
  await requireSignedCustomer(db, jobId, job?.customerId ?? null, quote.id);
  const name = job?.name ?? project.name;
  await db.update(automationFirings).set({ jobId, jobName: name }).where(eq(automationFirings.id, firingId));
  if (handoff.created) done.push(`job set up with ${handoff.equipmentLines} equipment line${handoff.equipmentLines === 1 ? '' : 's'}`);

  // 2. The invoice schedule from the proposal (only when the proposals → money wiring has not made it).
  const acceptedOn = (quote.acceptanceSnapshot?.acceptedAt ?? new Date().toISOString()).slice(0, 10);
  let { milestones } = await getSchedule(db, jobId);
  if (!milestones.length) {
    milestones = (await createMilestoneSchedule(db, jobId, { terms: 'proposal', acceptedOn, userId: null })).milestones;
  }
  done.push(`payment schedule (${milestones.length} milestone${milestones.length === 1 ? '' : 's'})`);

  // 3. The deposit invoice: pre-send check → Ben's approval, or one inbox item saying what is missing.
  const deposit = await prepareDeposit(db, jobId, name, job?.customerId ?? null);
  done.push(deposit);

  // 4. The job's lifecycle: Accepted, with the date (the invoice schedule and stage bar read it).
  const acceptedAt = quote.acceptanceSnapshot?.acceptedAt ?? new Date().toISOString();
  await db.transaction(async tx => {
    await lockBillingJob(tx, jobId);
    await requireSignedCustomer(tx, jobId, job?.customerId ?? null, quote.id);
    await updateLifecycle(tx, jobId, null, (life) => (life.stageConfirmations.accepted ? {} : {
      stageConfirmations: { ...life.stageConfirmations, accepted: { at: acceptedAt, byId: null, byName: 'Automation', note: `${quote.number} v${quote.version} ${e.method === 'e_signature' ? `signed by ${e.signerName ?? 'the client'}` : 'approval recorded'}` } },
    }));
  });

  // 5. Ben and the project managers.
  const how = e.method === 'e_signature' ? `signed with ProTech Sign${e.signerName ? ` by ${e.signerName}` : ''}` : `approval recorded by ${e.actorName}`;
  await notify(db, {
    userIds: await benAndManagers(db), module: 'crm', kind: 'automation_proposal_accepted',
    title: `Proposal accepted: ${name} is set up`.slice(0, 300),
    body: `${quote.number} v${quote.version} (${how}). ${capital(done.join('; '))}. Next: the kickoff checklist (${KICKOFF_ITEMS.map((k) => k.label.toLowerCase()).join(', ')}). Nothing was sent to the client.`.slice(0, 1000),
    url: `/projects/${jobId}`, dedupeKey: `automation:accepted:${quote.id}`,
  });
  return { status: 'done', summary: `${quote.number} v${quote.version} accepted (${how}): ${done.join('; ')}.`, patch: { detail: { quoteId: quote.id, projectId: project.id, method: e.method, signerName: e.signerName ?? null } } };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The deposit milestone (due on acceptance): to Ben for approval when the pre-send check passes, else an inbox item. */
async function prepareDeposit(db: Db, jobId: string, name: string, customerId: string | null): Promise<string> {
  const [deposit] = await db.select().from(invoiceMilestones)
    .where(and(eq(invoiceMilestones.jobId, jobId), isNull(invoiceMilestones.archivedAt), eq(invoiceMilestones.trigger, 'acceptance')))
    .orderBy(invoiceMilestones.seq).limit(1);
  if (!deposit) return 'no deposit milestone in the schedule';
  if (deposit.invoicedAt || deposit.paidAt) return 'deposit already invoiced';
  if (deposit.approvalStatus === 'pending') return 'deposit invoice already waiting for Ben';
  if (deposit.approvalStatus === 'approved') return 'deposit invoice already approved';
  const checks = await checkMilestone(db, deposit);
  const failed = checks.filter((c) => !c.ok);
  if (!failed.length) {
    const row = await updateMilestone(db, deposit.id, { approvalStatus: 'pending', approvalRequestedAt: new Date(), approvalRequestedById: null, approvalNote: null });
    await requestInvoiceApproval(db, row);
    return 'deposit invoice sent to Ben for approval';
  }
  await postInboxItem(db, {
    type: 'action_item', dedupeKey: `automation:deposit-check:${deposit.id}`, customerId, coreProjectId: jobId,
    title: `Deposit invoice for ${name} can’t go to Ben yet`.slice(0, 300),
    body: `The pre-send check found ${failed.length === 1 ? 'a problem' : `${failed.length} problems`}: ${failed.map((c) => `${c.label}: ${c.detail}`).join(' ')} Fix it, then use “Send for approval” on the job’s Invoices tab. Nothing was sent to the client.`.slice(0, 2000),
    evidenceUrl: `/projects/${jobId}?tab=invoices`, source: 'automations', createdBy: 'Automations',
    data: { milestoneId: deposit.id },
  });
  return `deposit invoice needs ${failed.map((c) => c.label.toLowerCase()).join(', ')} (inbox item for Ben)`;
}

/** Retries acceptances whose set-up failed (the scheduled run), up to five tries in all; the page shows the error. */
const MAX_ATTEMPTS = 5;
export async function retryFailedAcceptances(db: Db): Promise<number> {
  if (!(await isRuleOn(db, RULE))) return 0;
  const failed = await db.select().from(automationFirings).where(and(eq(automationFirings.rule, RULE), eq(automationFirings.status, 'error')));
  let n = 0;
  for (const f of failed) {
    const quoteId = f.dedupeKey.startsWith('quote:') ? f.dedupeKey.slice('quote:'.length) : null;
    if (!quoteId || f.attempts >= MAX_ATTEMPTS) continue;
    const r = await runSafely(db, RULE, f.dedupeKey, { id: f.jobId, name: f.jobName }, async (firing) => setUpJob(db, { quoteId, method: (f.detail.method as QuoteAcceptedEvent['method']) ?? 'offline_acceptance', actorName: 'Automation retry', signerName: (f.detail.signerName as string | null) ?? undefined }, firing.id));
    if (r?.status === 'done') n++;
  }
  return n;
}

onQuoteAccepted((e) => runAcceptanceAutomation(getDb(), e));
