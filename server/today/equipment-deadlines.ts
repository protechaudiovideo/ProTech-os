import { eq, inArray, or, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { z } from 'zod';
import { jobLifecycle, projects as jobs } from '@shared/schema';
import { equipmentDeadlines as deadlines, projects } from '@shared/schema/projects';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { planner } from '../lifecycle/visit-checks';

const day = z.iso.date().refine(value => !value.startsWith('0000-')).nullable();
export const equipmentDeadlineInput = z.strictObject({
  jobId: z.uuid().toLowerCase().optional(),
  projectId: z.string().min(1).max(255).regex(/^[^\u0000]+$/).optional(),
  accounted: day,
  ordered: day,
  processed: day,
  staged: day,
  revision: z.number().int().min(0).max(2147483646),
});

export const canSetEquipmentDeadlines = (p: Principal) =>
  (p.isAdmin || p.roleKey === 'project_manager') && p.access.projects === 'manage' && planner(p);

type Dates = Omit<z.infer<typeof equipmentDeadlineInput>, 'jobId' | 'projectId'>;

/** The caller supplies only the visible job IDs and still-unlinked materials list IDs. */
export async function equipmentDeadlines(db: Db, jobIds: string[], projectIds: string[]): Promise<Map<string, Dates>> {
  if (!jobIds.length && !projectIds.length) return new Map();
  const rows = await db.select().from(deadlines).where(or(
    inArray(deadlines.jobId, jobIds), inArray(deadlines.projectId, projectIds),
  ));
  return new Map(rows.map(({ jobId, projectId, accounted, ordered, processed, staged, revision }) =>
    [jobId ?? projectId!, { accounted, ordered, processed, staged, revision }]));
}

const closed = (status: string | null) =>
  /^(archived|closed|completed?|cancelled|canceled|lost|declined|inactive)$/i.test(status?.trim() ?? '');

export async function setEquipmentDeadlines(db: Db, p: Principal, req: Request, input: unknown) {
  if (!canSetEquipmentDeadlines(p)) throw forbidden();
  const parsed = equipmentDeadlineInput.safeParse(input);
  if (!parsed.success) throw badRequest('Check the project, revision and all four dates. Leave a date blank to use the default.');
  const { jobId, projectId, revision, ...dates } = parsed.data;
  if (!!jobId === !!projectId) throw badRequest('Choose one job or one unlinked materials list.');

  return db.transaction(async tx => {
    // Lock the parent even for a first save. A relink cannot change which target owns the dates mid-write.
    if (jobId) {
      const [job] = await tx.select({
        status: jobs.status, stage: jobs.dtoolsStage, group: jobs.dtoolsStageGroup, completed: jobs.completedAt,
      }).from(jobs).where(eq(jobs.id, jobId)).for('update');
      if (!job) throw notFound('Project not found.');
      const [plan] = await tx.select({ marks: jobLifecycle.stageConfirmations }).from(jobLifecycle)
        .where(eq(jobLifecycle.jobId, jobId)).for('update');
      if (job.completed || plan?.marks.complete?.at || [job.status, job.stage, job.group].some(closed))
        throw conflict('This project is closed. Refresh Today.');
    } else {
      const [list] = await tx.select({ status: projects.status, linked: projects.coreProjectId })
        .from(projects).where(eq(projects.id, projectId!)).for('update');
      if (!list) throw notFound('Materials list not found.');
      if (list.linked || closed(list.status)) throw conflict('This list is linked or closed. Refresh Today.');
    }
    const id = jobId ?? projectId!;
    const before = (await equipmentDeadlines(tx, jobId ? [jobId] : [], projectId ? [projectId] : [])).get(id);
    if ((before?.revision ?? 0) !== revision) throw conflict('These dates changed. Reopen the project to review them.');
    // Keep a revision when clearing every override so old forms cannot recreate stale dates.
    const next = { ...dates, revision: revision + 1 };
    await tx.insert(deadlines).values({ jobId, projectId, ...next }).onConflictDoUpdate({
      target: jobId ? deadlines.jobId : deadlines.projectId,
      set: { ...next, updatedAt: sql`now()` },
    });
    await audit(tx, req, {
      module: 'projects', action: 'equipment.deadlines', entity: jobId ? 'job' : 'materials_list',
      entityId: id, before, after: next,
    });
    return { jobId, projectId, ...next };
  });
}
