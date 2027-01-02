// Read distributor documents through the existing read-only Package Track grant.
// No Gmail state changes or vendor links. Raw mail/PDF text exists only for this scan.
import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { users } from '@shared/schema/core';
import { users as mailboxes } from '@shared/schema/protrack';
import type { SiteId } from '@shared/balances/types';
import { snapavDocument, snapavSearch } from './snapav-mail';
import { originDocument, originSearch } from './origin-mail';
import type { Db } from '../db';
import { loadPdfParse } from '../platform/pdf-parse';
import { getGmailClientForUser, sealToken, storedGmailTokens, type GmailClient } from '../protrack/gmail';
import { authenticated } from '../protrack/shipping-evidence';
import { htmlToText } from '../purchasing/email-parse';
import { BUSINESS_MAILBOX } from '../purchasing/ledger-mail';
import { ReaderError } from './errors';

export type PartnerMail = { id: string; date: string; subject: string; from: string; body: string; pdfs: string[] };

// Local parts can be individual reps. Restrict to the branded documents, since
// Snap AV also uses these domains for a different account.
const search = 'in:anywhere newer_than:90d {from:snapone.com from:adiglobal.com} subject:"Snap One Partner Store" ' +
  '{subject:invoice subject:statement subject:credit subject:receipt subject:payment subject:remittance subject:confirmation subject:RMA subject:return}';
const partnerDocument = /^snap one partner store (?:invoice|order confirmation|account statement|credit memo|receipt|payment|remittance|rma|return)\b/i;
const feeds = {
  snapone: { query: search, subject: partnerDocument, domains: ['snapone.com', 'adiglobal.com'] },
  snapav: { query: snapavSearch, subject: snapavDocument, domains: ['snapav.com', 'snapone.com', 'adiglobal.com'] },
  origin: { query: originSearch, subject: originDocument, domains: ['originacoustics.com', 'originacoustics.net'] },
};
const reconnect = () => new ReaderError('not_configured', 'Reconnect the company Gmail account in Package Track to read distributor documents.');

async function companyMailbox(db: Db) {
  const rows = await db.select({ mailbox: mailboxes }).from(mailboxes)
    .innerJoin(users, eq(users.id, mailboxes.coreUserId))
    .where(and(eq(users.isActive, true), eq(sql`lower(${mailboxes.gmailEmail})`, BUSINESS_MAILBOX), isNotNull(mailboxes.gmailAccessToken)))
    .orderBy(desc(mailboxes.updatedAt));
  return rows.find(({ mailbox }) => {
    const tokens = storedGmailTokens(mailbox);
    return tokens.accessToken && (tokens.refreshToken || !mailbox.gmailTokenExpiry || mailbox.gmailTokenExpiry > new Date());
  })?.mailbox;
}

export async function partnerMailboxConnected(db: Db): Promise<boolean> {
  return !!(await companyMailbox(db));
}

type Part = {
  mimeType?: string;
  filename?: string;
  body?: { data?: string; attachmentId?: string; size?: number };
  parts?: Part[];
  headers?: { name: string; value: string }[];
};

async function extractPdf(bytes: Buffer): Promise<string> {
  const { PDFParse } = await loadPdfParse();
  const parser = new PDFParse({ data: new Uint8Array(bytes), verbosity: 0 });
  try {
    // Keep lines and columns intact. Image-only receipts go to review, never to a guessed payment.
    return (await parser.getText()).pages.map(page => page.text).join('\n').trim();
  } finally {
    await parser.destroy();
  }
}

async function readDocument(gmail: GmailClient, id: string, signal: AbortSignal, site: SiteId): Promise<PartnerMail | null> {
  const messages = gmail.users.messages;
  const { data } = await messages.get({ id, format: 'full' });
  const date = new Date(Number(data.internalDate)).toISOString();
  const payload: Part = data.payload;
  const headers = (name: string) => (payload.headers ?? []).filter(h => h.name.toLowerCase() === name);
  const froms = headers('from');
  const subjects = headers('subject');
  const raw = froms.length === 1 ? froms[0].value.trim().toLowerCase() : '';
  const from = /^[^<>]*<([^<>]+)>$/.exec(raw)?.[1] ?? raw;
  const domain = /^[^\s@<>,]+@([a-z0-9.-]+)$/.exec(from)?.[1];
  const subject = subjects[0]?.value.replace(/\s+/g, ' ').trim() ?? '';
  if (subjects.length === 1 && !feeds[site].subject.test(subject)) return null;
  const auth = headers('authentication-results')[0]?.value ?? '';
  if (subjects.length !== 1 || !domain || !feeds[site].domains.includes(domain) || !authenticated(auth, domain)) {
    return { id, date, subject: 'Unverified sender', from: '', body: '', pdfs: [] };
  }
  const pdfs: string[] = [];
  const plain: string[] = [];
  const html: string[] = [];
  async function visit(part: Part) {
    signal.throwIfAborted();
    const mime = part.mimeType?.toLowerCase();
    if (mime === 'message/rfc822') return;
    if (part.parts?.length) {
      for (const child of part.parts) await visit(child);
      return;
    }
    // Some vendor PDFs arrive as application/octet-stream.
    const pdf = mime === 'application/pdf' || /\.pdf$/i.test(part.filename ?? '');
    if (!pdf && (part.filename || (mime !== 'text/plain' && mime !== 'text/html'))) return;
    const limit = pdf ? 8_000_000 : 512_000;
    if ((part.body?.size ?? 0) > limit || (pdf && pdfs.length >= 8)) throw new Error('Document exceeds limit');
    let encoded = part.body?.data;
    if (!encoded && part.body?.attachmentId) {
      encoded = (await messages.attachments.get({ messageId: id, id: part.body.attachmentId })).data.data;
    }
    if (!encoded && !pdf && !part.body?.size) return;
    if (!encoded || typeof encoded !== 'string') throw new Error('Missing document');
    const bytes = Buffer.from(encoded, 'base64url');
    if (bytes.length > limit) throw new Error('Document exceeds limit');
    if (pdf) {
      // A corrupt attachment cannot suppress the rest of the inbox. Empty text is review evidence only.
      try { pdfs.push(await extractPdf(bytes)); } catch { pdfs.push(''); }
    }
    else if (mime === 'text/plain') plain.push(bytes.toString('utf8'));
    else html.push(htmlToText(bytes.toString('utf8')).replace(/[ \t]*\n[ \t]*/g, '\n'));
  }
  await visit(payload);
  return { id, date, subject, from, body: plain.join('\n').trim() || html.join('\n').trim(), pdfs };
}

export async function readPartnerMail(db: Db, known: Set<string>, signal: AbortSignal, site: SiteId = 'snapone'): Promise<PartnerMail[]> {
  const mailbox = await companyMailbox(db);
  if (!mailbox) throw reconnect();
  try {
    signal.throwIfAborted();
    const client = await getGmailClientForUser(mailbox, signal);
    const ids = new Set<string>();
    const pages = new Set<string>();
    let pageToken: string | undefined;
    do {
      signal.throwIfAborted();
      const { data } = await client.gmail.users.messages.list({ q: feeds[site].query, includeSpamTrash: true, maxResults: 100, pageToken });
      for (const { id } of data.messages ?? []) {
        if (id && !known.has(id)) ids.add(id);
      }
      pageToken = data.nextPageToken;
      if (pageToken) {
        if (pages.has(pageToken)) throw new Error('Gmail repeated a page');
        pages.add(pageToken);
      }
    } while (pageToken);

    const result: PartnerMail[] = [];
    for (const id of ids) {
      signal.throwIfAborted();
      const mail = await readDocument(client.gmail, id, signal, site);
      if (mail) result.push(mail);
    }
    signal.throwIfAborted();
    // Do not overwrite a new connection or restore a disconnected mailbox during a long scan.
    if (client.newTokens) {
      await db.update(mailboxes).set({
        gmailAccessToken: sealToken(client.newTokens.accessToken), gmailTokenExpiry: client.newTokens.expiry, updatedAt: new Date(),
      }).where(and(eq(mailboxes.id, mailbox.id), eq(mailboxes.gmailAccessToken, mailbox.gmailAccessToken!)));
    }
    return result;
  } catch (error) {
    if (error instanceof Error && /Gmail API returned 401|invalid_grant|Google token request failed \(40[01]/i.test(error.message)) throw reconnect();
    throw new ReaderError('site_unavailable', 'The distributor Gmail scan could not finish. Try again later.');
  }
}
