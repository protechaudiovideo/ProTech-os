import { and, desc, eq, ilike, inArray, isNotNull, or } from 'drizzle-orm';
import { z } from 'zod';
import { customers, matchReviews } from '@shared/schema';
import type { Principal } from '../access/permissions';
import { hasScope } from '../access/middleware';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { conflict, notFound } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { customerLinkStatus } from './links';
import { finishReview, restoreCustomer } from './review-actions';
import { visibleCustomer } from './visible';

// requireModule('crm', 'manage') needs write scope even on the app's GET /reviews.
const manage = { module: 'crm', strictInput: true, permitted: (p: Principal) => p.access.crm === 'manage' && hasScope(p, 'crm', 'manage') };
const id = z.string().uuid();
const page = { limit: z.number().int().min(1).max(25).default(10), offset: z.number().int().min(0).max(100000).default(0) };
const match = and(eq(matchReviews.source, 'possible-duplicate'), eq(matchReviews.reason, 'possible_duplicate'));
const reviewFields = { id: matchReviews.id, status: matchReviews.status, outcome: matchReviews.outcome, createdAt: matchReviews.createdAt,
  resolvedAt: matchReviews.resolvedAt, details: matchReviews.details };
const candidate = { id: customers.id, name: customers.displayName, number: customers.number, mergedIntoId: customers.mergedIntoId,
  removedAt: customers.removedAt, updatedAt: customers.updatedAt };
const members = z.object({ customerIds: z.array(id).min(2).max(100), kind: z.enum(['email', 'phone']).optional() });

async function duplicateDetails(db: Db, rows: Pick<typeof matchReviews.$inferSelect, keyof typeof reviewFields>[], lock = false) {
  const groups = rows.map(row => members.safeParse(row.details).data);
  const ids = [...new Set(groups.flatMap(g => g?.customerIds ?? []))];
  const people = db.select({ ...candidate, email: customers.email, phone: customers.phone, mobile: customers.mobile })
    .from(customers).where(inArray(customers.id, ids)).orderBy(customers.id);
  const records = ids.length ? await (lock ? people.for('share') : people) : [];
  const byId = new Map(records.map(r => [r.id, r]));
  return rows.map(({ details: _private, ...row }, index) => {
    const group = groups[index];
    const ids = group?.customerIds ?? [];
    const candidates = ids.flatMap(key => byId.get(key) ?? []);
    const complete = candidates.length >= 2 && candidates.length === ids.length && new Set(ids).size === ids.length;
    const version = complete && row.status === 'pending' ? sha256(JSON.stringify([row.id, group?.kind, candidates])) : null;
    return { ...row, matchBy: group?.kind ?? null, candidates, version };
  });
}

registerTool({
  ...manage, name: 'crm_duplicate_reviews', access: 'read',
  description: 'Review possible duplicate customers only. CRM manage and crm:write required. Defaults to pending. An exact reviewId searches all statuses unless status is given. No import payloads or job-link reviews.',
  input: { ...page, reviewId: id.optional(), status: z.enum(['pending', 'resolved', 'dismissed', 'all']).optional() },
  async handler({ reviewId, status, limit, offset }, { db }) {
    const filter = status ?? (reviewId ? 'all' : 'pending');
    const rows = await db.select(reviewFields).from(matchReviews).where(and(match,
      reviewId ? eq(matchReviews.id, reviewId) : undefined, filter === 'all' ? undefined : eq(matchReviews.status, filter)))
      .orderBy(desc(matchReviews.createdAt), matchReviews.id).limit(limit + 1).offset(offset);
    return { items: await duplicateDetails(db, rows.slice(0, limit)), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  ...manage, name: 'crm_decide_duplicate', access: 'write',
  description: 'Mark a pending duplicate review as different people, or dismiss it without a finding. Use the current version from crm_duplicate_reviews and verify by reviewId. Never merges or hides customers.',
  input: { reviewId: id, expectedVersion: z.string().regex(/^[0-9a-f]{64}$/), decision: z.enum(['different', 'dismissed']) },
  async handler({ reviewId, expectedVersion, decision }, { db, req }) {
    return db.transaction(async tx => {
      const [row] = await tx.select(reviewFields).from(matchReviews).where(and(match, eq(matchReviews.id, reviewId))).for('update');
      if (!row) throw notFound();
      if (row.status !== 'pending') throw conflict('Already handled. Read crm_duplicate_reviews by reviewId.');
      const [current] = await duplicateDetails(tx, [row], true);
      if (current.version !== expectedVersion) throw conflict('Candidates changed. Read crm_duplicate_reviews again.');
      await finishReview(tx, req, reviewId, decision, null, { decision });
      return { reviewId, status: decision === 'dismissed' ? 'dismissed' : 'resolved', decision };
    });
  },
});

registerTool({
  ...manage, name: 'crm_hidden_customers', access: 'read',
  description: 'Find removed or merged customer records by name, number or exact ID before restoring visibility. CRM manage and crm:write required.',
  input: { ...page, customerId: id.optional(), query: z.string().trim().min(1).max(100).optional() },
  async handler({ customerId, query, limit, offset }, { db }) {
    const pattern = query ? '%' + query.replace(/[%_\\]/g, c => '\\' + c) + '%' : undefined;
    const rows = await db.select(candidate).from(customers).where(and(or(isNotNull(customers.removedAt), isNotNull(customers.mergedIntoId)),
      customerId ? eq(customers.id, customerId) : undefined, pattern ? or(ilike(customers.displayName, pattern), ilike(customers.number, pattern)) : undefined))
      .orderBy(desc(customers.updatedAt), customers.id).limit(limit + 1).offset(offset);
    return { items: rows.slice(0, limit), nextOffset: rows.length > limit ? offset + limit : null };
  },
});

registerTool({
  ...manage, name: 'crm_restore_customer', access: 'write',
  description: 'Restore a hidden customer using updatedAt from crm_hidden_customers. Verify with crm_get_customer. Restores visibility only. Does not move previously merged jobs, history or leads back or reactivate revoked links.',
  input: { customerId: id, expectedUpdatedAt: z.string().datetime({ offset: true }) },
  handler: ({ customerId, expectedUpdatedAt }, { db, req }) => restoreCustomer(db, req, customerId, expectedUpdatedAt),
});

registerTool({
  name: 'crm_customer_link_status', module: 'crm', access: 'read', strictInput: true,
  description: 'Check whether a visible customer has an active private customer link and when it was created. Only the signed-in owner can replace a link that opens a pending sales proposal. Does not reveal the link or issue, replace, revoke or send it.',
  input: { customerId: id },
  async handler({ customerId }, { db }) {
    const [row] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.id, customerId), visibleCustomer()));
    if (!row) throw notFound();
    return { customerId, ...await customerLinkStatus(db, customerId) };
  },
});
