import { createHash, randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { unauthorized } from '../lib/http';

const deployment = process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || 'local';
export const revision = createHash('sha256').update(deployment).digest('hex').slice(0, 24);
const changed = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });

// The revision lets a reconnecting client catch a release even if the connection
// was closed during rollout. This ID carries no authority. Every GET and POST
// still requires a valid token and the current user's permissions.
export function newStreamId(build = revision) {
  return build + '.' + randomUUID();
}

// A short SSE response with a retry interval sends the next check back through
// the deployment alias. A long-lived request stays pinned to the old function.
export function toolEvents(): RequestHandler {
  return (req, res) => {
    if (req.principal?.via !== 'token') throw unauthorized('Use a ProTech OS bot token.');
    if (req.method !== 'GET' || !req.get('Accept')?.includes('text/event-stream')) {
      res.set('Allow', 'GET, POST').sendStatus(405);
      return;
    }
    const previous = req.get('Last-Event-ID') || req.get('Mcp-Session-Id');
    const seen = previous?.split('.')[0];
    const notify = seen && seen !== revision;
    res.set({
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'private, no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.end('retry: 60000\n\nid: ' + newStreamId() + '\n' +
      (notify ? 'event: message\ndata: ' + changed : 'data:') + '\n\n');
  };
}
