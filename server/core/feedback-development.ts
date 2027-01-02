import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  apiTokens, feedbackBugs as bugs, feedbackDevelopment as jobs, staffFeedback as feedback, staffFeedbackReplies as replies,
} from '@shared/schema';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { sha256 } from '../lib/crypto';
import { notifyInApp } from '../platform/notifications';
import { audit } from './audit';
import { deploymentHeaders, verifyDevelopmentRelease } from './feedback-proof';

// A role change or an additional administrator must never silently transfer build authority.
// The rehearsal database copies the staff IDs. Local test users get random UUIDs.
export function isDevelopmentOwner(p: Pick<Principal, 'userId' | 'email' | 'isAdmin'>) {
  if (!p.isAdmin) return false;
  if (process.env.NODE_ENV === 'test' && p.email === 'admin@e2e.test') return true;
  // Do not publish the user's private account ID. A conflicting owner setting
  // must disable this connection until the authority is reviewed.
  if (process.env.PROTECH_OWNER_USER_ID !== undefined &&
      process.env.PROTECH_OWNER_USER_ID.trim() !== p.userId) return false;
  return sha256(p.userId) === '687edadbd95af5859488f86bb3aa79ebe3d35c5babbfaf766ad2d1058a3e953d';
}

function requireOwner(req: Request) {
  const p = currentPrincipal(req);
  if (p.via !== 'session' || !isDevelopmentOwner(p)) throw forbidden('Only the owner can authorize development.');
  return p;
}

const codexName = 'Codex · ProTech OS';

// Never resolve ambiguous or reissued credentials by label alone. The authorization
// belongs to the exact token ID present when the owner submitted the decision.
export async function workerId(db: Db, ownerId: string, lock = false) {
  const query = db.select({ id: apiTokens.id, createdById: apiTokens.createdById }).from(apiTokens)
    .where(and(eq(apiTokens.userId, ownerId), eq(apiTokens.name, codexName), isNull(apiTokens.revokedAt),
      or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, sql`clock_timestamp()`)),
      sql`'core:read' = ANY(${apiTokens.scopes})`)).limit(2);
  const matches = await (lock ? query.for('share') : query);
  const worker = matches[0];
  if (matches.length !== 1 || !worker || (worker.createdById && worker.createdById !== ownerId)) return null;
  return worker.id;
}

export async function requireWorker(db: Db, req: Request, lock = false) {
  const p = currentPrincipal(req);
  if (p.via !== 'token' || !isDevelopmentOwner(p) || !p.tokenId || p.tokenName !== codexName ||
      !p.scopes?.includes('core:read') || p.tokenId !== await workerId(db, p.userId, lock)) throw forbidden();
  return { ownerId: p.userId, tokenId: p.tokenId };
}

const uuid = uuidParam.transform(value => value.toLowerCase());
const text = (max: number) => z.string().trim().max(max).refine(value => !value.includes('\0'));
const decision = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'), clientId: uuid,
    app: text(80).min(1).regex(/^[^\r\n?#/\\]+$/, 'Use an app name, not a link.'),
    message: text(2000).min(1, 'Describe the feature.'),
  }),
  z.strictObject({
    clientId: uuid, action: z.enum(['plan', 'build', 'decline']), feedbackId: uuid,
    revision: z.string().regex(/^[a-f0-9]{64}$/), instructions: text(4000).default(''),
  }),
]);

// Exclude the worker binding and lease from every browser response. The dashboard
// also avoids loading a second copy of any private message, reply or snapshot.
const fields = {
  id: jobs.id, feedbackId: jobs.feedbackId, kind: jobs.kind, status: jobs.status,
  snapshotReplyCount: sql<number>`jsonb_array_length(${jobs.snapshot}->'replies')`,
  instructions: jobs.instructions, summary: jobs.summary, threadId: jobs.threadId,
  demoSha: jobs.demoSha, productionSha: jobs.productionSha, createdAt: jobs.createdAt, updatedAt: jobs.updatedAt,
};
type Job = typeof jobs.$inferSelect;
type DashboardJob = Pick<Job, Exclude<keyof typeof fields, 'snapshotReplyCount'>> & { snapshotReplyCount: number };
const newestFirst = [desc(jobs.createdAt), desc(jobs.id)];

// Feedback and replies are append-only. The count changes under the same parent row
// lock used by addReply. Worker heartbeats do not alter the decision or its status.
function revision(id: string, replyCount: number, latest?: Pick<Job, 'id' | 'status'> | null, bugStatus?: string | null) {
  return sha256(JSON.stringify([id, replyCount, latest?.id, latest?.status, ...(bugStatus ? [bugStatus] : [])]));
}

async function dashboard(db: Db, ownerId: string, ids: string[]) {
  return db.transaction(async tx => {
    const connected = !!(await workerId(tx, ownerId));
    const items: Record<string, {
      replyCount: number; revision: string; latest: DashboardJob | null; history: DashboardJob[];
    }> = {};
    if (ids.length) {
      const notes = await tx.select({ id: feedback.id, bugStatus: bugs.status, replyCount: sql<number>`count(${replies.id})::int` })
        .from(feedback).leftJoin(replies, eq(replies.feedbackId, feedback.id))
        .leftJoin(bugs, eq(bugs.feedbackId, feedback.id))
        .where(inArray(feedback.id, ids)).groupBy(feedback.id, bugs.status);
      const rows = await tx.select(fields).from(jobs)
        .where(and(eq(jobs.ownerId, ownerId), inArray(jobs.feedbackId, ids))).orderBy(...newestFirst);
      for (const { id, replyCount, bugStatus } of notes) {
        const history = rows.filter(job => job.feedbackId === id);
        const latest = history[0] ?? null;
        items[id] = { replyCount, revision: revision(id, replyCount, latest, bugStatus), latest, history };
      }
    }
    return { owner: true, connected, items };
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' });
}

async function decide(db: Db, req: Request, input: z.infer<typeof decision>) {
  const owner = requireOwner(req);
  const ownerId = owner.userId;
  const reused = () => conflict('Use a new request ID for a different decision.');
  return db.transaction(async tx => {
    // A dropped response can be retried even for Create Feature, before a feedback ID exists.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${input.clientId}, 139))`);
    const [feature] = await tx.select({ id: feedback.id, app: feedback.app, message: feedback.message })
      .from(feedback).where(and(eq(feedback.authorId, ownerId), eq(feedback.featureClientId, input.clientId)));
    const [prior] = await tx.select().from(jobs).where(and(eq(jobs.ownerId, ownerId), eq(jobs.clientId, input.clientId)));
    if (input.action === 'create') {
      if (prior || (feature && (feature.app !== input.app || feature.message !== input.message))) throw reused();
      if (feature) return { feedbackId: feature.id };
      const [saved] = await tx.insert(feedback).values({
        app: input.app, message: input.message, authorId: ownerId, authorName: owner.name, featureClientId: input.clientId,
      }).returning({ id: feedback.id });
      await audit(tx, req, { module: 'core', action: 'feedback.feature_created', entity: 'staff_feedback', entityId: saved!.id });
      return { feedbackId: saved!.id };
    }

    const { action, feedbackId, instructions } = input;
    if (feature) throw reused();
    if (prior) {
      if (prior.feedbackId !== feedbackId || prior.kind !== action || prior.revision !== input.revision ||
          prior.instructions !== instructions) throw reused();
      return { feedbackId, jobId: prior.id };
    }

    const [note] = await tx.select({ app: feedback.app, message: feedback.message }).from(feedback)
      .where(eq(feedback.id, feedbackId)).for('update');
    if (!note) throw notFound('Feedback not found.');
    const messages = await tx.select({ message: replies.message }).from(replies)
      .where(eq(replies.feedbackId, feedbackId)).orderBy(replies.createdAt, replies.id);
    const [latest] = await tx.select().from(jobs)
      .where(and(eq(jobs.feedbackId, feedbackId), eq(jobs.ownerId, ownerId))).orderBy(...newestFirst).limit(1).for('update');
    const [bug] = await tx.select({
      status: bugs.status, assessment: bugs.assessment, page: bugs.page, revision: bugs.revision,
      width: bugs.width, height: bugs.height,
    }).from(bugs).where(eq(bugs.feedbackId, feedbackId)).for('update');
    if (input.revision !== revision(feedbackId, messages.length, latest, bug?.status)) {
      throw conflict('The conversation or development status changed. Refresh and review it again.');
    }
    if (latest && !['planned', 'declined', 'blocked'].includes(latest.status)) {
      throw conflict(latest.status === 'live' ? 'Already released. Create a separate request.' : 'Already queued or in progress.');
    }

    if (bug && action !== 'decline' && bug.status !== 'assessed') {
      throw conflict('Review the completed bug assessment before requesting a plan or build.');
    }
    const workerTokenId = action === 'decline' ? null : await workerId(tx, ownerId, true);
    if (!workerTokenId && action !== 'decline') throw conflict('Connect a single active owner Codex token before starting work.');
    // A changed conversation invalidates older plans. Untrusted replies remain separate from owner instructions.
    const plan = action === 'build' && latest?.snapshot.replies.length === messages.length
      ? latest.status === 'planned' ? latest.summary : latest.status === 'blocked' ? latest.snapshot.plan : null
      : null;
    // The private assessment is untrusted context, never an owner instruction.
    // The original screenshot is only delivered to the separate read-only worker.
    const context = bug && action !== 'decline' ? JSON.stringify({
      page: bug.page, viewport: [bug.width, bug.height], revision: bug.revision, assessment: bug.assessment,
    }) : null;
    const approvedReplies = messages.map(r => r.message);
    if (workerTokenId && JSON.stringify(approvedReplies).length > 100_000) {
      throw badRequest('This conversation is too long for a single run. Use New request to summarize the change.');
    }
    const [job] = await tx.insert(jobs).values({
      feedbackId, ownerId, kind: action, clientId: input.clientId, revision: input.revision, instructions,
      status: action === 'decline' ? 'declined' : 'queued', workerTokenId,
      snapshot: { ...note, replies: approvedReplies,
        plan: context && !plan?.startsWith(context) ? [context, plan].filter(Boolean).join('\n').slice(0, 12000) : plan },
    }).returning({ id: jobs.id });
    await tx.update(feedback).set({ reviewed: true }).where(eq(feedback.id, feedbackId));
    await audit(tx, req, {
      module: 'core', action: 'feedback.decision', entity: 'staff_feedback', entityId: feedbackId,
      after: { jobId: job!.id, action, revision: input.revision, replyCount: messages.length },
    });
    return { feedbackId, jobId: job!.id };
  });
}

export function developmentRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);
  r.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // @mcp skip The owner's signed-in dashboard includes private plans, approvals and decision history.
  r.get('/', async (req, res) => {
    const p = currentPrincipal(req);
    if (!isDevelopmentOwner(p)) return res.json({ owner: false, connected: false, items: {} });
    const raw = req.query.ids;
    const ids = z.array(uuid).max(100).safeParse(raw === undefined || raw === '' ? [] :
      typeof raw === 'string' ? raw.split(',') : null);
    if (!ids.success) throw badRequest('Provide up to 100 valid feedback IDs.');
    res.json(await dashboard(db, p.userId, ids.data));
  });

  // @mcp skip Only a signed-in owner can approve work. Tokens and staff submissions never start development.
  r.post('/', async (req, res) => {
    requireOwner(req);
    res.json(await decide(db, req, parseBody(decision, req)));
  });
  return r;
}

const extendLease = sql`clock_timestamp() + interval '10 minutes'`;
const auditProgress = (db: Db, req: Request, job: Job) => audit(db, req, {
  module: 'core', action: 'feedback.' + job.status, entity: 'staff_feedback', entityId: job.feedbackId,
  after: { jobId: job.id, kind: job.kind, threadId: job.threadId, demoSha: job.demoSha, productionSha: job.productionSha },
});

async function alert(db: Db, job: Job) {
  if (job.status !== 'live' && job.status !== 'planned' && job.status !== 'blocked') return;
  const userIds = [job.ownerId];
  if (job.status === 'live') {
    const [note] = await db.select({ authorId: feedback.authorId }).from(feedback).where(eq(feedback.id, job.feedbackId));
    if (note?.authorId && note.authorId !== job.ownerId) userIds.push(note.authorId);
  }
  await notifyInApp(db, {
    userIds, module: 'feedback', kind: 'feedback.' + job.status,
    title: { live: 'Your feedback update is live', planned: 'Your development plan is ready', blocked: 'A development request needs your input' }[job.status],
    url: '/feedback/' + job.feedbackId, dedupeKey: 'feedback.' + job.status + ':' + job.id,
  });
}

export async function claimDevelopment(db: Db, req: Request, workerIdValue: string) {
  const worker = uuid.safeParse(workerIdValue);
  if (!worker.success) throw badRequest('Invalid worker ID.');
  return db.transaction(async tx => {
    const { ownerId, tokenId } = await requireWorker(tx, req, true);
    // Even two different Macs cannot independently release work from the same owner.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${ownerId}, 140))`);
    // Losing contact during a push is ambiguous. Never automatically repeat the work,
    // and never give a reissued token access to an earlier credential's approvals.
    const expired = await tx.update(jobs).set({
      status: 'blocked', leaseUntil: null, updatedAt: sql`clock_timestamp()`,
      summary: 'The Mac stopped reporting progress or the Codex connection changed. Check the thread and release before authorizing another run.',
    }).where(and(eq(jobs.ownerId, ownerId), or(
      sql`${jobs.leaseUntil} <= clock_timestamp()`,
      and(sql`${jobs.workerTokenId} <> ${tokenId}`, or(eq(jobs.status, 'queued'), sql`${jobs.leaseUntil} is not null`)),
    ))).returning();
    for (const job of expired) {
      await auditProgress(tx, req, job);
      await alert(tx, job);
    }
    const [active] = await tx.select({ id: jobs.id }).from(jobs)
      .where(and(eq(jobs.ownerId, ownerId), sql`${jobs.leaseUntil} is not null`)).limit(1);
    if (active) return { job: null };
    const [next] = await tx.select().from(jobs)
      .where(and(eq(jobs.ownerId, ownerId), eq(jobs.status, 'queued'), eq(jobs.workerTokenId, tokenId)))
      .orderBy(asc(jobs.createdAt), asc(jobs.id)).limit(1).for('update');
    if (!next) return { job: null };
    const lease = randomUUID();
    const [claimed] = await tx.update(jobs).set({
      status: next.kind === 'plan' ? 'planning' : 'building', workerId: worker.data,
      lease, leaseUntil: extendLease, updatedAt: sql`clock_timestamp()`,
    }).where(eq(jobs.id, next.id)).returning();
    await auditProgress(tx, req, claimed!);
    return { job: { id: next.id, kind: next.kind, ...next.snapshot, instructions: next.instructions, lease } };
  });
}

const commit = z.string().regex(/^[0-9a-f]{40}$/);
const report = z.strictObject({
  id: uuidParam, lease: uuidParam,
  status: z.enum(['heartbeat', 'planned', 'testing', 'releasing', 'live', 'blocked']),
  threadId: uuidParam.optional(), summary: text(12000).optional(), demoSha: commit.optional(), productionSha: commit.optional(),
});
export const reportShape = report.shape;
type Progress = z.infer<typeof report>;

function repeatReport(job: Job, input: Progress) {
  if (job.status !== input.status) return false;
  if (job.leaseUntil && job.leaseUntil.valueOf() <= Date.now()) throw conflict('This claim expired.');
  if ((input.threadId && input.threadId !== job.threadId) || (input.summary !== undefined && input.summary !== job.summary) ||
    (input.demoSha && input.demoSha !== job.demoSha) || (input.productionSha && input.productionSha !== job.productionSha)) {
    throw conflict('A different report is already recorded.');
  }
  return true;
}

function validateProgress(job: Job, input: Progress) {
  if (!job.leaseUntil || job.leaseUntil.valueOf() <= Date.now()) throw conflict('This claim is no longer active.');
  if (job.threadId && input.threadId && job.threadId !== input.threadId) throw conflict('The Codex thread changed.');
  if (!job.threadId && !input.threadId && !['heartbeat', 'blocked'].includes(input.status)) throw badRequest('A Codex thread is required.');
  if ((input.demoSha && !['releasing', 'live'].includes(input.status)) ||
      (input.productionSha && input.status !== 'live')) throw badRequest('Unexpected release evidence.');
  if (input.status === 'releasing' && !input.demoSha) throw badRequest('Missing the demo revision.');
  if (input.status === 'releasing' && input.demoSha === deploymentHeaders()['X-ProTech-Demo']) {
    throw conflict('This release was already live before the request.');
  }
  if (input.status === 'live' && (!input.productionSha || !input.demoSha || input.demoSha !== job.demoSha)) {
    throw badRequest('The live revision and matching demo are required.');
  }
  if (['blocked', 'live', 'planned'].includes(input.status) && !input.summary) throw badRequest('Supply a summary.');
  const allowed = input.status === 'heartbeat' || input.status === 'blocked' ||
    (job.status === 'planning' && input.status === 'planned') ||
    (job.status === 'building' && input.status === 'testing') ||
    (job.status === 'testing' && input.status === 'releasing') ||
    (job.status === 'releasing' && input.status === 'live');
  if (!allowed) throw conflict('Invalid development transition.');
}

export async function reportDevelopment(db: Db, req: Request, input: Progress) {
  const parsed = report.safeParse(input);
  if (!parsed.success) throw badRequest('Invalid development report.');
  const data = { ...parsed.data, threadId: parsed.data.threadId?.toLowerCase() };
  const claim = ({ ownerId, tokenId }: { ownerId: string; tokenId: string }) => and(
    eq(jobs.ownerId, ownerId), eq(jobs.workerTokenId, tokenId), eq(jobs.id, data.id), eq(jobs.lease, data.lease),
  );
  if (data.status === 'live') {
    const [before] = await db.select().from(jobs).where(claim(await requireWorker(db, req)));
    if (!before) throw forbidden();
    if (repeatReport(before, data)) return { ok: true };
    validateProgress(before, data);
    // No network operations inside a database lock. Recheck the lease and state after verification.
    await verifyDevelopmentRelease(data.demoSha!, data.productionSha!);
  }
  return db.transaction(async tx => {
    const match = claim(await requireWorker(tx, req, true));
    const [job] = await tx.select().from(jobs).where(match).for('update');
    if (!job) throw forbidden();
    if (repeatReport(job, data)) return { ok: true };
    validateProgress(job, data);
    const heartbeat = data.status === 'heartbeat';
    const finished = ['planned', 'live', 'blocked'].includes(data.status);
    const [updated] = await tx.update(jobs).set({
      status: data.status === 'heartbeat' ? job.status : data.status,
      summary: heartbeat ? undefined : data.summary, threadId: data.threadId,
      demoSha: data.demoSha, productionSha: data.productionSha, updatedAt: sql`clock_timestamp()`,
      leaseUntil: finished ? null : extendLease,
    }).where(and(match, gt(jobs.leaseUntil, sql`clock_timestamp()`))).returning();
    if (!updated) throw conflict('The claim expired before the update.');
    if (!heartbeat || updated.threadId !== job.threadId) await auditProgress(tx, req, updated);
    await alert(tx, updated);
    return { ok: true };
  });
}
