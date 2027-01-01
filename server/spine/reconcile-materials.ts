// Single approved cutover. No general-purpose token route to set or change links.
// A digest pins both records, the old values, exact nonbilling site and accepted quote.
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { jobLinkReviewSource } from '@shared/job-links';
import { hasScope } from '../access/middleware';
import { isOperationsOwner } from '../access/owner';
import { audit } from '../core/audit';
import { sha256 } from '../lib/crypto';
import { conflict, forbidden } from '../lib/http';
import { registerTool, type ToolContext } from '../platform/mcp';
import { importedHistory } from './imported-history';
import { lockMaterialsList, materialsHold, setJobLink } from './links';
import { reviewedMaterials } from './reviewed-materials';

const input = {
  listId: z.uuid(), jobId: z.uuid(), customerId: z.uuid(), propertyId: z.uuid(), sourceId: z.uuid(),
  canonicalId: z.uuid().nullable().describe('Existing primary list for retained field history, otherwise null.'),
  quote: z.string().regex(/^Q-\d+$/), mode: z.enum(['preview','apply']),
  confirm: z.string().regex(/^[a-f0-9]{64}$/).optional(),
};
type Args = z.infer<z.ZodObject<typeof input>>;

export async function reconcileMaterials(a: Args, { db, req, principal }: ToolContext) {
  if (!await isOperationsOwner(db, principal)) throw forbidden();
  return db.transaction(async tx => {
    const list = await lockMaterialsList(tx, a.listId);
    if (!list || list.coreProjectId || list.historyOfId) throw conflict('Refresh the list and check its current link.');
    const main = a.canonicalId ? await lockMaterialsList(tx, a.canonicalId) : null;
    if (a.canonicalId && (!main || main.coreProjectId !== a.jobId || main.dtoolsId !== a.sourceId))
      throw conflict('The primary list no longer matches.');
    const [job] = (await tx.execute<{number:string; client:string; address:string}>(sql`
      select j.number,c.display_name as client,s.address from core.projects j
      join core.customers c on c.id=j.customer_id and c.removed_at is null and c.merged_into_id is null
      join core.properties p on p.id=j.property_id and p.customer_id=c.id and not p.is_billing
      join intake.job_sites s on s.job_id=j.id
      where j.id=${a.jobId} and j.customer_id=${a.customerId} and j.property_id=${a.propertyId}
      and j.dtools_id=${a.sourceId} and not s.has_contract and s.address is not null
      for update of j,c,p`)).rows;
    if (!job || list.dtoolsId && list.dtoolsId !== a.sourceId || list.number && list.number !== job.number)
      throw conflict('Job, property or D-Tools source changed.');
    const signature = sha256(JSON.stringify([a.listId,a.jobId,a.customerId,a.sourceId,a.canonicalId,a.propertyId,
      job.number,a.quote,list.client,list.address,list.status,job.address,main?.address ?? null,main?.client ?? null]));
    if (!reviewedMaterials.has(signature)) throw conflict('This record or address is outside the reviewed set.');
    const source = jobLinkReviewSource('projects');
    const [review] = (await tx.execute<{status:string}>(sql`select status from core.match_reviews
      where source=${source} and source_ref=${a.listId} for update`)).rows;
    if (review && review.status !== 'pending') throw conflict('This list already has a review decision.');
    if ((await tx.execute(sql`select 1 from projects.projects where core_project_id=${a.jobId}
      and id is distinct from ${a.canonicalId}`)).rowCount) throw conflict('Another list is already attached.');
    // Only retaining history removes a list from operational stock workflows.
    // Ordinary job links preserve the same list ID, pending queue and item ownership.
    if (main && (await tx.execute(sql`
      select 1 from projects.inventory_deduction_outbox d
        where (d.project_id=${a.listId} or exists (select 1 from projects.items i
          where i.project_id=${a.listId} and i.id=d.project_item_id))
        and d.delivered_at is null and d.result is null
      union all select 1 from purchasing.room_requirements r
        join purchasing.custody c on c.requirement_id=r.id
        where r.project_id=${a.listId} and c.inventory_id is not null
          and c.state not in ('released','restocked','returned','installed')
      union all select 1 from inventory.project_inventory_deductions d
        where d.project_id=${a.listId} and d.to_status='Staged' and d.result='applied' and d.restored_at is null
      limit 1`)).rowCount) throw conflict('Resolve the open stock operation before retaining history.');
    if (main && (!['Complete','Completed','Archived'].includes(list.status ?? '') || list.dtoolsId || list.number))
      throw conflict('Only a completed field copy without a D-Tools identity can be retained.');
    const history = await importedHistory(tx, a.jobId, principal);
    if (!history?.quotes.some(q => q.number === a.quote && q.status === 'accepted'))
      throw conflict('The reviewed quote is no longer accepted for this job.');
    // The approved site can differ from an old billing address or a removal location.
    // Keep the previous values in audit and never alter any archived or signed source.
    const changes = [];
    for (const row of main ? [main,list] : [list]) {
      const normalized = { ...row, client: job.client, address: job.address };
      const issue = await materialsHold(tx, normalized, a.jobId);
      if (issue) throw conflict('Materials validation failed.', issue);
      const original = await materialsHold(tx, row, a.jobId);
      if (original && original !== 'site' && original !== 'customer') throw conflict('Source conflict.', original);
      if (original || !row.client || !row.address) changes.push({
        id: row.id, before: { client: row.client, address: row.address }, after: { client: job.client, address: job.address },
      });
    }
    const result = { listId: a.listId, jobId: a.jobId, historyOfId: a.canonicalId, correctionIds: changes.map(r => r.id) };
    if (a.mode === 'preview') return { ...result, preview: true, confirm: signature };
    if (a.confirm !== signature) throw forbidden('Preview this exact link first.');
    for (const row of changes) {
      await tx.execute(sql`update projects.projects set client_name=${row.after.client},site_address=${row.after.address}
        where id=${row.id}`);
      await audit(tx,req,{ module:'projects',action:'field_history.identity',entity:'project',entityId:row.id,
        before:row.before, after:row.after });
    }
    if (main) {
      const refreshed = await lockMaterialsList(tx, a.listId);
      const primary = await lockMaterialsList(tx, main.id);
      if (!primary || !refreshed || await materialsHold(tx,refreshed,a.jobId) || await materialsHold(tx,primary,a.jobId))
        throw conflict('Check source identities before filing field history.');
      await tx.execute(sql`update projects.projects set history_of_id=${main.id}, history_job_id=${a.jobId}
        where id=${a.listId} and core_project_id is null`);
      await tx.execute(sql`insert into core.match_reviews(source,source_ref,label,reason,details,status,outcome,resolved_by_id,resolved_at)
        values(${source},${a.listId},${list.name},'manual',${JSON.stringify(result)}::jsonb,'resolved','field_history',${principal.userId},now())
        on conflict(source,source_ref) do update set details=excluded.details,status='resolved',outcome='field_history',
        resolved_by_id=excluded.resolved_by_id,resolved_at=now()`);
    } else {
      await setJobLink(tx,'projects',a.listId,a.jobId,principal.userId,null);
    }
    await audit(tx,req,{ module:'crm',action:main ? 'job_links.field_history':'job_links.set',
      entity:'projects_record',entityId:a.listId,before:null,after:{ ...result, quote:a.quote, propertyId:a.propertyId } });
    return { ...result, preview:false };
  });
}

registerTool({
  name: 'crm_reconcile_materials', module: 'crm', access: 'write', strictInput: true, input,
  permitted: p => p.isAdmin && hasScope(p,'projects','manage') && hasScope(p,'proposals','view'),
  description: 'Owner only. Preview one pre-reviewed D-Tools materials correction, then apply with the returned confirm value. Checks the accepted quote, property, source, current records and handoffs. No generic linking, creation, inventory, accounting or signed source changes. History stays separate from live equipment.',
  handler: reconcileMaterials,
});
