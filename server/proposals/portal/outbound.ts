import { mayDeliver } from '../../platform/delivery-controls';
// Emails and texts to the client (CLP-010..014). Nothing leaves unless its own switch is on AND OUTBOUND_ENABLED=true:
//  - email: the platform sender (Resend), from the send-from address; otherwise recorded as "held" with the reason
//  - text: Auto SMS (its opt-outs, global switch and send mode; ClickSend holds it while OUTBOUND_ENABLED is off)
// Every attempt is a row in client_sends, so the proposal and the job show exactly what happened.
import { eq } from 'drizzle-orm';
import { clientSends, smsOptOuts, type ClientDocument, type ClientSend } from '@shared/schema';
import type { Db } from '../../db';
import { emailSender } from '../../platform/email';
import { getSettings as getSmsSettings } from '../../autosms/core';
import { claimAndSend, insertOnce } from '../../autosms/outbound';
import { normalizePhone } from '../../autosms/parser';
import { escapeHtml } from '../../sign/mail';
import { emailHoldReason, smsHoldReason, type PortalSettings } from './settings';

async function record(db: Db, d: ClientDocument, v: Omit<typeof clientSends.$inferInsert, 'documentId' | 'jobId'>): Promise<ClientSend> {
  const [row] = await db.insert(clientSends).values({ ...v, documentId: d.id, jobId: d.jobId }).returning();
  return row!;
}

export function emailHtml(input: { fromName: string; message: string; buttonLabel: string; url: string; footer?: string }): string {
  const paras = escapeHtml(input.message).split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px;line-height:1.55">${p.replace(/\n/g, '<br>')}</p>`).join('');
  return `<!doctype html><html><body style="margin:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827">
<div style="max-width:560px;margin:32px auto;padding:32px;background:#ffffff;border-radius:12px">
<p style="margin:0 0 20px;font-weight:bold;font-size:18px">${escapeHtml(input.fromName)}</p>
${paras}
<p style="margin:28px 0"><a href="${escapeHtml(input.url)}" style="display:inline-block;background:#0f766e;color:#ffffff;padding:14px 22px;border-radius:8px;text-decoration:none;font-weight:bold">${escapeHtml(input.buttonLabel)}</a></p>
<p style="margin:0;font-size:12px;color:#6b7280">${escapeHtml(input.footer ?? 'This private link is for you. Please do not forward it.')}<br>${escapeHtml(input.url)}</p>
</div></body></html>`;
}

export async function sendEmail(db: Db, s: PortalSettings, d: ClientDocument, input: { to: string; subject: string; message: string; url: string; buttonLabel: string; reminder?: boolean; sentById?: string | null; idempotencyKey: string }): Promise<ClientSend> {
  const base = { channel: 'email', recipient: input.to, subject: input.subject.slice(0, 300), body: input.message, reminder: input.reminder ?? false, sentById: input.sentById ?? null };
  const held = emailHoldReason(s);
  const sender = !held && await mayDeliver(db, 'portal', input.to) ? emailSender() : null;
  if (held || !sender) return record(db, d, { ...base, status: 'held', detail: held ?? 'Sending is switched off. Nothing was sent.' });
  const from = `${s.fromName.replace(/[\r\n<>"]/g, '').trim() || 'ProTech Audio & Video'} <${s.fromEmail}>`;
  try {
    const result = await sender.send({
      from, to: input.to, subject: input.subject,
      html: emailHtml({ fromName: s.fromName || 'ProTech Audio & Video', message: input.message, buttonLabel: input.buttonLabel, url: input.url }),
      text: `${input.message}\n\n${input.buttonLabel}: ${input.url}`,
      ...(s.replyTo ? { reply_to: s.replyTo } : {}),
    } as Parameters<typeof sender.send>[0], input.idempotencyKey);
    return record(db, d, { ...base, status: result.ok ? 'sent' : 'failed', detail: result.ok ? null : `The email service answered ${result.status}.`, providerId: result.id ?? null });
  } catch (err) {
    return record(db, d, { ...base, status: 'failed', detail: err instanceof Error ? err.message.slice(0, 300) : 'The email could not be sent.' });
  }
}

export async function sendText(db: Db, s: PortalSettings, d: ClientDocument, input: { to: string; body: string; reminder?: boolean; sentById?: string | null; dedupeKey: string }): Promise<ClientSend> {
  const phone = normalizePhone(input.to);
  const base = { channel: 'sms', recipient: phone ?? input.to, body: input.body, reminder: input.reminder ?? false, sentById: input.sentById ?? null };
  if (!phone) return record(db, d, { ...base, status: 'skipped', detail: 'That is not a mobile number we can text.' });
  const held = smsHoldReason(s);
  if (held) return record(db, d, { ...base, status: 'held', detail: held });
  const [optOut] = await db.select().from(smsOptOuts).where(eq(smsOptOuts.phone, phone));
  if (optOut) return record(db, d, { ...base, status: 'skipped', detail: 'The client opted out of texts.' });
  const sms = await getSmsSettings(db);
  const msg = { phone, body: input.body, dedupeKey: `client-portal:${input.dedupeKey}`, sendOffset: 'client_portal' };
  if (!sms?.globalSendEnabled || sms.sendMode === 'dry_run') {
    await insertOnce(db, { ...msg, direction: 'outbound', status: 'dry_run' });
    return record(db, d, { ...base, status: 'held', detail: 'Auto SMS is in dry run or switched off: the text is in Auto SMS history, not sent.' });
  }
  if (sms.sendMode === 'manual_approval') {
    await insertOnce(db, { ...msg, direction: 'outbound', status: 'queued' });
    return record(db, d, { ...base, status: 'queued', detail: 'Waiting in Auto SMS for someone to approve it.' });
  }
  const outcome = await claimAndSend(db, msg, null);
  if (!outcome) return record(db, d, { ...base, status: 'skipped', detail: 'Already handed to Auto SMS.' });
  const r = outcome.result;
  return record(db, d, { ...base, status: r.status, detail: r.status === 'sent' ? null : r.status === 'failed' ? r.error : r.reason, providerId: outcome.message.id });
}

export async function recordCopiedLink(db: Db, d: ClientDocument, userId: string | null): Promise<ClientSend> {
  return record(db, d, { channel: 'link', status: 'copied', detail: 'The link was copied to send by hand.', sentById: userId });
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
