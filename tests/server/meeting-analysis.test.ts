import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { customers, engineeringSettings, engineeringRuns, meetingNotes, type MeetingNote } from '@shared/schema';
import { consultationSecrets } from '@shared/schema/consultations';
import { db, resetDb } from './helpers';
import { environment } from '../../server/engineering/settings';
import { resetEnvCache } from '../../server/env';
import { sha256 } from '../../server/lib/crypto';
import { seal } from '../../server/lib/seal';
import { analyzeMeeting } from '../../server/inbox/meeting-analysis';

const transcript = [
  '[00:05] Installer: The proposal has two speakers so far.',
  '[00:09] Client: Can you add one speaker in the den?',
  '[00:11] Installer: Yes, I will include that extra speaker in the den.',
  '[00:20] Client: I will send the ceiling dimensions.',
  '[00:25] Installer: The cabinet design is settled.',
  '[00:30] Client: My password is fictional.',
].join('\n');
let meeting: MeetingNote;
const first = {
  actionIds: [1],
  kind: 'add',
  item: 'speaker',
  quantity: 1,
  existing: 2,
  location: 'Den',
  firstLine: 1,
  lastLine: 3,
  summary: 'One additional speaker in the den',
};
const other = { item: null, quantity: null, existing: null, location: null };
const waiting = {
  ...other,
  actionIds: [2],
  kind: 'waiting',
  firstLine: 4,
  lastLine: 4,
  summary: 'Client to provide ceiling dimensions',
};
const resolved = {
  ...other,
  actionIds: [3],
  kind: 'resolved',
  firstLine: 5,
  lastLine: 5,
  summary: 'Cabinet design settled',
};
function mock(findings: unknown[], status = 'completed') {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      status,
      usage: { input_tokens: 100, output_tokens: 75 },
      output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ findings }) }] }],
    }),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 1).toString('base64'));
  resetEnvCache();
  await resetDb();
  const sealed = seal('sk-synthetic-only');
  await db.insert(consultationSecrets).values({ key: 'openai_sales_key', sealed, hash: sha256(sealed) });
  await db
    .insert(engineeringSettings)
    .values({ environment: environment(), enabled: true, monthlyLimit: 1, auto: true });
  const [customer] = await db.insert(customers).values({ displayName: 'Fixture' }).returning();
  [meeting] = await db
    .insert(meetingNotes)
    .values({
      title: 'Proposal discussion',
      customerId: customer.id,
      occurredAt: new Date(),
      status: 'filed',
      meetingId: 'fictional',
      actionItems: ['Installer: Add speaker', 'Client: Send measurements', 'Installer: Settle cabinet design'],
    })
    .returning();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('grounds a single private change in actual lines and separates outside commitments, recording cost once', async () => {
  const request = mock([first, first, waiting, resolved]);
  const result = await analyzeMeeting(db, meeting, transcript);
  expect(result).toEqual({
    changes: [
      {
        action: 'add',
        item: 'speaker',
        quantity: 1,
        existing: 2,
        location: 'Den',
        evidence: transcript.split('\n').slice(0, 3).join('\n'),
      },
    ],
    waiting: [waiting.summary],
    review: [],
    resolved: [resolved.summary],
  });
  const [url, options] = request.mock.calls[0];
  expect(url).toBe('https://api.openai.com/v1/responses');
  const body = JSON.parse(String(options.body));
  expect(body.store).toBe(false);
  expect(body.tools).toBeUndefined();
  expect(body.input).not.toContain('fictional');
  expect(body.input).toContain('redacted');
  await expect(analyzeMeeting(db, meeting, transcript)).rejects.toMatchObject({ code: 'limit' });
  expect(request).toHaveBeenCalledTimes(1);
  expect(await db.select().from(engineeringRuns)).toMatchObject([
    { outcome: 'completed', costMicros: 3800, incomplete: false },
  ]);
});
it('keeps unsafe, ungrounded, mismatched and incorrectly quantified edits for review', async () => {
  mock([
    ...[
      { item: 'fire speaker' },
      { location: 'Yard' },
      { quantity: 9 },
      { firstLine: 15, lastLine: 18 },
      { item: 'display' },
      { actionIds: [2] },
    ].map((part) => ({ ...first, ...part })),
    waiting,
    resolved,
  ]);
  const result = await analyzeMeeting(db, meeting, transcript);
  expect(result.changes).toHaveLength(0);
  expect(result.review).toHaveLength(6);
});
it('never drops unaddressed actions or loses the metering for a rejected output', async () => {
  mock([first]);
  await expect(analyzeMeeting(db, meeting, transcript)).rejects.toMatchObject({ code: 'evidence' });
  expect(await db.select().from(engineeringRuns)).toMatchObject([{ outcome: 'failed', costMicros: 3800 }]);
});
it('does not call the provider for missing, oversize, unmatched or disabled meetings', async () => {
  const request = mock([first]);
  for (const value of ['', 'x'.repeat(300001)])
    await expect(analyzeMeeting(db, meeting, value)).rejects.toMatchObject({ code: 'input' });
  await expect(analyzeMeeting(db, { ...meeting, customerId: null }, transcript)).rejects.toMatchObject({
    code: 'input',
  });
  await db.update(engineeringSettings).set({ auto: false });
  await expect(analyzeMeeting(db, meeting, transcript)).rejects.toMatchObject({ code: 'limit' });
  expect(request).not.toHaveBeenCalled();
  expect(await db.select().from(engineeringRuns)).toEqual([]);
});
it('holds negated edits, leaving no proposed change', async () => {
  mock([first, waiting, resolved]);
  const negated = transcript.replace('Yes, I will include', "No, don't include");
  const result = await analyzeMeeting(db, meeting, negated);
  expect(result.changes).toHaveLength(0);
  expect(result.review).toHaveLength(1);
});
it('never interprets a partial response as an actionable instruction', async () => {
  mock([first, waiting, resolved], 'incomplete');
  await expect(analyzeMeeting(db, meeting, transcript)).rejects.toMatchObject({ code: 'provider' });
  expect(await db.select().from(engineeringRuns)).toMatchObject([{ outcome: 'failed', costMicros: 3800 }]);
});
