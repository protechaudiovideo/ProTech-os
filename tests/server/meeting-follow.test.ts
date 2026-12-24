import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  auditLog,
  clientDocuments,
  customers,
  inboxItems,
  meetingNotes,
  notifications,
  projects,
  salesInquiries,
} from '@shared/schema';
import { followMeetings } from '../../server/inbox/meeting-follow';
import { db, resetDb } from './helpers';

const start = new Date(Date.now() - 10 * 86_400_000);
const later = new Date(+start + 120_000);
let customerId: string, other: string;

beforeEach(async () => {
  await resetDb();
  const ids = await db
    .insert(customers)
    .values([{ displayName: 'A' }, { displayName: 'B' }])
    .returning();
  customerId = ids[0]!.id;
  other = ids[1]!.id;
  await db
    .insert(meetingNotes)
    .values({ meetingId: 'm1', customerId, title: 'Discussion', occurredAt: start, status: 'filed' });
});

async function track(action: string, createdAt = new Date(), createdByKind = 'system') {
  const [row] = await db
    .insert(inboxItems)
    .values({
      type: 'action_item',
      dedupeKey: crypto.randomUUID(),
      title: action,
      customerId,
      status: 'answered',
      source: 'meeting-flow',
      createdByKind,
      createdAt,
      data: { lane: 'waiting', meetingId: 'm1', actions: [action], quoteId: 'q1' },
    })
    .returning();
  return row!;
}
async function reply(
  message: string,
  options: { id?: string; at?: Date; plans?: boolean; state?: 'review' | 'lead' } = {},
) {
  await db.insert(salesInquiries).values({
    sourceId: crypto.randomUUID(),
    sourceKey: crypto.randomUUID(),
    customerId: options.id ?? customerId,
    reason: 'matched',
    receivedAt: options.at ?? later,
    state: options.state ?? 'lead',
    channel: 'email',
    origin: 'gmail',
    facts: { message: 'Re: Site work\n\n' + message, plansAttached: options.plans },
  });
}
const getRows = () => db.select().from(inboxItems);

describe('Meeting follow-through', () => {
  it('requires a later, scoped, affirmative reply and preserves all unrelated tasks', async () => {
    const action = 'Share floor plans';
    const expected = await track(action);
    await track(action, new Date(), 'bot');
    await track('Confirm wall finish');
    await reply('Attached are our floor plans.', { id: other, plans: true });
    await reply('Attached are our floor plans.', { plans: true, at: start });
    await reply('Attached are our floor plans.', { plans: true, state: 'review' });
    await reply('Attached are our floor plans.');
    await reply('The floor plans are not attached yet.', { plans: true });
    await reply('Which floor plans do you need?', { plans: true });
    expect(await followMeetings(db)).toBe(0);
    expect(await getRows()).toHaveLength(3);
    await reply('Attached are our floor plans.', { plans: true });
    expect(await Promise.all([followMeetings(db), followMeetings(db)])).toEqual(expect.arrayContaining([0, 1]));
    const activity = (await getRows()).filter((x) => x.data.lane === 'activity');
    expect(activity.map((x) => x.id)).toEqual([expected.id]);
    expect(JSON.stringify(activity)).not.toContain('Attached are our');
    expect((await db.select().from(auditLog)).filter((x) => x.action === 'meeting.commitment_resolved')).toHaveLength(
      1,
    );
  });
  it('groups stale waits once, narrows them and retires the reminder when proof arrives', async () => {
    await track('Confirm cabinet finish', start);
    await track('Discuss paint colors', start);
    await reply('Our cabinet finish is not confirmed.');
    await followMeetings(db);
    await followMeetings(db);
    const active = async () => (await getRows()).filter((r) => r.status === 'open');
    expect(await active()).toHaveLength(1);
    expect((await active())[0]).toMatchObject({ options: ['Reviewed'], remindAt: null, data: { lane: 'decision' } });
    await reply('Our cabinet finish is Walnut.');
    expect(await followMeetings(db)).toBe(1);
    expect((await active())[0]!.data.actions).toEqual(['Discuss paint colors']);
    await db
      .insert(meetingNotes)
      .values({
        meetingId: 'm2',
        customerId,
        title: 'Design review',
        summary: 'The client discussed paint colors.',
        occurredAt: later,
        status: 'filed',
      });
    expect(await followMeetings(db)).toBe(1);
    expect(await active()).toHaveLength(0);
    expect((await getRows()).filter((x) => x.status === 'expired')).toHaveLength(1);
    expect(await db.select().from(notifications)).toHaveLength(0);
  });
  it('requires an exact subsequent portal decision, not a view or another version', async () => {
    await track('Review revised proposal');
    const [job] = await db.insert(projects).values({ name: 'project', customerId }).returning();
    const vals = { kind: 'proposal', customerId, jobId: job!.id, title: 'proposal', lastViewedAt: later };
    await db.insert(clientDocuments).values([
      { ...vals, refId: 'q1' },
      { ...vals, refId: 'q2', acceptedAt: later },
    ]);
    expect(await followMeetings(db)).toBe(0);
    await db.update(clientDocuments).set({ declinedAt: later }).where(eq(clientDocuments.refId, 'q1'));
    expect(await followMeetings(db)).toBe(1);
    expect((await getRows())[0]!.data.proof).toMatchObject({ kind: 'declined' });
  });
});
