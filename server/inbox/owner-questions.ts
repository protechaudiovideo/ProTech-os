// Restricted, on-demand projection of individual Open Questions for Ben.
// A producer may prepare a question. Only the owner can answer it in a signed-in
// Inbox. Recording an observed result does not execute the requested work.
import { and, eq, isNotNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { REVIEW_SOURCE, reviewPath } from '../connect/review';
import { apiTokens, inboxItems, type InboxItem } from '@shared/schema';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { isOperationsOwner } from '../access/owner';
import { audit } from '../core/audit';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/http';
import { sha256 } from '../lib/crypto';
import type { Request } from 'express';
import type { ToolContext } from '../platform/mcp';

export const OWNER_SOURCE = 'owner-register';
const prefix = OWNER_SOURCE + ':';
const ownerKey = (page: string) => prefix + page;
export const reservedOwnerKey = (key: string) => key.toLowerCase().startsWith(prefix);
export const otherThanOwner = () => and(ne(inboxItems.source, OWNER_SOURCE), ne(inboxItems.source, REVIEW_SOURCE))!;
const missing = () => notFound('That inbox item does not exist.');
const empty = () => forbidden('This workflow requires the active company owner.');
export async function ownerSession(db: Db, p?: Principal) {
  return p?.via === 'session' && (await isOperationsOwner(db, p)) ? p.userId : undefined;
}
export function visibleTo(ownerId?: string) {
  return ownerId ? or(otherThanOwner(), and(eq(inboxItems.source, OWNER_SOURCE), eq(inboxItems.createdById, ownerId)),
    isNotNull(reviewPath(ownerId))) : otherThanOwner();
}

// SQL errors can include record text. They must not reach a tool error or a
// shared service log. A reconnect should read back the same page before retry.
function protect<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  return async (...args: A) => {
    try {
      return await fn(...args);
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(503, 'Private question unavailable. Check the saved record before retrying.');
    }
  };
}
const isNotionPage = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i;
const pageId = z
  .string()
  .regex(isNotionPage)
  .transform((x) => x.toLowerCase().replaceAll('-', ''));
const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v).toISOString());
const text = (limit: number) => z.string().trim().min(1).max(limit);
const proof = z.string().regex(/^[a-f0-9]{64}$/);
const target = z.enum(['register', 'project', 'linear', 'board']);
type Target = z.infer<typeof target>;
type Step = { target: Target; record: string };
const destinations = z.strictObject({
  project: pageId.optional().describe('Exact Notion project decision log page, distinct from the question page.'),
  linear: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{0,19}-[1-9][0-9]{0,9}$/)
    .optional(),
  board: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,160}$/)
    .optional()
    .describe('Existing restricted source row ID only. Never a shared wall display.'),
});
export const prepareInput = {
  pageId,
  editedAt: instant.describe(
    'Last edit of this individual open Notion question, including offset. Never the batch timestamp.',
  ),
  title: text(240).describe('Stable, short heading for this exact source revision.'),
  body: text(4000).describe('Complete question, including any conditions. Do not truncate it to fit the title.'),
  group: text(160),
  choices: z.array(text(160)).max(8).describe('Only explicit answer choices. Use [] for a typed reply. Never invent options or add a Typed answer button.'),
  destinations: destinations.optional(),
};
type Prepare = z.output<z.ZodObject<typeof prepareInput>>;
export const statusInput = { pageId };
export const receiptInput = {
  pageId,
  decision: proof,
  target,
  record: z.string().min(1).max(160).describe(
    'Register or project Notion page ID, compact or hyphenated. Use the exact saved ID for Linear and board.',
  ),
  observedAt: instant,
  reference: text(180).describe(
    'Version or receipt identifier actually read on the target. No message text, links or credentials.',
  ),
  observation: z.enum(['matched', 'missing', 'uncertain']),
};
type Receipt = z.output<z.ZodObject<typeof receiptInput>>;
type Revision = { editedAt: string; title: string; body: string; group: string; choices: string[]; steps: Step[] };
interface RecordData {
  page: string;
  version: string;
  revisions: Revision[];
  decision?: string;
  observations: (Omit<Receipt, 'decision' | 'pageId'> & { by: string })[];
}
function data(row: InboxItem) {
  const d = row.data as unknown as RecordData;
  if (row.source !== OWNER_SOURCE || !d.page || ownerKey(d.page) !== row.dedupeKey || !d.revisions?.length)
    throw missing();
  return d;
}
function destinationId(step: Step, question: string) {
  if (step.target !== 'register' && step.target !== 'project') return step.record;
  const id = pageId.safeParse(step.record);
  if (!id.success || (step.target === 'project' && id.data === question)) return null;
  return id.data;
}
function steps(d: RecordData) {
  return d.revisions.at(-1)!.steps.map((s) => {
    const record = destinationId(s, d.page);
    // Preserve legacy decisions and receipts. A read of the question cannot prove a separate project entry.
    if (!record) return { ...s, result: 'uncertain', observedAt: null };
    const observed = d.observations.findLast((o) => o.target === s.target && destinationId(o, d.page) === record);
    return { ...s, record, result: observed?.observation ?? 'waiting', observedAt: observed?.observedAt ?? null };
  });
}
// A write-in prompt from the source is an instruction, never a decision.
// Keep the source revision intact while hiding that prompt on earlier cards too.
const typedPrompt = (choice: string) => /^(?:\([a-z0-9]\)\s*)?typed\s+answer[.?!…]?$/i.test(choice.trim());
export function restrictedView(row: InboxItem) {
  const d = data(row);
  return {
    options: row.options.filter((choice) => !typedPrompt(choice)),
    questionVersion: d.version,
    ownerFollowUp: steps(d)
      .filter((s) => s.result !== 'matched')
      .map((s) => s.target),
  };
}
function privateStatus(row: InboxItem) {
  const d = data(row);
  return {
    pageId: d.page,
    itemId: row.id,
    status: row.status,
    questionVersion: d.version,
    decision: d.decision ?? null,
    answer: row.answer,
    answeredAt: row.answeredAt?.toISOString() ?? null,
    revisions: d.revisions,
    followUp: steps(d),
    history: d.observations,
    evidence: 'Caller-reported readback only. No action was performed or independently checked by this tool.',
  };
}
function guardTime(at: string) {
  if (Date.parse(at) > Date.now() + 60_000) throw badRequest('Use the original record time.');
}
async function requireOwner(db: Db, principal: Principal) {
  if (!(await isOperationsOwner(db, principal))) throw empty();
  if (principal.via === 'token') {
    if (!principal.tokenId) throw empty();
    const [issued] = await db
      .select({ id: apiTokens.id })
      .from(apiTokens)
      .where(
        and(
          eq(apiTokens.id, principal.tokenId),
          eq(apiTokens.userId, principal.userId),
          eq(apiTokens.createdById, principal.userId),
          sql`${apiTokens.revokedAt} is null`,
          sql`(${apiTokens.expiresAt} is null or ${apiTokens.expiresAt} > now())`,
        ),
      );
    if (!issued) throw empty();
  }
}
async function prepareOwnerQuestionImpl(v: Prepare, { db, principal, req }: ToolContext) {
  await requireOwner(db, principal);
  guardTime(v.editedAt);
  if (v.destinations?.project === v.pageId)
    throw badRequest('Use a separate Notion page for the project decision log.');
  const revision: Revision = {
    editedAt: v.editedAt,
    title: v.title,
    body: v.body,
    group: v.group,
    choices: v.choices,
    steps: [{ target: 'register', record: v.pageId }],
  };
  for (const name of ['project', 'linear', 'board'] as const) {
    const record = v.destinations?.[name];
    if (record) revision.steps.push({ target: name, record });
  }
  const version = sha256(JSON.stringify([v.pageId, revision]));
  const key = ownerKey(v.pageId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key},0))`);
    await requireOwner(tx, principal);
    const [row] = await tx.select().from(inboxItems).where(eq(inboxItems.dedupeKey, key)).for('update');
    if (row && row.createdById !== principal.userId) throw missing();
    const d: RecordData = row ? data(row) : { page: v.pageId, version, revisions: [], observations: [] };
    const prior = d.revisions.at(-1);
    if (row && row.status !== 'open') {
      if (
        prior &&
        revision.editedAt >= prior.editedAt &&
        sha256(JSON.stringify([v.pageId, { ...revision, editedAt: prior.editedAt }])) !== d.version
      ) {
        throw conflict(
          'This question was already answered. Check the decision and create a separate question only if the scope changed.',
        );
      }
      return { change: 'settled', itemId: row.id, questionVersion: d.version };
    }
    if (row && version === d.version) return { change: 'unchanged', itemId: row.id, questionVersion: d.version };
    if (prior && revision.editedAt <= prior.editedAt)
      throw conflict('Check the latest question. An older or conflicting revision was held.');
    const fields = {
      title: v.title,
      body: v.body,
      clientLabel: v.group,
      options: v.choices,
      data: { ...d, version, revisions: [...d.revisions, revision] },
      updatedAt: new Date(),
    };
    const [saved] = row
      ? await tx.update(inboxItems).set(fields).where(eq(inboxItems.id, row.id)).returning({ id: inboxItems.id })
      : await tx
          .insert(inboxItems)
          .values({
            ...fields,
            source: OWNER_SOURCE,
            dedupeKey: key,
            type: 'decision',
            remindAt: null,
            evidenceUrl: 'https://app.notion.com/p/' + v.pageId,
            createdById: principal.userId,
            createdByKind: principal.via === 'token' ? 'bot' : 'person',
            createdByLabel: 'Owner questions',
          })
          .returning({ id: inboxItems.id });
    await audit(tx, req, {
      module: 'missioncontrol',
      action: row ? 'owner_question.revised' : 'owner_question.prepared',
      entity: 'inbox_item',
      entityId: saved!.id,
      after: { revision: d.revisions.length + 1 },
    });
    return { change: row ? 'revised' : 'created', itemId: saved!.id, questionVersion: version };
  });
}
async function answerOwnerQuestionImpl(
  db: Db,
  id: string,
  input: { questionVersion?: string; answer?: string },
  req?: Request,
) {
  if (!req?.principal || !(await ownerSession(db, req.principal))) throw missing();
  const p = req.principal;
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(inboxItems)
      .where(and(eq(inboxItems.id, id), eq(inboxItems.source, OWNER_SOURCE)))
      .for('update');
    if (!row || row.createdById !== p.userId || !(await ownerSession(tx, p))) throw missing();
    if (row.status !== 'open') return { item: row, already: true };
    const d = data(row);
    if (input.questionVersion !== d.version)
      throw conflict('The question has changed. Refresh and review it before answering.', 'stale_question');
    const answer = input.answer?.trim();
    if (!answer || answer.length > 5000) throw badRequest('Choose or enter your answer.');
    if (typedPrompt(answer)) throw badRequest('Enter your decision in the answer field.');
    const now = new Date();
    const decision = sha256(JSON.stringify([d.page, d.version, answer, p.userId, now.toISOString()]));
    const [item] = await tx
      .update(inboxItems)
      .set({
        answer,
        status: 'answered',
        answeredAt: now,
        updatedAt: now,
        answeredById: p.userId,
        answeredByLabel: p.name,
        data: { ...d, decision },
      })
      .where(eq(inboxItems.id, id))
      .returning();
    await audit(tx, req, {
      module: 'missioncontrol',
      action: 'owner_question.answered',
      entity: 'inbox_item',
      entityId: id,
      after: { revision: d.revisions.length, followUp: d.revisions.at(-1)!.steps.length },
    });
    return { item: item!, already: false };
  });
}
async function ownerQuestionStatusImpl(v: { pageId: string }, { db, principal }: ToolContext) {
  await requireOwner(db, principal);
  const [row] = await db
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.dedupeKey, ownerKey(v.pageId)), eq(inboxItems.source, OWNER_SOURCE)));
  if (!row || row.createdById !== principal.userId) throw missing();
  return privateStatus(row);
}
async function recordReadbackImpl(v: Receipt, { db, principal, req }: ToolContext) {
  await requireOwner(db, principal);
  guardTime(v.observedAt);
  if (!/^[A-Za-z0-9_.:-]+$/.test(v.reference)) throw badRequest('Use the revision or receipt ID only.');
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(inboxItems)
      .where(and(eq(inboxItems.dedupeKey, ownerKey(v.pageId)), eq(inboxItems.source, OWNER_SOURCE)))
      .for('update');
    if (!row || row.createdById !== principal.userId) throw missing();
    await requireOwner(tx, principal);
    const d = data(row);
    if (row.status !== 'answered' || !row.answeredAt || v.decision !== d.decision)
      throw conflict('Check the saved decision first.');
    if (Date.parse(v.observedAt) < row.answeredAt.getTime()) throw conflict('The observation predates this decision.');
    const record = destinationId(v, d.page);
    if (!record || !steps(d).some((s) => s.target === v.target && s.record === record))
      throw conflict('Read back the original destination.');
    const previous = d.observations.findLast((o) => o.target === v.target);
    if (
      previous &&
      destinationId(previous, d.page) === record &&
      previous.observedAt === v.observedAt &&
      previous.reference === v.reference &&
      previous.observation === v.observation
    )
      return { recorded: false, followUp: steps(d) };
    if (previous && previous.observedAt >= v.observedAt) throw conflict('Newer or conflicting evidence exists.');
    d.observations.push({
      target: v.target,
      record,
      observedAt: v.observedAt,
      observation: v.observation,
      reference: v.reference,
      by: principal.userId,
    });
    await tx
      .update(inboxItems)
      .set({ data: { ...d }, updatedAt: new Date() })
      .where(eq(inboxItems.id, row.id));
    await audit(tx, req, {
      module: 'missioncontrol',
      action: 'owner_question.readback',
      entity: 'inbox_item',
      entityId: row.id,
      after: { target: v.target, observation: v.observation },
    });
    return { recorded: true, followUp: steps(d) };
  });
}

export const prepareOwnerQuestion = protect(prepareOwnerQuestionImpl);
export const answerOwnerQuestion = protect(answerOwnerQuestionImpl);
export const ownerQuestionStatus = protect(ownerQuestionStatusImpl);
export const recordReadback = protect(recordReadbackImpl);
