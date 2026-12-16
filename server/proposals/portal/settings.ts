// Client portal settings (CLP-001): the email and text switches (default off), the send-from address, the reminder
// rule (off by default) and the default messages. Saved by admins on Admin → Integrations (audited by the route).
import { eq } from 'drizzle-orm';
import { clientPortalSettings, type ClientPortalSettings } from '@shared/schema';
import type { Db } from '../../db';
import { env, outboundEnabled } from '../../env';
import { BUSINESS_FROM_EMAIL } from '@shared/money';

export const DEFAULT_PROPOSAL_MESSAGE =
  'Hi {firstName},\n\nThank you for your time. Your proposal for {title} is ready. You can look it over on your phone or computer, choose any options, and accept and sign right on the page.\n\nAny questions, just reply or give me a call.\n\nBen\nProTech Audio & Video';
export const DEFAULT_CHANGE_ORDER_MESSAGE =
  'Hi {firstName},\n\nHere is change order {number} for {title}: what changes and the price difference. You can review it, then accept and sign on the page.\n\nBen\nProTech Audio & Video';

export type PortalSettings = Omit<ClientPortalSettings, 'updatedAt'> & { updatedAt: Date | null };

export async function getPortalSettings(db: Db): Promise<PortalSettings> {
  const [row] = await db.select().from(clientPortalSettings).where(eq(clientPortalSettings.id, 'default'));
  const base: PortalSettings = row ?? {
    id: 'default', emailEnabled: false, smsEnabled: false, fromEmail: '', fromName: 'ProTech Audio & Video', replyTo: '', remindAfterDays: null, remindMax: 2,
    proposalMessage: '', changeOrderMessage: '', updatedById: null, updatedAt: null,
  };
  return { ...base, fromEmail: base.fromEmail || BUSINESS_FROM_EMAIL, proposalMessage: base.proposalMessage || DEFAULT_PROPOSAL_MESSAGE, changeOrderMessage: base.changeOrderMessage || DEFAULT_CHANGE_ORDER_MESSAGE };
}

export interface SettingsPatch {
  emailEnabled?: boolean; smsEnabled?: boolean; fromEmail?: string; fromName?: string; replyTo?: string;
  remindAfterDays?: number | null; remindMax?: number; proposalMessage?: string; changeOrderMessage?: string;
}

export async function savePortalSettings(db: Db, patch: SettingsPatch, userId: string | null): Promise<PortalSettings> {
  const current = await getPortalSettings(db);
  const next = {
    emailEnabled: patch.emailEnabled ?? current.emailEnabled,
    smsEnabled: patch.smsEnabled ?? current.smsEnabled,
    fromEmail: patch.fromEmail ?? current.fromEmail,
    fromName: patch.fromName ?? current.fromName,
    replyTo: patch.replyTo ?? current.replyTo,
    remindAfterDays: patch.remindAfterDays === undefined ? current.remindAfterDays : patch.remindAfterDays,
    remindMax: patch.remindMax ?? current.remindMax,
    // The defaults are not stored, so improving them later reaches everyone who never changed them.
    proposalMessage: (patch.proposalMessage ?? current.proposalMessage) === DEFAULT_PROPOSAL_MESSAGE ? '' : (patch.proposalMessage ?? current.proposalMessage),
    changeOrderMessage: (patch.changeOrderMessage ?? current.changeOrderMessage) === DEFAULT_CHANGE_ORDER_MESSAGE ? '' : (patch.changeOrderMessage ?? current.changeOrderMessage),
    updatedById: userId,
    updatedAt: new Date(),
  };
  await db.insert(clientPortalSettings).values({ id: 'default', ...next }).onConflictDoUpdate({ target: clientPortalSettings.id, set: next });
  return getPortalSettings(db);
}

/** Why an email to a client would be held right now, or null when it can go. */
export function emailHoldReason(s: Pick<PortalSettings, 'emailEnabled' | 'fromEmail'>): string | null {
  if (!s.emailEnabled) return 'Client email is switched off (Admin → Integrations → Client portal). Nothing was sent.';
  if (!outboundEnabled()) return 'Sending is switched off in ProTech OS (OUTBOUND_ENABLED is not true). Nothing was sent.';
  if (!env().RESEND_API_KEY) return 'The email key (RESEND_API_KEY) is not set. Nothing was sent.';
  if (!s.fromEmail) return 'Set the send-from address (Admin → Integrations → Client portal). Nothing was sent.';
  return null;
}

/** Why a text to a client would be held before Auto SMS is even asked (Auto SMS adds its own switch and send mode). */
export function smsHoldReason(s: Pick<PortalSettings, 'smsEnabled'>): string | null {
  if (!s.smsEnabled) return 'Client texts are switched off (Admin → Integrations → Client portal). Nothing was sent.';
  return null;
}

/** What the settings card shows: each channel's state in one line. */
export function channelStatus(s: PortalSettings) {
  return {
    email: { on: s.emailEnabled, held: emailHoldReason(s) },
    sms: { on: s.smsEnabled, held: smsHoldReason(s) ?? (outboundEnabled() ? null : 'Sending is switched off in ProTech OS (OUTBOUND_ENABLED is not true); texts are saved as held in Auto SMS.') },
    outboundEnabled: outboundEnabled(),
  };
}

/** Fills {firstName}, {name}, {title}, {number} in a message. */
export function fillMessage(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k]! : m));
}
