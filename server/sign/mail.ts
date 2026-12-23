import { mayDeliver } from '../platform/delivery-controls';
// Sign email, ported from protech-sign `lib/sign-mail.ts`: the durable queue (SGN-048), delivery
// polling (SGN-049), links (SGN-017) and automatic reminders and expiry (SGN-038, SGN-039).
// Runs from a Vercel Schedule every minute instead of in-process timers (A-SGN-02).
import type { Request } from 'express';
import { and, asc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { ACTIVE_STATUSES, signDocuments, signEmailAttempts, signEmailJobs, signRecipients } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { seal, sealingConfigured, unseal } from '../lib/seal';
import { emailSender, type EmailMessage } from '../platform/email';
import { audit, cancelQueued, hash, linkBase, newToken, settings, type Conn, type Doc, type Recipient } from './core';
import { fileBytes } from './files';
import { managedByPortal, requireIndependentFile } from './portal';

export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

type Payload = EmailMessage & { finalKey?: string | null; certificateKey?: string | null };

/** SGN-050: the email exactly as the Replit app built it. */
export async function queueEmail(c: Conn, d: Pick<Doc, 'id' | 'finalKey' | 'certificateKey'>, to: string, kind: string, subject: string, message: string, url?: string) {
  const s = await settings(c);
  if (!s.senderEmail) throw new Error('Configure a verified sender email in Settings before sending.');
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6f5;font-family:Arial,sans-serif;color:#152d27"><div style="max-width:580px;margin:40px auto;padding:36px;background:white;border-radius:12px"><h2>${escapeHtml(s.businessName)}</h2><h1 style="font-size:24px">${escapeHtml(subject)}</h1><p>${escapeHtml(message).replace(/\n/g, '<br>')}</p>${url ? `<p style="margin:32px 0"><a style="background:#176b5b;color:white;padding:14px 22px;text-decoration:none;border-radius:6px" href="${escapeHtml(url)}">Review &amp; Sign</a></p>` : ''}<hr style="border:0;border-top:1px solid #ddd"><p style="font-size:12px;color:#5b6b65">Sent securely with ProTech Sign. ${url ? 'This private link is intended only for you. Do not forward it.' : ''}</p></div></body></html>`;
  const branded = html
    .replace(/#176b5b/g, s.brandColor || '#176b5b')
    .replace('<h2>', s.logoUrl ? `<img src="${escapeHtml(s.logoUrl)}" alt="${escapeHtml(s.businessName)}" style="max-width:180px;max-height:70px"><h2>` : '<h2>');
  const payload: Payload = {
    from: `${s.senderName.replace(/[\r\n<>]/g, '')} <${s.senderEmail}>`, to, subject, html: branded, text: message + (url ? `\n${url}` : ''),
    ...(kind === 'completed' ? { finalKey: d.finalKey, certificateKey: d.certificateKey } : {}),
  };
  await c.insert(signEmailJobs).values({ documentId: d.id, kind, recipient: to, payload: seal(payload) });
}

/**
 * Issues a fresh private link for one recipient (the old one stops working) and, unless told not
 * to, queues the invitation. The audit names who asked for the link and from where (A-SGN-03).
 */
export async function issueLink(c: Conn, d: Doc, r: Recipient, opts: { sendEmail?: boolean; actor?: string; req?: Request } = {}) {
  await requireIndependentFile(c, d.preparedKey);
  return issueRecipientLink(c, d, r, opts);
}

/** Only the client reopening a proposal or change on their authorized page.
 * Never enqueue or expose this link through a staff action. */
export function openPortalSignature(c: Conn, d: Doc, r: Recipient, actor: 'Customer link' | 'Client portal', req: Request) {
  return issueRecipientLink(c, d, r, { sendEmail: false, actor, req, portal: true });
}

async function issueRecipientLink(c: Conn, d: Doc, r: Recipient, opts: { sendEmail?: boolean; actor?: string; req?: Request; portal?: boolean }) {
  const raw = newToken();
  await c.update(signRecipients).set({ tokenHash: hash(raw), codeHash: null, codeExpires: null, codeAttempts: 0 }).where(eq(signRecipients.id, r.id));
  await cancelQueued(c, d.id, ['invitation'], r.email);
  const url = `${linkBase(opts.req)}/sign/${raw}`;
  const detail = opts.portal ? ' Opened on the private client page. No invitation emailed.' : opts.sendEmail === false ? ' Link shown to staff to share; not emailed.' : '';
  await audit(c, d, 'Signing link issued', opts.actor ?? r.email, opts.req, `Recipient-scoped, expiring bearer link for ${r.email}; previous link revoked.${detail}`);
  if (opts.sendEmail !== false) {
    await queueEmail(c, d, r.email, 'invitation', `Signature requested: ${d.title}`, `Hello ${r.name},\nPlease review and sign ${d.title}.${d.message ? `\n\n${d.message}` : ''}`, url);
  }
  return url;
}

export async function notifyAll(c: Conn, d: Doc, kind: string, message: string) {
  // Documents made from a ProTech OS proposal can be signed before Sign's email is set up: with no sender
  // address or no encryption key nothing could be sent anyway, so the notices are not queued (the audit says so).
  const s = await settings(c);
  if (!s.senderEmail || !sealingConfigured()) {
    await audit(c, d, 'Notices not queued', 'System', undefined, `Sign email is not set up, so the "${kind}" notice was not queued.`);
    return;
  }
  const recipients = await c.select({ email: signRecipients.email }).from(signRecipients).where(eq(signRecipients.documentId, d.id));
  const emails = new Set([...recipients.map((r) => r.email), env().SIGN_NOTIFY_EMAIL].filter((e): e is string => !!e && !e.endsWith('@invalid.local')));
  for (const email of emails) await queueEmail(c, d, email, kind, `${d.title} — ${kind}`, message);
}

const LEASE_MS = 2 * 60 * 1000;

/**
 * Sends up to 10 queued emails. Each job is claimed with a short lease and sent outside any
 * transaction (A-SGN-10). While email is switched off, jobs simply wait (plan §1).
 */
export async function processQueue(db: Db) {
  const sender = emailSender();
  const result = { sent: 0, failed: 0, held: 0, polled: 0 };
  if (!sender) {
    const [held] = await db.select({ n: sql<number>`count(*)::int` }).from(signEmailJobs).where(eq(signEmailJobs.status, 'Queued'));
    result.held = held?.n ?? 0;
    return result;
  }
  for (let i = 0; i < 10; i++) {
    const claimed = await db.execute<{ id: string }>(sql`
      update sign.email_jobs set lease_until = now() + ${`${LEASE_MS / 1000} seconds`}::interval
      where id = (select id from sign.email_jobs where status = 'Queued' and next_attempt <= now() and (lease_until is null or lease_until < now())
                  order by next_attempt for update skip locked limit 1)
      returning id`);
    const jobId = claimed.rows[0]?.id;
    if (!jobId) break;
    const [job] = await db.select().from(signEmailJobs).where(eq(signEmailJobs.id, jobId));
    if (!job?.payload) continue;
    // An old worker may already have queued a reminder. Never release a
    // separate portal invitation even if delivery has since been enabled.
    if (job.kind === 'invitation' && await managedByPortal(db, job.documentId)) {
      await cancelQueued(db, job.documentId, ['invitation']);
      continue;
    }
    let httpStatus: number | null = null;
    try {
      const { finalKey, certificateKey, ...message } = unseal<Payload>(job.payload, {} as Payload);
      if (!(await mayDeliver(db, 'sign', message.to))) {
        // Leave the encrypted envelope intact and avoid reclaiming this row in the same batch.
        await db.update(signEmailJobs).set({ leaseUntil: null, nextAttempt: new Date(Date.now() + 300_000) }).where(eq(signEmailJobs.id, job.id));
        result.held++;
        continue;
      }
      if (finalKey && certificateKey) {
        message.attachments = [
          { filename: 'signed-agreement.pdf', content: (await fileBytes(finalKey)).toString('base64') },
          { filename: 'completion-certificate.pdf', content: (await fileBytes(certificateKey)).toString('base64') },
        ];
      }
      const res = await sender.send(message, job.id);
      httpStatus = res.status;
      if (!res.ok) throw new Error(`Email provider returned HTTP ${res.status}`);
      await db.update(signEmailJobs).set({ status: 'Sent', attempts: job.attempts + 1, providerId: res.id ?? null, payload: null, lastError: null, leaseUntil: null, updatedAt: new Date() }).where(eq(signEmailJobs.id, job.id));
      await db.insert(signEmailAttempts).values({ jobId: job.id, attempt: job.attempts + 1, httpStatus, outcome: 'Accepted' });
      result.sent++;
    } catch {
      const attempts = job.attempts + 1;
      await db.update(signEmailJobs).set({
        attempts, status: attempts >= 8 ? 'Failed' : 'Queued', lastError: 'Provider request failed; check sender domain, connection and quota.',
        nextAttempt: new Date(Date.now() + Math.min(3600, 30 * 2 ** attempts) * 1000), leaseUntil: null, updatedAt: new Date(),
      }).where(eq(signEmailJobs.id, job.id));
      await db.insert(signEmailAttempts).values({ jobId: job.id, attempt: attempts, httpStatus, outcome: 'Failed' });
      result.failed++;
    }
  }
  // SGN-049 with A-SGN-11: poll each sent email at most 20 times over 7 days, oldest-polled first.
  const due = await db.select({ id: signEmailJobs.id, providerId: signEmailJobs.providerId }).from(signEmailJobs)
    .where(and(eq(signEmailJobs.status, 'Sent'), sql`${signEmailJobs.providerId} is not null`, lt(signEmailJobs.updatedAt, new Date(Date.now() - 60_000)),
      lt(signEmailJobs.pollCount, 20), sql`${signEmailJobs.createdAt} > now() - interval '7 days'`,
      or(isNull(signEmailJobs.polledAt), lt(signEmailJobs.polledAt, new Date(Date.now() - 60_000)))))
    .orderBy(sql`${signEmailJobs.polledAt} nulls first`).limit(5);
  const statuses: Record<string, string> = { delivered: 'Delivered', bounced: 'Bounced', complained: 'Complained', failed: 'Failed' };
  for (const job of due) {
    const s = await sender.status(job.providerId!).catch(() => ({ ok: false as const, lastEvent: undefined }));
    await db.update(signEmailJobs).set({
      polledAt: new Date(), pollCount: sql`${signEmailJobs.pollCount} + 1`,
      ...(s.ok && s.lastEvent && statuses[s.lastEvent] ? { status: statuses[s.lastEvent], updatedAt: new Date() } : {}),
    }).where(eq(signEmailJobs.id, job.id));
    result.polled++;
  }
  return result;
}

/** SGN-038 / SGN-039: expiry, then automatic reminders. */
export async function runReminders(db: Db) {
  const counts = { expired: 0, reminded: 0 };
  const rows = await db.select({ id: signDocuments.id }).from(signDocuments).where(and(inArray(signDocuments.status, [...ACTIVE_STATUSES]), isNull(signDocuments.deletedAt)));
  for (const row of rows) {
    await db.transaction(async (c) => {
      const [d] = await c.select().from(signDocuments).where(eq(signDocuments.id, row.id)).for('update');
      if (!d || !(ACTIVE_STATUSES as readonly string[]).includes(d.status)) return;
      if (d.expiresAt && d.expiresAt.getTime() <= Date.now()) {
        await c.update(signDocuments).set({ status: 'Expired', updatedAt: new Date() }).where(eq(signDocuments.id, d.id));
        await cancelQueued(c, d.id, ['invitation']);
        await audit(c, d, 'Expired', 'System');
        counts.expired++;
        return;
      }
      if (await managedByPortal(c, d.id)) return;
      const s = await settings(c);
      if (!s.reminderDays || !s.senderEmail) return;
      const last = (d.lastReminderAt ?? d.sentAt)?.getTime() ?? Date.now();
      if (Date.now() - last < s.reminderDays * 86_400_000) return;
      const pending = await c.select().from(signRecipients).where(and(eq(signRecipients.documentId, d.id), sql`${signRecipients.status} <> 'Signed'`)).orderBy(asc(signRecipients.signingOrder));
      const eligible = d.sequential ? pending.filter((r) => r.signingOrder === pending[0]?.signingOrder) : pending;
      for (const r of eligible) await issueLink(c, d, r, { actor: 'System' });
      await c.update(signDocuments).set({ lastReminderAt: new Date() }).where(eq(signDocuments.id, d.id));
      await audit(c, d, 'Automatic reminder queued', 'System');
      counts.reminded++;
    });
  }
  return counts;
}
