// The permanent provider key stays server-side. Live sessions get only a
// short-lived usage token. Recorded retries are forwarded without persistence.
import { raw, Router } from 'express';
import { z } from 'zod';
import { speechParams } from '@shared/photoSpeech';
import { currentPrincipal } from '../access/middleware';
import type { Db } from '../db';
import { badRequest, forbidden, HttpError } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { resolveKey } from '../proposals/consultations/settings';
import { assertTake } from './service';

const grant = z.object({ access_token: z.string().min(1).max(8192) });
const transcript = z.object({ results: z.object({ channels: z.array(z.object({
  alternatives: z.array(z.object({ transcript: z.string() })),
})) }) });

// The worklet sends up to one minute of mono PCM16, with a standard WAV header.
function validAudio(b: Buffer) {
  return Buffer.isBuffer(b) && b.length > 44 && b.length % 2 === 0 &&
    b.toString('ascii', 0, 4) === 'RIFF' && b.readUInt32LE(4) === b.length - 8 &&
    b.toString('ascii', 8, 16) === 'WAVEfmt ' && b.readUInt32LE(16) === 16 &&
    b.readUInt16LE(20) === 1 && b.readUInt16LE(22) === 1 && b.readUInt32LE(24) === 16000 &&
    b.readUInt16LE(34) === 16 && b.toString('ascii', 36, 40) === 'data' && b.readUInt32LE(40) === b.length - 44;
}

export function dictationRoutes(db: Db) {
  const r = Router();
  r.use((req, res, next) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    assertTake(p);
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  // @mcp skip Dictation requires the signed-in user's microphone session and private provider authorization.
  r.get('/provider', async (_req, res) => {
    res.json({ mode: await resolveKey(db, 'deepgram') ? 'deepgram' : 'browser' });
  });

  // @mcp skip Dictation requires the signed-in user's microphone session and private provider authorization.
  r.post('/session', async (req, res) => {
    await rateLimit(db, 'photos:speech:' + currentPrincipal(req).userId, 30, 60_000);
    const key = await resolveKey(db, 'deepgram');
    if (!key) return void res.json({ mode: 'browser' });
    // A transcription-only key can still handle a recording when grants are unavailable.
    try {
      const response = await fetch('https://api.deepgram.com/v1/auth/grant', {
        method: 'POST', headers: { Authorization: 'Token ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl_seconds: 30 }), redirect: 'error', signal: AbortSignal.timeout(4500),
      });
      if (response.ok) {
        const token = grant.parse(await response.json()).access_token;
        return void res.json({ mode: 'live', token });
      }
      if (response.status === 401 || response.status === 402) return void res.json({ mode: 'browser' });
    } catch { /* The recorded route does not require a streaming token. */ }
    res.json({ mode: 'recorded' });
  });

  // @mcp skip Dictation requires the signed-in user's microphone session and private provider authorization.
  r.post('/audio', raw({ type: 'audio/wav', limit: 2_200_000, inflate: false }), async (req, res) => {
    if (!validAudio(req.body)) throw badRequest('A short microphone recording is required.');
    await rateLimit(db, 'photos:audio:' + currentPrincipal(req).userId, 15, 60_000);
    const key = await resolveKey(db, 'deepgram');
    if (!key) throw new HttpError(503, 'Dictation is unavailable. Try keyboard dictation.');
    let text: string | undefined;
    try {
      const response = await fetch('https://api.deepgram.com/v1/listen?' + speechParams(), {
        method: 'POST', headers: { Authorization: 'Token ' + key, 'Content-Type': 'audio/wav' },
        body: new Uint8Array(req.body), redirect: 'error', signal: AbortSignal.timeout(15000),
      });
      if (response.ok) text = transcript.parse(await response.json()).results.channels[0]?.alternatives[0]?.transcript.trim();
    } catch { /* Do not log microphone audio, credentials or provider messages. */ }
    if (text == null) throw new HttpError(502, 'Dictation failed. Try again or use keyboard dictation.');
    res.json({ text });
  });
  return r;
}
