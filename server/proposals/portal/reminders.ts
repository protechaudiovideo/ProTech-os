// Existing reminder settings may still request an internal check. They never authorize delivery.
// Record a held review only. A confirmed conversation on Today owns the cadence from that point.
// Signed changes and invoice notices have their own workflows.
import { and, desc, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { clientDocuments, clientSends } from '@shared/schema';
import { easternDate } from '@shared/today';
import type { Db } from '../../db';
import { PROTECH_TENANT } from '../services/tenants';
import { timeline, updateDocument } from './documents';
import { getPortalSettings } from './settings';

export async function runReminders(db: Db, now = new Date()): Promise<{ off?: true; reminded: number; skipped: number }> {
  const settings = await getPortalSettings(db);
  if (settings.remindAfterDays == null || settings.remindAfterDays < 1) return { off: true, reminded: 0, skipped: 0 };
  const cutoff = new Date(now.getTime() - settings.remindAfterDays * 86_400_000);
  const due = and(
    isNotNull(clientDocuments.firstSentAt), isNull(clientDocuments.signedAt),
    isNull(clientDocuments.acceptedAt), isNull(clientDocuments.declinedAt),
    lt(clientDocuments.remindersSent, settings.remindMax),
    or(and(isNull(clientDocuments.lastReminderAt), lt(clientDocuments.lastSentAt, cutoff)), lt(clientDocuments.lastReminderAt, cutoff)),
  );
  const ids = await db.select({ id: clientDocuments.id }).from(clientDocuments).where(due);
  let reminded = 0;
  for (const { id } of ids) {
    const recorded = await db.transaction(async tx => {
      const [doc] = await tx.select().from(clientDocuments)
        .where(and(eq(clientDocuments.id, id), due)).for('update', { skipLocked: true });
      if (!doc || doc.kind !== 'proposal') return false;
      const open = await tx.execute(sql`
        select 1 from proposals.quotes q where q.id=${doc.refId} and q.tenant_id=${PROTECH_TENANT}
          and q.status='presented' and q.expires_on>=${easternDate(now)}
          and q.dtools_id is null and q.source<>'dtools'
          and exists (select 1 from proposals.publications p where p.quote_id=q.id and p.tenant_id=q.tenant_id and p.shared_at is not null)
          and not exists (select 1 from core.proposal_conversations c where c.quote_id=q.id)
          and not exists (select 1 from core.engineering_pending_tests t where t.quote_id=q.id and t.critical)
          and not exists (select 1 from proposals.quotes other where other.tenant_id=q.tenant_id
            and other.opportunity_id=q.opportunity_id
            and (other.status='accepted' or (other.status='presented' and other.version>q.version)))
        limit 1`);
      if (!open.rows.length) return false;
      const [last] = await tx.select({ channel:clientSends.channel }).from(clientSends)
        .where(and(eq(clientSends.documentId, id), eq(clientSends.reminder, false), sql`${clientSends.channel} in ('email','sms')`))
        .orderBy(desc(clientSends.createdAt)).limit(1);
      if (!last) return false;
      await tx.insert(clientSends).values({
        documentId:id, jobId:doc.jobId, channel:last.channel, reminder:true, status:'held',
        detail:'Check the next conversation on Today. Only the owner can approve a sales follow-up.',
      });
      const n = doc.remindersSent + 1;
      const updated = await updateDocument(tx, id, { remindersSent: n, lastReminderAt: now });
      await timeline(tx, updated, `reminder:${n}`, 'Follow-up review held for the owner. No message was sent.');
      return true;
    });
    if (recorded) reminded++;
  }
  return { reminded, skipped: ids.length - reminded };
}
