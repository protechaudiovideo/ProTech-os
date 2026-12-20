// Reminders (CLP-015): off by default. With "remind after N days" set, a proposal or change order the client has not
// accepted (opened or not) gets a short reminder N days after it was sent or last reminded, at most "remind max"
// times, to the same people by the same channels. Held exactly like a first send while the switches are off.
import { and, desc, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { clientDocuments, clientSends, type ClientDocument } from '@shared/schema';
import type { Db } from '../../db';
import { loadChangeOrder } from '../../lifecycle/change-orders';
import { os } from '../os/context';
import { timeline, updateDocument } from './documents';
import { sendEmail, sendText } from './outbound';
import { getPortalSettings } from './settings';
import { portalFor, portalUrl } from './tokens';

type Row = Record<string, unknown>;

/** Still waiting for the client: a proposal still presented (not replaced, not expired), a change order still sent. */
async function stillOpen(db: Db, d: ClientDocument, today: string): Promise<{ open: boolean; path: string }> {
  const held = await db.execute(sql`select 1 from core.engineering_pending_tests t where t.critical and
    ((${d.kind}='proposal' and t.quote_id=${d.refId}) or exists(select from proposals.change_order_links c
      where c.lifecycle_change_order_id=${d.changeOrderId} and c.kind='quote' and c.ref_id=t.quote_id)) limit 1`);
  if (held.rows.length) return {open:false,path:''};
  if (d.kind === 'change_order') {
    const co = await loadChangeOrder(db, d.refId).catch(() => null);
    return { open: co?.status === 'sent', path: `/change-orders/${d.refId}` };
  }
  const { ctx, tenantId } = await os();
  const q = await ctx.db.prepare('SELECT status, expires_on FROM quotes WHERE tenant_id = ? AND id = ?').get(tenantId, d.refId) as Row | undefined;
  const pub = await ctx.db.prepare('SELECT id FROM publications WHERE tenant_id = ? AND quote_id = ? AND shared_at IS NOT NULL ORDER BY shared_at DESC LIMIT 1').get(tenantId, d.refId) as Row | undefined;
  return { open: !!q && q.status === 'presented' && String(q.expires_on) >= today && !!pub, path: pub ? `/proposals/${String(pub.id)}` : '' };
}

export async function runReminders(db: Db, now = new Date()): Promise<{ off?: true; reminded: number; skipped: number }> {
  const s = await getPortalSettings(db);
  if (s.remindAfterDays == null || s.remindAfterDays < 1) return { off: true, reminded: 0, skipped: 0 };
  const cutoff = new Date(now.getTime() - s.remindAfterDays * 86_400_000);
  const due = await db.select().from(clientDocuments).where(and(
    isNotNull(clientDocuments.firstSentAt), isNull(clientDocuments.acceptedAt), isNull(clientDocuments.declinedAt),
    lt(clientDocuments.remindersSent, s.remindMax),
    or(and(isNull(clientDocuments.lastReminderAt), lt(clientDocuments.lastSentAt, cutoff)), lt(clientDocuments.lastReminderAt, cutoff)),
  ));
  const today = now.toISOString().slice(0, 10);
  let reminded = 0, skipped = 0;
  for (const d of due) {
    const state = await stillOpen(db, d, today);
    if (!state.open) { skipped++; continue; }
    const recent = await db.select().from(clientSends).where(and(eq(clientSends.documentId, d.id), eq(clientSends.reminder, false), sql`${clientSends.channel} in ('email', 'sms')`)).orderBy(desc(clientSends.createdAt)).limit(20);
    const emails = [...new Set(recent.filter((r) => r.channel === 'email' && r.recipient).map((r) => r.recipient!))];
    const phones = [...new Set(recent.filter((r) => r.channel === 'sms' && r.recipient).map((r) => r.recipient!))];
    if (!emails.length && !phones.length) { skipped++; continue; }
    const { token } = await portalFor(db, d.jobId, d.customerId, null);
    const url = portalUrl(token, undefined, state.path);
    const what = d.kind === 'proposal' ? 'your proposal' : 'your change order';
    const opened = !!d.firstViewedAt;
    const message = `Hi,\n\nJust a friendly reminder: ${what} (${d.title}) is ${opened ? 'still waiting for your signature' : 'ready for you to look at'}. You can review it, choose any options and accept it right on the page.\n\nBen\nProTech Audio & Video`;
    const n = d.remindersSent + 1;
    const results = [];
    for (const to of emails) results.push(await sendEmail(db, s, d, { to, subject: `Reminder: ${d.title}`, message, url, buttonLabel: d.kind === 'proposal' ? 'View your proposal' : 'Review the change order', reminder: true, idempotencyKey: `client-reminder-${d.id}-${n}-${to}` }));
    for (const to of phones) results.push(await sendText(db, s, d, { to, body: `Reminder from ProTech Audio & Video: ${what} is ${opened ? 'waiting for your signature' : 'ready'}: ${url}`, reminder: true, dedupeKey: `${d.id}:reminder:${n}:${to}` }));
    const doc = await updateDocument(db, d.id, { remindersSent: n, lastReminderAt: now });
    const held = results.every((r) => r.status === 'held' || r.status === 'skipped');
    await timeline(db, doc, `reminder:${n}`, `Reminder ${n} ${held ? 'held' : 'sent'}: ${d.title}`, results.map((r) => `${r.channel} to ${r.recipient}: ${r.status}`).join('; '));
    reminded++;
  }
  return { reminded, skipped };
}
