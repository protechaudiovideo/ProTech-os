// Staff-only Sign. Never return recipient identities, field values, signed files,
// delivery payloads, error messages, free-form audit details or signing credentials.
import { and, asc, desc, eq, ilike, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ACTIVE_STATUSES, SIGN_STATUSES, signAudit, signContacts, signDocuments as docs, signEmailJobs, signRecipients, signTemplates } from '@shared/schema';
import type { Db } from '../db';
import { conflict, HttpError, notFound } from '../lib/http';
import { atLeast } from '@shared/modules';
import { hasScope } from '../access/middleware';
import { env } from '../env';
import { emailSender } from '../platform/email';
import { mayDeliver } from '../platform/delivery-controls';
import { checkDraft, sendDraft } from './delivery';
import { registerTool } from '../platform/mcp';
import { duplicate, fromTemplate, verifyIntegrity } from './drafts';
import { audit, hash, loadDocument, type Tx, isActive, shownStatus } from './core';
import { portalManaged } from './portal';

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
  id: docs.id, title, status: docs.status, version: docs.version, pageCount: docs.pageCount, portalManaged,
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
  description: 'Read one Sign document’s status, dates, page count, sequential signing setting and aggregate signing progress. If portalManaged, this is a proposal or change. Sent then means open for signing, without independent email evidence. Use the original client portal workflow. No independent invitations, links or copies. Excludes recipient details, document content, links and signatures.',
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

registerTool({
  ...read, name: 'sign_contact_summary',
  description: 'Count Sign address book entries by role. With documentId, count how many recipients match a saved email without disclosing contact details.',
  input: { documentId: documentId.optional() },
  async handler({ documentId }, { db }) {
    const [counts] = await db.select({
      total: sql<number>`count(*)::int`,
      clients: sql<number>`count(*) filter (where ${signContacts.role} = 'Client')::int`,
      employees: sql<number>`count(*) filter (where ${signContacts.role} = 'Employee')::int`,
      subcontractors: sql<number>`count(*) filter (where ${signContacts.role} = 'Subcontractor')::int`,
    }).from(signContacts);
    const summary = { ...counts, other: counts!.total - counts!.clients - counts!.employees - counts!.subcontractors };
    if (!documentId) return summary;
    await requireDocument(db, documentId);
    const [coverage] = await db.select({
      recipients: sql<number>`count(*)::int`,
      saved: sql<number>`count(${signContacts.id})::int`,
    }).from(signRecipients).leftJoin(signContacts, eq(signContacts.email, signRecipients.email))
      .where(eq(signRecipients.documentId, documentId));
    return { ...summary, coverage };
  },
});

// Sign's verification action also requires edit permission. Never pass driver or storage errors to MCP.
const edit = { ...read, access: 'write' } as const;
async function signAction<T>(db: Db, action: (tx: Tx) => Promise<T>) {
  try {
    return await db.transaction(action);
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) throw error;
    throw new HttpError(500, 'Sign action failed.');
  }
}

registerTool({
  ...edit, name: 'sign_verify_document',
  description: 'Check stored Sign PDF integrity, certificate when hashed, and audit chain. Requires Sign edit permission. Returns no files, hashes or links.',
  input: { documentId },
  async handler({ documentId }, { db }) {
    return signAction(db, async c => {
      const d = await loadDocument(c, documentId, true);
      await verifyIntegrity(c, d);
      return { documentId: d.id, version: d.version, pdf: d.finalKey ? 'final' : 'prepared',
        certificateChecked: Boolean(d.certificateKey && d.certificateHash), verified: true };
    });
  },
});

// The source row lock serializes retries. A deleted or since-sent copy must never trigger a replacement.
function draftId(operation: string, source: string, userId: string, requestId: string) {
  const h = hash(['sign', operation, source, userId, requestId.toLowerCase()].join(':'));
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
async function alreadyCreated(c: Tx, id: string) {
  const [row] = await c.select({ status: docs.status, deletedAt: docs.deletedAt }).from(docs).where(eq(docs.id, id));
  if (row && (row.deletedAt || row.status !== 'Draft')) throw conflict('This request already created a document that is no longer a draft.');
  return Boolean(row);
}
const requestId = z.string().uuid().describe('New UUID per intended draft. Reuse for retries of this operation on the same source.');

registerTool({
  ...edit, name: 'sign_duplicate_document',
  description: 'Create one unsent draft from a standalone Sign document, retaining recipients and field layout. Excludes portal-managed proposals and changes. Use the version from sign_get_document. No signatures, links or email are generated.',
  input: { documentId, expectedVersion: z.number().int().positive(), requestId },
  async handler({ documentId, expectedVersion, requestId }, { db, principal, req }) {
    return signAction(db, async c => {
      const source = await loadDocument(c, documentId, true);
      const id = draftId('duplicate', source.id, principal.userId, requestId);
      const reused = await alreadyCreated(c, id);
      if (!reused) {
        if (source.version !== expectedVersion) throw conflict('Document changed. Refresh before copying.');
        const copy = await duplicate(c, source, principal.userId, id);
        await audit(c, copy, 'Document duplicated', principal.email, req, source.id);
      }
      return { documentId: id, reused };
    });
  },
});

registerTool({
  ...edit, name: 'sign_create_from_template',
  description: 'Create an unsent Sign draft with unassigned recipients from a saved template id returned by sign_list_templates. No invitations or links are generated.',
  input: { templateId: z.string().uuid(), requestId },
  async handler({ templateId, requestId }, { db, principal, req }) {
    return signAction(db, async c => {
      const [t] = await c.select().from(signTemplates).where(eq(signTemplates.id, templateId)).for('update');
      if (!t) throw notFound('Template not found.');
      const id = draftId('template', t.id, principal.userId, requestId);
      const reused = await alreadyCreated(c, id);
      if (!reused) {
        const draft = await fromTemplate(c, t, principal.userId, id);
        await audit(c, draft, 'Draft created from template', principal.email, req, t.name);
      }
      return { documentId: id, reused };
    });
  },
});

const deliveryInput = {
  documentId, expectedVersion: z.number().int().positive(),
  expectedRecipients: z.array(z.string().trim().email().max(320)).min(1).max(100)
    .describe('Exact full list of intended signer emails from the authorized instruction, including later sequential signers. Never guess.'),
};

async function reviewedDraft(c: Tx, args: { documentId: string; expectedVersion: number; expectedRecipients: string[] }) {
  const d = await loadDocument(c, args.documentId, true);
  if (d.status !== 'Draft' || d.version !== args.expectedVersion) throw conflict('Refresh the draft and confirm its current version.');
  const recipients = await c.select().from(signRecipients).where(eq(signRecipients.documentId, d.id))
    .orderBy(asc(signRecipients.signingOrder), asc(signRecipients.id));
  const expected = [...args.expectedRecipients].sort();
  const actual = recipients.map(r => r.email).sort();
  if (expected.length !== actual.length || new Set(expected).size !== expected.length || expected.some((email, i) => email !== actual[i])) {
    throw conflict('The recipient list does not match this draft.');
  }
  if (!env().APP_URL?.startsWith('https://')) throw conflict('Set the secure app address before queuing invitations.');
  if (!emailSender()) throw conflict('Email delivery is disabled.');
  for (const r of recipients) {
    if (!await mayDeliver(c, 'sign', r.email)) throw conflict('Delivery controls do not allow this invitation.');
  }
  return { d, recipients };
}

for (const send of [false, true]) {
  registerTool({
    ...edit, name: send ? 'sign_send_document' : 'sign_review_delivery',
    permitted: p => atLeast(p.access.crm ?? 'none', 'edit') && hasScope(p, 'crm', 'edit'),
    description: send
      ? 'Queue signature invitations for a reviewed standalone draft ONLY when explicitly instructed to send this version to every listed recipient. Excludes portal-managed proposals and changes. Never use for a test. Requires Sign and CRM write. Recheck status with sign_get_document before retrying. No signing links returned.'
      : 'Validate a draft version, exact signer email list, signature fields, PDF and delivery controls without queuing invitations. Requires Sign and CRM write. Does not authorize sending.',
    input: { ...deliveryInput, confirmSend: send ? z.literal(true) : z.literal(false) },
    handler: (args, { db, req }) => signAction(db, async c => {
      const { d, recipients } = await reviewedDraft(c, args);
      if (send) await sendDraft(c, d, recipients, req);
      else await checkDraft(c, d, recipients);
      return { documentId: d.id, version: d.version, recipientCount: recipients.length, sequential: d.sequential,
        queued: send, initialInvitations: recipients.filter(r => !d.sequential || r.signingOrder === recipients[0]!.signingOrder).length };
    }),
  });
}
