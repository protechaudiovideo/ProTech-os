import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { jobLinkReviewSource } from '@shared/job-links';
import { mcpAuditEvents, projects, timeEntries } from '@shared/schema/timeclock';
import { isOperationsOwner } from '../access/owner';
import { audit } from '../core/audit';
import { sha256 } from '../lib/crypto';
import { conflict, forbidden } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { setJobLink } from '../spine/links';
import { projectDirectory } from './project-directory';
import { existingWorkerForPrincipal } from './protech-auth';
import { reviewedHistory } from './reviewed-history';

// No generic token permission to link projects. A reviewed directory is
// historical only, and includes every entry or none of them.
registerTool({
  name: 'timeclock_reconcile_history', module: 'timeclock', access: 'write', strictInput: true, tokenOnly: true,
  permitted: p => p.isAdmin && p.access.timeclock === 'manage' && p.access.crm === 'manage'
    && !!p.scopes?.includes('timeclock:write') && p.scopes.includes('crm:write'),
  description: 'Company owner only, explicit Timeclock and CRM write scopes. Preview one pre-reviewed historical Timeclock project and CRM job, then apply with the returned confirm value. Refuses changed records and mixed histories. Keeps existing shifts, payroll and crew picker IDs unchanged.',
  input: {
    timeclockProjectId: z.uuid(), jobId: z.uuid(), mode: z.enum(['preview', 'apply']),
    confirm: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  },
  async handler({ timeclockProjectId, jobId, mode, confirm }, { db, principal, req }) {
    if ((await existingWorkerForPrincipal(principal))?.isActive === false) throw forbidden();
    return db.transaction(async tx => {
      if (!await isOperationsOwner(tx, principal)) throw forbidden();
      const source = jobLinkReviewSource('timeclock');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('timeclock:manual-project',0))`);
      const [row] = await tx.select().from(projects).where(eq(projects.id, timeclockProjectId)).for('update');
      if (!row || row.coreProjectId) throw conflict('The Timeclock project is missing or already linked.');
      if ((await tx.execute(sql`select 1 from core.match_reviews
        where source=${source} and source_ref=${timeclockProjectId} for update`)).rowCount) {
        throw conflict('This Timeclock project already has a link review.');
      }
      const [job] = (await tx.execute<{
        name: string; number: string; status: string; customer_id: string; property_id: string; address: string;
      }>(sql`select j.name,j.number,j.status,j.customer_id,j.property_id,s.address from core.projects j
        join core.customers c on c.id=j.customer_id and c.removed_at is null and c.merged_into_id is null
        join core.properties p on p.id=j.property_id and p.customer_id=c.id and not p.is_billing
        join intake.job_sites s on s.job_id=j.id and s.property_id=p.id
        where j.id=${jobId} and j.status in ('active','completed')
        for share of j,c,p`)).rows;
      if (!job) throw conflict('Verify the customer and installation site.');
      const picker = await projectDirectory(false,tx);
      const pickerId = picker.find(p => p.coreProjectId === jobId)?.id ?? null;
      // Hash only fields visible to the authorized reviewer. Keep payroll
      // records, notes, GPS and employee identifiers out of every receipt.
      const entryRoster = async () => {
        const entries = await tx.select().from(timeEntries)
          .where(eq(timeEntries.projectId,timeclockProjectId)).orderBy(timeEntries.id).for('share');
        if (!entries.length || entries.some(e => !e.clockOutTime)) throw conflict('Verify the historical shifts first.');
        return entries.map(e => [e.id,e.userId,e.clockInTime,e.clockOutTime,e.locationType,e.breakMinutes,
          e.breakStartTime,e.isManual,e.notes,e.address]);
      };
      const roster = await entryRoster();
      const version = sha256(JSON.stringify([row.id,row.name,row.clientName,row.address,row.status,
        jobId,job.name,job.number,job.status,job.customer_id,job.property_id,job.address,pickerId,roster]));
      if (!reviewedHistory.has(version)) throw conflict('This directory, job, site or entry roster is outside the reviewed set.');
      const result = { timeclockProjectId, jobId, entryCount: roster.length, pickerId };
      if (mode === 'preview') return { ...result, preview: true, confirm: version };
      if (confirm !== version) throw forbidden('Preview the exact historical link before applying it.');
      const link = await setJobLink(tx,'timeclock',timeclockProjectId,jobId,principal.userId,null);
      if (link.before !== null || link.after !== jobId) throw conflict('The job link changed.');
      const marked = await tx.execute(sql`update core.match_reviews set outcome='timeclock_history'
        where source=${source} and source_ref=${timeclockProjectId} and status='resolved' and outcome='attached'`);
      if (marked.rowCount !== 1 || JSON.stringify(picker) !== JSON.stringify(await projectDirectory(false,tx))
        || JSON.stringify(roster) !== JSON.stringify(await entryRoster())) {
        throw conflict('The crew directory or time entries changed. No link saved.');
      }
      await audit(tx,req,{ module:'crm', action:'job_links.timeclock_history', entity:'timeclock_record',
        entityId:timeclockProjectId, before:null, after:result });
      await tx.insert(mcpAuditEvents).values({
        serviceAccountId:'token:' + (principal.tokenId ?? principal.userId), toolName:'reconcile_history',
        action:'reconcile_history', targetType:'project', targetId:timeclockProjectId, inputHash:version,
        outcome:'success', afterData:result,
      });
      return { ...result, preview:false };
    });
  },
});
