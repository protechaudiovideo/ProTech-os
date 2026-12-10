// Ported from the Replit app's server/gmail-transport.test.ts (node:test → vitest).
// The app drove googleapis' OAuth2 and Gmail clients through its own transport; ProTech OS calls Google's REST API
// directly through the same transport (googleRequest), so each case now runs through ProTrack's own Gmail client
// (getGmailClientForUser / refreshAccessToken) with every Google address answered by a local 127.0.0.1 server.
// Kept: stalled headers, body and token refresh are cancelled by the deadline and release the scan lock (now the
// database lock, scan.ts); no retries on 429 with a huge Retry-After; a gzip response is read whole; the whole-scan
// deadline reaches the request; Amazon search pages and de-duplicates.
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeAll, test } from 'vitest';
import { googleRequest, mergeAmazonCandidateMessages } from '../../../server/protrack/gmail-transport';
import { getGmailClientForUser, refreshAccessToken, sealToken, setGoogleFetch } from '../../../server/protrack/gmail';
import { acquireScanLock, releaseScanLock } from '../../../server/protrack/scan';
import { users } from '@shared/schema/protrack';
import { resetEnvCache } from '../../../server/env';
import { db, resetDb } from '../helpers';

beforeAll(async () => {
  process.env.GOOGLE_CLIENT_ID = 'test-client';
  process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
  process.env.DATA_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  resetEnvCache();
  await resetDb();
});
afterEach(() => setGoogleFetch(null));

async function listen(handler: Parameters<typeof createServer>[1]) {
  const server = createServer(handler);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  return { server, url: `http://127.0.0.1:${address.port}` };
}
async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}
/** Every Google URL goes to the local server, through the app's real transport with a short deadline. */
function toLocal(url: string, timeoutMs = 30_000) {
  setGoogleFetch((target, init, signal) => {
    const u = new URL(target);
    return googleRequest(`${url}${u.pathname}${u.search}`, init, signal, timeoutMs);
  });
}
async function gmailUser(expired = false) {
  const [u] = await db.insert(users).values({
    email: `t${Date.now()}${Math.random()}@example.com`, gmailAccessToken: sealToken('test'), gmailRefreshToken: sealToken('test'),
    gmailTokenExpiry: expired ? new Date(Date.now() - 1000) : new Date(Date.now() + 3600_000),
  }).returning();
  return u!;
}

for (const stage of ['headers', 'body', 'token-refresh'] as const) {
  test(`real Google OAuth transport cancels stalled ${stage} and releases scan lock`, { timeout: 5000 }, async () => {
    const { server, url } = await listen((_req, res) => {
      if (stage === 'body') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.write('{"messages":');
      }
    });
    const socketClosed = new Promise<void>(resolve => {
      server.once('connection', socket => socket.once('close', () => resolve()));
    });
    try {
      toLocal(url, 100);
      const user = await gmailUser(stage === 'token-refresh');
      const owner = await acquireScanLock(user.id);
      assert(owner);
      try {
        await assert.rejects((async () => {
          if (stage === 'token-refresh') await refreshAccessToken('test');
          else {
            const { gmail } = await getGmailClientForUser(user);
            await gmail.users.messages.get({ userId: 'me', id: 'test', format: 'full' });
          }
        })());
      } finally {
        await releaseScanLock(user.id, owner);
      }
      await socketClosed;
      const again = await acquireScanLock(user.id);
      assert(again, 'the lock is free again after the failed request');
      await releaseScanLock(user.id, again);
    } finally {
      await close(server);
    }
  });
}

test('Gmail service does not re-enable retries or wait on a huge Retry-After', { timeout: 3000 }, async () => {
  let calls = 0;
  const { server, url } = await listen((_req, res) => {
    calls++;
    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '172800' });
    res.end(JSON.stringify({ error: { message: 'rate limited' } }));
  });
  try {
    toLocal(url);
    const { gmail } = await getGmailClientForUser(await gmailUser());
    await assert.rejects(gmail.users.messages.get({ userId: 'me', id: 'test' }));
    assert.equal(calls, 1);
  } finally {
    await close(server);
  }
});

test('real Gmail service reads a complete compressed response', async () => {
  const { server, url } = await listen((req, res) => {
    assert.equal(req.method, 'GET');
    assert.equal(req.url, '/gmail/v1/users/me/messages/test?format=full');
    res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
    res.end(gzipSync(JSON.stringify({ id: 'test', payload: { headers: [] } })));
  });
  try {
    toLocal(url);
    const { gmail } = await getGmailClientForUser(await gmailUser());
    const result = await gmail.users.messages.get({ userId: 'me', id: 'test', format: 'full' });
    assert.equal(result.data.id, 'test');
  } finally {
    await close(server);
  }
});

test('whole-scan cancellation reaches the actual Google request', async () => {
  const controller = new AbortController();
  controller.abort(new Error('scan deadline'));
  await assert.rejects(googleRequest('http://127.0.0.1:1', {}, controller.signal));
  setGoogleFetch((u, init, signal) => googleRequest('http://127.0.0.1:1', init, signal));
  const { gmail } = await getGmailClientForUser(await gmailUser(), controller.signal);
  await assert.rejects(gmail.users.messages.list({ userId: 'me', q: 'x' }));
});

test('Amazon search includes later pages and deduplicates broad results', async () => {
  const calls: any[] = [];
  const gmail = { users: { messages: { list: async (args: any) => {
    calls.push(args);
    return { data: args.pageToken
      ? { messages: [{ id: 'delivered' }] }
      : { messages: [{ id: 'existing' }], nextPageToken: 'page2' } };
  } } } };
  const messages = [{ id: 'existing' }];
  await mergeAmazonCandidateMessages(gmail, 123, messages, new Set(['existing']));
  assert.deepEqual(messages.map(m => m.id), ['existing', 'delivered']);
  assert.equal(calls[1].pageToken, 'page2');
  assert.match(calls[0].q, /in:anywhere.*from:amazon\.com/);
  assert.equal(calls[0].includeSpamTrash, true);
});
