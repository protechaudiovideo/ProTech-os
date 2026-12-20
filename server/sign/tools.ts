// Staff-only Sign metadata. Never load recipient identities, field values, signed files,
// delivery payloads, error messages, free-form audit details or signing credentials.
import { and, desc, eq, ilike, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ACTIVE_STATUSES, SIGN_STATUSES, signAudit, signDocuments as docs, signEmailJobs, signRecipients, signTemplates } from '@shared/schema';
import type { Db } from '../db';
import { notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { isActive, shownStatus } from './core';

const read = { module: 'sign', access: 'read', strictInput: true } as const;
const documentId = z.string().uuid();
const paging = {
  offset: z.number().int().min(0).max(2_000_000_000).optional(),
  limit: z.number().int().min(1).max(100).optional(),
};
function page<T>(rows: T[], offset: number, limit: number) {
  return { items: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
}

// Never echo a URL, email address or long opaque token pasted into a title or category.
// Search on the same projection, so a search cannot be used to guess hidden text.
function safeLabel(column: typeof docs.title | typeof signTemplates.name | typeof signTemplates.category) {
  return sql<string>`case when ${column} ~* '(@|://|www[.]|/sign/|[a-z0-9_-]{32,})' then '[redacted]' else left(${column}, 200) end`;
}
const title = safeLabel(docs.title);
const fields = {
  id: docs.id, title, status: docs.status, version: docs.version, pageCount: docs.pageCount,
  createdAt: docs.createdAt, updatedAt: docs.updatedAt, sentAt: docs.sentAt,
  expiresAt: docs.expiresAt, completedAt: docs.completedAt, lastReminderAt: docs.lastReminderAt,
};

const known = (value: string, values: readonly string[]) => values.includes(value) ? value : 'Other';
async function requireDocument(db: Db, id: string) {
  const [row] = await db.select({ id: docs.id }).from(docs).where(and(eq(docs.id, id), isNull(docs.deletedAt)));
  if (!row) throw notFound('Document not found.');
}

registerTool({
  ...read, name: 'sign_dashboard',
  description: 'Count active Sign records by displayed status, including expired agreements awaiting background processing. Use sign_list_documents for recent records.',
  input: {},
  async handler(_, { db }) {
    const rows = await db.select({ status: docs.status, expiresAt: docs.expiresAt }).from(docs).where(isNull(docs.deletedAt));
    const counts = { total: rows.length, awaiting: 0, completed: 0, drafts: 0, expired: 0, declined: 0, voided: 0 };
    for (const row of rows) {
      const status = shownStatus(row);
      if (isActive(status)) counts.awaiting++;
      if (status === 'Completed') counts.completed++;
      if (status === 'Draft') counts.drafts++;
      if (status === 'Expired') counts.expired++;
      if (status === 'Declined') counts.declined++;
      if (status === 'Voided') counts.voided++;
    }
    return counts;
  },
});

registerTool({
  ...read, name: 'sign_list_documents',
  description: 'Find Sign documents by title substring, displayed status or both, newest update first. Use the exact id for sign_get_document and sign_document_history.',
  input: { ...paging, q: z.string().trim().min(1).max(100).optional(), status: z.enum(SIGN_STATUSES).optional() },
  async handler({ q, status, offset = 0, limit = 25 }, { db }) {
    // Apply the same expiry rule as shownStatus before paging, even while the expiry job is pending.
    const effective = sql<string>`case when ${inArray(docs.status, [...ACTIVE_STATUSES])} and ${docs.expiresAt} <= now() then 'Expired' else ${docs.status} end`;
    const rows = await db.select({ ...fields, status: effective }).from(docs).where(and(
      isNull(docs.deletedAt), q ? ilike(title, '%' + q.replace(/[%_\\]/g, c => '\\' + c) + '%') : undefined,
      status ? eq(effective, status) : undefined,
    )).orderBy(desc(docs.updatedAt), desc(docs.id)).limit(limit + 1).offset(offset);
    return page(rows.map(row => ({ ...row, status: known(row.status, SIGN_STATUSES) })), offset, limit);
  },
});

registerTool({
  ...read, name: 'sign_get_document',
  description: 'Read one Sign document’s status, dates, page count, sequential signing setting and aggregate signing progress. Excludes recipient details, document content, links and signatures.',
  input: { documentId },
  async handler({ documentId }, { db }) {
    const [row] = await db.select({
      ...fields, sequential: docs.sequential,
      recipientCount: sql<number>`count(${signRecipients.id})::int`,
      signedCount: sql<number>`count(${signRecipients.id}) filter (where ${signRecipients.status} = 'Signed')::int`,
    }).from(docs).leftJoin(signRecipients, eq(docs.id, signRecipients.documentId))
      .where(and(eq(docs.id, documentId), isNull(docs.deletedAt))).groupBy(docs.id);
    if (!row) throw notFound('Document not found.');
    return { ...row, status: known(shownStatus(row), SIGN_STATUSES) };
  },
});

const events = [
  'Document uploaded', 'Draft saved', 'Document duplicated', 'Draft created from template', 'Sent',
  'Signing link issued', 'Reminder queued', 'Automatic reminder queued', 'Notices not queued', 'Viewed',
  'Verification code issued', 'Electronic signature consent', 'Signed', 'Completed', 'Voided', 'Declined', 'Expired',
];

registerTool({
  ...read, name: 'sign_document_history',
  description: 'Review one live Sign document’s audit events newest first. Only known event names, times and versions are shown. No actor, signer, reason, network identity or raw evidence.',
  input: { documentId, ...paging },
  async handler({ documentId, offset = 0, limit = 25 }, { db }) {
    await requireDocument(db, documentId);
    const rows = await db.select({ action: signAudit.action, createdAt: signAudit.createdAt, version: signAudit.version })
      .from(signAudit).innerJoin(docs, eq(signAudit.documentId, docs.id))
      .where(and(eq(docs.id, documentId), isNull(docs.deletedAt)))
      .orderBy(desc(signAudit.sequence)).limit(limit + 1).offset(offset);
    return page(rows.map(row => ({ ...row, action: known(row.action, events) })), offset, limit);
  },
});

registerTool({
  ...read, name: 'sign_email_events',
  description: 'Inspect notification delivery status and attempt counts for one live Sign document, newest first. No recipient, provider ID, message, error text or links. Does not send or retry.',
  input: { documentId, ...paging },
  async handler({ documentId, offset = 0, limit = 25 }, { db }) {
    await requireDocument(db, documentId);
    const rows = await db.select({
      kind: signEmailJobs.kind, status: signEmailJobs.status, attempts: signEmailJobs.attempts,
      createdAt: signEmailJobs.createdAt, updatedAt: signEmailJobs.updatedAt,
    }).from(signEmailJobs).innerJoin(docs, eq(signEmailJobs.documentId, docs.id))
      .where(and(eq(docs.id, documentId), isNull(docs.deletedAt)))
      .orderBy(desc(signEmailJobs.createdAt), desc(signEmailJobs.id)).limit(limit + 1).offset(offset);
    return page(rows.map(row => ({
      ...row, kind: known(row.kind, ['invitation', 'verification', 'completed', 'voided', 'declined']),
      status: known(row.status, ['Queued', 'Sent', 'Delivered', 'Failed', 'Bounced', 'Complained', 'Cancelled']),
    })), offset, limit);
  },
});

registerTool({
  ...read, name: 'sign_list_templates',
  description: 'List Sign template metadata newest first, including role and field counts. No form contents, recipients or files.',
  input: paging,
  async handler({ offset = 0, limit = 25 }, { db }) {
    const rows = await db.select({
      id: signTemplates.id, name: safeLabel(signTemplates.name), category: safeLabel(signTemplates.category), createdAt: signTemplates.createdAt,
      roleCount: sql<number>`jsonb_array_length(${signTemplates.data}->'recipients')`,
      fieldCount: sql<number>`jsonb_array_length(${signTemplates.data}->'fields')`,
    }).from(signTemplates).orderBy(desc(signTemplates.createdAt), desc(signTemplates.id)).limit(limit + 1).offset(offset);
    return page(rows, offset, limit);
  },
});
