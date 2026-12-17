// Gmail is stubbed at the same read-only transport used by Package Track.
import { eq } from 'drizzle-orm';
import { PDFDocument } from 'pdf-lib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { users as mailboxes } from '@shared/schema/protrack';
import { readPartnerMail, partnerMailboxConnected } from '../../server/balances/partner-mail';
import { resetEnvCache } from '../../server/env';
import { setGoogleFetch, sealToken, storedGmailTokens } from '../../server/protrack/gmail';
import { BUSINESS_MAILBOX } from '../../server/purchasing/ledger-mail';
import { createUser, db, resetDb } from './helpers';

const signal = () => new AbortController().signal;
const encode = (value: string) => Buffer.from(value).toString('base64url');
const auth = 'mx.google.com; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=snapone.com';
const message = (subject: string, parts: unknown[], from = 'Vendor <person@snapone.com>', result = auth) => ({
  internalDate: '1752550000000',
  payload: {
    headers: [
      { name: 'From', value: from }, { name: 'Subject', value: subject },
      { name: 'Authentication-Results', value: result },
    ],
    parts,
  },
});
async function pdf(text?: string) {
  const doc = await PDFDocument.create();
  const page = doc.addPage();
  if (text) page.drawText(text);
  return Buffer.from(await doc.save()).toString('base64url');
}

async function connect(gmailEmail = BUSINESS_MAILBOX, active = true) {
  const user = await createUser({ email: gmailEmail, role: 'admin', active });
  await db.insert(mailboxes).values({
    coreUserId: user.id, gmailEmail,
    gmailAccessToken: sealToken('test-token'), gmailRefreshToken: sealToken('test-refresh'),
  });
}

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
  vi.stubEnv('GOOGLE_CLIENT_ID', 'test-client');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'test-secret');
  resetEnvCache();
  setGoogleFetch(async () => { throw new Error('Unexpected Google request'); });
  await resetDb();
});
afterEach(() => {
  setGoogleFetch(null);
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('requires the connected company mailbox of an active account', async () => {
  await connect('other@example.test');
  await connect(BUSINESS_MAILBOX, false);
  expect(await partnerMailboxConnected(db)).toBe(false);
  await expect(readPartnerMail(db, new Set(), signal())).rejects.toMatchObject({ reason: 'not_configured' });
});

it('reads archived and trashed documents across pages, including orders, without revisiting saved mail', async () => {
  await connect(BUSINESS_MAILBOX.toUpperCase());
  expect(await partnerMailboxConnected(db)).toBe(true);
  const paths: string[] = [];
  const calls: string[] = [];
  const invoice = await pdf('Invoice number INV-1234567');
  const imageOnly = await pdf();
  setGoogleFetch(async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    calls.push(init.method!);
    paths.push(pathname.split('/messages')[1]);
    if (pathname.endsWith('/messages')) {
      expect(searchParams.get('includeSpamTrash')).toBe('true');
      expect(searchParams.get('q')).toContain('in:anywhere newer_than:90d');
      expect(searchParams.get('q')).toContain('subject:confirmation');
      return Response.json(searchParams.get('pageToken') === 'next'
        ? { messages: [{ id: 'invoice' }, { id: 'receipt' }] }
        : { messages: [{ id: 'known' }, { id: 'order' }, { id: 'invoice' }], nextPageToken: 'next' });
    }
    if (pathname.endsWith('/order')) return Response.json(message('Snap One Partner Store Order Confirmation', [
      { mimeType: 'text/html', body: { data: encode('<p>Sales order: SO-1234567</p><p>Total: $12.00</p>') } },
    ]));
    if (pathname.endsWith('/invoice')) return Response.json(message('Snap One Partner Store Invoice', [
      { parts: [{ mimeType: 'application/octet-stream', filename: 'invoice.PDF', body: { attachmentId: 'file' } }] },
    ]));
    if (pathname.endsWith('/receipt')) return Response.json(message('SNAP ONE PARTNER STORE RECEIPT - S123456', [
      { mimeType: 'text/plain', body: { data: encode('Receipt attached') } },
      { mimeType: 'application/pdf', body: { data: imageOnly } },
    ], 'SnapOnePartnerStoreAR@adiglobal.com', auth.replace('snapone.com', 'adiglobal.com')));
    if (pathname.endsWith('/attachments/file')) return Response.json({ data: invoice });
    throw new Error('Unexpected message');
  });
  const docs = await readPartnerMail(db, new Set(['known']), signal());
  expect(paths).toEqual(['', '', '/order', '/invoice', '/invoice/attachments/file', '/receipt']);
  expect(new Set(calls)).toEqual(new Set(['GET']));
  expect(docs).toMatchObject([
    { id: 'order', body: 'Sales order: SO-1234567\nTotal: $12.00', pdfs: [] },
    { id: 'invoice', pdfs: ['Invoice number INV-1234567'] },
    { id: 'receipt', body: 'Receipt attached', pdfs: [''] },
  ]);
});

it('isolates Partner Store and never downloads attachments from an unverified sender', async () => {
  await connect();
  const attachment = [{ mimeType: 'application/pdf', body: { attachmentId: 'forbidden' } }];
  const subject = 'Snap One Partner Store Invoice';
  const fixtures: Record<string, unknown> = {
    spoof: message(subject, attachment, 'vendor@elsewhere.test'),
    dmarc: message(subject, attachment, 'vendor@snapone.com', auth.replace('pass', 'fail')),
    adi: message('Your Snap One Invoice 12345', attachment),
  };
  setGoogleFetch(async url => Response.json(url.endsWith('format=full')
    ? fixtures[new URL(url).pathname.split('/').pop()!]
    : { messages: Object.keys(fixtures).map(id => ({ id })) }));
  const docs = await readPartnerMail(db, new Set(), signal());
  expect(docs.map(d => d.id)).toEqual(['spoof', 'dmarc']);
  for (const doc of docs) expect(doc).toMatchObject({ subject: 'Unverified sender', from: '', body: '', pdfs: [] });
});

it('refreshes an expired grant and seals the new token without restoring a disconnected mailbox', async () => {
  await connect();
  await db.update(mailboxes).set({ gmailTokenExpiry: new Date(0) });
  let disconnect = false;
  setGoogleFetch(async url => {
    if (url.startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'new-token', expires_in: 600 });
    if (disconnect) await db.update(mailboxes).set({ gmailAccessToken: null }).where(eq(mailboxes.gmailEmail, BUSINESS_MAILBOX));
    return Response.json({});
  });
  await readPartnerMail(db, new Set(), signal());
  const [updated] = await db.select().from(mailboxes);
  expect(updated.gmailAccessToken).not.toContain('new-token');
  expect(storedGmailTokens(updated).accessToken).toBe('new-token');
  disconnect = true;
  await db.update(mailboxes).set({ gmailTokenExpiry: new Date(0) });
  await readPartnerMail(db, new Set(), signal());
  expect(await partnerMailboxConnected(db)).toBe(false);
});

it('stops on a repeated page token and never returns a partial scan', async () => {
  await connect();
  setGoogleFetch(async () => Response.json({ messages: [{ id: 'incomplete' }], nextPageToken: 'loop' }));
  await expect(readPartnerMail(db, new Set(), signal())).rejects.toMatchObject({ reason: 'site_unavailable' });
});
