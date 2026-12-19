import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import { customers, meetingNotes, timelineEvents } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { setFirefliesFetch } from '../../server/integrations/fireflies';
import { setIntegrationSetting } from '../../server/integrations/settings';
import { app, db, resetDb } from './helpers';

const secret = 'test-only-secret-01234567890';
const post = (event: string) => {
  const raw = JSON.stringify({ event, meeting_id: 'meeting-1', timestamp: Date.now() });
  const sig = createHmac('sha256', secret).update(raw).digest('hex');
  return request(app).post('/api/webhooks/fireflies').type('json').set('x-hub-signature', 'sha256=' + sig).send(raw);
};
const summary = { overview: 'Test meeting', action_items: '' };
const transcript = { id: 'meeting-1', participants: ['pat@example.invalid'], title: 'Review', summary };
const reply = (data: object) => Response.json({ data: { transcript: data } });
beforeEach(async () => {
  await resetDb();
  vi.stubEnv('FIREFLIES_WEBHOOK_SECRET', secret);
  vi.stubEnv('FIREFLIES_API_KEY', 'mock-api-key');
  resetEnvCache();
  await setIntegrationSetting(db, 'fireflies', { enabled: true }, null);
  await db.insert(customers).values({ displayName: 'Pat', email: 'pat@example.invalid' });
});
afterEach(() => {
  setFirefliesFetch(null);
  vi.unstubAllEnvs();
  resetEnvCache();
});

it('consumes a signed summarized event once, skipping earlier or unrelated V2 events', async () => {
  const fake = vi.fn(async () => reply(transcript));
  setFirefliesFetch(fake);
  for (const type of ['meeting.transcribed', 'meeting.deleted']) expect((await post(type)).body.status).toBe('ignored');
  expect((await post('meeting.summarized')).body.status).toBe('filed');
  expect((await post('meeting.summarized')).body.status).toBe('duplicate');
  expect(fake).toHaveBeenCalledTimes(1);
  expect(await db.select().from(meetingNotes)).toMatchObject([{ summary: 'Test meeting' }]);
});

it('allows retries for missing summaries and mismatched ids, and never chooses the first of two clients', async () => {
  await db.insert(customers).values({ displayName: 'Kai', email: 'kai@example.invalid' });
  setFirefliesFetch(async () => reply({ ...transcript, summary: null }));
  await post('meeting.summarized').expect(500);
  setFirefliesFetch(async () => reply({ ...transcript, id: 'wrong' }));
  await post('meeting.summarized').expect(500);
  setFirefliesFetch(async () => reply({ ...transcript, participants: [...transcript.participants, 'kai@example.invalid'] }));
  expect((await post('meeting.summarized')).body.status).toBe('review');
  expect(await db.select().from(timelineEvents)).toHaveLength(0);
});
