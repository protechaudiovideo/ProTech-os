import { and, eq, isNull } from 'drizzle-orm';
import type { Request } from 'express';
import { accountLinks, users } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { randomToken, sha256 } from '../lib/crypto';
import { invitationSender } from '../platform/email';
import { escapeHtml } from '../sign/mail';

type Recipient = Pick<typeof users.$inferSelect, 'name' | 'id' | 'email' | 'authMethod'>;

export async function revokeLinks(db: Db, userId: string) {
  await db.update(accountLinks).set({ usedAt: new Date() })
    .where(and(eq(accountLinks.userId, userId), isNull(accountLinks.usedAt)));
}

// The caller holds the account row lock until both the old and new grants are settled.
export async function issueLink(db: Db, user: Recipient, purpose: 'invite' | 'reset', createdById: string, req: Request) {
  await revokeLinks(db, user.id);
  const token = randomToken();
  const [link] = await db.insert(accountLinks).values({
    userId: user.id, purpose, tokenHash: sha256(token), createdById,
    expiresAt: new Date(Date.now() + (purpose === 'invite' ? 7 : 1) * 864e5),
  }).returning({ id: accountLinks.id });
  const origin = env().APP_URL ?? `${req.protocol}://${req.headers.host}`;
  return { id: link!.id, user, purpose, url: new URL('/account/' + token, origin).href };
}

// Deliver only after commit. An email failure leaves a usable manual link and
// never queues a delayed invitation or stores its bearer token in logs.
export async function deliverLink(grant: Awaited<ReturnType<typeof issueLink>>, sendEmail: boolean) {
  const { user, purpose, url } = grant;
  const manual = { id: user.id, purpose, link: url };
  if (!sendEmail || purpose !== 'invite') return { ...manual, delivery: 'manual' };
  const { APP_URL, INVITE_FROM_EMAIL } = env();
  const sender = invitationSender();
  if (!sender || !INVITE_FROM_EMAIL || !APP_URL || !APP_URL.startsWith('https://')) {
    return { ...manual, delivery: 'held', deliveryMessage: 'No email was sent. Invitation email needs a verified sender and HTTPS app address. Share this private link directly or resend after setup.' };
  }
  const instruction = user.authMethod === 'google'
    ? `Sign in with your Google account for ${user.email} to accept.`
    : `Use ${user.email} and create your own password to accept.`;
  const subject = 'Your invitation to ProTech OS';
  const note = 'This private link expires in seven days and works once. If you didn’t expect this invitation, ignore this email.';
  try {
    const result = await sender.send({
      from: `ProTech OS <${INVITE_FROM_EMAIL}>`, to: user.email, subject,
      text: `Hi ${user.name},\n\nYou’re invited to ProTech OS. ${instruction}\n\n${url}\n\n${note}`,
      html: `<div style="max-width:500px;margin:32px auto;font:16px/1.5 Arial,sans-serif;color:#152537"><strong>ProTech OS</strong><h1>Welcome, ${escapeHtml(user.name)}</h1><p>${escapeHtml(instruction)}</p><p style="margin:28px 0"><a href="${escapeHtml(url)}" style="border-radius:12px;background:#10699c;color:white;padding:12px 18px;text-decoration:none">Accept invitation</a></p><small>${note}</small></div>`,
    }, 'account-invite-' + grant.id);
    if (result.ok) return { id: user.id, purpose, delivery: 'sent' };
  } catch { /* Do not log provider errors that might include a private URL. */ }
  return { ...manual, delivery: 'failed', deliveryMessage: 'Email delivery could not be confirmed. Share the private link directly or resend a new invite.' };
}
