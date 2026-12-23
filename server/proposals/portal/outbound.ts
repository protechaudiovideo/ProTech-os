import { mayDeliver } from '../../platform/delivery-controls';
// Emails and texts to the client (CLP-010..014). Nothing leaves unless its own switch is on AND OUTBOUND_ENABLED=true:
//  - email: the platform sender (Resend), from the send-from address; otherwise recorded as "held" with the reason
//  - text: Auto SMS (its opt-outs, global switch and send mode; ClickSend holds it while OUTBOUND_ENABLED is off)
// Every attempt is a row in client_sends, so the proposal and the job show exactly what happened.
import { eq } from 'drizzle-orm';
import { clientSends, smsOptOuts, type ClientDocument, type ClientSend } from '@shared/schema';
import type { Db } from '../../db';
import { deliveryReceipt, emailSender } from '../../platform/email';
import { getSettings as getSmsSettings } from '../../autosms/core';
import { claimAndSend, insertOnce } from '../../autosms/outbound';
import { normalizePhone } from '../../autosms/parser';
import { escapeHtml } from '../../sign/mail';
import { emailHoldReason, smsHoldReason, type PortalSettings } from './settings';

import { checkDelivery, finishDelivery, reserveDelivery } from './delivery';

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


type Content = { subject: string; message: string; url: string; buttonLabel: string };

export async function sendReview(db: Db, settings: PortalSettings, doc: ClientDocument, userId: string,
  destinations: { emails: string[]; phones: string[]; reviewed?: string[] }, content: Content & { text: string }) {
  const drafts = [
    ...destinations.emails.map(recipient => ({ channel: 'email' as const, recipient, subject: content.subject.slice(0, 300), body: content.message })),
    ...destinations.phones.map(recipient => ({ channel: 'sms' as const, recipient, body: content.text })),
  ];
  const rows = await reserveDelivery(db, doc, drafts, 'release', userId, destinations.reviewed);
  const sends: ClientSend[] = [];
  for (const row of rows) {
    sends.push(row.channel === 'email' ? await dispatchEmail(db, settings, row, content) : await dispatchText(db, settings, row));
  }
  return sends;
}

export async function sendThanks(db: Db, settings: PortalSettings, doc: ClientDocument, content: Content & { to: string }) {
  const [row] = await reserveDelivery(db, doc, [{ channel: 'email', recipient: content.to,
    subject: content.subject.slice(0, 300), body: content.message }], 'thanks', null);
  return dispatchEmail(db, settings, row!, content);
}

async function dispatchEmail(db: Db, s: PortalSettings, row: ClientSend, content: Content): Promise<ClientSend> {
  const to = row.recipient!;
  const held = emailHoldReason(s);
  const sender = !held && await mayDeliver(db, 'portal', to) ? emailSender() : null;
  if (held || !sender) return finishDelivery(db, row, { status: 'held', detail: held ?? 'Sending is switched off. Nothing was sent.' });
  const from = `${s.fromName.replace(/[\r\n<>"]/g, '').trim() || 'ProTech Audio & Video'} <${s.fromEmail}>`;
  try {
    const result = await sender.send({
      from, to, subject: content.subject,
      html: emailHtml({ fromName: s.fromName || 'ProTech Audio & Video', ...content }),
      text: `${content.message}\n\n${content.buttonLabel}: ${content.url}`,
      ...(s.replyTo ? { reply_to: s.replyTo } : {}),
    } as Parameters<typeof sender.send>[0], 'client-portal-' + row.id);
    const receipt = deliveryReceipt(result);
    const status = receipt.state === 'held' ? 'failed' : receipt.state;
    return finishDelivery(db, row, { status, providerId: receipt.providerId,
      detail: status === 'sent' ? null : status === 'uncertain' ? checkDelivery : `The email service answered ${result.status}.` });
  } catch {
    return finishDelivery(db, row, { status: 'uncertain', detail: checkDelivery });
  }
}

async function dispatchText(db: Db, s: PortalSettings, row: ClientSend): Promise<ClientSend> {
  const phone = normalizePhone(row.recipient!);
  if (!phone) return finishDelivery(db, row, { status: 'skipped', detail: 'That is not a mobile number we can text.' });
  const held = smsHoldReason(s);
  if (held) return finishDelivery(db, row, { status: 'held', detail: held });
  const [optOut] = await db.select().from(smsOptOuts).where(eq(smsOptOuts.phone, phone));
  if (optOut) return finishDelivery(db, row, { status: 'skipped', detail: 'The client opted out of texts.' });
  const sms = await getSmsSettings(db);
  const msg = { phone, body: row.body!, dedupeKey: 'client-portal:' + row.id, sendOffset: 'client_portal' };
  if (!sms?.globalSendEnabled || sms.sendMode === 'dry_run') {
    await insertOnce(db, { ...msg, direction: 'outbound', status: 'dry_run' });
    return finishDelivery(db, row, { status: 'held', detail: 'Auto SMS is in dry run or switched off. No text was sent.' });
  }
  if (sms.sendMode === 'manual_approval') {
    const queued = await insertOnce(db, { ...msg, direction: 'outbound', status: 'queued' });
    return finishDelivery(db, row, queued ? { status: 'queued', detail: 'Waiting for approval in Auto SMS.' }
      : { status: 'uncertain', detail: checkDelivery });
  }
  const outcome = await claimAndSend(db, msg, null).catch(() => null);
  const r = outcome?.result;
  if (!r || (r.status === 'sent' && !r.messageId) || (r.status === 'failed' && r.uncertain)) {
    return finishDelivery(db, row, { status: 'uncertain', detail: checkDelivery });
  }
  return finishDelivery(db, row, r.status === 'sent' ? { status: 'sent', providerId: r.messageId } :
    { status: r.status, detail: r.status === 'failed' ? 'The text provider rejected this message.' : r.reason });
}


export async function recordCopiedLink(db: Db, d: ClientDocument, userId: string | null): Promise<ClientSend> {
  return record(db, d, { channel: 'link', status: 'copied', detail: 'Private link prepared for manual sharing. No message sent.', sentById: userId });
}

export function deliverySummary(attempts: ClientSend[]) {
  if (attempts.some(s => s.status === 'uncertain')) return 'needs a delivery check';
  if (attempts.some(s => s.status === 'sent')) return 'sent to the client';
  if (attempts.some(s => s.status === 'queued')) return 'waiting for text approval';
  if (attempts.some(s => s.status === 'failed')) return 'delivery failed';
  return 'ready to send (held)';
}

export const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? '';
