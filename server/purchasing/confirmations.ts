import type { Request, Response, Router } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { currentPrincipal } from '../access/middleware';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody } from '../lib/http';

const confirmation = z.object({
  accepted: z.boolean().optional(),
  depositCleared: z.boolean().optional(),
  expectedCoreProjectId: z.string().uuid().nullable().optional(),
  expectedCustomerId: z.string().uuid().nullable().optional(),
});

// Hold the list and client identity through the existing confirmation, its
// audit record and the board's shortage refresh. Send the JSON after commit.
export function confirmForCurrentJob(db: Db, board: (db: Db) => Router) {
  return async (req: Request, res: Response) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden('Sign in to confirm acceptance or a payment.');
    const body = parseBody(confirmation, req);
    if (body.depositCleared !== undefined && !p.isAdmin) throw forbidden('Admins only.');
    if (body.accepted === undefined && body.depositCleared === undefined) throw badRequest('Choose a confirmation.');
    const id = String(req.params.projectId);
    const result = await db.transaction(async tx => {
      const [list] = (await tx.execute<{ job: string | null }>(sql`
        select core_project_id as job from projects.projects where id=${id} for update`)).rows;
      if (!list) throw notFound('That job does not exist.');
      const customer = list.job ? (await tx.execute<{ customer_id: string | null }>(sql`
        select customer_id from core.projects where id=${list.job} for share`)).rows[0]?.customer_id : null;
      if (customer === undefined ||
          (body.expectedCoreProjectId !== undefined && body.expectedCoreProjectId !== list.job) ||
          (body.expectedCustomerId !== undefined && body.expectedCustomerId !== customer)) {
        throw conflict('The job or client changed. Refresh Purchasing and check the current record.');
      }
      if (body.expectedCoreProjectId === undefined || body.expectedCustomerId === undefined) {
        // Older signed-in clients of the Purchasing API can still record
        // first-time clearance on an unchanged D-Tools pair. Never allow them to
        // re-confirm, reverse, or move an existing decision.
        if (body.depositCleared !== true || body.accepted !== undefined ||
            body.expectedCoreProjectId !== undefined || body.expectedCustomerId !== undefined ||
            req.get('Sec-Fetch-Site') || req.get('Referer')) {
          throw conflict('Open the current job before confirming acceptance or payment.');
        }
        const original = await tx.execute(sql`select 1 from projects.projects m
          join core.projects j on j.id=m.core_project_id and j.dtools_id=m.dtools_project_id
          left join purchasing.job_flags f on f.project_id=m.id
          where m.id=${id} and trim(m.dtools_project_id)<>'' and j.customer_id is not null
            and f.accepted_at is null and f.deposit_cleared_at is null and f.deposit_customer_id is null
            and (f.project_id is null or f.core_project_id=j.id)
            and m.created_at=m.updated_at and j.created_at=j.updated_at
            and not exists (select from core.match_reviews r where r.source='job-link:projects' and r.source_ref=m.id)
            and not exists (select from proposals.job_handoffs h where h.core_project_id=j.id or h.materials_project_id=m.id)
            and not exists (select from core.audit_log a where a.entity='project' and a.entity_id=m.id
              and a.module='purchasing' and a.action='job.flags')`);
        if (!original.rowCount) throw conflict('The confirmation needs the current job and client. Refresh Purchasing.');
      }
      // Reserve the key even on first use. A concurrent date watcher must
      // never supply a different job identifier between the check and upsert.
      await tx.execute(sql`insert into purchasing.job_flags(project_id, core_project_id, last_install_date)
        select id, core_project_id, project_date from projects.projects where id=${id}
        on conflict (project_id) do nothing`);
      const [prior] = (await tx.execute<{ job: string | null; confirmed: boolean }>(sql`
        select core_project_id as job, (accepted_at is not null or deposit_cleared_at is not null
          or deposit_customer_id is not null) as confirmed
        from purchasing.job_flags where project_id=${id} for update`)).rows;
      if (prior && prior.job !== list.job) {
        if (prior.confirmed) throw conflict('A confirmation belongs to an earlier link. Check the current job’s stages in Projects.');
        // The date watcher may have created a schedule-only row while the
        // list was unassigned. Retain every date when recording the first fact.
        await tx.execute(sql`update purchasing.job_flags set core_project_id=${list.job}
          where project_id=${id} and accepted_at is null and deposit_cleared_at is null and deposit_customer_id is null`);
      }
      // The board owns validation, audit and its public projection. Reuse that
      // single handler with the transaction instead of repeating the write here.
      const original = res.json;
      try {
        return await new Promise<unknown>((resolve, reject) => {
          res.json = value => { resolve(value); return res; };
          board(tx)(req, res, err => reject(err || new Error('Missing confirmation handler')));
        });
      } finally { res.json = original; }
    });
    res.json(result);
  };
}
