import type { Request } from 'express';
import { and, count, eq, gte, sql } from 'drizzle-orm';
import type { EngineeringAllowance } from '@shared/engineering';
import {
  engineeringReviews as reviews,
  engineeringRuns as runs,
  engineeringSettings as settings,
} from '@shared/schema/engineering';
import { currentPrincipal } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { conflict, forbidden } from '../lib/http';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { currentMonth, environment, month } from './settings';

export async function extraAttempts(db: Db) {
  const [extras] = await db
    .select({ used: count() })
    .from(runs)
    .where(and(eq(runs.environment, environment()), eq(runs.extra, true), gte(runs.startedAt, month())));
  return extras.used;
}

// The status tool counts the same outstanding decisions without reading titles.
export const pendingExtras = () => sql`
    from core.engineering_reviews r join proposals.quotes q on q.tenant_id=r.tenant_id and q.id=r.quote_id
    where r.tenant_id=${PROTECH_TENANT} and r.allowance_environment=${environment()}
      and r.allowance_month=${currentMonth} and r.allowance_status='pending' and r.status='local'`;

export async function allowance(db: Db, userId: string): Promise<EngineeringAllowance> {
  const [row] = await db.select({ id: settings.approverId }).from(settings).where(eq(settings.environment, environment()));
  const owner = !row?.id || row.id === userId;
  const extraUsed = await extraAttempts(db);
  const { rows } =
    owner && row?.id
      ? await db.execute<{ id: string; title: string; requestedAt: Date }>(sql`
    select r.revision as id, concat(q.number, ' v', q.version, ' · ', q.content::jsonb->>'title') as title,
      r.allowance_requested_at as "requestedAt"
    ${pendingExtras()}
    order by r.allowance_requested_at
  `)
      : { rows: [] };
  return {
    owner,
    extraUsed,
    pending: rows.map((r) => ({ ...r, requestedAt: new Date(r.requestedAt).toISOString() })),
  };
}

export async function decide(db: Db, req: Request, revision: string, approve: boolean) {
  const p = currentPrincipal(req);
  return db.transaction(async (tx) => {
    const [cfg] = await tx.select().from(settings).where(eq(settings.environment, environment())).for('update');
    if (!p.isAdmin || p.via !== 'session' || cfg?.approverId !== p.userId) throw forbidden();
    if (approve && !cfg.enabled) throw conflict('Online research is paused.');
    const [row] = await tx
      .update(reviews)
      .set({
        allowanceStatus: approve ? 'approved' : 'declined',
        ...(approve ? { status: 'queued' as const, nextCheck: new Date(), checkedAt: new Date(), automaticRun: false } : {}),
      })
      .where(
        and(
          eq(reviews.tenantId, PROTECH_TENANT),
          eq(reviews.revision, revision),
          eq(reviews.status, 'local'),
          eq(reviews.allowanceStatus, 'pending'),
          eq(reviews.allowanceEnvironment, environment()),
          eq(reviews.allowanceMonth, currentMonth),
        ),
      )
      .returning({ id: reviews.id, quoteId: reviews.quoteId });
    if (!row) throw conflict('This request was already decided, changed, or expired. Refresh Engineering.');
    await audit(tx, req, {
      module: 'proposals',
      entity: 'proposal',
      entityId: row.quoteId,
      action: approve ? 'engineering.extra.approved' : 'engineering.extra.declined',
      after: { revision },
    });
    return row.id;
  });
}
