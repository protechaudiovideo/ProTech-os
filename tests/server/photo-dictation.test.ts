import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { resetEnvCache } from '../../server/env';
import { app, createUser, loggedIn, resetDb } from './helpers';

const url = '/api/photos/dictation';
const key = 'test-key-never-in-client';
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('DEEPGRAM_API_KEY', key);
  resetEnvCache();
  await createUser({ email: 'tech@camera.test', role: 'technician' });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); resetEnvCache(); });

it('requires a signed-in photo editor and never discloses the underlying credential', async () => {
  const provider = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ access_token: 'temporary', expires_in: 30 }));
  await request(app).post(url + '/session').expect(401);
  await createUser({ email: 'va@camera.test', role: 'virtual_assistant' });
  const va = await loggedIn('va@camera.test');
  await va.post(url + '/session').expect(403);
  await va.post(url + '/audio').expect(403);
  const tech = await loggedIn('tech@camera.test');
  await tech.get(url + '/provider').expect(200, { mode: 'deepgram' });
  expect(provider).not.toHaveBeenCalled();
  const session = await tech.post(url + '/session').expect(200, { mode: 'live', token: 'temporary' });
  expect(session.headers['cache-control']).toContain('no-store');
  expect(provider.mock.calls[0][0]).toBe('https://api.deepgram.com/v1/auth/grant');
  expect(provider.mock.calls[0][1]?.body).toBe(JSON.stringify({ ttl_seconds: 30 }));
});

it('falls back to browser speech when no credential is configured', async () => {
  vi.stubEnv('DEEPGRAM_API_KEY', '');
  resetEnvCache();
  const tech = await loggedIn('tech@camera.test');
  await tech.get(url + '/provider').expect(200, { mode: 'browser' });
  await tech.post(url + '/session').expect(200, { mode: 'browser' });
});

it('accepts only bounded WAV for the recorded fallback and returns just the transcript', async () => {
  const provider = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('', { status: 403 }))
    .mockResolvedValueOnce(Response.json({ results: { channels: [{ alternatives: [{ transcript: 'Cat6 cable.' }] }] } }))
    .mockResolvedValueOnce(new Response('internal error', { status: 500 }));
  const tech = await loggedIn('tech@camera.test');
  await tech.post(url + '/session').expect(200, { mode: 'recorded' });
  const send = (b: Buffer) => tech.post(url + '/audio').set('Content-Type', 'audio/wav').send(b);
  await send(Buffer.alloc(80)).expect(400);
  await send(Buffer.alloc(2_200_001)).expect(413);
  const wav = Buffer.from('524946462800000057415645666d74201000000001000100803e0000007d000002001000646174610400000001000200', 'hex');
  await send(wav).expect(200, { text: 'Cat6 cable.' });
  const query = new URL(String(provider.mock.calls[1][0])).searchParams;
  expect(query.get('model')).toBe('nova-3');
  expect(query.getAll('keyterm')).toContain('Lutron');
  const failed = await send(wav).expect(502);
  expect(failed.text).not.toContain('internal error');
});
