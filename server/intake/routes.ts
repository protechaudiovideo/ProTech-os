// Intake module API. Staff (Intake view/edit) work on every intake; a client works on one intake
// through its private link (D-15). Every save is per question, so two people on the same intake
// never overwrite each other's other answers (audit A-INT-07).
import { Router } from 'express';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { customers, intakeLinks, intakes } from '@shared/schema';
import { clientSections, QUESTIONS, SCHEMA_VERSION, SENSITIVE_IDS, STAFF_ONLY_SECTIONS, progress, type Answer, type Answers } from '@shared/intake/logic';
import type { Db } from '../db';
import { badRequest, notFound, parseBody, uuidParam } from '../lib/http';
import { randomToken, sha256 } from '../lib/crypto';
import { seal, sealingConfigured, unseal } from '../lib/seal';
import { rateLimit } from '../lib/rate-limit';
import { currentPrincipal, requireModule } from '../access/middleware';
import { atLeast } from '@shared/modules';
import { audit } from '../core/audit';
import { env } from '../env';
import { notify } from '../platform/notifications';
import { addTimeline } from '../crm/timeline';

const str = (max: number) => z.string().max(max);
const base = { value: str(5000).optional(), values: z.array(str(200)).max(40).optional(), other: str(2000).optional() };
const staffAnswer = z.object({ ...base, notes: str(5000).optional() }).strict();
const clientAnswer = z.object({ ...base, clientNotes: str(5000).optional() }).strict();

/** Answers keyed by question id: only known ids, chips only from that question's choices (audit A-INT-09, A-INT-11). */
const answersPatch = (answer: typeof staffAnswer | typeof clientAnswer) => z.record(z.string(), answer.nullable()).superRefine((rec, ctx) => {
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
function merge(row: Pick<Row, 'answers' | 'sealed'>, patch: Record<string, Answer | null>, opts: { client?: boolean } = {}) {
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

/** What a reader sees: secrets only with Intake "edit" (or through the client's own link). */
function view(row: Row, opts: { secrets: boolean; client?: boolean; sections?: Set<string> }) {
  const all: Answers = { ...(row.answers as Answers), ...(opts.secrets ? unseal<Answers>(row.sealed, {}) : {}) };
  let entries = Object.entries(all);
  if (opts.sections) entries = entries.filter(([id]) => opts.sections!.has(QUESTIONS.get(id)?.sectionId ?? ''));
  // Staff notes never reach the client.
  if (opts.client) entries = entries.map(([id, { notes: _n, ...rest }]) => [id, rest] as [string, Answer]).filter(([, a]) => Object.keys(a).length > 0);
  const answers = Object.fromEntries(entries);
  return { answers, secretsHidden: !opts.secrets && Boolean(row.sealed) };
}

export function intakeRoutes(db: Db) {
  const r = Router();
  const read = requireModule('intake', 'view');
  const edit = requireModule('intake', 'edit');

  /** Every intake, in the order they were made (INT-002: the "active project" list). */
  r.get('/intakes', read, async (_req, res) => {
    const rows = await db
      .select({ i: intakes, customerName: customers.displayName })
      .from(intakes)
      .leftJoin(customers, eq(intakes.customerId, customers.id))
      .orderBy(asc(intakes.createdAt));
    res.json(rows.map(({ i, customerName }) => ({ id: i.id, name: i.name, customerId: i.customerId, customerName, updatedAt: i.updatedAt, pct: progress(i.answers as Answers).pct })));
  });

  r.post('/intakes', edit, async (req, res) => {
    const body = parseBody(z.object({ name: z.string().max(200).optional(), customerId: z.string().uuid().nullable().optional() }), req);
    const p = currentPrincipal(req);
    const [row] = await db
      .insert(intakes)
      .values({ name: body.name?.trim() || 'untitled site', customerId: body.customerId ?? null, schemaVersion: SCHEMA_VERSION, createdById: p.userId, updatedById: p.userId })
      .returning();
    if (row!.customerId) await addTimeline(db, { customerId: row!.customerId, kind: 'document', title: `Site intake started: ${row!.name}`, module: 'intake', sourceRef: `intake:${row!.id}:started`, actorUserId: p.userId });
    await audit(db, req, { module: 'intake', action: 'intake.created', entity: 'intake', entityId: row!.id, after: { name: row!.name } });
    res.status(201).json({ id: row!.id, name: row!.name, customerId: row!.customerId, version: row!.version, answers: {}, secretsHidden: false, secretsEnabled: sealingConfigured() });
  });

  r.get('/intakes/:id', read, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [row] = await db.select().from(intakes).where(eq(intakes.id, id));
    if (!row) throw notFound();
    const p = currentPrincipal(req);
    const [c] = row.customerId ? await db.select({ name: customers.displayName }).from(customers).where(eq(customers.id, row.customerId)) : [];
    res.json({ id: row.id, name: row.name, customerId: row.customerId, customerName: c?.name ?? null, version: row.version, updatedAt: row.updatedAt, clientUpdatedAt: row.updatedByClient, secretsEnabled: sealingConfigured(), ...view(row, { secrets: atLeast(p.access.intake ?? 'none', 'edit') }) });
  });

  /** Rename, link a customer, or save answers (per question; null clears one). */
  r.patch('/intakes/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(z.object({ name: z.string().max(200).optional(), customerId: z.string().uuid().nullable().optional(), answers: answersPatch(staffAnswer).optional() }), req);
    const p = currentPrincipal(req);
    const result = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(intakes).where(eq(intakes.id, id)).for('update');
      if (!row) throw notFound();
      const set: Partial<typeof intakes.$inferInsert> = { version: row.version + 1, updatedById: p.userId, updatedAt: new Date() };
      if (body.name !== undefined) {
        // INT-003: a blank name is ignored.
        if (body.name.trim()) set.name = body.name.trim();
      }
      if (body.customerId !== undefined) set.customerId = body.customerId;
      if (body.answers) Object.assign(set, merge(row, body.answers));
      const [after] = await tx.update(intakes).set(set).where(eq(intakes.id, id)).returning();
      return { before: row, after: after! };
    });
    if (body.customerId && body.customerId !== result.before.customerId) {
      await addTimeline(db, { customerId: body.customerId, kind: 'document', title: `Site intake linked: ${result.after.name}`, module: 'intake', sourceRef: `intake:${id}:linked:${body.customerId}`, actorUserId: p.userId });
    }
    if (body.name !== undefined || body.customerId !== undefined) {
      await audit(db, req, { module: 'intake', action: 'intake.updated', entity: 'intake', entityId: id, before: { name: result.before.name, customerId: result.before.customerId }, after: { name: result.after.name, customerId: result.after.customerId } });
    }
    res.json({ version: result.after.version, updatedAt: result.after.updatedAt, name: result.after.name, customerId: result.after.customerId });
  });

  /** INT-004: permanent, as in the Replit app ("this cannot be undone"). */
  r.delete('/intakes/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [row] = await db.delete(intakes).where(eq(intakes.id, id)).returning({ id: intakes.id, name: intakes.name });
    if (!row) throw notFound();
    await audit(db, req, { module: 'intake', action: 'intake.deleted', entity: 'intake', entityId: id, before: { name: row.name } });
    res.json({ ok: true });
  });

  // ---------- Client link (D-15) ----------

  r.get('/intakes/:id/link', read, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [link] = await db.select().from(intakeLinks).where(and(eq(intakeLinks.intakeId, id), isNull(intakeLinks.revokedAt)));
    res.json({ active: Boolean(link), createdAt: link?.createdAt ?? null, lastUsedAt: link?.lastUsedAt ?? null });
  });

  /** Makes a new link (any earlier one stops working). The address is shown once; nothing is sent. */
  r.post('/intakes/:id/link', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [row] = await db.select({ id: intakes.id, name: intakes.name, customerId: intakes.customerId }).from(intakes).where(eq(intakes.id, id));
    if (!row) throw notFound();
    const p = currentPrincipal(req);
    const token = randomToken();
    await db.transaction(async (tx) => {
      await tx.update(intakeLinks).set({ revokedAt: new Date() }).where(and(eq(intakeLinks.intakeId, id), isNull(intakeLinks.revokedAt)));
      await tx.insert(intakeLinks).values({ intakeId: id, tokenHash: sha256(token), createdById: p.userId });
    });
    await audit(db, req, { module: 'intake', action: 'intake_link.created', entity: 'intake', entityId: id });
    const base = env().APP_URL ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
    res.status(201).json({ url: `${base}/i/${token}` });
  });

  r.delete('/intakes/:id/link', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    await db.update(intakeLinks).set({ revokedAt: new Date() }).where(and(eq(intakeLinks.intakeId, id), isNull(intakeLinks.revokedAt)));
    await audit(db, req, { module: 'intake', action: 'intake_link.revoked', entity: 'intake', entityId: id });
    res.json({ ok: true });
  });

  return r;
}

const CLIENT_SECTIONS = new Set(clientSections().map((s) => s.id));

/** Public, no login: the client fills in their own intake through the link. */
export function publicIntakeRoutes(db: Db) {
  const r = Router();

  async function resolve(token: string, ip: string) {
    // A-INT-09: rate limited per address, bodies validated against the question config.
    await rateLimit(db, `intake-link:${ip}`, 300, 10 * 60 * 1000);
    if (!/^[A-Za-z0-9_-]{20,}$/.test(token)) throw notFound('This link is not valid.');
    const [link] = await db.select().from(intakeLinks).where(and(eq(intakeLinks.tokenHash, sha256(token)), isNull(intakeLinks.revokedAt)));
    if (!link) throw notFound('This link is no longer active. Please ask ProTech for a new one.');
    return link;
  }

  r.get('/intake/:token', async (req, res) => {
    const link = await resolve(String(req.params.token), req.ip ?? 'unknown');
    const [row] = await db.select().from(intakes).where(eq(intakes.id, link.intakeId));
    if (!row) throw notFound();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.json({ name: row.name, version: row.version, sections: [...CLIENT_SECTIONS], secretsEnabled: sealingConfigured(), ...view(row, { secrets: true, client: true, sections: CLIENT_SECTIONS }) });
  });

  r.patch('/intake/:token', async (req, res) => {
    const link = await resolve(String(req.params.token), req.ip ?? 'unknown');
    const { answers } = parseBody(z.object({ answers: answersPatch(clientAnswer) }), req);
    if (Object.keys(answers).some((id) => STAFF_ONLY_SECTIONS.has(QUESTIONS.get(id)?.sectionId ?? ''))) throw badRequest('That question is not part of this form.');
    const after = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(intakes).where(eq(intakes.id, link.intakeId)).for('update');
      if (!row) throw notFound();
      const [a] = await tx.update(intakes).set({ ...merge(row, answers, { client: true }), version: row.version + 1, updatedByClient: new Date(), updatedAt: new Date() }).where(eq(intakes.id, row.id)).returning();
      await tx.update(intakeLinks).set({ lastUsedAt: new Date() }).where(eq(intakeLinks.id, link.id));
      return a!;
    });
    // The person who sent the link hears about it, once a day per intake.
    if (link.createdById) {
      await notify(db, {
        userIds: [link.createdById], module: 'intake', kind: 'intake_client_answers', url: `/intake?id=${after.id}`,
        dedupeKey: `intake-client:${after.id}:${new Date().toISOString().slice(0, 10)}`,
        title: 'A client is filling in their intake', body: `New answers on "${after.name}".`,
      });
    }
    res.json({ version: after.version, updatedAt: after.updatedAt });
  });

  return r;
}
