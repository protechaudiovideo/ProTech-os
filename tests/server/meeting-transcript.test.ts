import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetEnvCache } from '../../server/env';
import { saveCredential } from '../../server/integrations/credentials';
import { fetchMeetingTranscript } from '../../server/integrations/meeting-transcript';
import { setIntegrationSetting } from '../../server/integrations/settings';
import { db, resetDb } from './helpers';

const id = 'sample_123-Q';
const secret = 'private-fixture-key';
const sentences = [
  { speaker_name: ' Pat ', start_time: 0.6, text: 'Can you move\nthe light?' },
  { speaker_name: 'Installer', start_time: 63.9, text: ' Yes,\tto the hall. ' },
  { speaker_name: null, start_time: null, text: 'OK.' },
];
const data = { transcript: { id, sentences } };
const request = vi.fn<typeof fetch>();

beforeEach(async () => {
  await resetDb();
  vi.stubEnv('FIREFLIES_API_KEY', undefined);
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
  resetEnvCache();
  vi.stubGlobal('fetch', request.mockReset());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

describe('Authorized meeting transcript reader', () => {
  it('uses the sealed integration credential and fixed provider endpoint, with all sentences in order', async () => {
    await saveCredential(db, 'FIREFLIES_API_KEY', secret, null);
    await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
    request.mockResolvedValueOnce(Response.json({ data }));
    expect(await fetchMeetingTranscript(db, id)).toBe(
      '[00:00] Pat: Can you move the light?\n[01:03] Installer: Yes, to the hall.\nUnknown speaker: OK.',
    );
    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe('https://api.fireflies.ai/graphql');
    expect(options).toMatchObject({ method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { Authorization: 'Bearer ' + secret } });
    expect(options!.body).not.toContain(secret);
    expect(JSON.parse(String(options!.body))).toMatchObject({ query: expect.stringContaining('sentences'), variables: { id } });
  });

  it('does not call a provider for invalid IDs, a disabled integration or missing credentials', async () => {
    for (const bad of ['', 'a/b', 'a\nb', 'x'.repeat(201)]) {
      await expect(fetchMeetingTranscript(db, bad)).rejects.toThrow('Invalid');
    }
    await expect(fetchMeetingTranscript(db, id)).rejects.toThrow('disabled');
    await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
    await expect(fetchMeetingTranscript(db, id)).rejects.toThrow('API key');
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects partial, empty, invalid or mismatched transcripts and strips sensitive error details', async () => {
    vi.stubEnv('FIREFLIES_API_KEY', secret);
    resetEnvCache();
    await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
    for (const failed of [
      Response.json({ data, errors: [{ message: secret }] }),
      Response.json({ data: { transcript: { id: 'other', sentences } } }),
      Response.json({ data: { transcript: { id, sentences: [{ text: '  ' }] } } }),
      Response.json({ data: { transcript: { id, sentences: [...sentences, { text: null }] } } }),
      new Response(secret),
      new Response(secret, { status: 403 }),
    ]) {
      request.mockResolvedValueOnce(failed);
      const pending = fetchMeetingTranscript(db, id);
      await expect(pending).rejects.toThrow('Fireflies');
      await expect(pending).rejects.not.toThrow(secret);
    }
    request.mockRejectedValueOnce(new Error(secret));
    await expect(fetchMeetingTranscript(db, id)).rejects.toThrow('Unable to read the Fireflies transcript');
  });
});
