import type { Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { projects } from '@shared/schema/projects';
import { formatPhone } from '@shared/phone';
import { plannedLaborSummary } from '@shared/projects/labor';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { verifiedEquipmentLabor } from '../dtools/labor-records';
import { conflict, HttpError } from '../lib/http';
import { unseal } from '../lib/seal';
import { isPartsAllowance } from './archived-equipment';
import { importInitialEquipment, initialEquipment } from './initial-equipment';

type Detail = Record<string, unknown>;
type Source = { kind: string; source_id: string; parent_id: string; sealed: string; outcome: string };
type Target = { jobId: string; sourceId: string; quoteId: string; propertyId?: string; runId: number };
const obj = (v: unknown): v is Detail => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const norm = (v: unknown) => str(v).toLowerCase();
const rows = (v: unknown): Detail[] => Array.isArray(v) && v.every(obj) ? v : [];
const valid = (row: Source) => ['created', 'updated', 'unchanged'].includes(row.outcome);

function decode(row: Source) {
  let value: unknown;
  try { value = unseal(row.sealed, null); } catch { value = null; }
  if (!obj(value) || value.id !== row.source_id) throw conflict('Cannot verify the archived document.');
  return value;
}

function accepted(q: Detail) {
  const states = [q.state, q.systemState].map(norm).filter(Boolean);
  return states.length && states.every(s => ['accepted', 'accepted and paid', 'approved'].includes(s));
}

// A quote and the converted job can use different line IDs. Compare multisets,
// including repeated products and ownership, then keep the job's exact line IDs.
function equipment(doc: Detail) {
  const lines = rows(doc.items);
  if (!lines.length || new Set(lines.map(l => String(l.id))).size !== lines.length)
    throw conflict('Check missing or repeated source lines.');
  const optional = (l: Detail) => l.isOptional === true || l.alternateSetId != null;
  const excluded = new Set(lines.filter(optional).map(l => l.id));
  const rooms = new Set(rows(doc.locations).filter(optional).map(l => l.id));
  return lines.filter(l => {
    if (optional(l) || excluded.has(l.parentId) || excluded.has(l.packageId) || rooms.has(l.locationId)) return false;
    if (['labor','package','allowance'].includes(norm(l.type)) || !['', 'none'].includes(norm(l.allowanceType))) return false;
    if (!['product','accessory'].includes(norm(l.type)) || norm(l.changeType) === 'removed' ||
        l.id == null || !Number.isSafeInteger(l.quantity) || Number(l.quantity) <= 0 ||
        (!str(l.catalogId) && !str(l.model) && !str(l.partNumber))) throw conflict('Review product types and quantities.');
    return true;
  });
}

function fingerprint(lines: Detail[]) {
  return lines.map(l => JSON.stringify([norm(l.catalogId), norm(l.brand), norm(l.model), norm(l.partNumber),
    l.quantity, l.isClientSupplied === true, isPartsAllowance(l)])).sort().join('\n');
}

function build(job: Detail, quote: Detail, name: string) {
  const included = equipment(job);
  if (fingerprint(included) !== fingerprint(equipment(quote)))
    throw conflict('The project equipment differs from the accepted version. Verify changes.');
  const rates = verifiedEquipmentLabor(job);
  const allowance = { installHours: 0, programmingHours: 0 };
  const rooms = new Map(rows(job.locations).map(r => [String(r.id),str(r.fullName) || str(r.name)]));
  const systems = new Map(rows(job.systems).map(s => [String(s.id),str(s.name)]));
  const lines = included.flatMap((p, index) => {
    const rate = rates.get(p);
    if (isPartsAllowance(p)) {
      if (rate) {
        allowance.installHours += rate.installHoursPerUnit * Number(p.quantity);
        allowance.programmingHours += rate.programmingHoursPerUnit * Number(p.quantity);
      }
      return [];
    }
    const brand = str(p.brand), model = str(p.model), sku = str(p.partNumber) || model;
    const cost = p.isClientSupplied === true ? 0 : p.unitCost;
    return [{
      sourceRow: index + 2, dtoolsItemId: String(p.id), itemName: brand && model ? brand + ' ' + model : str(p.name) || model || sku,
      qtyRequired: p.quantity as number, clientSupplied: p.isClientSupplied === true,
      location: rooms.get(String(p.locationId)) || undefined, system: systems.get(String(p.systemId)) || undefined,
      brand: brand || undefined, model: model || undefined, modelPartSku: sku || undefined,
      category: str(p.category).split('>')[0]?.trim() || undefined, vendor: str(p.supplier) || undefined,
      itemDescription: str(p.shortDescription) || undefined,
      costPerUnit: typeof cost === 'number' && cost >= 0 ? cost.toFixed(2) : undefined,
      ...rate,
    }];
  });
  const checked = initialEquipment.safeParse({
    lines: lines.map(line => Object.fromEntries(Object.entries(line).filter(([,v]) => v !== undefined))),
    expectedProjectName: name, dtoolsProjectId: job.id, dtoolsProjectNumber: job.number,
    expectedRows: lines.length, expectedUnits: lines.reduce((n,l) => n + l.qtyRequired, 0),
    sourceVersion: String(quote.number) + ' v' + String(quote.version),
  });
  if (!checked.success) throw conflict('Check the equipment fields: ' + checked.error.issues[0]?.path.join('.'));
  return { body: checked.data, allowance, planned: plannedLaborSummary(lines, allowance) };
}

export async function acceptedEquipment(db: Db, target: Target, mode: 'preview' | 'apply' | 'automatic', req?: Request) {
  const { jobId, sourceId, runId, quoteId } = target;
  return db.transaction(async tx => {
    const [job] = (await tx.execute<{
      name: string; number: string; customer_id: string; client: string; display_name: string;
      phone: string | null; email: string | null; site: string | null;
    }>(sql`
      select j.name,j.number,j.customer_id,c.dtools_id as client,c.display_name,coalesce(nullif(c.mobile,''),c.phone) as phone,c.email,
        nullif(concat_ws(', ',p.address1,p.address2,p.city,p.state,p.postal_code),'') as site
      from core.projects j join core.customers c on j.customer_id=c.id and c.is_active and c.removed_at is null and c.merged_into_id is null
      left join core.properties p on coalesce(j.property_id,${target.propertyId ?? null}::uuid)=p.id and p.customer_id=c.id
      where j.id=${jobId} and j.dtools_id=${sourceId} and j.status='active' and j.completed_at is null
      and (${target.propertyId ?? null}::uuid is null or p.id=${target.propertyId ?? null}::uuid)
      and ${runId}=(select max(id) from core.dt_sync_runs where status in ('complete','partial'))
      for update of j,c`)).rows;
    if (!job || !job.number || !job.client) throw conflict('Recheck the active converted job, client and refresh.');
    // The named notes-only client exceptions require an individual owner decision.
    if (['097b43cd-2672-4390-b856-6d15e27d7f77','3a255e1a-0b4d-4979-b58c-8b5e2a4a2a2b'].includes(job.customer_id))
      throw conflict('This client requires individual review.');
    const [receipt] = (await tx.execute<{ project_id: string; quote_id: string }>(sql`
      select project_id,quote_id from projects.accepted_equipment where source_id=${sourceId}`)).rows;
    if (receipt) {
      if (receipt.quote_id !== quoteId || !(await tx.execute(sql`select id from projects.projects
        where id=${receipt.project_id} and core_project_id=${jobId} and dtools_project_id=${sourceId}`)).rows.length)
        throw conflict('The prior handoff was changed or removed. Review its receipt.');
      return { status: 'alreadyImported', projectId: receipt.project_id };
    }
    const records = (await tx.execute<Source>(sql`select kind,source_id,parent_id,sealed,outcome from core.dt_sync_records
      where run_id=${runId} and ((kind in ('project','opportunity') and source_id=${sourceId})
      or (kind in ('quote','changeOrder') and parent_id=${sourceId}))`)).rows;
    const project = records.find(r => r.kind === 'project'), opp = records.find(r => r.kind === 'opportunity');
    if (!project || !opp || !valid(project) || !valid(opp) || project.parent_id !== job.client || opp.parent_id !== job.client)
      throw conflict('Check the project and opportunity owner or review status.');
    const raw = decode(project), opportunity = decode(opp);
    const quotes = records.filter(s => s.kind === 'quote');
    if (!Array.isArray(opportunity.quoteIds) || opportunity.quoteIds.length !== quotes.length ||
        !quotes.every(r => (opportunity.quoteIds as unknown[]).includes(r.source_id)))
      throw conflict('The source quote directory is incomplete.');
    const matches = quotes.filter(s => accepted(decode(s)));
    if (matches.length !== 1 || matches[0]?.source_id !== quoteId || !valid(matches[0]))
      throw conflict('Check the single accepted version and its review status.');
    const q = decode(matches[0]);
    if (raw.clientId !== job.client || opportunity.clientId !== job.client || raw.number !== job.number ||
        (q.opportunityId != null && q.opportunityId !== sourceId) || (q.projectId != null && q.projectId !== sourceId) ||
        !str(q.number) || q.version == null || !Number.isFinite(Date.parse(str(q.acceptedDate))) ||
        raw.isArchived || raw.completedDate || [raw.stage,raw.stageGroup,raw.systemState].some(v =>
          /^(on[ _-]*hold|closed|completed?|cancelled|canceled|archived|lost|declined|inactive)$/i.test(str(v))))
      throw conflict('Check the conversion, active status, client and accepted version.');
    if (!Array.isArray(raw.changeOrderIds) || raw.changeOrderIds.length || records.some(r => r.kind === 'changeOrder') ||
        typeof q.price !== 'number' || typeof raw.price !== 'number' || Math.round(q.price*100) !== Math.round(raw.price*100))
      throw conflict('Review the project amount and any change orders before loading equipment.');
    const names = [job.name, job.display_name, str(q.name)].map(norm).filter(Boolean);
    if ((await tx.execute(sql`select 1 from projects.projects p left join core.projects j on p.core_project_id=j.id
      where p.core_project_id=${jobId} or p.dtools_project_id=${sourceId} or upper(trim(p.dtools_project_number))=upper(${job.number})
        or (coalesce(p.status,'Active') in ('Active','On Hold') and (j.customer_id=${job.customer_id}
          or lower(trim(p.name))=any(${sql.param(names)}::text[]) or lower(trim(p.client_name))=any(${sql.param(names)}::text[])))
      limit 1`)).rows.length) throw conflict('Check the existing materials list for this job or client.');
    const { body, allowance, planned } = build(raw, q, job.name);
    const summary = { ...target, version: body.sourceVersion, number: job.number, rows: body.expectedRows, units: body.expectedUnits,
      clientUnits: body.lines.reduce((n,l) => n + (l.clientSupplied ? l.qtyRequired : 0), 0), allowance, planned,
      rooms: [...new Set(body.lines.map(l => l.location || 'Unassigned'))], hasSite: !!job.site };
    if (mode === 'preview') return { ...summary, status: 'preview', lines: body.lines.map(l => ({
      id: l.dtoolsItemId, model: l.modelPartSku, quantity: l.qtyRequired, location: l.location, system: l.system,
      clientSupplied: l.clientSupplied, install: l.installHoursPerUnit, programming: l.programmingHoursPerUnit, prewire: l.prewireHoursPerUnit,
    })) };
    const userId = req?.principal?.userId;
    const [list] = await tx.insert(projects).values({ name: job.name, clientName: job.display_name, siteAddress: job.site,
      clientPhone: job.phone, clientEmail: job.email, createdById: userId, coreProjectId: jobId,
      notes: 'Contact: ' + [job.display_name, formatPhone(job.phone), job.email].filter(Boolean).join(', ') }).returning({ id: projects.id });
    const result = await importInitialEquipment(tx, userId, list!.id, body);
    if (result.labor && 'planned' in result.labor && JSON.stringify(result.labor.planned) !== JSON.stringify(planned))
      throw conflict('The saved labor differs from the preview.');
    const reviewOrders = mode === 'apply' || rows(raw.purchaseOrders).length > 0;
    await tx.execute(sql`insert into projects.accepted_equipment(source_id,quote_id,job_id,project_id,run_id,review_orders,source_sealed,quote_sealed)
      values(${sourceId},${quoteId},${jobId},${list!.id},${runId},${reviewOrders},${project.sealed},${matches[0].sealed})`);
    await audit(tx, req ?? null, { module: 'projects', action: 'projects.accepted_equipment.' + mode, entity: 'project',
      entityId: list!.id, after: { ...target, rows: result.rows, units: result.units, reviewOrders } });
    return { ...summary, status: 'imported', projectId: list!.id, reviewOrders };
  });
}

// Only a new acceptance after cutover is automatic. Recheck on later runs
// when conversion lagged behind acceptance or a source record needed review.
export async function handoffNewAcceptances(db: Db, runId: number) {
  const candidates = await db.execute<Source & { job_id: string | null; since: Date; started: Date }>(sql`
    select q.source_id,q.parent_id,q.summary_sealed as sealed,j.id as job_id,c.equipment_since as since,r.started_at as started
    from core.dt_sync_records q join core.dt_sync_runs r on q.run_id=r.id
    cross join core.dt_sync_control c
    left join core.projects j on j.dtools_id=q.parent_id
    where q.run_id=${runId} and q.kind='quote' and r.status in ('complete','partial')
      and q.summary_sealed is not null and (j.id is null or j.status='active')
      and not exists(select 1 from projects.accepted_equipment a where a.source_id=q.parent_id)
      and not exists(select 1 from projects.projects p where p.core_project_id=j.id or p.dtools_project_id=q.parent_id)`);
  const issues = [];
  for (const row of candidates.rows) {
    try {
      const q = unseal<{ row?: Detail } | null>(row.sealed, null)?.row;
      if (!q || q.key !== row.source_id || q.parentId !== row.parent_id) continue;
      const date = str(q.acceptedDate);
      const time = Date.parse(date && !/[Z+]|-\d\d:\d\d$/.test(date) ? date + 'Z' : date);
      if (!Number.isFinite(time) || time < +new Date(row.since) || time > +new Date(row.started)) continue;
      if (!['accepted','approved','accepted and paid'].includes(norm(q.status))) continue;
      if (!row.job_id || !z.uuid().safeParse(row.parent_id).success)
        throw conflict('Accepted quote needs a converted CRM job.');
      await acceptedEquipment(db, { jobId: row.job_id, sourceId: row.parent_id, runId, quoteId: row.source_id }, 'automatic');
    } catch (error) {
      issues.push({ kind: 'quote', id: row.source_id, message: 'Projects: ' +
        (error instanceof HttpError && error.status === 409 ? error.message : 'Review the accepted equipment handoff.') });
    }
  }
  if (issues.length) await db.execute(sql`
    update core.dt_sync_runs set status='partial',issues=${JSON.stringify(issues.slice(0, 50))}::jsonb || issues,
      message='Check accepted equipment in Projects and review the refresh issues.' where id=${runId}`);
}
