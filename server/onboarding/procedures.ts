import { and, eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { procedureTitles, topics, type Procedure, type ProcedurePreview, type ProcedureTopic } from '@shared/handbook';
import { onbProcedureDecisions as decisions } from '@shared/schema';
import { getOperationsOwnerId } from '../access/owner';
import type { Db } from '../db';
import { conflict } from '../lib/http';
import { assertManage, assertOwner, canApproveAsOwner, onbAudit, type Actor } from './common';
import { currentProcedure, type Source } from './handbook-source';

export const procedureTopic = z.enum(topics);
export const procedureDecision = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approve'), revision: z.string().regex(/^[a-f0-9]{64}$/), decisionId: z.string().uuid().nullable() }),
  z.strictObject({ action: z.literal('withdraw'), decisionId: z.string().uuid() }),
]);
type Decision = typeof decisions.$inferSelect;

async function currentDecision(db: Db, topic: ProcedureTopic) {
  const [row] = await db.select().from(decisions).where(eq(decisions.topic, topic));
  return row;
}

async function project(db: Db, topic: ProcedureTopic, source: Source, decision?: Decision): Promise<Procedure> {
  const base = { topic, title: procedureTitles[topic], source: 'Notion' as const, checkedAt: new Date().toISOString() };
  if (!('candidate' in source)) return { ...base, ...source };
  if (!decision?.approved) return { ...base, status: 'unapproved', reason: 'The company owner has not approved this field procedure.' };
  if (decision.revision !== source.candidate.revision || await getOperationsOwnerId(db) !== decision.actorId) {
    return { ...base, status: 'stale', reason: 'The procedure or its approval has changed. Ask the owner to review it again.' };
  }
  return { ...base, status: 'approved', ...source.candidate, approvedAt: decision.decidedAt.toISOString() };
}

/** Shared read-only projection for staff, MCP and its authenticated API mirror. */
export async function getProcedure(db: Db, topic: ProcedureTopic): Promise<Procedure> {
  const source = await currentProcedure(db, topic);
  return project(db, topic, source, 'candidate' in source ? await currentDecision(db, topic) : undefined);
}

/** Only the signed-in owner sees an unapproved candidate. Never store that text in OS. */
export async function previewProcedure(db: Db, actor: Actor, topic: ProcedureTopic): Promise<ProcedurePreview> {
  assertManage(actor);
  if (!await canApproveAsOwner(db, actor)) return { procedure: await getProcedure(db, topic) };
  const source = await currentProcedure(db, topic);
  const decision = await currentDecision(db, topic);
  const procedure = await project(db, topic, source, decision);
  return { procedure, review: {
    decisionId: decision?.decisionId ?? null, canWithdraw: !!decision?.approved,
    ...('candidate' in source && procedure.status !== 'approved' ? { candidate: source.candidate } : {}),
  } };
}

/** Record approval of an exact live revision, or withdraw even during a provider outage.
 * A decision ID prevents two open views from silently replacing each other's decisions.
 */
export async function decideProcedure(db: Db, actor: Actor, topic: ProcedureTopic, input: z.infer<typeof procedureDecision>) {
  await assertOwner(db, actor);
  let revision: string;
  if (input.action === 'approve') {
    const source = await currentProcedure(db, topic);
    if (!('candidate' in source) || source.candidate.revision !== input.revision) {
      throw conflict('The exact procedure text could not be verified. Read it again before approving.', 'stale_procedure');
    }
    revision = source.candidate.revision;
    await assertOwner(db, actor);
  } else {
    const previous = await currentDecision(db, topic);
    if (!previous?.approved || previous.decisionId !== input.decisionId) {
      throw conflict('This approval changed. Check the procedure again.', 'stale_approval');
    }
    revision = previous.revision;
  }
  return db.transaction(async tx => {
    const approved = input.action === 'approve';
    const values = { decisionId: randomUUID(), revision, actorId: actor.userId, decidedAt: new Date(), approved };
    const [saved] = input.decisionId
      ? await tx.update(decisions).set(values).where(and(eq(decisions.topic, topic), eq(decisions.decisionId, input.decisionId))).returning()
      : await tx.insert(decisions).values({ topic, ...values }).onConflictDoNothing().returning();
    if (!saved) throw conflict('This approval changed. Check the procedure again.', 'stale_approval');
    await onbAudit(tx, actor, approved ? 'procedure.approved' : 'procedure.withdrawn',
      { type: 'handbook_procedure', id: saved.decisionId }, { reason: procedureTitles[topic], data: { topic, revision, previous: input.decisionId } });
    return { decisionId: saved.decisionId, approved, revision };
  });
}
