// Only owner-approved outgoing messages opt into the read-only company mailbox.
// Never search by project or customer and never ingest attachments or quoted history.
import { and, eq, isNotNull, lte, sql } from 'drizzle-orm';
import { engineeringInquiries as threads } from '@shared/schema/engineering-inquiries';
import { engineeringReviews as reviews, engineeringSettings as settings } from '@shared/schema/engineering';
import { users as mailboxes } from '@shared/schema/protrack';
import type { InquiryEvent } from '@shared/engineering-inquiries';
import { loadPrincipal } from '../access/permissions';
import { inboxItems } from '@shared/schema/inbox';
import { expireInboxItems, postInboxItem } from '../inbox/store';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { getGmailClientForUser, sealToken } from '../protrack/gmail';
import { authenticated } from '../protrack/shipping-evidence';
import { htmlToText } from '../purchasing/email-parse';
import { BUSINESS_MAILBOX } from '../purchasing/ledger-mail';
import { visibility } from './reviews';
import { environment } from './settings';

type Thread = typeof threads.$inferSelect;
type Part = {
  mimeType?: string;
  filename?: string;
  body?: { data?: string };
  parts?: Part[];
  headers?: { name: string; value: string }[];
};
type Message = { id: string; internalDate: string; payload: Part };

function text(part: Part, mime: string, depth = 0): string {
  if (part.filename || depth > 8) return '';
  if (part.mimeType?.startsWith('multipart/')) {
    for (const child of part.parts ?? []) {
      const found = text(child, mime, depth + 1);
      if (found) return found;
    }
  }
  const encoded = part.body?.data;
  if (part.mimeType !== mime || !encoded || encoded.length > 200000) return '';
  const raw = Buffer.from(encoded, 'base64url').toString('utf8');
  return mime === 'text/html' ? htmlToText(raw) : raw;
}

function match(row: Thread, mail: Message): InquiryEvent | null {
  const approval = row.events.findLast((e) => e.kind === 'approved');
  if (!approval || !approval.watch || !mail.id || row.events.some((e) => e.kind === 'reply' && e.mailId === mail.id))
    return null;
  const { to, subject, models } = approval.message;
  const received = Number(mail.internalDate);
  if (!Number.isFinite(received) || received < Date.parse(approval.at) || received > Date.now() + 60000) return null;
  const header = (name: string) => {
    const values = (mail.payload.headers ?? []).filter((h) => h.name.toLowerCase() === name);
    return values.length === 1 ? values[0].value.trim() : '';
  };
  const raw = header('from').toLowerCase();
  const from = /^[^<>,]*<([^<>]+)>$/.exec(raw)?.[1] ?? raw;
  if (from !== to || !authenticated(header('authentication-results'), to.split('@')[1])) return null;
  if (
    header('subject').replace(/^(?:re:\s*)+/i, '') !== subject ||
    /^(?:auto-replied|auto-generated)/i.test(header('auto-submitted'))
  )
    return null;
  const body = text(mail.payload, 'text/plain') || text(mail.payload, 'text/html');
  const excerpt = body
    .split(/^\s*(?:>|On .{1,200}wrote:|---+\s*Original Message)/im)[0]
    .replaceAll('\0', '')
    .trim()
    .slice(0, 2000);
  if (!excerpt) return null;
  return {
    kind: 'reply',
    from,
    at: new Date(received).toISOString(),
    mailId: mail.id,
    excerpt,
    models: models.join(', '),
  };
}

async function checkMailbox(db: Db, row: Thread, userId: string, signal: AbortSignal) {
  const [mailbox] = await db
    .select()
    .from(mailboxes)
    .where(
      and(
        eq(mailboxes.coreUserId, userId),
        eq(sql`lower(${mailboxes.gmailEmail})`, BUSINESS_MAILBOX),
        isNotNull(mailboxes.gmailAccessToken),
      ),
    );
  if (!mailbox) throw new Error('Company mailbox disconnected');
  const client = await getGmailClientForUser(mailbox, signal);
  const messages = client.gmail.users.messages;
  const { data } = await messages.list({
    q: 'from:' + row.draft.to + ' subject:"PT-' + row.id + '" -in:spam -in:trash',
    maxResults: 5,
  });
  const replies: InquiryEvent[] = [];
  const seen = new Set<string>();
  for (const item of data.messages ?? []) {
    signal.throwIfAborted();
    if (typeof item.id !== 'string' || seen.has(item.id)) continue;
    seen.add(item.id);
    const mail = (await messages.get({ id: item.id, format: 'full' })).data;
    if (mail.id !== item.id) continue;
    const reply = match(row, mail);
    if (reply) replies.push(reply);
  }
  const connected = and(eq(mailboxes.id, mailbox.id), eq(mailboxes.gmailAccessToken, mailbox.gmailAccessToken!));
  if (client.newTokens) {
    await db
      .update(mailboxes)
      .set({
        gmailAccessToken: sealToken(client.newTokens.accessToken),
        gmailTokenExpiry: client.newTokens.expiry,
        updatedAt: new Date(),
      })
      .where(connected);
  } else if (!(await db.select({ id: mailboxes.id }).from(mailboxes).where(connected)).length) return [];
  return replies;
}

// Put reminders in the existing Inbox. The Inbox may have a wider audience,
// so keep the message generic and the actual evidence in the owner-only thread.
async function reminders(db: Db) {
  const prefix = 'engineering.supplier:' + environment() + ':';
  await expireInboxItems(
    db,
    sql`${inboxItems.dedupeKey} like ${prefix + '%'} and not exists (
    select from core.engineering_inquiries t where t.environment=${environment()} and
      ${inboxItems.dedupeKey}=${prefix} || t.id::text || ':' || t.version::text
  )`,
    'The supplier inquiry changed. Review its latest status in Engineering.',
  );
  const due = await db
    .select({ id: threads.id, version: threads.version, quoteId: reviews.quoteId })
    .from(threads)
    .innerJoin(reviews, eq(threads.reviewId, reviews.id))
    .where(
      and(
        eq(threads.environment, environment()),
        eq(reviews.tenantId, PROTECH_TENANT),
        lte(threads.dueAt, new Date()),
        sql`${threads.state} in ('sent','draft') and not exists (
      select from core.inbox_items i where i.dedupe_key=${prefix} || ${threads.id}::text || ':' || ${threads.version}::text)`,
      ),
    )
    .orderBy(threads.dueAt)
    .limit(10);
  for (const row of due)
    await postInboxItem(db, {
      type: 'action_item',
      dedupeKey: prefix + row.id + ':' + row.version,
      title: 'Supplier follow-up due',
      body: 'Check for a reply. Ask the owner to approve a follow-up, schedule a bench test or review an alternate design.',
      evidenceUrl: '/proposals/quotes/' + encodeURIComponent(row.quoteId) + '?tab=engineering',
      createdBy: 'ProTech Engineering',
      notify: false,
    });
}
export async function inquiryTick(db: Db) {
  await reminders(db);
  // One bounded check per job. The queue independently flags overdue dates, even offline.
  await db
    .update(threads)
    .set({
      state: 'uncertain',
      version: sql`${threads.version}+1`,
      events: sql`${threads.events} || jsonb_build_array(jsonb_build_object('kind','uncertain','at',now()))`,
    })
    .where(
      and(
        eq(threads.environment, environment()),
        eq(threads.state, 'sending'),
        lte(threads.updatedAt, new Date(Date.now() - 300000)),
      ),
    );
  const [next] = await db
    .select({ row: threads, visibility: reviews.visibility, owner: settings.approverId })
    .from(threads)
    .innerJoin(reviews, eq(reviews.id, threads.reviewId))
    .innerJoin(settings, eq(settings.environment, threads.environment))
    .where(
      and(
        eq(threads.environment, environment()),
        eq(reviews.tenantId, PROTECH_TENANT),
        lte(threads.pollAt, new Date()),
      ),
    )
    .orderBy(threads.pollAt)
    .limit(1);
  if (!next || !next.owner) return;
  const { row } = next;
  const guard = and(eq(threads.id, row.id), eq(threads.version, row.version));
  const [claim] = await db
    .update(threads)
    .set({ pollAt: new Date(Date.now() + 1800000) })
    .where(and(guard, lte(threads.pollAt, new Date())))
    .returning({ id: threads.id });
  if (!claim) return;
  try {
    const p = await loadPrincipal(db, next.owner);
    const approval = row.events.findLast((e) => e.kind === 'approved');
    if (
      !p?.isAdmin ||
      !approval?.watch ||
      p.userId !== approval.userId ||
      visibility(p) !== next.visibility ||
      !['manage', 'edit'].includes(p.access.proposals) ||
      !['manage', 'edit'].includes(p.access.protrack) ||
      Date.now() - Date.parse(approval.at) > 45 * 86400000
    ) {
      await db.update(threads).set({ pollAt: null, pollError: true }).where(guard);
      return;
    }
    const replies = await checkMailbox(db, row, p.userId, AbortSignal.timeout(8000));
    if (!replies.length) {
      if (row.pollError) await db.update(threads).set({ pollError: false }).where(guard);
      return;
    }
    await db.transaction(async (tx) => {
      const [saved] = await tx
        .update(threads)
        .set({
          events: [...row.events, ...replies],
          version: row.version + 1,
          state: 'reply',
          dueAt: null,
          pollAt: null,
          pollError: false,
          updatedAt: new Date(),
        })
        .where(guard)
        .returning({ id: threads.id });
      if (!saved) return;
      await audit(tx, null, {
        module: 'proposals',
        action: 'engineering.inquiry.matched',
        entity: 'inquiry',
        entityId: row.id,
        after: { count: replies.length },
      });
      await postInboxItem(tx, {
        type: 'action_item',
        dedupeKey: 'engineering.supplier:' + environment() + ':' + row.id + ':' + (row.version + 1),
        title: 'Supplier reply needs review',
        body: 'Check the answer and equipment in Supplier inquiries before relying on it.',
        evidenceUrl: '/proposals/engineering',
        createdBy: 'ProTech Engineering',
        notify: false,
      });
    });
  } catch {
    // Avoid leaking provider content and do not interrupt unrelated engineering work.
    await db.update(threads).set({ pollError: true }).where(guard);
  }
}
