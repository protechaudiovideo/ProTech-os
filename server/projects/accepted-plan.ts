import { createHash, randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { agreementCustomerMatches } from '../money/identity';
import { isLineIncluded } from '@shared/proposals/calc';
import type { QuoteLine } from '@shared/proposals/schemas';
import type { TechnicianChecklistSections } from '@shared/schema/projects';
import type { Db } from '../db';

// Retain the source marker through edits and regeneration. Existing projects and
// imported checklists keep their original IDs and their existing behavior.
const prefix = 'accepted-plan-';
const clean = (s = '') => s.replace(/\s+/g, ' ').trim();
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + '…' : s);

export function acceptedPlan(projectId: string, scope: string, bom: QuoteLine[], connections: string[] = []) {
  const groups = new Map<string, string[]>();
  if (connections.length) groups.set('Network · port map', connections);
  for (const line of bom) {
    if (
      !isLineIncluded(line) ||
      line.quantity <= 0 ||
      line.kind === 'allowance' ||
      ['pm', 'mobilization', 'invisible_labor', 'extra_parts'].includes(line.ruleKey)
    )
      continue;
    const room = clean(line.location);
    const title =
      [line.phase, room, line.system || line.category].filter(Boolean).map(clean).join(' · ') || 'Project work';
    const name = clean(line.name);
    const model = clean(line.model || line.sku);
    const detail = model && !name.toLowerCase().includes(model.toLowerCase()) ? ' (' + model + ')' : '';
    // A roll of cable is a material quantity, never a number of runs.
    const task =
      line.kind === 'labor'
        ? name + ' · ' + line.quantity + ' crew h'
        : /\b(spool|reel|bulk|box of cable|roll|ft|feet)\b/i.test(name) || /(?:500|1000)\s*(?:ft|')/i.test(name)
          ? 'Stage ' +
            line.quantity +
            ' × ' +
            name +
            detail +
            '. Verify routes and drop counts against the agreed scope.'
          : (line.laborHours > 0 ? 'Install and test ' : 'Verify installation scope for ') +
            line.quantity +
            ' × ' +
            name +
            detail;
    const tasks = groups.get(title) ?? [];
    tasks.push(clip(task, 500));
    groups.set(title, tasks);
  }
  const sections: TechnicianChecklistSections = [];
  let count = 0;
  function add(title: string, lines: string[]) {
    sections.push({
      id: 'section-' + sections.length,
      title: clip(title, 255),
      why: 'From the accepted proposal. Confirm site conditions and report scope changes before proceeding.',
      whyInferred: false,
      tasks: lines.map((text) => ({ id: 'task-' + ++count, text, completed: false })),
    });
  }
  for (const [title, tasks] of groups) {
    for (let n = 0; n < tasks.length; n += 30) add(title + (n ? ' · continued' : ''), tasks.slice(n, n + 30));
  }
  // Fit unusually large room counts without losing work or exceeding the
  // existing checklist editor's 30 sections of 30 tasks.
  if (sections.length > 30) {
    const all = sections.flatMap((s) => s.tasks.map((t) => clip(s.title + ' · ' + t.text, 500)));
    sections.length = 0;
    if (all.length > 900) {
      all.splice(
        899,
        all.length,
        'Review the accepted equipment and labor list with the project manager for the remaining ' +
          (all.length - 899) +
          ' lines before installation.',
      );
    }
    for (let n = 0; n < all.length; n += 30) add('Project work · ' + (1 + n / 30), all.slice(n, n + 30));
  }
  if (!sections.length)
    add('Scope review', [
      'Confirm the accepted work with the project manager before scheduling. No itemized installation tasks were specified.',
    ]);
  const sourceScope = scope.trim();
  return {
    id: prefix + randomUUID(),
    projectId,
    sections,
    status: 'draft',
    generatedAt: new Date(),
    sourceScope,
    sourceHash: createHash('sha256').update(sourceScope.replace(/\r\n/g, '\n')).digest('hex'),
  };
}

export const holdMessage = 'This plan is a draft. Task completion opens when the deposit clears.';

// SQL fragment shared by the checklist, purchasing queue and final order claim.
// A handoff is authoritative even if the team already prepared a checklist before
// acceptance. An orphaned generated plan stays held. Imported lists and unrelated
// checklists with no native handoff retain the existing workflow (null).
// An explicit acceptance milestone is authoritative, including a refund,
// reversal or partial transfer recorded after a legacy clearance.
// A receipt remains payment evidence for its original customer. It cannot
// release another customer's equipment, even on the very same CRM job ID.
// Older flags without a witness retain their original handling unless there
// is contradictory evidence. This predicate alone never counts as clearance.
export function depositCustomerMatches(jobId: SQL) {
  return sql`not exists (
    select 1 from core.projects payer where payer.id=${jobId} and (
      ${agreementCustomerMatches(sql`payer.id`)} is not true
      or exists (
        select 1 from core.invoices i left join core.invoice_milestones m on m.id=i.milestone_id
        where i.job_id=payer.id and i.status not in ('void','draft') and i.voided_at is null
          and (i.kind='deposit' or m.trigger='acceptance')
          and (i.customer_id is distinct from payer.customer_id or m.job_id <> payer.id))
      or exists (
        select 1 from core.payments r
        left join core.invoices i on i.id=r.invoice_id
        left join core.invoice_milestones m on m.id=coalesce(r.milestone_id,i.milestone_id)
        where (r.job_id=payer.id or m.job_id=payer.id or i.job_id=payer.id)
          and r.voided_at is null and r.status not in ('failed','refunded','void')
          and (m.trigger='acceptance' or i.kind='deposit')
          and (r.customer_id is distinct from payer.customer_id or r.job_id <> payer.id
            or i.job_id <> payer.id or m.job_id <> payer.id))
      or exists (
        select 1 from core.invoice_milestones m join core.timeline_events t
          on t.module='money' and t.source_ref='payment:' || m.id::text
        where m.job_id=payer.id and m.trigger='acceptance' and m.archived_at is null
          and m.paid_at is not null and t.customer_id is distinct from payer.customer_id)
      or exists (
        select 1 from core.job_lifecycle life where life.job_id=payer.id
          and jsonb_exists(life.stage_confirmations->'deposit_cleared','depositCustomerId')
          and life.stage_confirmations->'deposit_cleared'->>'depositCustomerId' is distinct from payer.customer_id::text)
      or exists (
        select 1 from purchasing.job_flags f join projects.projects list on list.id=f.project_id
        where list.core_project_id=payer.id and f.deposit_cleared_at is not null
          and f.deposit_customer_id is not null and f.deposit_customer_id is distinct from payer.customer_id)
    )
  )`;
}

export function settledDeposit(jobId:ReturnType<typeof sql>) {
  return sql`(select bool_and(m.paid_at is not null and coalesce(m.paid_cents,0)>=m.amount_cents)
    from core.invoice_milestones m where m.job_id=${jobId} and m.trigger='acceptance'
      and m.archived_at is null and m.amount_cents>0)`;
}

export function proposalRelease(listId: SQL, customerMatches = depositCustomerMatches(sql`ap.core_project_id`)) {
  return sql`(
    select case when not (${customerMatches}) then 'pending_deposit'
      when ah.project_id is null and (ac.id is null or ac.id not like ${prefix + '%'}) then null
      when ap.core_project_id = ah.core_project_id and coalesce(${settledDeposit(sql`ah.core_project_id`)},true) and (
      (af.core_project_id = ah.core_project_id and af.deposit_cleared_at is not null)
      or (al.stage_confirmations->'deposit_cleared'->>'at' is not null and (
        al.stage_confirmations->'deposit_cleared'->>'byName' is distinct from 'Invoicing'
        or (select bool_and(m.paid_at is not null and coalesce(m.paid_cents, 0) >= m.amount_cents)
            from core.invoice_milestones m where m.job_id = ah.core_project_id
            and m.trigger = 'acceptance' and m.archived_at is null and m.amount_cents > 0)
      ))
    ) then 'released' else 'pending_deposit' end
    from projects.projects ap
    left join projects.technician_checklists ac on ac.project_id = ap.id
    left join proposals.job_handoffs ah on ah.materials_project_id = ap.id
    left join purchasing.job_flags af on af.project_id = ap.id
    left join core.job_lifecycle al on al.job_id = ah.core_project_id
    where ap.id = ${listId}
    order by ah.created_at desc limit 1
  )`;
}

export async function workRelease(db: Db, projectId: string) {
  const [record] = (await db.execute<{ release: 'released' | 'pending_deposit' | null }>(
    sql`select ${proposalRelease(sql`${projectId}`)} as release`,
  )).rows;
  return record?.release ?? null;
}
