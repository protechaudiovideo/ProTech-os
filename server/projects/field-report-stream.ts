import { z } from 'zod';
import type { Db } from '../db';
import { resolveKey } from '../proposals/consultations/settings';

const grant = z.object({ access_token: z.string().min(1).max(8192) });

// A key can transcribe WAV files without permission to create a temporary
// streaming token. In that case keep the same provider and retry on Stop.
export async function fieldReportStreamToken(db: Db) {
  const key = await resolveKey(db, 'deepgram');
  if (key) {
    try {
      const response = await fetch('https://api.deepgram.com/v1/auth/grant', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(4500),
        headers: { Authorization: 'Token ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl_seconds: 30 }),
      });
      if (response.ok) {
        const { access_token } = grant.parse(await response.json());
        if (access_token !== key) return { token: access_token };
      }
    } catch { /* Do not expose the provider response or credentials. */ }
  }
  return { token: null };
}
