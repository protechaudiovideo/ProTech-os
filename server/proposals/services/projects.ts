import { changeOrderHourlyCents } from '@shared/field-change';
import { allocatePayments, isLineIncluded } from '@shared/proposals/calc';
import { DEFAULT_TASKS, LIMITS } from '@shared/proposals/constants';
import type { ChangeOrder, Project, ProjectAcceptedRef, QuoteContentPatch } from '@shared/proposals/schemas';
import type { QuoteStatus } from '@shared/proposals/constants';
import { conflict, invalid, notFound } from '../http/errors';
import { newId } from '../ids';
import type { WriteEnv } from './env';
import { bookedSiteJoin } from '../os/booked-site';
import { requireRelease } from './release';
import { IMPORTED_READ_ONLY, mergeContentPatch, requireQuote, validateContentOrThrow } from './quotes';
import { contentOf, countRows, getChangeOrder, getClient, getOpportunity, getProject, getTenant, nextNumber, projectForQuote, tenantCompany } from './repo';

/**
 * Converts an Accepted quote into exactly one project and marks its opportunity Won,
 * in one validated operation. Snapshots (accepted quote/client/company/publication,
 * selected-line BOM, base contract and payment schedule) are independent copies.
 */
export async function winOpportunity(env: WriteEnv, quoteId: string): Promise<string> {
  const quote = await requireQuote(env, quoteId);
  // Imported D-Tools history never runs the acceptance automation (no project, job, milestones or purchasing; D-43).
  if (quote.importedFrom === 'dtools') throw conflict(IMPORTED_READ_ONLY, 'quote_imported');
  if (quote.status !== 'accepted') throw conflict('Only an Accepted proposal can create a project. Record the approval first.', 'quote_not_accepted');
  const opp = await getOpportunity(env.ctx.db, env.tenantId, quote.opportunityId);
  if (!opp) throw notFound('Opportunity');
  const existing = await projectForQuote(env.ctx.db, env.tenantId, quote.id);
  if (existing) throw conflict(`Project ${existing.number} already exists for this proposal.`, 'project_exists', { projectId: existing.id });
  const byOpp = await env.ctx.db.prepare('SELECT id, number FROM projects WHERE tenant_id = ? AND opportunity_id = ?').get(env.tenantId, opp.id) as { id: string; number: string } | undefined;
  if (byOpp) throw conflict(`Project ${byOpp.number} already exists for this opportunity. Use a change order for scope changes.`, 'project_exists', { projectId: byOpp.id });
  if (opp.stage === 'won') throw conflict('This opportunity is already Won.', 'opportunity_won');
  if (opp.stage === 'lost') throw conflict('This opportunity is Lost. Reopen it before converting.', 'opportunity_lost');
  env.assertFresh(quote.rev, 'This proposal');
  env.assertFresh(opp.rev, 'This opportunity');
  if (await countRows(env.ctx.db, 'projects', env.tenantId) >= LIMITS.aggregateRecords) throw invalid(`You have reached the limit of ${LIMITS.aggregateRecords} projects.`);

  const client = await getClient(env.ctx.db, env.tenantId, opp.clientId);
  if (!client) throw notFound('Client');
  const { content, totals } = validateContentOrThrow(contentOf(quote));
  const acc = quote.acceptanceSnapshot;
  const company = acc?.company ?? tenantCompany(await getTenant(env.ctx.db, env.tenantId));
  const accepted: ProjectAcceptedRef = {
    quoteId: quote.id,
    quoteNumber: quote.number,
    quoteVersion: quote.version,
    publicationId: quote.acceptedPublicationId,
    fingerprint: acc?.fingerprint ?? null,
    acceptedAt: acc?.acceptedAt ?? null,
    approverName: acc?.approverName ?? null,
    client: acc?.client ?? { name: client.name, contact: client.contact, email: client.email, phone: client.phone, address: opp.siteAddress ?? client.address },
    company,
  };
  // Do not mark an opportunity won or seed tasks on a conflicting CRM link.
  // The agreement remains accepted, and can be handed off after staff reconcile it.
  const match = await env.ctx.db.prepare(`
    select o.id from opportunities o
    join clients c on c.id=o.client_id and c.tenant_id=o.tenant_id
    left join core.projects j on j.id=o.core_project_id
    ${bookedSiteJoin}
    where o.tenant_id=? and o.id=?
      and (o.core_project_id is null or exists(select 1 from core.projects linked
        where linked.id=o.core_project_id and linked.customer_id=c.customer_id for share))
      and not exists(select 1 from signature_requests s where s.tenant_id=o.tenant_id and s.quote_id=?
        and s.status in ('signed','accepted') and s.customer_id is distinct from c.customer_id)
      and not exists(select 1 from core.client_documents d where d.kind='proposal' and d.ref_id=?
        and (d.customer_id is distinct from c.customer_id or d.job_id is distinct from o.core_project_id))
      and (booking.booking_id is null or (
        c.customer_id=booking.customer_id and booking.verified_site is not distinct from booking.property_id
        and booking.address=? and (j.lead_id is null or j.lead_id=booking.lead_id)
        and (j.property_id is null or j.property_id=booking.property_id)))
    for share of o,c`).get(env.tenantId, opp.id, quote.id, quote.id, accepted.client.address);
  if (!match) throw conflict('Review the signed customer and linked job before creating a project.', 'billing_customer_review');
  const bom = content.lines.filter(isLineIncluded).map((l) => structuredClone(l));
  const schedule = allocatePayments(totals.totalCents, content.paymentSchedule);
  const id = newId('pj');
  const number = `P-${await nextNumber(env.ctx.db, env.tenantId, 'next_project_number')}`;
  await env.ctx.db
    .prepare(
      `INSERT INTO projects (id, tenant_id, number, name, client_id, opportunity_id, quote_id, status, accepted, bom, contract_cents,
        base_contract_cents, payment_schedule, contract_quote, change_order_revision, applied_change_order_ids, rev, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,'planning',?,?,?,?,?,?,0,'[]',?,?,?)`,
    )
    .run(
      id,
      env.tenantId,
      number,
      opp.name,
      client.id,
      opp.id,
      quote.id,
      JSON.stringify(accepted),
      JSON.stringify(bom),
      totals.totalCents,
      totals.totalCents,
      JSON.stringify(schedule),
      JSON.stringify(content),
      env.newRevision,
      env.now,
      env.now,
    );
  const insertTask = env.ctx.db.prepare('INSERT INTO tasks (id, tenant_id, project_id, title, due_date, done, position, created_at) VALUES (?,?,?,?,?,0,?,?)');
  for (const [i, t] of DEFAULT_TASKS.entries()) await insertTask.run(newId('tk', 8), env.tenantId, id, t, '', i, env.now);
  await env.ctx.db.prepare("UPDATE opportunities SET stage = 'won', rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?").run(env.newRevision, env.now, env.tenantId, opp.id);
  await env.activity('project.created', `Project ${number} created from ${quote.number} v${quote.version}; ${opp.name} marked Won`, 'project', id);
  return id;
}

async function requireProject(env: WriteEnv, projectId: string): Promise<Project> {
  const p = await getProject(env.ctx.db, env.tenantId, projectId);
  if (!p) throw notFound('Project');
  return p;
}

async function touchProject(env: WriteEnv, projectId: string) {
  await env.ctx.db.prepare('UPDATE projects SET rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?').run(env.newRevision, env.now, env.tenantId, projectId);
}

export async function setProjectStatus(env: WriteEnv, projectId: string, status: Project['status']): Promise<string> {
  const p = await requireProject(env, projectId);
  env.assertFresh(p.rev, 'This project');
  if (p.status === status) return p.id;
  if (status === 'complete') {
    const open = p.tasks.filter((t) => !t.done).length;
    if (open > 0) throw conflict(`Finish ${open} remaining task${open === 1 ? '' : 's'} before marking the project Complete.`, 'tasks_incomplete');
  }
  await env.ctx.db.prepare('UPDATE projects SET status = ?, rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?').run(status, env.newRevision, env.now, env.tenantId, p.id);
  await env.activity('project.status', `${p.number} ${p.status === 'complete' ? 'reopened as' : 'moved to'} ${status.replace('_', ' ')}`, 'project', p.id);
  return p.id;
}

export async function createTask(env: WriteEnv, projectId: string, title: string, dueDate: string): Promise<string> {
  const p = await requireProject(env, projectId);
  if (p.status === 'complete') throw conflict('This project is Complete. Reopen it before adding tasks.', 'project_complete');
  if (p.tasks.length >= LIMITS.projectTasks) throw invalid(`A project can have at most ${LIMITS.projectTasks} tasks.`);
  const id = newId('tk', 8);
  const pos = p.tasks.reduce((m, t, i) => Math.max(m, i), -1) + 1;
  await env.ctx.db.prepare('INSERT INTO tasks (id, tenant_id, project_id, title, due_date, done, position, created_at) VALUES (?,?,?,?,?,0,?,?)').run(id, env.tenantId, p.id, title, dueDate, pos, env.now);
  await touchProject(env, p.id);
  await env.activity('task.created', `Task added to ${p.number}: ${title}`, 'project', p.id);
  return id;
}

export async function toggleTask(env: WriteEnv, projectId: string, taskId: string, done?: boolean): Promise<string> {
  const p = await requireProject(env, projectId);
  if (p.status === 'complete') throw conflict('This project is Complete. Reopen it before changing tasks.', 'project_complete');
  const task = p.tasks.find((t) => t.id === taskId);
  if (!task) throw notFound('Task');
  const next = done ?? !task.done;
  if (next !== task.done) {
    await env.ctx.db
      .prepare('UPDATE tasks SET done = ?, completed_at = ? WHERE tenant_id = ? AND id = ? AND project_id = ?')
      .run(next ? 1 : 0, next ? env.now : null, env.tenantId, taskId, p.id);
    await touchProject(env, p.id);
    await env.activity('task.toggled', `${next ? 'Completed' : 'Reopened'} task on ${p.number}: ${task.title}`, 'project', p.id);
  }
  return taskId;
}

// ---------------------------------------------------------------------------
// Change orders: proposed full replacement contract scope for a project.
// ---------------------------------------------------------------------------

async function requireChangeOrder(env: WriteEnv, id: string): Promise<ChangeOrder> {
  const co = await getChangeOrder(env.ctx.db, env.tenantId, id);
  if (!co) throw notFound('Change order');
  return co;
}

/** Lifecycle changes have a separate approval and signature path. A manual
 * transition cannot stand in for that client's signature. A portal callback
 * may apply only the same signed change, amount, client and project. */
async function changeSource(env: WriteEnv, co: ChangeOrder) {
  return env.ctx.db.prepare(`
    select ch.field is not null as field, d.id as document_id,
      (d.signed_at is not null and d.accepted_at is not null and d.declined_at is null
        and d.accepted_total_cents = ? and (d.signing_total_cents is null or d.signing_total_cents=d.accepted_total_cents)
        and s.status='Completed' and s.customer_id=d.customer_id and ch.status='sent') as signed
    from change_order_links l
    left join projects p on p.tenant_id=l.tenant_id and p.id=? and p.core_project_id=l.core_project_id
    left join core.projects j on j.id=p.core_project_id
    left join core.change_orders ch on ch.id=l.lifecycle_change_order_id and ch.job_id=j.id
    left join core.client_documents d on d.kind='change_order' and d.ref_id=ch.id::text
      and d.change_order_id=ch.id and d.job_id=j.id and d.customer_id=j.customer_id
    left join sign.documents s on s.id=d.sign_document_id
    where l.tenant_id=? and l.kind='change_order' and l.ref_id=?`)
    .get<{ field: boolean; document_id: string | null; signed: boolean }>(co.deltaCents, co.projectId, env.tenantId, co.id);
}

async function authorizeChange(env: WriteEnv, co: ChangeOrder) {
  const portal = env.principal.userId === 'system' && env.principal.via === 'session';
  if (!portal) await requireRelease(env.principal);
  const source = await changeSource(env, co);
  if ((portal || source?.field || source?.document_id) && !source?.signed) {
    throw conflict('Verify the signed change on the original job before updating the contract.', 'change_signature_required');
  }
}

export async function createChangeOrder(env: WriteEnv, projectId: string, title: string, reason: string): Promise<string> {
  const p = await requireProject(env, projectId);
  if (await countRows(env.ctx.db, 'change_orders', env.tenantId) >= LIMITS.aggregateRecords) throw invalid(`You have reached the limit of ${LIMITS.aggregateRecords} change orders.`);
  const id = newId('co');
  const number = `CO-${await nextNumber(env.ctx.db, env.tenantId, 'next_change_order_number')}`;
  const proposed = structuredClone(p.contractQuote);
  await env.ctx.db
    .prepare(
      `INSERT INTO change_orders (id, tenant_id, project_id, number, title, reason, status, base_revision, base_contract_cents, base_lines, proposed, delta_cents, rev, created_at, updated_at)
       VALUES (?,?,?,?,?,?,'open',?,?,?,?,0,?,?,?)`,
    )
    .run(id, env.tenantId, p.id, number, title, reason, p.changeOrderRevision, p.contractCents, JSON.stringify(p.bom), JSON.stringify(proposed), env.newRevision, env.now, env.now);
  await env.activity('changeOrder.created', `${number} drafted for ${p.number}: ${title}`, 'project', p.id);
  return id;
}

export async function saveChangeOrder(env: WriteEnv, id: string, fields: { title?: string; reason?: string; patch?: QuoteContentPatch },
  origin: 'editor' | 'approved_projection' = 'editor'): Promise<string> {
  const co = await requireChangeOrder(env, id);
  const source = await changeSource(env, co);
  if (source?.field || source?.document_id) throw conflict('Keep the signed scope intact. Prepare a new change on the job.', 'change_order_locked');
  env.assertFresh(co.rev, 'This change order');
  if (co.status !== 'open') throw conflict(`${co.number} is ${co.status}. Only Open change orders can be edited.`, 'change_order_locked');
  let proposed = co.proposed;
  let delta = co.deltaCents;
  if (fields.patch) {
    // The editor submits the full replacement contract. Leave historical lines
    // alone, but derive new labor prices server-side even on partial resaves.
    const prior = new Map(co.proposed.lines.map(l => [l.id, l]));
    const base = new Set(co.baseLines.map(l => l.id));
    const patch = { ...fields.patch };
    if (origin === 'editor' && patch.lines) patch.lines = patch.lines.map(line => {
      const old = prior.get(line.id);
      const kind = line.kind ?? old?.kind ?? 'equipment';
      const added = !old || old.kind !== kind || (line.productId !== undefined && old.productId !== line.productId)
        || (!old.laborHours && !!line.laborHours);
      if (!added && old?.changeOrderTechnicians == null) {
        if (line.changeOrderTechnicians != null || (line.changeOrderCrewRateCents != null && line.changeOrderCrewRateCents !== old?.changeOrderCrewRateCents))
          throw invalid('Add a separate change line for work with a different crew.');
        return line;
      }
      if (kind !== 'labor' && !(line.laborHours ?? old?.laborHours)) return line;
      const technicians = line.changeOrderTechnicians ?? old?.changeOrderTechnicians;
      if (technicians == null) throw invalid('Enter the actual number of technicians for each new labor charge.');
      const frozen = old?.changeOrderStaffingLocked || base.has(line.id);
      if (frozen && technicians !== old?.changeOrderTechnicians)
        throw invalid('Keep the approved staffing. Add a separate line for new work.');
      const rate = old?.changeOrderTechnicians === technicians && old.changeOrderCrewRateCents != null
        ? old.changeOrderCrewRateCents : changeOrderHourlyCents(technicians);
      return { ...line, changeOrderTechnicians: technicians, changeOrderCrewRateCents: rate,
        changeOrderStaffingLocked: old?.changeOrderStaffingLocked, laborRateCents: null,
        ...(kind === 'labor' ? { priceCents: rate } : {}) };
    });
    const { content, totals } = validateContentOrThrow(mergeContentPatch(co.proposed, patch));
    proposed = content;
    delta = totals.totalCents - co.baseContractCents;
  }
  await env.ctx.db
    .prepare('UPDATE change_orders SET title = ?, reason = ?, proposed = ?, delta_cents = ?, rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?')
    .run(fields.title ?? co.title, fields.reason ?? co.reason, JSON.stringify(proposed), delta, env.newRevision, env.now, env.tenantId, co.id);
  return co.id;
}

const CO_TRANSITIONS: Record<QuoteStatus, QuoteStatus[]> = {
  open: ['presented'],
  presented: ['accepted', 'declined', 'open'],
  declined: ['open'],
  accepted: [],
};

function assertBaseCurrent(co: ChangeOrder, p: Project) {
  if (p.changeOrderRevision !== co.baseRevision) {
    throw conflict(
      `${co.number} was drafted against an earlier contract scope (revision ${co.baseRevision}); the project is now at revision ${p.changeOrderRevision}. Create a new change order from the current scope.`,
      'change_order_stale',
    );
  }
}

export async function transitionChangeOrder(env: WriteEnv, id: string, to: QuoteStatus): Promise<string> {
  const co = await requireChangeOrder(env, id);
  await authorizeChange(env, co);
  env.assertFresh(co.rev, 'This change order');
  const p = await requireProject(env, co.projectId);
  assertBaseCurrent(co, p);
  if (co.status === to) return co.id;
  if (!CO_TRANSITIONS[co.status].includes(to)) throw conflict(`A ${co.status} change order cannot move to ${to}.`, 'invalid_transition');
  if (to === 'presented' || to === 'accepted') {
    const { totals } = validateContentOrThrow(co.proposed);
    if (totals.includedLineCount === 0) throw invalid('Add at least one included line before presenting this change order.');
  }
  await env.ctx.db.prepare('UPDATE change_orders SET status = ?, rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?').run(to, env.newRevision, env.now, env.tenantId, co.id);
  await env.activity('changeOrder.status', `${co.number} marked ${to} (owner-recorded)`, 'project', p.id);
  return co.id;
}

export async function applyChangeOrder(env: WriteEnv, id: string): Promise<string> {
  const co = await requireChangeOrder(env, id);
  await authorizeChange(env, co);
  if (co.appliedAt) throw conflict(`${co.number} was already applied on ${co.appliedAt.slice(0, 10)}. It cannot be applied twice.`, 'change_order_applied');
  if (co.status !== 'accepted') throw conflict('Only an Accepted change order can be applied.', 'change_order_not_accepted');
  const p = await requireProject(env, co.projectId);
  if (p.appliedChangeOrderIds.includes(co.id)) throw conflict(`${co.number} was already applied.`, 'change_order_applied');
  assertBaseCurrent(co, p);
  env.assertFresh(p.rev, 'This project');
  const { content, totals } = validateContentOrThrow(co.proposed);
  const bom = content.lines.filter(isLineIncluded).map((l) => structuredClone(l));
  const delta = totals.totalCents - co.baseContractCents;
  if (delta !== co.deltaCents) throw conflict('The proposed change amount has changed. Review the contract before applying it.', 'change_amount_changed');
  await env.ctx.db
    .prepare(
      `UPDATE projects SET bom = ?, contract_quote = ?, contract_cents = ?, change_order_revision = change_order_revision + 1,
        applied_change_order_ids = ?, rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?`,
    )
    .run(JSON.stringify(bom), JSON.stringify(content), totals.totalCents, JSON.stringify([...p.appliedChangeOrderIds, co.id]), env.newRevision, env.now, env.tenantId, p.id);
  await env.ctx.db
    .prepare('UPDATE change_orders SET applied_at = ?, delta_cents = ?, rev = ?, updated_at = ? WHERE tenant_id = ? AND id = ?')
    .run(env.now, delta, env.newRevision, env.now, env.tenantId, co.id);
  const sign = delta >= 0 ? '+' : '−';
  await env.activity('changeOrder.applied', `${co.number} applied to ${p.number} (${sign}$${(Math.abs(delta) / 100).toFixed(2)})`, 'project', p.id);
  return co.id;
}
