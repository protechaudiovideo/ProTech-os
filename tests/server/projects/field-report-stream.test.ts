import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamReport } from '../../../client/src/pages/projects-app/field-reports/stream';
import * as settings from '../../../server/proposals/consultations/settings';
import { agent, createUser, loggedIn, resetDb } from '../helpers';

const tokenPath = '/api/projects/field-reports/voice/token';
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('limits short-lived Deepgram grants to consenting report editors and keeps secrets private', async () => {
  await resetDb();
  const writer = await loggedIn((await createUser({ role: 'technician', email: 'writer@e2e.test' })).email);
  const reader = await loggedIn((await createUser({ role: 'virtual_assistant', email: 'viewer@e2e.test' })).email);
  const key = vi.spyOn(settings, 'resolveKey').mockResolvedValue('fixture-permanent');
  const call = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', call);
  const request = (user = writer) => user.post(tokenPath).set('X-Report-Consent', 'transcribe');
  await request(agent()).expect(401);
  await request(reader).expect(403);
  await writer.post(tokenPath).expect(400);
  expect(call).not.toHaveBeenCalled();
  call.mockResolvedValueOnce(Response.json({ access_token: 'short-lived', private: 'provider details' }));
  const result = await request().expect(200);
  expect(result.headers['cache-control']).toContain('no-store');
  expect(result.body).toEqual({ token: 'short-lived' });
  expect(call).toHaveBeenCalledWith('https://api.deepgram.com/v1/auth/grant', expect.objectContaining({
    method: 'POST', redirect: 'error', body: JSON.stringify({ ttl_seconds: 30 }),
    headers: { Authorization: 'Token fixture-permanent', 'Content-Type': 'application/json' },
  }));
  call.mockResolvedValueOnce(new Response('private incident', { status: 403 }))
    .mockResolvedValueOnce(Response.json({ access_token: 'fixture-permanent' }))
    .mockRejectedValueOnce(new Error('private incident'))
    .mockResolvedValueOnce(Response.json({}));
  for (let i = 0; i < 4; i++) expect((await request().expect(200)).body).toEqual({ token: null });
  key.mockResolvedValue(null);
  expect((await request().expect(200)).body).toEqual({ token: null });
  await request().expect(429);
  expect(call).toHaveBeenCalledTimes(5);
});

class Socket {
  static OPEN = 1;
  static latest: Socket;
  readyState = 0;
  bufferedAmount = 0;
  onopen?: () => void;
  onmessage?: (data: { data: string }) => void;
  onclose?: () => void;
  send = vi.fn();
  close = vi.fn();
  constructor(public url: string, public protocols: string[]) { Socket.latest = this; }
  message(response: object) { this.onmessage?.({ data: JSON.stringify(response) }); }
  result(transcript: string, start: number, duration: number, final = true) {
    this.message({ type: 'Results', is_final: final, start, duration, channel: { alternatives: [{ transcript }] } });
  }
}

const frame = () => Int16Array.from({ length: 640 }, (_, i) => i);
async function begin(token: string | null = 'temp.token') {
  const controller = new AbortController();
  const finish = vi.fn(), interim = vi.fn(), fallback = vi.fn();
  const session = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ token }) });
  vi.stubGlobal('fetch', session);
  vi.stubGlobal('WebSocket', Socket);
  const recording = streamReport({ signal: controller.signal, interim, fallback, finish });
  recording.push(frame());
  await Promise.resolve();
  await Promise.resolve();
  const socket = Socket.latest;
  if (token) {
    socket.readyState = Socket.OPEN;
    socket.onopen!();
  }
  return { controller, recording, socket, finish, interim, fallback, session };
}

describe('report speech stream with synthetic mono samples', () => {
  it('flushes audio captured during connection and replaces provisional words without repeating finalized text', async () => {
    const { recording, socket, interim, session, finish } = await begin();
    expect(session).toHaveBeenCalledWith(tokenPath, expect.objectContaining({
      method: 'POST', cache: 'no-store', headers: { 'X-Report-Consent': 'transcribe' },
    }));
    const url = new URL(socket.url);
    expect(url.host).toBe('api.deepgram.com');
    expect(url.searchParams.get('mip_opt_out')).toBe('true');
    expect(url.searchParams.get('interim_results')).toBe('true');
    expect(url.searchParams.getAll('keyterm')).toContain('Denon');
    expect(url.href).not.toContain('temp.token');
    expect(socket.protocols).toEqual(['bearer', 'temp.token']);
    expect(socket.send).toHaveBeenCalledWith(frame());
    socket.result('Test the', 0, 0.03, false);
    socket.result('Tested h d m i.', 0, 0.04);
    socket.result('Tested h d m i.', 0, 0.04);
    recording.push(frame());
    socket.result('Need', 0.04, 0.03, false);
    expect(interim).toHaveBeenLastCalledWith('Tested HDMI. Need');
    recording.stop();
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'CloseStream' }));
    expect(finish).not.toHaveBeenCalled();
    socket.result('Need one more run.', 0.04, 0.04);
    socket.message({ type: 'Metadata' });
    socket.onclose?.();
    expect(finish).toHaveBeenCalledExactlyOnceWith([], 'Tested HDMI. Need one more run.');
  });

  it('recovers provisional words if Deepgram closes without finalizing them', async () => {
    const { recording, socket, finish } = await begin();
    socket.result('Not yet tested', 0, 0.03, false);
    recording.stop();
    socket.message({ type: 'Metadata' });
    expect(finish).toHaveBeenCalledExactlyOnceWith([frame()], '');
  });

  it('retains only unfinished audio after an interruption, even with a partial frame', async () => {
    const { recording, socket, finish, fallback } = await begin();
    socket.result('Installed.', 0, 0.025);
    socket.onclose!();
    recording.push(frame());
    recording.stop();
    expect(fallback).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith([frame().slice(400), frame()], 'Installed.');
  });

  it('keeps the whole dictation available when a recording-only key cannot stream', async () => {
    const { recording, finish, fallback } = await begin(null);
    recording.push(frame());
    recording.stop();
    expect(fallback).toHaveBeenCalledOnce();
    expect(finish).toHaveBeenCalledExactlyOnceWith([frame(), frame()], '');
  });

  it('flushes a stalled socket to the recorded route and never retries after cancel', async () => {
    vi.useFakeTimers();
    const a = await begin();
    a.recording.stop();
    vi.advanceTimersByTime(4600);
    expect(a.finish).toHaveBeenCalledExactlyOnceWith([frame()], '');
    const b = await begin();
    b.recording.stop();
    b.controller.abort();
    vi.advanceTimersByTime(4600);
    expect(b.socket.close).toHaveBeenCalledOnce();
    expect(b.finish).not.toHaveBeenCalled();
  });
});
