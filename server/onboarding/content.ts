// Content: what a trainee sees for a step (answer keys stripped), the Training Library (published only), and for
// managers the content list, a preview as a technician sees it, review and separate owner approval,
// a text revision with optional reassignment, retire, and policies (publishing a policy's text is what
// unblocks its acknowledgment). Financial and HR terms need an explicit confirmation before publishing (Launchpad
// decision 16).
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  onbContentItems, onbContentVersions, onbDocumentVersions, onbDocuments, onbQuestions, type OnbContentBlock, type OnbSimulationStep,
} from '@shared/schema';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { assertManage, assertOwner, canApproveAsOwner, looksSecret, onbAudit, safeHttpUrl, type Actor, type Conn } from './common';
import { attachPublishedContent, reassignContent } from './enrollment';
import { questionsForTrainee, attemptsFor } from './quiz';
import { isDone, loadOwnTask } from './tasks';
import { photoGuidance, photoLine, photoQuestions, starter } from './photo-guidance';

const SENSITIVE = [
  /dealer\s+cost/i, /\bmargins?\b/i, /\bmark-?ups?\b/i, /\bprofit/i, /\bsalar(y|ies)\b/i, /\bpay\s*rates?\b/i, /\bwages?\b/i,
  /\bdeposits?\b/i, /\bbank\b/i, /routing\s+number/i, /social\s+security|\bSSN\b/i, /quickbooks/i, /\brevenue\b/i, /\bunit\s+cost/i,
];

export function sensitiveHits(text: string): string[] {
  return SENSITIVE.filter((re) => re.test(text)).map((re) => re.source.replace(/\\[bs]\+?|\?|\(|\)|\|/g, ' ').replace(/\s+/g, ' ').trim());
}

export const safeText = (text: string) => !looksSecret(text) && !sensitiveHits(text).length &&
  !/\b(payroll|accommodations?|benefits|HR|tax forms?|medical|direct deposit|W-?[249]|I-?9)\b/i.test(text);

export function versionText(v: { title: string; summary: string | null; whyItMatters: string | null; blocks: OnbContentBlock[]; steps: OnbSimulationStep[] }, qs: { prompt: string; scenario: string | null; explanation: string; options: { text: string }[] }[]) {
  return [v.title, v.summary, v.whyItMatters, ...v.blocks.map((b) => JSON.stringify(b)), ...v.steps.map((s) => JSON.stringify(s)),
    ...qs.map((q) => [q.scenario, q.prompt, q.explanation, ...q.options.map((o) => o.text)].join(' '))].join('\n');
}

const reviewFields = {
  ownerApproved: onbContentVersions.ownerApproved,
  ownerApprovedAt: onbContentVersions.ownerApprovedAt,
  reviewedAt: onbContentVersions.reviewedAt,
};

// The database requires an identified owner and a prior review for every new signature.
// Preserve historical flags without treating a manager's review as owner approval.
function approval(v: Pick<typeof onbContentVersions.$inferSelect, keyof typeof reviewFields>) {
  const ownerApproved = !!(v.ownerApprovedAt && v.reviewedAt);
  return {
    ownerApproved, legacyUnverified: !!v.ownerApproved && !ownerApproved,
    reviewedAt: v.reviewedAt?.toISOString() ?? null, ownerApprovedAt: v.ownerApprovedAt?.toISOString() ?? null,
  };
}

function publicVersion(cv: typeof onbContentVersions.$inferSelect) {
  return {
    id: cv.id, version: cv.version, title: cv.title, summary: cv.summary, whyItMatters: cv.whyItMatters, estimatedMinutes: cv.estimatedMinutes,
    blocks: cv.blocks, steps: cv.steps.map(({ answerKey: _omit, ...rest }) => rest), rubric: cv.rubric, passMark: cv.passMark,
    ...approval(cv), publishedAt: cv.publishedAt?.toISOString() ?? null,
  };
}

/** A trainee's own step with its content, as they may see it. */
export async function stepForTrainee(db: Db, actor: Actor, taskId: string) {
  const t = await loadOwnTask(db, actor, taskId);
  const [cv] = t.contentVersionId ? await db.select().from(onbContentVersions).where(eq(onbContentVersions.id, t.contentVersionId)) : [];
  const questions = cv && ['quiz', 'scenario', 'guide'].includes(t.kind) ? await questionsForTrainee(db, cv.id) : [];
  const attempts = ['quiz', 'scenario', 'guide'].includes(t.kind) ? await attemptsFor(db, actor.userId, t.id) : [];
  let policy = null;
  if (t.kind === 'acknowledgment' && t.documentId) {
    const [d] = await db.select({ doc: onbDocuments, v: onbDocumentVersions }).from(onbDocuments)
      .innerJoin(onbDocumentVersions, and(eq(onbDocumentVersions.documentId, onbDocuments.id), eq(onbDocumentVersions.status, 'published')))
      .where(eq(onbDocuments.id, t.documentId));
    if (d) policy = { title: d.doc.title, body: d.v.placeholder ? null : d.v.body, version: d.v.version, placeholder: d.v.placeholder };
  }
  return {
    content: cv ? publicVersion(isDone(t.status) ? cv : photoGuidance(cv)) : null,
    questions: cv && !isDone(t.status) && starter(cv) ? photoQuestions(questions) : questions,
    attempts: attempts.map((a) => ({ ...a, at: a.at.toISOString() })),
    progress: { data: t.progressData, version: t.version },
    policy,
  };
}

export async function libraryItems(db: Db, q?: string) {
  const term = q?.trim().slice(0, 80);
  const rows = await db
    .select({ itemId: onbContentItems.id, kind: onbContentItems.kind, topic: onbContentItems.topic, title: onbContentVersions.title, summary: onbContentVersions.summary, minutes: onbContentVersions.estimatedMinutes, ...reviewFields,
      version: onbContentVersions.version, publishedByName: onbContentVersions.publishedByName })
    .from(onbContentItems)
    .innerJoin(onbContentVersions, and(eq(onbContentVersions.contentItemId, onbContentItems.id), eq(onbContentVersions.status, 'published')))
    .where(and(eq(onbContentItems.inLibrary, true), inArray(onbContentItems.kind, ['lesson', 'scenario', 'quiz']),
      term ? or(ilike(onbContentVersions.title, `%${term}%`), ilike(onbContentVersions.summary, `%${term}%`), ilike(onbContentItems.topic, `%${term}%`)) : sql`true`))
    .orderBy(onbContentItems.topic, onbContentVersions.title);
  return rows.map(({ version, publishedByName, ...row }) => ({
    ...row, version, ...approval(row), summary: row.summary && starter({ version, publishedByName, ownerApproved: row.ownerApproved, status: 'published' })
      ? photoLine(row.summary) : row.summary,
  }));
}

export async function libraryItem(db: Db, itemId: string) {
  const [row] = await db.select({ item: onbContentItems, v: onbContentVersions }).from(onbContentItems)
    .innerJoin(onbContentVersions, and(eq(onbContentVersions.contentItemId, onbContentItems.id), eq(onbContentVersions.status, 'published')))
    .where(and(eq(onbContentItems.id, itemId), eq(onbContentItems.inLibrary, true)));
  if (!row) throw notFound();
  return { kind: row.item.kind, topic: row.item.topic, ...publicVersion(photoGuidance(row.v)) };
}

// ---------------------------------------------------------------- managers

export async function listContent(db: Db, actor: Actor) {
  assertManage(actor);
  const items = await db.select().from(onbContentItems).orderBy(onbContentItems.topic, onbContentItems.key);
  const versions = items.length
    ? await db.select({ id: onbContentVersions.id, itemId: onbContentVersions.contentItemId, version: onbContentVersions.version, status: onbContentVersions.status, title: onbContentVersions.title, ...reviewFields })
      .from(onbContentVersions).where(inArray(onbContentVersions.contentItemId, items.map((i) => i.id))).orderBy(desc(onbContentVersions.version))
    : [];
  return items.map((i) => {
    const vs = versions.filter((v) => v.itemId === i.id);
    const published = vs.find((v) => v.status === 'published') ?? null;
    return { id: i.id, key: i.key, kind: i.kind, topic: i.topic, title: published?.title ?? vs[0]?.title ?? i.key, version: published?.version ?? null, published: !!published, ...(published ? approval(published) : { ownerApproved: false, legacyUnverified: false, reviewedAt: null, ownerApprovedAt: null }), publishedVersionId: published?.id ?? null };
  });
}

/** A version exactly as a technician sees it (answer keys removed), plus the answer key for the manager. */
export async function previewContent(db: Db, actor: Actor, itemId: string) {
  assertManage(actor);
  const [item] = await db.select().from(onbContentItems).where(eq(onbContentItems.id, itemId));
  if (!item) throw notFound();
  const versions = await db.select().from(onbContentVersions).where(eq(onbContentVersions.contentItemId, itemId)).orderBy(desc(onbContentVersions.version));
  const v = versions.find((x) => x.status === 'published') ?? versions[0];
  if (!v) throw notFound();
  const qs = await db.select().from(onbQuestions).where(eq(onbQuestions.contentVersionId, v.id)).orderBy(onbQuestions.sortOrder);
  const shown = starter(v) ? photoQuestions(qs) : qs;
  return {
    item: { id: item.id, key: item.key, kind: item.kind, topic: item.topic },
    canApprove: await canApproveAsOwner(db, actor),
    version: { ...publicVersion(photoGuidance(v)), status: v.status, reviewedByName: v.reviewedByName, ownerApprovedByName: v.ownerApprovedByName, sources: v.sources, changeNote: v.changeNote },
    questions: shown.map((q) => ({ id: q.id, scenario: q.scenario, prompt: q.prompt, options: q.options, correctOptionIds: q.correctOptionIds, explanation: q.explanation, critical: q.critical })),
    history: versions.map((x) => ({ ...approval(x), reviewedByName: x.reviewedByName, ownerApprovedByName: x.ownerApprovedByName, id: x.id, version: x.version, status: x.status, publishedAt: x.publishedAt?.toISOString() ?? null, changeNote: x.changeNote })),
  };
}

export const versionDecisionSchema = z.strictObject({ versionId: z.string().uuid() });

/** Serialize decisions with publication and retirement. Retrying an identical action preserves its first evidence. */
async function decideTraining(db: Db, actor: Actor, itemId: string, versionId: string, approve: boolean) {
  assertManage(actor);
  if (approve) await assertOwner(db, actor);
  return db.transaction(async tx => {
    const [v] = await tx.select().from(onbContentVersions).where(and(
      eq(onbContentVersions.contentItemId, itemId), eq(onbContentVersions.id, versionId), eq(onbContentVersions.status, 'published'),
    )).for('update');
    if (!v) throw conflict('The published version changed. Open it again before deciding.', 'stale_version');
    if (approve && !v.reviewedAt) throw conflict('Review this version before approving it.', 'review_required');
    if (approve ? approval(v).ownerApproved : v.reviewedAt) return;
    const now = new Date();
    const changes = approve
      ? { ownerApprovedAt: now, ownerApprovedById: actor.userId, ownerApprovedByName: actor.name }
      : { reviewedAt: now, reviewedByName: actor.name };
    await tx.update(onbContentVersions).set({ ...changes, updatedAt: now }).where(eq(onbContentVersions.id, v.id));
    await onbAudit(tx, actor, approve ? 'content.owner_approved' : 'content.reviewed',
      { type: 'content_version', id: v.id }, { reason: `${v.title} · Version ${v.version}`, data: { itemId, version: v.version, legacyUnverified: approval(v).legacyUnverified } });
  });
}

export const markReviewed = (db: Db, actor: Actor, itemId: string, versionId: string) =>
  decideTraining(db, actor, itemId, versionId, false);
export const approveTraining = (db: Db, actor: Actor, itemId: string, versionId: string) =>
  decideTraining(db, actor, itemId, versionId, true);

const blockSchema: z.ZodType<OnbContentBlock> = z.union([
  z.object({ type: z.literal('text'), md: z.string().max(20_000) }),
  z.object({ type: z.literal('callout'), tone: z.enum(['info', 'warning', 'safety', 'training']), md: z.string().max(5000) }),
  z.object({ type: z.literal('checklist'), items: z.array(z.object({ id: z.string().min(1).max(60), text: z.string().trim().min(1).max(300) })).max(30) }),
  z.object({ type: z.literal('video'), url: z.string().max(500), title: z.string().max(200), captionsUrl: z.string().max(500).nullable().optional(), transcript: z.string().max(20_000).nullable().optional() }),
  z.object({ type: z.literal('link'), url: z.string().max(500), label: z.string().max(200) }),
  z.object({ type: z.literal('image'), url: z.string().max(500), alt: z.string().max(300), caption: z.string().max(300).optional() }),
  z.object({ type: z.literal('steps'), items: z.array(z.object({ title: z.string().max(200), md: z.string().max(5000) })).max(30) }),
]);

export const revisionSchema = z.strictObject({
  versionId: z.string().uuid(),
  title: z.string().trim().min(3).max(140),
  summary: z.string().trim().max(500).nullable(),
  whyItMatters: z.string().trim().max(1000).nullable(),
  estimatedMinutes: z.number().int().min(1).max(480),
  blocks: z.array(blockSchema).max(60),
  changeNote: z.string().trim().min(3, 'Say what changed.').max(300),
  reassign: z.boolean().default(false),
  confirmSensitive: z.boolean().default(false),
});

export const revisionCheckSchema = revisionSchema.omit({ reassign: true, confirmSensitive: true, versionId: true });

// Both paths must validate the carried-forward questions and steps. Only publication
// needs the underlying records, and no draft or answer material leaves the preflight.
async function revisionContext(db: Db, actor: Actor, itemId: string, input: z.infer<typeof revisionCheckSchema>) {
  assertManage(actor);
  const [item] = await db.select().from(onbContentItems).where(eq(onbContentItems.id, itemId));
  if (!item) throw notFound();
  for (const b of input.blocks) {
    if ((b.type === 'video' || b.type === 'link' || b.type === 'image') && !safeHttpUrl(b.url)) throw badRequest(`A ${b.type} needs a link that starts with https://`);
  }
  const [prev] = await db.select().from(onbContentVersions).where(eq(onbContentVersions.contentItemId, itemId)).orderBy(desc(onbContentVersions.version)).limit(1);
  const prevQs = prev ? await db.select().from(onbQuestions).where(eq(onbQuestions.contentVersionId, prev.id)).orderBy(onbQuestions.sortOrder) : [];
  const draft = { title: input.title, summary: input.summary, whyItMatters: input.whyItMatters, blocks: input.blocks, steps: prev?.steps ?? [] };
  const hits = sensitiveHits(versionText(draft, prevQs));
  return { item, prev, prevQs, hits };
}

export async function checkRevision(db: Db, actor: Actor, itemId: string, input: z.infer<typeof revisionCheckSchema>) {
  const { prev, hits } = await revisionContext(db, actor, itemId, input);
  return { itemId, basedOnVersion: prev?.version ?? null, blockCount: input.blocks.length,
    estimatedMinutes: input.estimatedMinutes, requiresSensitiveReview: hits.length > 0 };
}

/**
 * Publish a text revision of an item (questions, rubric and practice-day steps carry over unchanged). Existing steps
 * keep the version they were assigned unless `reassign`: then active people get a fresh step and the old one keeps
 * its evidence.
 */
export async function publishRevision(db: Db, actor: Actor, itemId: string, input: z.infer<typeof revisionSchema>) {
  const { item, prev, prevQs, hits } = await revisionContext(db, actor, itemId, input);
  if (hits.length && !input.confirmSensitive) throw conflict(`Possible financial or HR terms (${[...new Set(hits)].join(', ')}). Confirm this was written for technicians, or take them out.`, 'sensitive');
  return db.transaction(async (tx) => {
    const [current] = await tx.select({ id: onbContentVersions.id }).from(onbContentVersions)
      .where(and(eq(onbContentVersions.contentItemId, itemId), eq(onbContentVersions.status, 'published'))).for('update');
    if (!current || current.id !== input.versionId || current.id !== prev?.id) {
      throw conflict('The published version changed. Reopen it and check your edits.', 'stale_version');
    }
    const [v] = await tx.insert(onbContentVersions).values({
      contentItemId: itemId, version: (prev?.version ?? 0) + 1, status: 'draft', title: input.title, summary: input.summary, whyItMatters: input.whyItMatters,
      estimatedMinutes: input.estimatedMinutes, blocks: input.blocks, passMark: prev?.passMark ?? 80, rubric: prev?.rubric ?? [], steps: prev?.steps ?? [],
      sources: prev?.sources ?? [], changeNote: input.changeNote,
    }).returning();
    if (prevQs.length) {
      await tx.insert(onbQuestions).values(prevQs.map(({ id: _id, contentVersionId: _cv, ...q }) => ({ ...q, contentVersionId: v!.id })));
    }
    await tx.update(onbContentVersions).set({ status: 'retired', retiredAt: new Date() }).where(and(eq(onbContentVersions.contentItemId, itemId), eq(onbContentVersions.status, 'published')));
    await tx.update(onbContentVersions).set({
      status: 'published', publishedAt: new Date(), publishedByName: actor.name, updatedAt: new Date(),
    }).where(eq(onbContentVersions.id, v!.id));
    await attachPublishedContent(tx, itemId, v!.id);
    const reassigned = input.reassign ? await reassignContent(tx, itemId, v!.id) : 0;
    await onbAudit(tx, actor, 'content.published', { type: 'content_version', id: v!.id }, { data: { item: item.key, version: v!.version, reassigned, sensitiveConfirmed: hits.length ? hits : undefined } });
    return { versionId: v!.id, version: v!.version, reassigned };
  });
}

export async function retireItem(db: Db, actor: Actor, itemId: string) {
  assertManage(actor);
  const r = await db.update(onbContentVersions).set({ status: 'retired', retiredAt: new Date() }).where(and(eq(onbContentVersions.contentItemId, itemId), eq(onbContentVersions.status, 'published'))).returning({ id: onbContentVersions.id });
  if (!r.length) throw conflict('Nothing published to retire.');
  await onbAudit(db, actor, 'content.retired', { type: 'content_item', id: itemId });
}

// ---------------------------------------------------------------- policies

export async function listPolicies(db: Conn) {
  const docs = await db.select().from(onbDocuments).orderBy(onbDocuments.title);
  const versions = docs.length ? await db.select().from(onbDocumentVersions).where(and(inArray(onbDocumentVersions.documentId, docs.map((d) => d.id)), eq(onbDocumentVersions.status, 'published'))) : [];
  return docs.map((d) => {
    const v = versions.find((x) => x.documentId === d.id);
    return { id: d.id, key: d.key, title: d.title, appliesTo: d.appliesTo, version: v?.version ?? null, placeholder: v?.placeholder ?? true, body: v && !v.placeholder ? v.body : null, publishedByName: v?.publishedByName ?? null, publishedAt: v?.publishedAt?.toISOString() ?? null };
  });
}

/** Publish a policy's approved text. The acknowledgment steps that waited on it open; earlier acknowledgments stay on their version. */
export async function publishPolicy(db: Db, actor: Actor, documentId: string, body: string) {
  assertManage(actor);
  if (body.trim().length < 40) throw badRequest('Paste the approved policy text (a few sentences at least).');
  const [d] = await db.select().from(onbDocuments).where(eq(onbDocuments.id, documentId));
  if (!d) throw notFound();
  const [last] = await db.select({ version: onbDocumentVersions.version }).from(onbDocumentVersions).where(eq(onbDocumentVersions.documentId, documentId)).orderBy(desc(onbDocumentVersions.version)).limit(1);
  await db.transaction(async (tx) => {
    await tx.update(onbDocumentVersions).set({ status: 'retired' }).where(and(eq(onbDocumentVersions.documentId, documentId), eq(onbDocumentVersions.status, 'published')));
    const [v] = await tx.insert(onbDocumentVersions).values({ documentId, version: (last?.version ?? 0) + 1, status: 'published', body: body.trim(), placeholder: false, publishedAt: new Date(), publishedByName: actor.name }).returning();
    await onbAudit(tx, actor, 'policy.published', { type: 'document_version', id: v!.id }, { data: { document: d.key, version: v!.version } });
  });
}
