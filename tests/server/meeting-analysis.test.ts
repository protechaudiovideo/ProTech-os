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
      attendees: [{ name: 'Installer', email: 'example@protechaudiovideo.com' }],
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
    ].map((part, index) => ({ ...first, ...part, summary: 'Edit ' + index })),
    waiting,
    resolved,
  ]);
  const result = await analyzeMeeting(db, meeting, transcript);
  expect(result.changes).toHaveLength(0);
  expect(result.review).toHaveLength(6);
});
it('keeps verified edits and makes any omitted actions visible and metered as incomplete', async () => {
  mock([first]);
  const result = await analyzeMeeting(db, meeting, transcript);
  expect(result.changes).toHaveLength(1);
  expect(result.review).toEqual(meeting.actionItems.slice(1).map((t) => 'Unmatched meeting action: ' + t));
  expect(await db.select().from(engineeringRuns)).toMatchObject([
    { outcome: 'completed', incomplete: true, costMicros: 3800 },
  ]);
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
it('checks conditional exclusions separately, deduplicates dependencies and preserves a single send review', async () => {
  const item = { ...first, kind: 'conditional_remove', existing: null, firstLine: 1, lastLine: 1 };
  const send = { ...resolved, kind: 'send_review', summary: 'Submit proposal' };
  mock([
    item,
    { ...item, kind: 'remove' },
    waiting,
    { ...waiting, summary: waiting.summary + '.' },
    send,
    { ...send, summary: 'Email the proposal' },
  ]);
  const answer = await analyzeMeeting(
    db,
    meeting,
    transcript.replace(
      'The proposal has two speakers so far.',
      'If the ceiling is too shallow I will remove the speaker in the den.',
    ),
  );
  expect(answer.changes).toEqual([]);
  expect(answer.conditionalRemovals).toHaveLength(1);
  expect(answer.conditionalRemovals?.[0]).toMatchObject({ item: 'speaker', action: 'remove', location: 'Den' });
  expect(answer.review).toEqual(['Review the proposal before sending. Nothing has been sent.']);
  expect(answer.waiting).toHaveLength(1);
});
it('reads exact commitments missing summary IDs late in long transcripts without treating questions as edits', async () => {
  const prefix = Array.from(
    { length: 700 },
    () => '[00:00] Customer: We talked about the room finish before.',
  ).join('\n');
  const text =
    prefix +
    '\n[55:00] Installer: I will add one speaker in the den.\n[55:02] Client: Should we add one projector in the den?\n[55:03] Client: I will install one camera in the den.';
  const edit = { ...first, actionIds: [], existing: null, firstLine: 701, lastLine: 701 };
  mock([
    edit,
    { ...edit, firstLine: 702, lastLine: 702, item: 'projector', summary: 'Potential projector' },
    { ...edit, firstLine: 703, lastLine: 703, item: 'camera', summary: 'Client-provided camera' },
  ]);
  const answer = await analyzeMeeting(db, { ...meeting, actionItems: [] }, text);
  expect(answer.changes).toHaveLength(1);
  expect(answer.changes[0].item).toBe('speaker');
  expect(answer.review).toHaveLength(2);
});
it('does not revive unlisted actions in a partially answered meeting', async () => {
  mock([{ ...first, actionIds: [], existing: null, firstLine: 3, lastLine: 3 }]);
  const answer = await analyzeMeeting(db, { ...meeting, actionItems: [] }, transcript, {
    allowUnlistedEdits: false,
  });
  expect(answer.changes).toEqual([]);
});
it('retains literal deferrals as removals only if not negated or contingent', async () => {
  const edit = { ...first, kind: 'remove', existing: null, firstLine: 1, lastLine: 1 };
  mock([edit, { ...edit, firstLine: 2, lastLine: 2 }, waiting, resolved]);
  const answer = await analyzeMeeting(
    db,
    meeting,
    transcript
      .replace('The proposal has two speakers so far.', 'We will leave the speaker in the den out of phase one.')
      .replace('Can you add one speaker in the den?', "Don't defer the speaker in the den."),
  );
  expect(answer.changes).toHaveLength(1);
  expect(answer.changes[0].action).toBe('remove');
  expect(answer.review).toHaveLength(1);
});
