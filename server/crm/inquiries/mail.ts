import { and, eq, inArray, sql } from 'drizzle-orm';
import { inquiryFeeds as feeds, salesInquiries, type InquiryFeed } from '@shared/schema';
import { users as mailboxes } from '@shared/schema/protrack';
import type { MailPreview } from '@shared/inquiries';
import type { Db } from '../../db';
import { badRequest, conflict, HttpError } from '../../lib/http';
import { getGmailClientForUser, type GmailClient } from '../../protrack/gmail';
import { BUSINESS_MAILBOX } from '../../purchasing/ledger-mail';
import { loadPrincipal } from '../../access/permissions';
import { appointmentChecks, type AppointmentSubject } from './bookings';
import { identify } from './match';
import { capture } from './store';
import { environment, failed, mailboxOwner, unchanged } from './feeds';
import { parseMail, wixSender, type Mail, type MailChannel, type ParsedMessage } from './mail-parser';
import { gmailLink } from './views';

const reconnect = () => conflict('Check the active company Gmail connection in Package Track.');
async function account(db: Db, userId: string | null, signal: AbortSignal) {
  const id = await mailboxOwner(db, userId);
  if (!id) throw reconnect();
  const [box] = await db.select().from(mailboxes).where(eq(mailboxes.id, id));
  if (!box?.gmailAccessToken) throw reconnect();
  const client = await getGmailClientForUser(box, signal);
  const profile = await client.gmail.users.getProfile();
  if (profile.data?.emailAddress?.toLowerCase() !== BUSINESS_MAILBOX) throw reconnect();
  // A second grant, disconnect or reassignment invalidates this run. The
  // Package Track owner continues to manage refreshes of its stored tokens.
  return {
    gmail: client.gmail,
    stillConnected: and(
      eq(mailboxes.id, id),
      eq(mailboxes.gmailAccessToken, box.gmailAccessToken),
      eq(mailboxes.coreUserId, userId!),
      eq(mailboxes.emailScanEnabled, true),
      eq(sql`lower(${mailboxes.gmailEmail})`, BUSINESS_MAILBOX),
    ),
  };
}

async function selectedLabel(gmail: GmailClient, name?: string | null) {
  if (!name) throw badRequest('Enter the exact name of a dedicated sales label.');
  const { data } = await gmail.users.labels.list();
  const matches = (data.labels ?? []).filter(
    (l: { name: string; type: string; id: string }) => l.name === name && l.type === 'user' && l.id,
  );
  if (matches.length !== 1) throw conflict('Check the name of the dedicated sales label in Gmail.');
  return String(matches[0].id);
}

export async function verifyMailbox(db: Db, userId: string, channel: MailChannel, label?: string) {
  try {
    const { gmail } = await account(db, userId, AbortSignal.timeout(10_000));
    return channel === 'website' ? null : await selectedLabel(gmail, label);
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw reconnect();
  }
}

type ReadParams = {
  channel: MailChannel;
  labelId: string | null;
  since: Date;
  through: Date;
  signal: AbortSignal;
  preview: boolean;
};
async function read(db: Db, gmail: GmailClient, p: ReadParams, accept: (message: ParsedMessage) => Promise<void>) {
  const messages = gmail.users.messages;
  const criteria = [
    p.channel === 'website'
      ? 'from:' + wixSender + ' to:' + BUSINESS_MAILBOX + ' subject:"got a new submission"'
      : '-from:' + wixSender,
    '-in:sent -in:drafts -in:spam -in:trash',
    'after:' + (Math.floor(+p.since / 1000) - 1),
    'before:' + (Math.ceil(+p.through / 1000) + 1),
  ].join(' ');
  const pages = new Set<string>(),
    seen = new Set<string>();
  let token: string | undefined;
  let fetched = 0;
  do {
    p.signal.throwIfAborted();
    const { data } = await messages.list({
      q: criteria,
      labelIds: p.labelId ?? undefined,
      includeSpamTrash: false,
      pageToken: token,
      maxResults: p.preview ? 10 : 100,
    });
    const ids: string[] = [];
    for (const ref of data.messages ?? []) {
      if (typeof ref?.id !== 'string' || !/^[a-z0-9_-]{1,150}$/i.test(ref.id))
        throw new Error('Gmail message unavailable.');
      if (!seen.has(ref.id)) ids.push(ref.id);
      seen.add(ref.id);
    }
    const known =
      !p.preview && ids.length
        ? await db
            .select({ id: salesInquiries.sourceId })
            .from(salesInquiries)
            .where(and(eq(salesInquiries.origin, 'gmail'), inArray(salesInquiries.sourceId, ids)))
        : [];
    for (const id of ids) {
      if (known.some((r) => r.id === id)) continue;
      if (++fetched > (p.preview ? 10 : 40)) return false;
      p.signal.throwIfAborted();
      const mail = (await messages.get({ id, format: 'full' })).data as Mail;
      const stamp = Number(mail.internalDate);
      if (mail.id !== id || !Number.isFinite(stamp) || !mail.payload || !Array.isArray(mail.labelIds))
        throw new Error('Incomplete message.');
      if (stamp < +p.since || stamp > +p.through) continue;
      const parsed = parseMail(mail, p.channel, p.labelId);
      if (parsed) await accept(parsed);
    }
    token = data.nextPageToken;
    if (token && (p.preview || pages.has(token) || pages.size >= 100)) return false;
    if (token) pages.add(token);
  } while (token);
  return true;
}

// This private preview is separate from collection. It never writes to CRM,
// the feed or the linked mailbox. No attachments or message text are returned.
export async function previewMail(db: Db, userId: string, channel: MailChannel, label?: string): Promise<MailPreview> {
  const signal = AbortSignal.timeout(15_000);
  const items: MailPreview['items'] = [];
  const subjects: AppointmentSubject[] = [];
  try {
    const { gmail } = await account(db, userId, signal);
    const labelId = channel === 'email' ? await selectedLabel(gmail, label) : null;
    const complete = await read(
      db,
      gmail,
      { channel, labelId, since: new Date(Date.now() - 30 * 86_400_000), through: new Date(), signal, preview: true },
      async ({ input, hold }) => {
        const records = await db
          .select({ state: salesInquiries.state, origin: salesInquiries.origin })
          .from(salesInquiries)
          .where(
            inArray(salesInquiries.sourceKey, [
              'gmail:' + input.sourceId,
              'staff:' + input.channel + ':' + input.sourceId,
            ]),
          );
        const found = records.find((entry) => entry.origin === 'gmail');
        const manual = records.some((entry) => entry.origin === 'staff');
        if (!hold) {
          const { exact } = await identify(db, input.facts);
          subjects.push({
            id: input.sourceId,
            createdAt: input.receivedAt,
            customerId: exact.length === 1 ? exact[0] : null,
            propertyId: null,
            email: input.facts.email,
            phone: input.facts.phone,
          });
        }
        const destination =
          found?.state === 'lead'
            ? 'Linked to a lead'
            : found?.state === 'project'
              ? 'Active project'
              : found?.state === 'service'
                ? 'Service'
                : found?.state === 'review'
                  ? 'Needs review'
                  : 'Marked as unrelated';
        items.push({
          receivedAt: input.receivedAt,
          matched: !!found,
          originalUrl: gmailLink(input.sourceId),
          outcome: found
            ? destination
            : (hold ??
              (manual ? 'Check the staff entry with this message ID.' : 'Read successfully. No CRM record yet.')),
        });
      },
    );
    const owner = await loadPrincipal(db, userId);
    if (!owner?.isAdmin || !(await mailboxOwner(db, userId))) throw reconnect();
    const checks = await appointmentChecks(db, owner, subjects);
    for (const [id, check] of checks) {
      const item = items.find((item) => item.originalUrl === gmailLink(id));
      if (item) item.outcome += ' · ' + check;
    }
    return { complete, items };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw conflict('Could not check Gmail. No inquiries were saved.');
  }
}

async function sync(db: Db, feed: InquiryFeed, signal: AbortSignal) {
  const channel = feed.channel;
  if (channel !== 'website' && channel !== 'email') return;
  const { gmail, stillConnected } = await account(db, feed.configuredBy, signal);
  if (channel === 'email' && (!feed.labelId || (await selectedLabel(gmail, feed.label)) !== feed.labelId)) {
    throw conflict('Confirm the sales label in Gmail.');
  }
  const through = new Date();
  // Cover indexing delays and messages labelled later. A new or resumed
  // connection always starts now, never at an old mailbox checkpoint.
  const overlap = channel === 'email' ? 7 * 86_400_000 : 3600_000;
  const since = new Date(Math.max(+feed.configuredAt, +(feed.checkedThrough ?? feed.configuredAt) - overlap));
  const complete = await read(
    db,
    gmail,
    { channel, labelId: feed.labelId, since, through, signal, preview: false },
    async ({ input, hold }) => {
      signal.throwIfAborted();
      await db.transaction(async (tx) => {
        const [current] = await tx.select({ channel: feeds.channel }).from(feeds).where(unchanged(feed)).for('update');
        const [connected] = await tx.select({ id: mailboxes.id }).from(mailboxes).where(stillConnected).for('share');
        if (!current || !connected || !(await mailboxOwner(tx, feed.configuredBy))) throw reconnect();
        await capture(tx, null, input, 'gmail', hold);
        if (!hold)
          await tx
            .update(feeds)
            .set({ lastReceivedAt: sql`greatest(${feeds.lastReceivedAt},${input.receivedAt}::timestamptz)` })
            .where(unchanged(feed));
      });
    },
  );
  if (!complete) throw conflict('Gmail check incomplete. The next run retries this period.');
  await db
    .update(feeds)
    .set({ checkedThrough: through, lastSuccessAt: new Date(), failure: null })
    .where(unchanged(feed));
}

// Called only from Package Track's leased worker, after core package processing.
// A paused, failed, interrupted or partial scan never advances its checkpoint.
export async function scanInquiryMail(db: Db, deadline: number) {
  const enabled = await db
    .select()
    .from(feeds)
    .where(
      and(eq(feeds.environment, environment()), eq(feeds.enabled, true), inArray(feeds.channel, ['website', 'email'])),
    )
    .orderBy(feeds.lastSuccessAt, feeds.channel);
  for (const feed of enabled) {
    if (feed.lastSuccessAt && Date.now() - +feed.lastSuccessAt < 5 * 60_000 && !feed.failure) continue;
    const remaining = deadline - Date.now();
    if (remaining < 1000) break;
    try {
      await sync(db, feed, AbortSignal.timeout(Math.min(12_000, remaining)));
    } catch (e) {
      await failed(
        db,
        feed,
        e instanceof HttpError && e.status === 409 ? e.message : 'Gmail check failed. Check the mailbox and retry.',
      );
    }
  }
}
