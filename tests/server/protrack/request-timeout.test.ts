// Ported unchanged from the Replit app's server/request-timeout.test.ts (node:test → vitest; imports point at server/protrack/).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'vitest';
import { boundedRequestSignal } from '../../../server/protrack/request-timeout';

test('request deadline also cancels a response body stalled after headers', async () => {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.write('headers arrived');
    // Deliberately leave the body open.
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const response = await fetch(`http://127.0.0.1:${address.port}`, {
      signal: boundedRequestSignal(undefined, 500),
    });
    await assert.rejects(response.text());
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close(error => error ? reject(error) : resolve()),
    );
  }
});

test('caller cancellation is preserved alongside the deadline', async () => {
  const caller = new AbortController();
  const signal = boundedRequestSignal(caller.signal, 10_000);
  caller.abort(new Error('caller cancelled'));

  assert.equal(signal.aborted, true);
  assert.equal(signal.reason, caller.signal.reason);
});