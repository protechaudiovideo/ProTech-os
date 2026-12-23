import { engineeringMaterialLinks } from '@shared/schema/engineering-tests';
// Accepted proposal → job (plan 5.9: "on acceptance, create the job and its equipment lines automatically, which
// ends the CSV import"). When a project is made from an accepted ProTech OS proposal (Fieldline's
// opportunity.win, or the client's e-signature), in one database transaction:
//   1. the CRM job (core.projects): the opportunity's draft job when "Design racks" made one, else a new job for the
//      client's CRM customer; its price is the contract amount;
//   2. the Projects module materials list for the job, with one equipment line per included equipment line
//      (labor, allowances and the rule lines PM / mobilization are not equipment);
//   3. a difference report marked reconciled, because the list's source IS the accepted proposal (the same
//      mechanism D-Tools merges use, so Purchasing's "reconciled" gate passes without a bypass);
//   4. Purchasing's "project accepted" flag;
//   5. the payment milestones (proposals.job_handoffs), then onProposalAccepted listeners (invoicing).
// Running it again for the same project changes nothing.
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { isLineIncluded } from '@shared/proposals/calc';
import { milestoneDueEvent } from '@shared/proposals/pricing-rules';
import type { Project, QuoteLine } from '@shared/proposals/schemas';
import { CLIENT_SUPPLIED } from '@shared/proposals/catalogPricing';
import { draftRequests } from '@shared/schema/rackbuilder';
import { readPlanning } from './handoff-planning';
import { linkBookedLead } from './booked-site';
import { latestMap, networkTasks } from '../../engineering/network-map';
import { acceptedPlan } from '../../projects/accepted-plan';
import { technicianChecklists } from '@shared/schema/projects';
import { findHandoffManuals } from '../../projects/catalog-linking';
import { dtoolsDiffReports, itemManuals, items as materialItems, projects as materialLists } from '@shared/schema/projects';
import { jobFlags } from '@shared/schema';
import { getDb, type Db } from '../../db';
import type { Principal } from '../../access/permissions';
import { canRead } from '../../crm/hub';
import { addTimeline } from '../../crm/timeline';
import { reviewHandoff, type ReceivedEquipment } from './handoff-review';
import { summarize, type DiffLine } from '../../projects/dtools-merge';
import type { AppContext } from '../context';
import { linkClientsToCustomers } from '../customers';
import { getProject, getQuote } from '../services/repo';
import { emitProposalAccepted, type AcceptedMilestone, type ProposalAcceptedEvent } from './accepted';

type Row = Record<string, unknown>;

export interface HandoffResult {
  coreProjectId: string;
  materialsProjectId: string | null;
  equipmentLines: number;
  created: boolean;
}

const RULE_ONLY = new Set(['pm', 'mobilization', 'invisible_labor', 'extra_parts']);

/** Equipment has one per-unit "Install hours" field and an optional labor type.
 * Zero is the proposal default. Keep unassigned categories unknown, and never
 * spread standalone labor lines across equipment. */
export function equipmentLabor({ laborHours, laborType }: Pick<QuoteLine, 'laborHours' | 'laborType'>) {
  if (!Number.isFinite(laborHours) || laborHours <= 0) return {};
  switch ((laborType ?? '').trim().toLowerCase()) {
    case '':
    case 'install':
    case 'installation':
    case 'install labor':
    case 'installation labor':
      return { installHoursPerUnit: laborHours };
    case 'programming':
    case 'programming labor':
      return { programmingHoursPerUnit: laborHours };
    default:
      return {};
  }
}

/** The proposal lines that become the job's equipment list. */
export function equipmentLinesOf(bom: QuoteLine[]): QuoteLine[] {
  return bom.filter((l) => isLineIncluded(l) && l.kind === 'equipment' && !RULE_ONLY.has(l.ruleKey ?? '') && l.quantity > 0);
}

export function milestonesOf(project: Pick<Project, 'paymentSchedule'>): AcceptedMilestone[] {
  return project.paymentSchedule.map((m) => ({
    key: m.id, label: m.label, percent: m.basisPoints / 100, amountCents: m.amountCents, due: m.due, dueEvent: milestoneDueEvent(m),
  }));
}

const lineKey = (l: QuoteLine) => (l.model || l.sku || l.name).toLowerCase().replace(/\s+/g, ' ').trim();

export async function handOffProject(
  ctx: AppContext,
  tenantId: string,
  projectId: string,
  opts: { method: 'offline_acceptance' | 'e_signature'; actorName: string; signerName?: string },
  db: Db = getDb(),
): Promise<HandoffResult> {
  const done = await ctx.db.prepare('SELECT * FROM job_handoffs WHERE tenant_id = ? AND project_id = ?').get(tenantId, projectId) as Row | undefined;
  if (done) {
    return { coreProjectId: String(done.core_project_id), materialsProjectId: (done.materials_project_id as string | null) ?? null, equipmentLines: Number(done.equipment_lines), created: false };
  }
  const project = await getProject(ctx.db, tenantId, projectId);
  if (!project) throw new Error('Proposal project not found');
  const quote = await getQuote(ctx.db, tenantId, project.quoteId);
  await linkClientsToCustomers(ctx, tenantId, db).catch(() => undefined);
  const refs = await ctx.db
    .prepare(`SELECT p.core_project_id AS project_job, o.core_project_id AS opp_job, c.customer_id, c.name AS client_name, c.email, c.phone, c.address
                FROM projects p JOIN opportunities o ON o.id = p.opportunity_id JOIN clients c ON c.id = p.client_id
               WHERE p.tenant_id = ? AND p.id = ?`)
    .get(tenantId, projectId) as Row;
  const customerId = (refs.customer_id as string | null) ?? null;
  const equipment = equipmentLinesOf(project.bom);
  // A document lookup failure must not prevent acceptance or create partial jobs.
  const documents = await findHandoffManuals(db, tenantId, equipment.flatMap(l => l.productId ? [l.productId] : []))
    .catch((error) => {
      console.error('[manuals] Could not match catalog manuals at handoff', error);
      return new Map<string, { id: string }[]>();
    });
  const milestones = milestonesOf(project);
  const acceptedAt = project.accepted.acceptedAt ?? new Date().toISOString();
  const signer = opts.signerName ?? project.accepted.approverName ?? '';
  const label = `${quote?.number ?? project.accepted.quoteNumber} v${quote?.version ?? project.accepted.quoteVersion}`;

  const result = await db.transaction(async (t) => {
    // A second acceptance request can pass the initial read while the first
    // transaction is running. Serialize on the proposal and emit events once.
    await t.execute(sql`select id from proposals.projects where tenant_id = ${tenantId} and id = ${projectId} for update`);
    const [prior] = (await t.execute(sql`select * from proposals.job_handoffs where tenant_id = ${tenantId} and project_id = ${projectId}`)).rows;
    if (prior) return { coreProjectId: String(prior.core_project_id), materialsProjectId: (prior.materials_project_id as string | null) ?? null,
      equipmentLines: Number(prior.equipment_lines), created: false };
    // 1. The job.
    let jobId = (refs.project_job as string | null) ?? (refs.opp_job as string | null) ?? null;
    if (jobId) {
      const [exists] = (await t.execute(sql`select id from core.projects where id = ${jobId}`)).rows as Row[];
      if (!exists) jobId = null;
    }
    if (!jobId) {
      const [job] = (await t.execute(sql`insert into core.projects (customer_id, name, status, price_cents)
        values (${customerId}, ${project.name}, 'active', ${project.contractCents}) returning id`)).rows as Row[];
      jobId = String(job!.id);
    } else {
      await t.execute(sql`update core.projects set price_cents = ${project.contractCents}, customer_id = coalesce(customer_id, ${customerId}), updated_at = now() where id = ${jobId}`);
    }
    const booking = await linkBookedLead(t, {
      tenantId, opportunityId: project.opportunityId, projectId, jobId, customerId, signedAddress: project.accepted.client.address,
    });
    await t.execute(sql`update proposals.projects set core_project_id = ${jobId} where tenant_id = ${tenantId} and id = ${projectId}`);
    await t.execute(sql`update proposals.opportunities set core_project_id = ${jobId} where tenant_id = ${tenantId} and id = ${project.opportunityId} and core_project_id is null`);

    // 2. The equipment list: reuse an empty list already on the job, else make one. A list that already has lines
    //    (from D-Tools or by hand) is left alone, and nobody's work is marked reconciled for them.
    const lists = (await t.execute(sql`select p.id, (select count(*)::int from projects.items i where i.project_id = p.id) as n
      from projects.projects p where p.core_project_id = ${jobId} order by p.created_at asc`)).rows as Row[];
    let listId: string | null = null;
    let lines = 0;
    const empty = lists.find((l) => Number(l.n) === 0);
    if (!lists.length || empty) {
      if (empty) listId = String(empty.id);
      else {
        const [list] = await t.insert(materialLists).values({
          name: project.name,
          clientName: String(refs.client_name ?? '') || null,
          clientEmail: String(refs.email ?? '') || null,
          clientPhone: String(refs.phone ?? '') || null,
          siteAddress: booking === 'unbooked' ? String(refs.address ?? '') || null
            : booking === 'linked' ? project.accepted.client.address || null : null,
          scopeOfWork: (project.contractQuote.scope || '').slice(0, 20_000) || null,
          notes: `Created from accepted proposal ${label} in ProTech OS.`,
          coreProjectId: jobId,
        }).returning({ id: materialLists.id });
        listId = list!.id;
      }
      // Client-supplied hardware is still needed for installation and rack
      // planning, but it must never become a shortage. A zero price alone
      // cannot establish ownership. Require an explicit catalog designation.
      const ids = [...new Set(equipment.flatMap(l => l.productId && !l.priceCents && !l.costCents ? [l.productId] : []))];
      const clientItems = new Set(ids.length ? (await t.execute<{ id: string }>(sql`
        select id from proposals.products where tenant_id = ${tenantId} and supplier = ${CLIENT_SUPPLIED}
        and id in (${sql.join(ids.map(id => sql`${id}`), sql`, `)})
      `)).rows.map(r => r.id) : []);
      const rows = equipment.map((l) => ({
        id: randomUUID(),
        projectId: listId!,
        group: (l.system || l.category || '').toUpperCase().slice(0, 100) || null,
        location: l.location || null,
        system: l.system || null,
        itemType: 'Equipment',
        itemName: l.name,
        itemDescription: l.description || null,
        qtyRequired: Math.max(1, Math.ceil(l.quantity)),
        ...equipmentLabor(l),
        brand: l.manufacturer || null,
        category: l.category || null,
        modelPartSku: l.sku || l.model || null,
        ...(l.productId && clientItems.has(l.productId) && !l.priceCents && !l.costCents
          ? { whoSuppliesItem: 'Client', lastUpdatedStatus1: 'Client Supplied', inBinReady: 'N/A' } : {}),
        costPerUnit: (l.costCents / 100).toFixed(2),
        comments: `From proposal ${label}`,
      }));
      const inserted = rows.length ? await t.insert(materialItems).values(rows).returning({ id: materialItems.id, key: materialItems.modelPartSku, name: materialItems.itemName, qty: materialItems.qtyRequired }) : [];
      lines = inserted.length;
      if (rows.length) await t.insert(engineeringMaterialLinks).values(rows.map((r, i) => ({
        itemId: r.id, quoteId: project.quoteId, lineId: equipment[i]!.id,
      })));
      // These are newly created items. Preserve exact links during subsequent fuzzy rematches.
      const links = rows.flatMap((row, index) => {
        const id = equipment[index]?.productId;
        return (id ? documents.get(id) ?? [] : []).map(manual => ({ itemId: row.id, manualId: manual.id }));
      });
      if (links.length) await t.insert(itemManuals).values(links);

      // 3. Reconciled from the proposal: the report lists every line as matching its source.
      const groups = new Map<string, DiffLine>();
      equipment.forEach((l, i) => {
        const key = lineKey(l);
        const g = groups.get(key) ?? { key, label: l.manufacturer && l.model ? `${l.manufacturer} ${l.model}` : l.name, kind: 'same' as const, action: 'none' as const, dtools: { rows: 0, units: 0 }, local: { rows: 0, units: 0, itemIds: [] }, note: `From accepted proposal ${label}.` };
        const units = Math.max(1, Math.ceil(l.quantity));
        g.dtools.rows++;
        g.dtools.units += units;
        g.local.rows++;
        g.local.units += units;
        g.local.itemIds.push(rows[i]!.id);
        groups.set(key, g);
      });
      const diffLines = [...groups.values()];
      await t.insert(dtoolsDiffReports).values({
        projectId: listId!, dtoolsProjectId: null, trigger: 'proposal', summary: summarize(diffLines), lines: diffLines,
        signature: createHash('sha256').update('[]').digest('hex'), needsReview: 0,
        reconciledAt: new Date(), reconciledById: null, reconciledByName: `Accepted proposal ${label}`, createdById: null,
      });
      // 4. Purchasing: the project is accepted (the deposit still needs clearing by a person).
      await t.insert(jobFlags).values({ projectId: listId!, coreProjectId: jobId, acceptedAt: new Date(acceptedAt), acceptedByName: `Accepted proposal ${label}${signer ? ` (${signer})` : ''}` })
        .onConflictDoUpdate({ target: jobFlags.projectId, set: {
          acceptedAt: new Date(acceptedAt), acceptedByName: `Accepted proposal ${label}${signer ? ` (${signer})` : ''}`,
          // A reassigned list cannot carry its previous job's deposit.
          depositClearedAt: sql`case when ${jobFlags.coreProjectId} = ${jobId} then ${jobFlags.depositClearedAt} end`,
          depositClearedByName: sql`case when ${jobFlags.coreProjectId} = ${jobId} then ${jobFlags.depositClearedByName} end`,
          coreProjectId: jobId,
        } });
    } else {
      listId = String(lists[0]!.id);
    }

    // The Purchasing trigger already schedules new flags. Persist the same
    // request for an existing list or prior flag before the post-commit
    // listener runs. A crash after commit must not lose the draft request.
    await t.insert(draftRequests).values({ listId, jobId }).onConflictDoNothing();

    // An undated, unassigned draft belongs to the material list. Do not
    // replace an existing checklist, schedule a crew or generate an AI request.
    const connections = networkTasks(await latestMap(t as unknown as Db, project.quoteId));
    await t.insert(technicianChecklists).values(acceptedPlan(listId, (project.contractQuote.scope || '').slice(0, 20000), project.bom, connections))
      .onConflictDoNothing({ target: technicianChecklists.projectId });

    // 5. The record of what acceptance created, with the frozen milestones.
    await t.execute(sql`insert into proposals.job_handoffs (project_id, tenant_id, quote_id, core_project_id, materials_project_id, equipment_lines, milestones, method, signer_name, created_at)
      values (${projectId}, ${tenantId}, ${project.quoteId}, ${jobId}, ${listId}, ${lines}, ${JSON.stringify(milestones)}, ${opts.method}, ${signer}, ${new Date().toISOString()})`);
    return { coreProjectId: jobId, materialsProjectId: listId, equipmentLines: lines, created: true };
  });

  if (!result.created) return result;
  if (customerId) {
    await addTimeline(db, {
      customerId, kind: 'project', module: 'proposals', sourceRef: `handoff:${projectId}`, projectId: result.coreProjectId,
      title: `Proposal ${label} accepted: job created`,
      body: `${result.equipmentLines} equipment line${result.equipmentLines === 1 ? '' : 's'} added to the job's equipment list from the proposal (reconciled: the proposal is the source).`,
    }).catch(() => undefined);
  }
  const event: ProposalAcceptedEvent = {
    coreProjectId: result.coreProjectId, customerId, materialsProjectId: result.materialsProjectId,
    proposal: { quoteId: project.quoteId, number: quote?.number ?? project.accepted.quoteNumber, version: quote?.version ?? project.accepted.quoteVersion, projectId, projectNumber: project.number },
    totalCents: project.contractCents, acceptedAt, method: opts.method, signerName: signer, paymentSchedule: milestones,
  };
  await emitProposalAccepted(event);
  ctx.log.info('proposals.handoff', { projectId, coreProjectId: result.coreProjectId, lines: result.equipmentLines });
  return result;
}

// Use one snapshot and the actual linked list. The saved contract includes approved
// changes. Never compare against a newer draft or match a project by name.
async function reviewLinkedEquipment(db: Db, tenantId: string, projectId: string) {
  const [saved] = (await db.execute<{
    lines: QuoteLine[]; revision: number; items: ReceivedEquipment[];
  }>(sql`
    select p.contract_quote::json->'lines' as lines, p.change_order_revision::int as revision,
      (select coalesce(json_agg(json_build_object(
        'id', i.id, 'lineId', link.line_id, 'modelPartSku', i.model_part_sku,
        'itemName', i.item_name, 'location', i.location, 'qtyRequired', i.qty_required
      ) order by i.id), '[]'::json)
       from projects.items i
       left join core.engineering_material_links link on link.item_id = i.id and link.quote_id = p.quote_id
       where i.project_id = m.id and lower(trim(coalesce(i.item_type, ''))) <> 'sundries') as items
    from proposals.projects p
    join proposals.job_handoffs h on h.project_id = p.id and h.tenant_id = p.tenant_id
      and h.quote_id = p.quote_id and h.core_project_id = p.core_project_id
    join projects.projects m on m.id = h.materials_project_id and m.core_project_id = h.core_project_id
    where p.tenant_id = ${tenantId} and p.id = ${projectId}
  `)).rows;
  return saved ? { changeOrderRevision: saved.revision, ...reviewHandoff(equipmentLinesOf(saved.lines), saved.items) }
    : { status: 'unavailable' };
}

/** Inspect an existing handoff without creating the job, reconciling equipment or billing. */
export async function readHandoff(ctx: AppContext, tenantId: string, projectId: string, reader?: { db: Db; principal: Principal }) {
  const row = await ctx.db.prepare('SELECT core_project_id, materials_project_id, equipment_lines, milestones, method, signer_name, created_at FROM job_handoffs WHERE tenant_id = ? AND project_id = ?').get<Row>(tenantId, projectId);
  if (!row) return null;
  const equipmentReview = reader && canRead(reader.principal, 'projects')
    ? await reviewLinkedEquipment(reader.db, tenantId, projectId).catch(() => {
      ctx.log.warn('proposals.handoff.review_unavailable', { projectId });
      return { status: 'unavailable' };
    }) : undefined;
  const planning = reader
    ? await readPlanning(reader.db, reader.principal, row.core_project_id as string | null, row.materials_project_id as string | null)
      .catch(() => {
        ctx.log.warn('proposals.handoff.planning_unavailable', { projectId });
        return undefined;
      })
    : undefined;
  return {
    ...(planning && { planning }),
    ...(equipmentReview && { equipmentReview }),
    coreProjectId: row.core_project_id, materialsProjectId: row.materials_project_id, equipmentLines: Number(row.equipment_lines),
    milestones: JSON.parse(String(row.milestones)) as AcceptedMilestone[], method: row.method, signerName: row.signer_name, createdAt: row.created_at,
  };
}
