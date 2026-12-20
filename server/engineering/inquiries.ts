import { randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { engineeringInquiries as threads } from '@shared/schema/engineering-inquiries';
import { engineeringReviews as reviews, engineeringSettings as settings } from '@shared/schema/engineering';
import {
  supplierTopics,
  type InquiryDraft,
  type InquiryEvent,
  type SupplierInquiry,
  type SupplierTopic,
} from '@shared/engineering-inquiries';
import { isSafeHttpsUrl } from '@shared/proposals/schemas';
import { currentPrincipal } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, forbidden, conflict, notFound, parseBody } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { getCommSettings } from '../lifecycle/store';
import { emailSender } from '../platform/email';
import { mayDeliver } from '../platform/delivery-controls';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { BUSINESS_MAILBOX } from '../purchasing/ledger-mail';
import { catalogPart } from './research';
import { readDesign, reviewView, visibility } from './reviews';
import { environment } from './settings';
export { inquiryTick } from './inquiry-mail';

type Thread = typeof threads.$inferSelect;
const address = z.email().max(254).toLowerCase();
const key = z.string().min(1).max(120);
const target = { id: z.uuid(), version: z.int().positive() };
const draftInput = z
  .object({
    quoteId: key,
    findingId: key,
    revision: z.string().length(64),
    previous: z.object(target).strict().optional(),
    to: z.union([address, z.literal('')]).optional(),
    topic: z.enum(Object.keys(supplierTopics) as SupplierTopic[]).optional(),
    days: z.int().min(1).max(30).default(3),
  })
  .strict();
const actionInput = z.discriminatedUnion('action', [
  z.object({ ...target, action: z.literal('approve-send'), watch: z.boolean() }).strict(),
  z
    .object({
      ...target,
      action: z.literal('attach'),
      kind: z.enum(['reply', 'document']),
      from: z.string().trim().min(1).max(160),
      excerpt: z.string().trim().min(3).max(2000),
      url: z.string().refine(isSafeHttpsUrl),
      models: z.string().trim().min(1).max(600),
      date: z.iso.date().refine((d) => Date.parse(d) <= Date.now()),
    })
    .strict(),
  z
    .object({
      ...target,
      action: z.literal('close'),
      reason: z.enum(['testing', 'alternate', 'reviewed', 'cancelled']),
    })
    .strict(),
]);

const changed = () => conflict('The inquiry or proposal changed. Reopen the latest finding before continuing.');
const scope = (p: Principal) =>
  and(
    eq(threads.environment, environment()),
    eq(reviews.tenantId, PROTECH_TENANT),
    eq(reviews.visibility, visibility(p)),
  );
async function isOwner(db: Db, p: Principal) {
  if (!p.isAdmin || p.via !== 'session') return false;
  const [cfg] = await db
    .select({ id: settings.approverId })
    .from(settings)
    .where(eq(settings.environment, environment()));
  return cfg?.id === p.userId;
}
function expose(row: Thread, quoteId: string): SupplierInquiry {
  return {
    id: row.id,
    quoteId,
    findingId: row.findingId,
    version: row.version,
    state: row.state,
    draft: row.draft,
    events: row.events,
    dueAt: row.dueAt?.toISOString() ?? null,
    watching: !!row.pollAt,
    pollError: row.pollError,
  };
}
function base(db: Db) {
  return db
    .select({ row: threads, quoteId: reviews.quoteId })
    .from(threads)
    .innerJoin(reviews, eq(threads.reviewId, reviews.id));
}
function topicFor(text: string): SupplierTopic {
  if (/audio|source selection|stream|zone|episode (?:ea-300-)?l[iy]nk|synchron|amplifier|speaker|music/i.test(text)) return 'audio';
  if (/mount|VESA|display|bracket|TV\b/i.test(text)) return 'mount';
  if (/bore|backset|door|lock/i.test(text)) return 'lock';
  if (/power|voltage|PoE\b/i.test(text)) return 'power';
  if (/signal|hdmi|HDCP/i.test(text)) return 'signal';
  if (/driver|firmware|control/i.test(text)) return 'driver';
  return 'compatibility';
}

// The question is a fixed template. Never copy a finding, a source excerpt, a room,
// an ad hoc item or an evidence URL into the supplier message.
async function prepare(db: Db, p: Principal, input: z.infer<typeof draftInput>, previous?: Thread) {
  const design = await readDesign(db, input.quoteId, p);
  if (!design.row || design.revision !== input.revision || (previous && previous.reviewId !== design.row.id))
    throw changed();
  const review = await reviewView(db, design);
  const f = review.result.findings.find((item) => item.id === input.findingId);
  if (!f || f.readOnly || f.status === 'verified' || review.stale || ['queued', 'researching'].includes(review.status))
    throw changed();
  const lines = design.ctx.lines.filter((line) => f.lineIds.includes(line.id) && line.selected);
  const models = [
    ...new Set(
      lines.flatMap((line) => {
        const part = catalogPart(line);
        return part ? [part.brand + ' ' + part.model] : [];
      }),
    ),
  ];
  const topic = input.topic ?? previous?.draft.topic ?? topicFor(f.title + ' ' + f.detail + ' ' + models.join(' '));
  const followup = !!previous?.events.some((e) => e.kind === 'sent');
  const id = previous?.id ?? randomUUID();
  // A previous successful send for exactly this model is a suggestion, never permission.
  let to = input.to ?? previous?.draft.to ?? '';
  if (input.to === undefined && !previous && models.length) {
    const [last] = await base(db)
      .where(
        and(
          scope(p),
          sql`${threads.draft}->'models' = ${JSON.stringify(models)}::jsonb`,
          sql`${threads.events} @> '[{"kind":"sent"}]'::jsonb`,
        ),
      )
      .orderBy(desc(threads.updatedAt))
      .limit(1);
    to = last?.row.draft.to ?? '';
  }
  if (followup && to !== previous?.draft.to) throw badRequest('Keep the original recipient for a follow-up.');
  const from = (await getCommSettings(db)).fromEmail;
  const draft: InquiryDraft = {
    to,
    from,
    topic,
    models,
    followup,
    revision: input.revision,
    days: input.days,
    replyTo: BUSINESS_MAILBOX,
    subject: 'Technical compatibility [PT-' + id + ']',
    links: [...new Set(f.evidence.flatMap((e) => (e.url && isSafeHttpsUrl(e.url) ? [e.url] : [])))].slice(0, 6),
    body: [
      followup ? 'Following up on this technical question.' : 'Hello Technical Support,',
      'Equipment: ' + (models.join(', ') || 'Model confirmation needed'),
      supplierTopics[topic],
      'Please reply with a link to the relevant technical documentation and identify the exact models your answer covers.',
      'Thank you,\nProTech Audio & Video',
    ].join('\n\n'),
  };
  return {
    id,
    draft,
    reviewId: design.row.id,
    reviewRevision: design.row.revision,
    quoteRev: design.ctx.quoteRevision,
  };
}
async function log(db: Db, req: Request, thread: Thread, action: string) {
  await audit(db, req, {
    module: 'proposals',
    action: 'engineering.inquiry.' + action,
    entity: 'inquiry',
    entityId: thread.id,
    after: { version: thread.version, state: thread.state },
  });
}
async function change(db: Db, old: Thread, patch: Partial<Thread>, event?: InquiryEvent) {
  const [row] = await db
    .update(threads)
    .set({
      ...patch,
      updatedAt: new Date(),
      version: old.version + 1,
      ...(event ? { events: [...old.events, event] } : {}),
    })
    .where(and(eq(threads.id, old.id), eq(threads.version, old.version)))
    .returning();
  if (!row) throw changed();
  return row;
}
async function lookup(db: Db, p: Principal, ref: { id: string; version: number }) {
  const [data] = await base(db).where(and(scope(p), eq(threads.id, ref.id)));
  if (!data) throw notFound();
  if (data.row.version !== ref.version || data.row.state === 'sending') throw changed();
  return data;
}
async function saveDraft(db: Db, req: Request) {
  const p = currentPrincipal(req);
  const input = parseBody(draftInput, req);
  const prev = input.previous ? (await lookup(db, p, input.previous)).row : undefined;
  if (prev && (prev.findingId !== input.findingId || prev.events.some((event) => event.kind === 'uncertain')))
    throw changed();
  const { id, draft, reviewId } = await prepare(db, p, input, prev);
  return db.transaction(async (tx) => {
    const row = prev
      ? await change(tx, prev, { draft, state: 'draft' })
      : (
          await tx
            .insert(threads)
            .values({ id, environment: environment(), reviewId, findingId: input.findingId, draft, state: 'draft' })
            .onConflictDoNothing()
            .returning()
        )[0];
    if (!row) throw changed();
    await log(tx, req, row, 'draft');
    return expose(row, input.quoteId);
  });
}

async function send(db: Db, req: Request, row: Thread, quoteId: string, watch: boolean) {
  const p = currentPrincipal(req);
  const d = row.draft;
  if (row.state !== 'draft') throw changed();
  if (
    !d.models.length ||
    !address.safeParse(d.to).success ||
    !address.safeParse(d.from).success ||
    d.body.length > 1800
  )
    throw badRequest('Confirm a supported catalog model, a supplier email and the project sender first.');
  const fresh = await prepare(
    db,
    p,
    { quoteId, findingId: row.findingId, revision: d.revision, topic: d.topic, to: d.to, days: d.days },
    row,
  );
  if (
    d.subject !== fresh.draft.subject ||
    d.body !== fresh.draft.body ||
    d.from !== fresh.draft.from ||
    d.replyTo !== fresh.draft.replyTo
  )
    throw changed();
  const sender = emailSender();
  if (!sender || !(await mayDeliver(db, 'project', d.to)))
    throw conflict(
      'Project email or this destination is disabled. Nothing was sent. Attach the reply manually or check delivery settings.',
    );
  const claimed = await db.transaction(async (tx) => {
    const locked =
      await tx.execute(sql`select 1 from proposals.quotes q join core.engineering_reviews r on r.quote_id=q.id
      where q.id=${quoteId} and q.rev=${fresh.quoteRev} and r.id=${row.reviewId} and r.revision=${fresh.reviewRevision}
      and r.status not in ('queued','researching') for update of q,r`);
    if (!locked.rowCount || !(await isOwner(tx, p))) throw changed();
    // Several findings can ask the same question (e.g. four lock dimensions).
    // Serializing on the review keeps simultaneous approvals from contacting support twice.
    const [other] = await tx
      .select({ id: threads.id })
      .from(threads)
      .where(
        and(
          eq(threads.environment, environment()),
          eq(threads.reviewId, row.reviewId),
          sql`${threads.id}<>${row.id} and ${threads.state} not in ('closed','failed')
      and ${threads.draft}->>'to'=${d.to}
      and ${threads.draft}->>'topic'=${d.topic}
      and ${threads.draft}->'models'=${JSON.stringify(d.models)}::jsonb
      and ${threads.events} @> '[{"kind":"approved"}]'::jsonb`,
        ),
      )
      .limit(1);
    if (other)
      throw conflict(
        'This supplier question already has an active thread on the proposal. Check Supplier inquiries before sending again.',
      );
    const next = await change(
      tx,
      row,
      { state: 'sending', pollAt: null, pollError: false },
      { kind: 'approved', userId: p.userId, at: new Date().toISOString(), message: d, watch },
    );
    await log(tx, req, next, 'approved');
    return next;
  });
  // Dispatch only after the approval and single-use claim commit. Unknown outcomes are
  // never retried, including a process crash between the provider and our receipt.
  let receipt: InquiryEvent;
  try {
    const message = {
      from: d.from,
      to: d.to,
      reply_to: d.replyTo,
      subject: d.subject,
      text: d.body,
      html: '<p>' + d.body.replace(/\n/g, '<br>') + '</p>',
    };
    const result = await sender.send(message, 'engineering-' + row.id + '-' + claimed.version);
    receipt = {
      kind: result.ok
        ? 'sent'
        : result.status >= 400 && result.status < 500 && ![408, 409].includes(result.status)
          ? 'failed'
          : 'uncertain',
      providerId: result.id,
      at: new Date().toISOString(),
    };
  } catch {
    receipt = { kind: 'uncertain', at: new Date().toISOString() };
  }
  const outcome = receipt.kind;
  return db.transaction(async (tx) => {
    const next = await change(
      tx,
      claimed,
      {
        state: outcome,
        dueAt: outcome === 'sent' ? new Date(Date.now() + d.days * 86400000) : null,
        pollAt: outcome === 'sent' && watch ? new Date() : null,
      },
      receipt,
    );
    await log(tx, req, next, outcome);
    return expose(next, quoteId);
  });
}
async function act(db: Db, req: Request) {
  const input = parseBody(actionInput, req);
  const { row, quoteId } = await lookup(db, currentPrincipal(req), input);
  if (input.action === 'approve-send') return send(db, req, row, quoteId, input.watch);
  const closing = input.action === 'close';
  const event: InquiryEvent = closing
    ? { kind: 'closed', reason: input.reason, at: new Date().toISOString() }
    : {
        kind: input.kind,
        at: new Date(input.date).toISOString(),
        from: input.from,
        models: input.models,
        excerpt: input.excerpt,
        url: input.url || undefined,
      };
  return db.transaction(async (tx) => {
    const next = await change(
      tx,
      row,
      { state: closing ? 'closed' : 'reply', dueAt: null, pollAt: null, pollError: false },
      event,
    );
    await log(tx, req, next, input.action);
    return expose(next, quoteId);
  });
}

export function inquiryRoutes(db: Db) {
  const r = Router();
  r.get('/', async (req, res) => {
    const p = currentPrincipal(req);
    if (!(await isOwner(db, p))) return void res.json({ owner: false, threads: [] });
    const { quoteId } = z.object({ quoteId: key.optional() }).strict().parse(req.query);
    const rows = await base(db)
      .where(and(scope(p), quoteId ? eq(reviews.quoteId, quoteId) : sql`${threads.state} <> 'closed'`))
      .orderBy(desc(threads.updatedAt));
    res.json({ owner: true, threads: rows.map(({ row, quoteId }) => expose(row, quoteId)) });
  });
  r.use(async (req, _res, next) => {
    const p = currentPrincipal(req);
    if (!(await isOwner(db, p))) throw forbidden();
    await rateLimit(db, 'engineering-inquiries:' + p.userId, 30, 60000);
    next();
  });
  r.post('/draft', async (req, res) => {
    res.json(await saveDraft(db, req));
  });
  r.post('/action', async (req, res) => {
    res.json(await act(db, req));
  });
  return r;
}
