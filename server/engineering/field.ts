import { Router } from 'express';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type FieldTurn, maxFieldPhotos } from '@shared/engineering-field';
import { engineeringRuns as runs } from '@shared/schema/engineering';
import { engineeringField as field } from '@shared/schema/engineering-field';
import { isFieldUser } from '@shared/lifecycle';
import type { Db } from '../db';
import { currentPrincipal, requireModule } from '../access/middleware';
import { loadPrincipal, type Principal } from '../access/permissions';
import { HttpError, badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { audit } from '../core/audit';
import { jobOr404, localDate } from '../lifecycle/store';
import { photos } from '@shared/schema/photos';
import { assertSee, canSeePhotos } from '../photos/service';
import { fieldContext, fieldImages, photoFiles } from './field-context';
import { fieldAnswer } from './field-answer';
import { reportNotes, updateFiledReport } from './field-reports';
import { credentials, reserve } from './settings';
import { excerpt } from './sources';
import { fieldWarnings } from './observations';

type Row = typeof field.$inferSelect;
const question = z.strictObject({
  requestId: uuidParam,
  question: z.string().trim().min(1).max(1600),
  parentId: uuidParam.nullable().default(null),
  photoIds: z.array(uuidParam).max(maxFieldPhotos).default([]),
});
const resolution = z.strictObject({
  outcome: z.enum(['worked', 'stuck', 'different']),
  fix: z.string().trim().max(900).default(''),
  report: z.boolean().default(false),
});
const owned = (jobId: string, userId: string) => and(eq(field.jobId, jobId), eq(field.userId, userId));
const jobKey = (id: unknown) => {
  const parsed = uuidParam.safeParse(id);
  if (!parsed.success) throw notFound();
  return parsed.data;
};
function view(row: Row): FieldTurn {
  const { id, requestId, parentId, question, photoIds, answer, guides, outcome, fix, reportDate, createdAt } = row;
  const stalled = !answer && createdAt.getTime() < Date.now() - 120000;
  return {
    id,
    requestId,
    parentId,
    question,
    photoIds,
    answer,
    guides,
    outcome,
    fix,
    reportDate,
    createdAt: createdAt.toISOString(),
    error: row.error || (stalled ? 'Answer timed out. Check the connection before trying again.' : null),
  };
}

async function history(db: Db, p: Principal, job: string, parent: string | null) {
  const turns: Row[] = [];
  for (let id = parent; id && turns.length < 5; ) {
    const [row] = await db
      .select()
      .from(field)
      .where(and(eq(field.id, id), owned(job, p.userId)));
    if (!row?.answer || (row.photoIds.length && !canSeePhotos(p)))
      throw notFound('Choose a completed question from this job.');
    turns.unshift(row);
    id = row.parentId;
  }
  return turns;
}

async function checkAccess(db: Db, userId: string, jobId: string, ids: string[], expected: string[]) {
  const actor = await loadPrincipal(db, userId);
  if (!actor || !isFieldUser(actor) || !actor.access.crm || actor.access.crm === 'none') throw forbidden();
  const actual = await photoFiles(db, actor, jobId, ids);
  if (actual.join() !== expected.join()) throw conflict('Photos have changed. Please check the current views.');
}

export function fieldRoutes(db: Db) {
  const r = Router();
  r.use(requireModule('crm', 'view'), (req, res, next) => {
    const p = currentPrincipal(req);
    if (!isFieldUser(p) || p.via !== 'session') throw forbidden();
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  // Resolve private upload keys after a reconnect. No lookup by caption, timestamp or filename.
  r.post('/:jobId/uploads', async (req, res) => {
    const p = currentPrincipal(req);
    assertSee(p);
    const job = await jobOr404(db, jobKey(req.params.jobId));
    const { ids } = parseBody(z.strictObject({ ids: z.array(uuidParam).min(1).max(maxFieldPhotos) }), req);
    const prefix = 'app:upload:';
    const rows = await db
      .select({ id: photos.id, ref: photos.sourceRef })
      .from(photos)
      .where(
        and(
          eq(photos.jobId, job.id),
          eq(photos.takenById, p.userId),
          eq(photos.source, 'app'),
          isNull(photos.deletedAt),
          inArray(
            photos.sourceRef,
            ids.map((id) => prefix + id),
          ),
        ),
      );
    await photoFiles(
      db,
      p,
      job.id,
      rows.map((r) => r.id),
    );
    res.json(Object.fromEntries(rows.map((r) => [r.ref!.slice(prefix.length), r.id])));
  });
  r.get('/:jobId/notes', async (req, res) => {
    const job = await jobOr404(db, jobKey(req.params.jobId));
    res.json({ notes: await reportNotes(db, job.id, currentPrincipal(req).userId, localDate()) });
  });
  r.get('/:jobId', async (req, res) => {
    const p = currentPrincipal(req);
    const job = await jobOr404(db, jobKey(req.params.jobId));
    const rows = await db.select().from(field).where(owned(job.id, p.userId)).orderBy(desc(field.createdAt)).limit(24);
    res.json({ name: job.name, turns: rows.filter((row) => !row.photoIds.length || canSeePhotos(p)).map(view) });
  });
  r.post('/:jobId', async (req, res) => {
    const p = currentPrincipal(req);
    await rateLimit(db, 'engineering-field:' + p.userId, 12, 60000);
    const job = await jobOr404(db, jobKey(req.params.jobId));
    const body = parseBody(question, req);
    if (!excerpt(body.question))
      throw badRequest('Ask a technical question without pricing, links or private information.');
    const prior = await history(db, p, job.id, body.parentId);
    // Carry conversation text forward, but only resend images visibly selected on this turn.
    const ids = body.photoIds;
    const versions = await photoFiles(db, p, job.id, ids);
    const [row] = await db
      .insert(field)
      .values({ ...body, jobId: job.id, userId: p.userId })
      .onConflictDoNothing()
      .returning();
    if (!row) {
      const [saved] = await db
        .select()
        .from(field)
        .where(and(owned(job.id, p.userId), eq(field.requestId, body.requestId)));
      if (
        !saved ||
        saved.question !== body.question ||
        saved.parentId !== body.parentId ||
        saved.photoIds.join() !== body.photoIds.join()
      )
        throw conflict('This request was already used. Start a new question.');
      return void res.json(view(saved));
    }
    let reserved = false;
    let error = 'Engineering could not check the job. Review the photos and try again.';
    try {
      const previous = prior.map((t) => ({
        question: excerpt(t.question),
        answer: excerpt(t.answer).slice(0, 1200),
        outcome: t.outcome,
        fix: excerpt(t.fix),
      }));
      const context = await fieldContext(db, job.id, [...previous.map((t) => t.question), body.question].join(' '));
      const warnings = await fieldWarnings(db, job.id);
      const images = await fieldImages(db, versions);
      await checkAccess(db, p.userId, job.id, ids, versions);
      const key = await reserve(db, row.id);
      if (!key) {
        error = 'Engineering is off or the monthly limit was reached. Ask the office for help.';
        throw new Error();
      }
      reserved = true;
      error = 'No reliable answer came back. This attempt may count toward the monthly limit.';
      const answer = await fieldAnswer(
        db,
        row.id,
        key,
        { ...context.details, fieldWarnings: warnings.slice(0, 8), previous, question: excerpt(body.question) },
        images,
      );
      await checkAccess(db, p.userId, job.id, ids, versions);
      const settings = await credentials(db);
      if (!settings.enabled || settings.apiKey !== key) throw new Error();
      const saved = await db.transaction(async (tx) => {
        const [result] = await tx
          .update(field)
          .set({ answer, guides: context.guides, modelNames: context.modelNames })
          .where(eq(field.id, row.id))
          .returning();
        await tx.update(runs).set({ outcome: 'completed', incomplete: false }).where(eq(runs.id, row.id));
        return result;
      });
      return void res.json(view(saved));
    } catch (cause) {
      if (!reserved && cause instanceof HttpError) error = cause.message;
      if (reserved) await db.update(runs).set({ outcome: 'failed' }).where(eq(runs.id, row.id));
      const [failed] = await db.update(field).set({ error }).where(eq(field.id, row.id)).returning();
      res.json(view(failed));
    }
  });
  r.post('/:jobId/:id/outcome', async (req, res) => {
    const p = currentPrincipal(req);
    const job = await jobOr404(db, jobKey(req.params.jobId));
    const id = jobKey(req.params.id);
    const body = parseBody(resolution, req);
    const saved = await db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(field)
        .where(and(owned(job.id, p.userId), eq(field.id, id)))
        .for('update');
      if (!row?.answer || (row.photoIds.length && !canSeePhotos(p))) throw notFound();
      if (row.outcome) {
        if (row.outcome === body.outcome && (row.fix ?? '') === body.fix && !!row.reportDate === body.report)
          return row;
        throw conflict('This outcome is already recorded. Add a follow-up for new information.');
      }
      const reportDate = body.report ? localDate() : null;
      const [changed] = await tx
        .update(field)
        .set({ outcome: body.outcome, fix: body.fix || null, resolvedAt: new Date(), reportDate })
        .where(eq(field.id, id))
        .returning();
      if (reportDate) await updateFiledReport(tx, job.id, p.userId, reportDate);
      return changed;
    });
    await audit(db, req, {
      module: 'projects',
      action: 'engineering.field.outcome',
      entity: 'engineering_field',
      entityId: id,
      after: { jobId: job.id, outcome: body.outcome, report: !!saved.reportDate },
    });
    res.json(view(saved));
  });
  return r;
}
