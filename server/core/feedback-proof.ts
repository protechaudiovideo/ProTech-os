import { conflict } from '../lib/http';
import { revision } from '../platform/mcp-refresh';

const origin = 'https://os.protechaudiovideo.com';
const commit = /^[0-9a-f]{40}$/;

// Keep the public response limited to revision identifiers. Never echo the commit
// message, branch, author or any other deployment metadata.
export function deploymentHeaders(): Record<string, string> {
  const sha = process.env.VERCEL_GIT_COMMIT_SHA ?? '';
  if (!commit.test(sha)) return {};
  const demo = /^Release verified demo ([a-f0-9]{40})$/.exec(
    (process.env.VERCEL_GIT_COMMIT_MESSAGE ?? '').trim(),
  )?.[1];
  return {
    'X-ProTech-Commit': sha,
    ...(demo && process.env.VERCEL_ENV === 'production' ? { 'X-ProTech-Demo': demo } : {}),
  };
}

// A job can finish only on the exact promoted release, and only while the public
// production hostname serves the same build. Never trust a URL supplied by a worker.
export async function verifyDevelopmentRelease(demoSha: string, productionSha: string): Promise<void> {
  const headers = deploymentHeaders();
  if (process.env.VERCEL_ENV !== 'production' || process.env.APP_URL?.replace(/\/$/, '') !== origin ||
      !commit.test(demoSha) || !commit.test(productionSha) ||
      demoSha !== headers['X-ProTech-Demo'] || productionSha !== headers['X-ProTech-Commit']) {
    throw conflict('The matching release is not running in production.');
  }
  const verified = await fetch(origin + '/api/health', {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
  }).then(async r => r.ok && r.headers.get('X-ProTech-Commit') === productionSha
    && r.headers.get('X-ProTech-Demo') === demoSha && r.headers.get('X-ProTech-Revision') === revision
    && (await r.json() as { ok?: unknown }).ok === true).catch(() => false);
  if (!verified) throw conflict('Live release verification has not passed.');
}
