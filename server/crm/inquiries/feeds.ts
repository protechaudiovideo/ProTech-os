import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { inquiryFeeds as feeds, salesInquiries, type InquiryFeed } from '@shared/schema';
import { users as mailboxes } from '@shared/schema/protrack';
import { channels, type InquiryChannel, type InquirySource, type InquiryStatus } from '@shared/inquiries';
import { loadPrincipal } from '../../access/permissions';
import type { Db } from '../../db';
import { env } from '../../env';
import { integrationActive } from '../../integrations/settings';
import { getJobHealth } from '../../platform/jobs';
import { BUSINESS_MAILBOX } from '../../purchasing/ledger-mail';

export const environment = () => env().VERCEL_ENV ?? 'local';
export const feedKey = (channel: InquiryChannel) =>
  and(eq(feeds.environment, environment()), eq(feeds.channel, channel));
export const unchanged = (feed: InquiryFeed) =>
  and(feedKey(feed.channel), eq(feeds.enabled, true), eq(feeds.configuredAt, feed.configuredAt));
export const mailChannel = (c: InquiryChannel): c is 'website' | 'email' => c === 'website' || c === 'email';

export async function mailboxOwner(db: Db, userId: string | null) {
  if (!userId) return null;
  const owner = await loadPrincipal(db, userId);
  if (!owner?.isAdmin) return null;
  const [row] = await db
    .select({ id: mailboxes.id })
    .from(mailboxes)
    .where(
      and(
        eq(mailboxes.coreUserId, userId),
        eq(sql`lower(${mailboxes.gmailEmail})`, BUSINESS_MAILBOX),
        eq(mailboxes.emailScanEnabled, true),
        isNotNull(mailboxes.gmailAccessToken),
        isNotNull(mailboxes.gmailRefreshToken),
      ),
    );
  return row?.id ?? null;
}

export async function failed(db: Db, feed: InquiryFeed, message: string) {
  await db.update(feeds).set({ lastFailureAt: new Date(), failure: message }).where(unchanged(feed));
}

const inactive = {
  website: 'Wix consultation forms in Gmail.',
  email: 'Mail in a dedicated Gmail label.',
  missed_call: 'Missed calls and voicemail in JustCall.',
  text: 'Business texts received in JustCall.',
};

export async function status(db: Db, isAdmin = false): Promise<InquiryStatus> {
  const saved = await db.select().from(feeds).where(eq(feeds.environment, environment()));
  const [review] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(salesInquiries)
    .where(eq(salesInquiries.state, 'review'));
  const mailOn = saved.some((f) => mailChannel(f.channel) && f.enabled);
  const callOn = saved.some((f) => !mailChannel(f.channel) && f.enabled);
  const jobs = mailOn ? await getJobHealth(db) : [];
  const active = callOn ? await integrationActive(db, 'justcall') : false;
  const unverified = mailOn
    ? await db
        .select({ channel: salesInquiries.channel, last: sql<string>`max(${salesInquiries.receivedAt})` })
        .from(salesInquiries)
        .where(
          and(
            eq(salesInquiries.origin, 'gmail'),
            eq(salesInquiries.state, 'review'),
            sql`${salesInquiries.facts} = '{}'::jsonb`,
          ),
        )
        .groupBy(salesInquiries.channel)
    : [];
  const sources: InquirySource[] = [];
  for (const channel of channels) {
    const row = saved.find((f) => f.channel === channel);
    const base = {
      channel,
      enabled: !!row?.enabled,
      lastSuccessAt: row?.lastSuccessAt?.toISOString() ?? null,
      lastReceivedAt: row?.lastReceivedAt?.toISOString() ?? null,
      lastFailureAt: row?.lastFailureAt?.toISOString() ?? null,
      ...(isAdmin && row?.label ? { label: row.label } : {}),
    };
    const source = (status: InquirySource['status'], detail: string) => sources.push({ ...base, status, detail });
    const mail = mailChannel(channel);
    if (!row?.enabled) source('off', inactive[channel]);
    else if (!mail && !active) source('error', 'Reconnect JustCall in Integrations.');
    else if (mail && !(await mailboxOwner(db, row.configuredBy)))
      source('error', 'Reconnect the company mailbox in Package Track.');
    else if (mail && !jobs.find((j) => j.name === 'protrack-email-checks')?.active)
      source('error', 'Package Track email checks are paused.');
    else if (row.failure) source('error', row.failure);
    else if (mail && unverified.some((m) => m.channel === channel && Date.parse(m.last) >= +row.configuredAt)) {
      source('error', 'Some messages could not be verified. Check the originals in Gmail.');
    } else if (!row.lastSuccessAt && Date.now() - row.configuredAt.getTime() > (mail ? 30 * 60_000 : 7 * 86_400_000)) {
      source(
        'stale',
        mail ? 'Gmail has not completed its first check.' : 'No verified event. Compare the JustCall log.',
      );
    } else if (!row.lastSuccessAt)
      source('waiting', mail ? 'Waiting for the first Gmail check.' : 'Waiting for a verified JustCall delivery.');
    else if (Date.now() - row.lastSuccessAt.getTime() > (mail ? 30 * 60_000 : 7 * 86_400_000))
      source('stale', mail ? 'Gmail checks are overdue.' : 'No recent delivery. Compare the JustCall log.');
    else if (!row.lastReceivedAt) source('waiting', 'Mailbox checked. No verified inquiry received yet.');
    else source('connected', mail ? 'Mailbox checks are current.' : 'Verified incoming event received.');
  }
  return { sources, reviewCount: review.count };
}
