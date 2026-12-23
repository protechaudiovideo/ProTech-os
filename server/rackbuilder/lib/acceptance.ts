// Only fresh acceptance events create requests. Retrying must never rebuild an edited or locked rack.
import { and, eq, isNull, lte, sql } from 'drizzle-orm';
import { projects as lists } from '@shared/schema/projects';
import { PROJECT_STAGES } from '@shared/project-stages';
import { getLifecycle, jobRef, type JobRef } from '../../lifecycle/store';
import { db, draftRequests } from '../db';
import { saveAutomaticDraft, draftForJob, racksForJob } from './racks';
import { seedStarterDevices } from './seed';

// Confirming Accepted or moving into the project pipeline can precede the
// materials list. Use a stable job key for lifecycle events, separate from a
// Purchasing flag's list key, so retracting either source cannot clear the other.
const lifecycleKey = (jobId: string) => 'lifecycle:' + jobId;
const pipeline = (stage: string | null) => PROJECT_STAGES.some(s => s !== 'Completed' && s.toLowerCase() === stage?.trim().toLowerCase());
const inactive = /^(archived|closed|completed?|cancelled|canceled|lost|declined|inactive)$/i;
const active = (job: JobRef) => !job.completedAt && ![job.status, job.dtoolsStageGroup, job.dtoolsStage].some(s => inactive.test(s?.trim() ?? ''));

async function lifecycleStatus(jobId: string) {
  const [job, life] = await Promise.all([jobRef(db, jobId), getLifecycle(db, jobId)]);
  if (!job || !active(job) || life.stageConfirmations.complete?.at) return null;
  const manual = !!life.stageConfirmations.accepted?.at;
  if (!manual && !pipeline(job.dtoolsStage)) return null;
  return { manual };
}

async function cancelLifecycleRequest(jobId: string) {
  await db.delete(draftRequests).where(and(eq(draftRequests.listId, lifecycleKey(jobId)), isNull(draftRequests.finishedAt)));
}

/** Called only from live management actions. Reading a job, retrying the queue or
 * importing historical records must never turn an old accepted stage into an event. */
export async function lifecycleRackEvent(before: JobRef, action: 'confirm' | 'undo' | 'move') {
  try {
    const current = await lifecycleStatus(before.id);
    if (!current) return await cancelLifecycleRequest(before.id);
    if (action === 'undo' || (action === 'move' && current.manual)) return;
    if (!active(before) || pipeline(before.dtoolsStage) ||
      /accepted|won|progress|install|complete|closed|ordering|project|service/i.test([before.dtoolsStageGroup, before.dtoolsStage].join(' '))) return;
    // A handoff or confirmed purchase predating this action is already accepted.
    const prior = await db.execute(sql`
      select 1 from proposals.projects where core_project_id = ${before.id}
      union all select 1 from purchasing.job_flags f join projects.projects p on p.id = f.project_id
        where p.core_project_id = ${before.id} and f.accepted_at is not null
          and f.core_project_id = p.core_project_id
      limit 1`);
    if (!prior.rows.length) await queueRackDraft(lifecycleKey(before.id), before.id);
  } catch (err) {
    console.error('Could not queue rack after stage change', err instanceof Error ? err.message : 'Unexpected failure');
  }
}

async function runRequest(listId: string) {
  const [request] = await db.update(draftRequests).set({
    nextAttemptAt: sql`now() + case when ${draftRequests.attempts} < 8 then interval '15 minutes' else interval '6 hours' end`, attempts: sql`${draftRequests.attempts} + 1`,
  }).where(and(eq(draftRequests.listId, listId), isNull(draftRequests.finishedAt), lte(draftRequests.nextAttemptAt, sql`now()`))).returning();
  if (!request) return;
  const finish = (result: string) => db.update(draftRequests).set({ result, finishedAt: new Date() }).where(eq(draftRequests.listId, listId));
  let jobId = request.jobId;
  const lifecycle = jobId !== null && listId === lifecycleKey(jobId);
  if (lifecycle && jobId) {
    if (!await lifecycleStatus(jobId)) return cancelLifecycleRequest(jobId);
    const linked = await db.select({ status: lists.status }).from(lists).where(eq(lists.coreProjectId, jobId));
    if (!linked.length) return;
    if (linked.every(l => inactive.test(l.status ?? ''))) return finish('Inactive materials list');
  } else {
    const [list] = await db.select({ jobId: lists.coreProjectId }).from(lists).where(eq(lists.id, listId));
    // The original acceptance is for this pair. A later link must never
    // turn a standalone acceptance into a draft for someone else's job.
    if (!list || list.jobId !== jobId) return finish('List removed or reassigned');
  }
  if (!jobId) return;
  const job = await jobRef(db, jobId);
  if (!job || !active(job)) return finish('Inactive job');
  if ((await racksForJob(jobId)).length) return finish('Existing rack retained');
  await seedStarterDevices();
  const draft = await draftForJob(jobId);
  if (!draft.equipment.lineCount) return;
  if (!draft.equipment.lines.length && !draft.equipment.enclosures.length && !draft.equipment.review.length) return finish('No rack equipment');
  if (lifecycle && !await lifecycleStatus(jobId)) return cancelLifecycleRequest(jobId);
  await saveAutomaticDraft(jobId, draft);
  await finish('Draft created');
}

export async function queueRackDraft(listId: string, jobId: string | null) {
  try {
    await db.insert(draftRequests).values({ listId, jobId }).onConflictDoNothing();
    await runRequest(listId);
  } catch (err) {
    console.error('Rack draft pending after acceptance', err instanceof Error ? err.message : 'Unexpected failure');
  }
}

export async function retryRackDrafts() {
  const pending = await db.select({ listId: draftRequests.listId }).from(draftRequests)
    .where(and(isNull(draftRequests.finishedAt), lte(draftRequests.nextAttemptAt, sql`now()`)))
    .orderBy(draftRequests.nextAttemptAt).limit(10);
  for (const row of pending) {
    await runRequest(row.listId).catch(err => console.error('Rack draft retry failed', err instanceof Error ? err.message : 'Unexpected failure'));
  }
}
