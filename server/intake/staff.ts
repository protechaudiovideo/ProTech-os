import type { Request } from 'express';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { customers, intakes, projects } from '@shared/schema';
import { QUESTIONS, SCHEMA_VERSION, SENSITIVE_IDS, type Answer, type Answers } from '@shared/intake/logic';
import type { Db } from '../db';
import { atLeast } from '@shared/modules';
import { conflict, forbidden, notFound } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { currentPrincipal, hasScope } from '../access/middleware';
import { audit } from '../core/audit';
import { addTimeline } from '../crm/timeline';
import { jobIntakes, type JobIntakes } from './sites';
import { visibleCustomer } from '../crm/visible';

const str = (max: number) => z.string().max(max);
const base = { value: str(5000).optional(), values: z.array(str(200)).max(40).optional(), other: str(2000).optional() };
export const staffAnswer = z.object({ ...base, notes: str(5000).optional() }).strict();
export const clientAnswer = z.object({ ...base, clientNotes: str(5000).optional() }).strict();

/** Answers keyed by question id: only known ids, chips only from that question's choices (audit A-INT-09, A-INT-11). */
export const answersPatch = (answer: typeof staffAnswer | typeof clientAnswer) => z.record(z.string(), answer.nullable()).superRefine((rec, ctx) => {
  const keys = Object.keys(rec);
  if (keys.length > QUESTIONS.size) ctx.addIssue({ code: 'custom', message: 'Too many answers.' });
  for (const id of keys) {
    const q = QUESTIONS.get(id);
    if (!q) {
      ctx.addIssue({ code: 'custom', path: [id], message: 'Unknown question.' });
      continue;
    }
    const a = rec[id];
    if (a?.values && (q.type !== 'multi' || a.values.some((v) => !q.options?.includes(v)))) ctx.addIssue({ code: 'custom', path: [id], message: 'Not one of the choices.' });
    if (a?.value && q.type === 'select' && a.value !== 'Other' && !q.options?.includes(a.value)) ctx.addIssue({ code: 'custom', path: [id], message: 'Not one of the choices.' });
  }
});

type Row = typeof intakes.$inferSelect;

/** Splits a patch into plain and sensitive answers, merges it per question, and seals the secrets. */
export function merge(row: Pick<Row, 'answers' | 'sealed'>, patch: Record<string, Answer | null>, opts: { client?: boolean } = {}) {
  const plain = { ...(row.answers as Answers) };
  const touchesSecret = Object.keys(patch).some((id) => SENSITIVE_IDS.has(id));
  const secret: Answers = touchesSecret ? unseal<Answers>(row.sealed, {}) : {};
  for (const [id, a] of Object.entries(patch)) {
    const target = SENSITIVE_IDS.has(id) ? secret : plain;
    // A client clearing an answer keeps the staff notes on it.
    if (a === null) {
      if (opts.client && target[id]?.notes) target[id] = { notes: target[id]!.notes };
      else delete target[id];
    } else target[id] = { ...target[id], ...a };
  }
  return { answers: plain, sealed: touchesSecret ? (Object.keys(secret).length ? seal(secret) : null) : row.sealed };
}

export const summary = {
  id: intakes.id, name: intakes.name, customerId: intakes.customerId, version: intakes.version, updatedAt: intakes.updatedAt,
};

// An MCP create uses a fresh UUID as the intake ID. Never return another user's record on collision.
export function createIntake(db: Db, req: Request, body: { name?: string; customerId?: string | null; jobId?: string }, requestId?: string) {
  const p = currentPrincipal(req);
  const name = body.name?.trim() || 'untitled site';
  const jobId = body.jobId ?? null;
  return db.transaction(async tx => {
    let customerId = body.customerId ?? null;
    let site: JobIntakes | undefined;
    if (jobId) {
      if (!atLeast(p.access.crm ?? 'none', 'view') || !hasScope(p, 'crm', 'view')) throw forbidden('CRM access required.');
      const [job] = await tx.select({ customerId: projects.customerId }).from(projects).where(eq(projects.id, jobId)).for('share');
      if (!job) throw notFound('Job not found.');
      if (customerId && customerId !== job.customerId) throw conflict('The customer does not match this job.');
      customerId = job.customerId;
      site = await jobIntakes(tx, jobId);
    }
    if (requestId && customerId) {
      const [customer] = await tx.select({ id: customers.id }).from(customers)
        .where(and(eq(customers.id, customerId), visibleCustomer())).for('share');
      if (!customer) throw notFound('Customer not found.');
    }
    const [row] = await tx.insert(intakes)
      .values({ id: requestId, name, customerId, coreProjectId: jobId, siteJobId: jobId,
        ...(site?.propertyId && { propertyId: site.propertyId, propertyKey: site.propertyKey, propertyConfirmedAt: new Date(), propertyConfirmedBy: p.userId }),
        schemaVersion: SCHEMA_VERSION, createdById: p.userId, updatedById: p.userId })
      .onConflictDoNothing().returning(summary);
    if (!row) {
      if (requestId) {
        const [prior] = await tx.select({ ...summary, jobId: intakes.coreProjectId }).from(intakes)
          .where(and(eq(intakes.id, requestId), eq(intakes.createdById, p.userId))).for('share');
        if (prior?.name === name && prior.customerId === customerId && prior.jobId === jobId) {
          const { jobId: _, ...existing } = prior;
          return existing;
        }
      }
      throw conflict('Request ID already used. Check intake_list before retrying.');
    }
    if (row.customerId) await addTimeline(tx, { customerId: row.customerId, projectId: jobId, kind: 'document', title: 'Site intake started: ' + row.name,
      module: 'intake', sourceRef: `intake:${row.id}:started`, actorUserId: p.userId });
    await audit(tx, req, { module: 'intake', action: 'intake.created', entity: 'intake', entityId: row.id, after: { customerId, jobId, propertyId: site?.propertyId ?? null } });
    return row;
  });
}
