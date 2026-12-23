// Intake module API. Staff (Intake view/edit) work on every intake; a client works on one intake
// through its private link (D-15). Every save is per question, so two people on the same intake
// never overwrite each other's other answers (audit A-INT-07).
import { Router } from 'express';
import './tools';
import { answersPatch, clientAnswer, createIntake, merge, staffAnswer } from './staff';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { customers, intakeLinks, intakes } from '@shared/schema';
import { clientSections, QUESTIONS, STAFF_ONLY_SECTIONS, progress, type Answer, type Answers } from '@shared/intake/logic';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { randomToken, sha256 } from '../lib/crypto';
import { sealingConfigured, unseal } from '../lib/seal';
import { rateLimit } from '../lib/rate-limit';
import { currentPrincipal, requireModule } from '../access/middleware';
import { atLeast } from '@shared/modules';
import { audit } from '../core/audit';
import { env } from '../env';
import { notify } from '../platform/notifications';
import { confirmation, confirmIntakeSite, intakeSite, shareable } from './sites';
import { addTimeline } from '../crm/timeline';

type Row = typeof intakes.$inferSelect;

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
  // The raw staff questionnaire can reveal sealed fields or issue a private
  // client link. Bearer tokens use the scoped, redacted Intake tools instead.
  r.use((req, _res, next) => currentPrincipal(req).via === 'session'
    ? next() : next(forbidden('Use the scoped Intake tools for agent access.')));

  /** Every intake, in the order they were made (INT-002: the "active project" list). */
  // @mcp intake_list
  r.get('/intakes', read, async (_req, res) => {
    const rows = await db
      .select({ i: intakes, customerName: customers.displayName })
      .from(intakes)
      .leftJoin(customers, eq(intakes.customerId, customers.id))
      .orderBy(asc(intakes.createdAt));
    res.json(rows.map(({ i, customerName }) => ({ id: i.id, name: i.name, customerId: i.customerId, customerName, updatedAt: i.updatedAt, pct: progress(i.answers as Answers).pct })));
  });

  // @mcp intake_create
  r.post('/intakes', edit, async (req, res) => {
    const body = parseBody(z.object({ name: z.string().max(200).optional(), customerId: z.string().uuid().nullable().optional() }), req);
    const row = await createIntake(db, req, body);
    res.status(201).json({ id: row!.id, name: row!.name, customerId: row!.customerId, version: row!.version, answers: {}, secretsHidden: false, secretsEnabled: sealingConfigured() });
  });

  // @mcp intake_get
  r.get('/intakes/:id', read, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [row] = await db.select().from(intakes).where(eq(intakes.id, id));
    if (!row) throw notFound();
    const p = currentPrincipal(req);
    const [c] = row.customerId ? await db.select({ name: customers.displayName }).from(customers).where(eq(customers.id, row.customerId)) : [];
    res.setHeader('Cache-Control', 'no-store');
    res.json({ site: await intakeSite(db, p, id, 'staff'), id: row.id, name: row.name, customerId: row.customerId, customerName: c?.name ?? null, version: row.version, updatedAt: row.updatedAt, clientUpdatedAt: row.updatedByClient, secretsEnabled: sealingConfigured(), ...view(row, { secrets: atLeast(p.access.intake ?? 'none', 'edit') }) });
  });

  // @mcp intake_confirm_site
  r.post('/intakes/:id/site', edit, async (req, res) => {
    res.json(await confirmIntakeSite(db, req, uuidParam.parse(req.params.id), parseBody(confirmation, req), 'staff'));
  });

  /** Rename, link a customer, or save answers (per question; null clears one). */
  // @mcp intake_update
  r.patch('/intakes/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(z.object({ name: z.string().max(200).optional(), customerId: z.string().uuid().nullable().optional(), answers: answersPatch(staffAnswer).optional() }), req);
    const p = currentPrincipal(req);
    const result = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(intakes).where(eq(intakes.id, id)).for('update');
      if (!row) throw notFound();
      const site = await intakeSite(tx, p, id, 'staff');
      if (site?.readOnly) throw conflict('This intake is kept for the previous site. Start a new one for the current site.');
      if (site && body.customerId !== undefined && body.customerId !== row.customerId) throw conflict('An intake stays with the customer on the job.');
      const set: Partial<typeof intakes.$inferInsert> = { version: row.version + 1, updatedById: p.userId, updatedAt: new Date() };
      if (body.name !== undefined) {
        // INT-003: a blank name is ignored.
        if (body.name.trim()) set.name = body.name.trim();
      }
      if (body.customerId !== undefined) set.customerId = body.customerId;
      if (body.answers) Object.assign(set, merge(row, body.answers));
      const [after] = await tx.update(intakes).set(set).where(eq(intakes.id, id)).returning();
      const updatedSite = site && await intakeSite(tx, p, id, 'staff');
      if (updatedSite?.state === 'previous') {
        await tx.update(intakeLinks).set({ revokedAt: new Date() }).where(and(eq(intakeLinks.intakeId, id), isNull(intakeLinks.revokedAt)));
      }
      return { before: row, after: after!, site: updatedSite };
    });
    if (body.customerId && body.customerId !== result.before.customerId) {
      await addTimeline(db, { customerId: body.customerId, kind: 'document', title: `Site intake linked: ${result.after.name}`, module: 'intake', sourceRef: `intake:${id}:linked:${body.customerId}`, actorUserId: p.userId });
    }
    if (body.name !== undefined || body.customerId !== undefined) {
      await audit(db, req, { module: 'intake', action: 'intake.updated', entity: 'intake', entityId: id, before: { customerId: result.before.customerId }, after: { renamed: result.before.name !== result.after.name, customerId: result.after.customerId } });
    }
    res.json({ site: result.site, version: result.after.version, updatedAt: result.after.updatedAt, name: result.after.name, customerId: result.after.customerId });
  });

  /** INT-004: permanent, as in the Replit app ("this cannot be undone"). */
  r.delete('/intakes/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [row] = await db.delete(intakes).where(and(eq(intakes.id, id), shareable)).returning({ id: intakes.id });
    if (!row) throw notFound();
    await audit(db, req, { module: 'intake', action: 'intake.deleted', entity: 'intake', entityId: id });
    res.json({ ok: true });
  });

  // ---------- Client link (D-15) ----------

  r.get('/intakes/:id/link', read, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [link] = await db.select({ createdAt: intakeLinks.createdAt, lastUsedAt: intakeLinks.lastUsedAt }).from(intakeLinks)
      .innerJoin(intakes, eq(intakes.id, intakeLinks.intakeId))
      .where(and(eq(intakeLinks.intakeId, id), isNull(intakeLinks.revokedAt), shareable));
    res.json({ active: Boolean(link), createdAt: link?.createdAt ?? null, lastUsedAt: link?.lastUsedAt ?? null });
  });

  /** Makes a new link (any earlier one stops working). The address is shown once; nothing is sent. */
  r.post('/intakes/:id/link', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const p = currentPrincipal(req);
    const token = randomToken();
    await db.transaction(async (tx) => {
      // Serialize issuance with site edits. Otherwise a move could retire the
      // old links between checking the site and inserting this new token.
      await tx.execute(sql`select j.id from core.projects j join intake.intakes i on i.core_project_id=j.id
        where i.id=${id} for share of j`);
      await tx.execute(sql`select p.id from core.properties p join intake.intakes i on i.property_id=p.id
        where i.id=${id} for share of p`);
      const [row] = await tx.select({ id: intakes.id }).from(intakes).where(eq(intakes.id, id)).for('update');
      if (!row) throw notFound();
      const site = await intakeSite(tx, p, id, 'staff');
      if (site && site.state !== 'current') throw conflict('Confirm this intake belongs to the job site before creating a private link.');
      await tx.update(intakeLinks).set({ revokedAt: new Date() }).where(and(eq(intakeLinks.intakeId, id), isNull(intakeLinks.revokedAt)));
      await tx.insert(intakeLinks).values({ intakeId: id, tokenHash: sha256(token), createdById: p.userId });
    });
    await audit(db, req, { module: 'intake', action: 'intake_link.created', entity: 'intake', entityId: id });
    const base = env().APP_URL ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
    res.setHeader('Cache-Control', 'no-store');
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
    const [result] = await db.select({ row: intakes }).from(intakes).innerJoin(intakeLinks, eq(intakes.id, intakeLinks.intakeId))
      .where(and(eq(intakeLinks.id, link.id), isNull(intakeLinks.revokedAt), shareable));
    const row = result?.row;
    if (!row) throw notFound('This link is no longer active. Please ask ProTech for a new one.');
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
      const [active] = await tx.select({ id: intakeLinks.id }).from(intakeLinks).innerJoin(intakes, eq(intakes.id, intakeLinks.intakeId))
        .where(and(eq(intakeLinks.id, link.id), isNull(intakeLinks.revokedAt), shareable)).for('update');
      if (!active) throw notFound('This link is no longer active. Please ask ProTech for a new one.');
      const [a] = await tx.update(intakes).set({ ...merge(row, answers, { client: true }), version: row.version + 1, updatedByClient: new Date(), updatedAt: new Date() }).where(eq(intakes.id, row.id)).returning();
      const [valid] = await tx.select({ id: intakes.id }).from(intakes).where(and(eq(intakes.id, row.id), shareable));
      if (!valid) throw conflict('The installation address differs from the job. Please contact ProTech.');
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
