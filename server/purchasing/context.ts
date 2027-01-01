// What purchasing needs to know about a job (PUR-001..PUR-004): the job is a Projects materials list
// (projects.projects, where the equipment lines and the install date live), joined to its CRM job and customer
// when the spine linked it. Also the purchasing settings and dates in ProTech's time zone.
import { depositCustomerMatches, proposalRelease, settledDeposit } from '../projects/accepted-plan';
import { PROJECT_STAGES } from '@shared/project-stages';
import { eq, inArray, sql } from 'drizzle-orm';
import { DEFAULT_PURCHASING_SETTINGS, jobFlags, purchasingSettings, type PurchasingSettingsValue, type ShipToAddress } from '@shared/schema';
import type { Db } from '../db';
import { isProjectReconciled } from '../projects/dtools-merge';
import { jobInstallDate } from '../lifecycle/install-date';

export const TIME_ZONE = 'America/New_York';

/** Today as yyyy-mm-dd in ProTech's time zone. */
export function todayLocal(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** yyyy-mm-dd ± days. */
export function addDays(ymd: string, days: number): string {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((new Date(`${to}T12:00:00Z`).getTime() - new Date(`${from}T12:00:00Z`).getTime()) / 86_400_000);
}

export function niceDate(ymd: string | null | undefined): string {
  if (!ymd) return 'no date';
  return new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export async function getPurchasingSettings(db: Db): Promise<PurchasingSettingsValue> {
  const [row] = await db.select().from(purchasingSettings).where(eq(purchasingSettings.id, 'default'));
  return { ...DEFAULT_PURCHASING_SETTINGS, ...(row?.value ?? {}) };
}

// A single directory load defines one stock preview. Do not share availability
// across different requests or reuse a filtered directory as the full balance.
const directories = new WeakMap<JobContext, JobContext[]>();
export function purchasingDirectory(job: JobContext) {
  return directories.get(job);
}

export interface JobContext {
  projectId: string;
  name: string;
  status: string;
  /** Job schedule or, for older jobs, the materials list's project date. Room visits take precedence. */
  installDate: string | null;
  installDateCleared?: boolean;
  coreProjectId: string | null;
  jobName: string;
  customer: { id: string; kind: string; displayName: string; companyName: string | null; firstName: string | null } | null;
  clientName: string | null;
  siteAddress: ShipToAddress | null;
  propertyId?: string | null;
  fromDTools: boolean;
  /** The equipment list was made from an accepted ProTech OS proposal (plan 5.9): reconciled by its source. */
  fromProposal: boolean;
  /** Still tracked for inventory and deposit verification, including paused lists. */
  open: boolean;
  /** Eligible for purchasing activity, subject to acceptance and all other gates. */
  active: boolean;
  purchaseHold: string | null;
  accepted: boolean;
  managedDeposit?: boolean;
  depositRecorded: boolean;
  customerConflict?: boolean;
  depositCleared: boolean;
  depositClearedByName: string | null;
  /** null when the list did not come from D-Tools (nothing to reconcile). */
  reconciled: boolean | null;
  /** Brought over by the D-Tools move-out (D-43) and not reconciled yet: nothing is prepared for it until a person reconciles. */
  importedNotReconciled: boolean;
  flags: typeof jobFlags.$inferSelect | null;
}

type Row = Record<string, unknown>;

/** Exact lookups include paused jobs for order checks. Preserved field copies
 * are never a purchasing or warehouse target, even for closed-job corrections. */
export async function loadJobs(db: Db, ids?: string[], options?: { includeHeld?: boolean }): Promise<JobContext[]> {
  if (ids && !ids.length) return [];
  const where = ids ? sql`p.id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})` : sql`coalesce(p.status, 'Active') not in ('Archived', 'Completed', 'Complete')`;
  const rows = (await db.execute(sql`
    select p.id, p.name, p.status, ae.review_orders, to_char(${jobInstallDate(sql`p.project_date`)}, 'YYYY-MM-DD') as install_date,
      jl.install_date_cleared, p.client_name, p.dtools_project_id, p.core_project_id,
      cp.status as core_status, cp.completed_at, cp.dtools_stage, cp.dtools_stage_group,
      ${settledDeposit(sql`cp.id`)} as settled_deposit, jl.stage_confirmations as confirmations, owner.matches,
      ${proposalRelease(sql`p.id`, sql`owner.matches`)} as proposal_release,
      exists(select 1 from proposals.job_handoffs h where h.core_project_id = cp.id) as handed_off,
      cp.name as core_name, cp.dtools_id as core_dtools_id, site.id as property_id,
      site.address1, site.address2, site.city, site.state, site.postal_code,
      c.id as customer_id, c.kind, c.display_name, c.company_name, c.first_name
    from projects.projects p
    left join projects.accepted_equipment ae on ae.project_id = p.id
    left join core.projects cp on cp.id = p.core_project_id
    cross join lateral (select ${depositCustomerMatches(sql`cp.id`)} as matches) owner
    left join core.job_lifecycle jl on jl.job_id = cp.id
    left join core.customers c on c.id = cp.customer_id
    left join core.properties site on site.id = cp.property_id and site.customer_id = c.id
      and c.removed_at is null and c.merged_into_id is null and trim(site.address1) <> ''
    where p.history_of_id is null and ${where}
    order by install_date asc nulls last, p.name asc, p.id asc`)).rows as Row[];
  if (!rows.length) return [];
  const flags = await db.select().from(jobFlags).where(inArray(jobFlags.projectId, rows.map((r) => String(r.id))));
  const out: JobContext[] = [];
  for (const r of rows) {
    const projectId = String(r.id);
    // Manual acceptance and clearance belong to this exact list and job.
    // An unbound flag applies only while the list itself is unbound.
    const coreProjectId = r.core_project_id ? String(r.core_project_id) : null;
    const f = flags.find((x) => x.projectId === projectId && x.coreProjectId === coreProjectId) ?? null;
    const fromDTools = !!r.dtools_project_id || !!r.core_dtools_id;
    const stage = String(r.dtools_stage ?? '').trim().toLowerCase();
    const confirmations = (r.confirmations ?? {}) as Record<string, { at?: string }>;
    const statuses = [r.status, r.core_status, stage, r.dtools_stage_group].map(v => String(v ?? '').trim());
    const open = !r.completed_at && !confirmations.complete?.at &&
      !statuses.some(v => /^(archived|closed|completed?|cancelled|canceled|lost|declined|inactive)$/i.test(v));
    const paused = statuses.findIndex(v => /^on[\s_-]*hold$/i.test(v));
    const purchaseHold = open && r.review_orders
      ? 'Check prior orders against the imported equipment before purchasing.'
      : open && paused !== -1
      ? (paused === 0 ? 'The materials list in Projects' : 'The linked CRM job') + ' is on hold. Wait until work resumes before ordering.'
      : null;
    const active = open && !purchaseHold;
    // An import ID alone says nothing about acceptance. The project pipeline starts at Deposit Paid.
    const inPipeline = PROJECT_STAGES.some(s => s !== 'Completed' && s.toLowerCase() === stage);
    // Scheduling or starting installation is not proof of payment.
    // Invoicing confirmations can survive a refund. For native jobs, the current
    // acceptance milestones or a manual clearance determine release.
    const customerConflict = r.matches === false;
    const depositRecorded = customerConflict || r.settled_deposit===false ? false : r.proposal_release == null
      ? !!confirmations.deposit_cleared?.at || stage === 'deposit paid'
      : r.proposal_release === 'released' && !!confirmations.deposit_cleared?.at;
    const accepted = !!f?.acceptedAt || !!confirmations.accepted?.at || !!r.handed_off ||
      inPipeline || ['accepted', 'won', 'install'].includes(stage);
    if (!ids && (!accepted || !(options?.includeHeld ? open : active))) continue;
    const customerId = r.customer_id ? String(r.customer_id) : null;
    // Neither an older customer property nor free text copied to a materials
    // list authorizes delivery. Only the assigned site on this exact job does.
    const siteAddress: ShipToAddress | null = !customerConflict && r.property_id ? {
      name: String(r.display_name ?? ''), line1: String(r.address1), line2: (r.address2 as string) || undefined,
      city: String(r.city ?? ''), state: String(r.state ?? ''), postalCode: String(r.postal_code ?? ''),
    } : null;
    const [latest] = (await db.execute(sql`select trigger from projects.dtools_diff_reports where project_id = ${projectId} order by created_at desc limit 1`)).rows as Row[];
    const hasReport = fromDTools || !!latest;
    const fromProposal = latest?.trigger === 'proposal';
    const reconciled = hasReport ? await isProjectReconciled(projectId, db as never) : null;
    out.push({
      projectId,
      name: String(r.name),
      status: String(r.status ?? 'Active'),
      installDate: r.install_date ? String(r.install_date) : null,
      installDateCleared: !!r.install_date_cleared,
      coreProjectId,
      jobName: String(r.core_name ?? r.name),
      customer: customerId ? { id: customerId, kind: String(r.kind ?? 'residential'), displayName: String(r.display_name ?? ''), companyName: (r.company_name as string | null) ?? null, firstName: (r.first_name as string | null) ?? null } : null,
      clientName: (r.client_name as string | null) ?? null,
      siteAddress,
      propertyId: r.property_id ? String(r.property_id) : null,
      fromDTools,
      fromProposal,
      open, active, purchaseHold, accepted, depositRecorded, managedDeposit:r.settled_deposit!=null,
      customerConflict,
      depositCleared: customerConflict || r.settled_deposit===false ? false : r.proposal_release == null
        ? depositRecorded || !!f?.depositClearedAt : r.proposal_release === 'released',
      depositClearedByName: f?.depositClearedByName ?? null,
      reconciled,
      // D-51: no longer holds a list back (nothing is reconciled with D-Tools any more).
      importedNotReconciled: false,
      flags: f,
    });
  }
  if (!ids && !options?.includeHeld) for (const job of out) directories.set(job, out);
  return out;
}

export async function loadJob(db: Db, projectId: string): Promise<JobContext | null> {
  return (await loadJobs(db, [projectId]))[0] ?? null;
}

/** First name for "{FirstName}'s House": the customer's, else the first word of the client name. */
export function firstNameOf(job: JobContext): string | null {
  return job.customer?.firstName || (job.customer?.displayName ?? job.clientName ?? '').trim().split(/\s+/)[0] || null;
}

/** The job gates for purchasing its quoted lines (plan 5.4 step 4; D-41 buy-out rules). */
export function jobGates(job: JobContext): Array<{ key: 'hold' | 'accepted' | 'deposit' | 'reconciled'; ok: boolean; label: string; managed?: boolean; customerReviewRequired?: boolean }> {
  return [
    ...(job.purchaseHold ? [{ key: 'hold' as const, ok: false, label: job.purchaseHold }] : []),
    { key: 'accepted', ok: job.accepted, label: job.accepted ? 'Project accepted' : 'Project not marked accepted' },
    { key: 'deposit', ok: job.depositCleared, managed: job.managedDeposit,
      customerReviewRequired: !!job.customerConflict, label: job.customerConflict ? 'Review the original customer and job' : job.depositCleared ? 'Deposit cleared' : 'Deposit not cleared yet' },
    // D-51: nothing is compared with D-Tools any more, so this gate no longer blocks: the equipment list in
    // ProTech OS is the master. The stored difference reports stay as provenance (job.reconciled).
    {
      key: 'reconciled', ok: true,
      label: job.fromProposal ? 'Equipment list from the accepted proposal' : 'Equipment list in ProTech OS',
    },
  ];
}

export function blockingGates(job: JobContext): string[] {
  return jobGates(job).filter((g) => !g.ok).map((g) => g.label);
}
