import { sql } from 'drizzle-orm';
import type { ChatPrefs, Room } from '@shared/messages';
import type { Db } from '../db';
import { notifyInApp, pushConfigured, pushMessage } from '../platform/notifications';

const eastern = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
});

export function quietHours(prefs: Partial<ChatPrefs>, at = new Date()) {
  const { quietStart: start, quietEnd: end } = prefs;
  if (!start || !end || start === end) return false;
  const now = eastern.format(at);
  return start < end ? now >= start && now < end : now >= start || now < end;
}

type Candidate = {
  userId: string; roomId: string; id: string; seq: number;
  kind: Room['kind']; notify: Room['notify']; prefs: Partial<ChatPrefs>;
  announcement: boolean; mention: boolean; reply: boolean;
};

function wantsPush(row: Candidate) {
  if (quietHours(row.prefs)) return false;
  if (row.kind === 'direct' || row.kind === 'group') return row.prefs.notifyDM !== false;
  if (row.announcement) return true;
  if (row.mention) return row.prefs.notifyMentions !== false;
  if (row.reply) return row.prefs.notifyReplies !== false;
  return row.notify === 'all';
}

// Derive the audience from the committed post, never the sender's inputs.
// Public channels have implicit membership. DMs and groups always require
// explicit membership, including for administrators.
async function candidates(db: Db, id: string, userId?: string, reactor?: string) {
  const eligibility = reactor ? sql`
    u.id = p.author_id AND u.id <> ${reactor} AND EXISTS (
      SELECT 1 FROM core.chat_reactions a WHERE a.post_id = p.id AND a.user_id = ${reactor}
    )` : sql`
    u.id <> p.author_id AND coalesce(m.last_read, 0) < p.seq AND
    EXISTS (SELECT 1 FROM core.push_subscriptions s WHERE s.user_id = u.id) AND
    NOT EXISTS (SELECT 1 FROM core.notification_preferences np WHERE np.user_id = u.id
      AND np.category IN ('other', 'app:messages') AND (NOT np.in_app OR np.push = false))`;
  const { rows } = await db.execute<Candidate>(sql`
    SELECT u.id AS "userId", r.id AS "roomId", p.id, p.seq::float8 AS seq,
      r.kind, r.announcement, coalesce(m.notify, 'default') AS notify,
      coalesce(f.prefs, '{}'::jsonb) AS prefs,
      (p.everyone OR u.id = ANY(p.mentions)) AS mention,
      (p.parent_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM core.chat_posts parent WHERE parent.author_id = u.id AND NOT parent.deleted
          AND parent.room_id = r.id AND parent.seq < p.seq
          AND (parent.id = p.parent_id OR parent.parent_id = p.parent_id)
      )) AS reply
    FROM core.chat_posts p
    JOIN core.chat_rooms r ON r.id = p.room_id
    JOIN core.users u ON u.is_active AND (u.auth_method IS NULL OR u.invite_accepted_at IS NOT NULL)
    LEFT JOIN core.chat_members m ON m.room_id = r.id AND m.user_id = u.id
    LEFT JOIN core.chat_prefs f ON f.user_id = u.id
    WHERE p.id = ${id} AND NOT p.deleted AND NOT r.archived
      AND ((NOT r.private AND r.kind = 'channel') OR m.user_id IS NOT NULL)
      AND coalesce(m.notify, 'default') <> 'mute'
      AND (f.active_room IS DISTINCT FROM r.id OR f.seen_at IS NULL OR f.seen_at < now() - interval '40 seconds')
      AND ${eligibility}
      ${userId ? sql`AND u.id = ${userId}` : sql``}
  `);
  return rows;
}

// A push failure must never make a committed send appear to fail. Keep the
// invocation alive on Vercel without waiting on a device provider for the UI.
async function deliver(task: Promise<void>) {
  const safe = task.catch(() => console.error('Could not deliver a Messages alert'));
  const context = (globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: (p: Promise<void>) => void } }>)[
    Symbol.for('@vercel/request-context')
  ]?.get?.();
  if (context?.waitUntil) context.waitUntil(safe);
  else await safe;
}

async function dispatchPost(db: Db, id: string) {
  if (!pushConfigured()) return;
  const targets = (await candidates(db, id)).filter(wantsPush);
  for (const { userId } of targets) {
    await pushMessage(db, userId, async () => {
      // Recheck membership, suppression and read position after delivery
      // controls and device registration, especially for later recipients.
      const [current] = await candidates(db, id, userId);
      return current && wantsPush(current) ? current : undefined;
    });
  }
}

export function alertPost(db: Db, id: string) {
  return deliver(dispatchPost(db, id));
}

async function dispatchReaction(db: Db, id: string, reactorId: string) {
  const [target] = await candidates(db, id, undefined, reactorId);
  if (!target?.prefs.notifyReactions || quietHours(target.prefs)) return;
  const { userId, roomId, seq } = target;
  await notifyInApp(db, {
    userIds: [userId], module: 'messages', kind: 'reaction', title: 'Someone reacted to your message',
    url: `/messages?room=${roomId}&post=${id}`, data: { roomId, postId: id, seq },
  });
}

export function alertReaction(db: Db, id: string, reactorId: string) {
  return deliver(dispatchReaction(db, id, reactorId));
}

export async function readReactionAlerts(db: Db, userId: string, roomId: string, through: number) {
  await db.execute(sql`
    UPDATE core.notifications SET read_at = now() WHERE user_id = ${userId} AND module = 'messages'
      AND kind = 'reaction' AND read_at IS NULL AND data->>'roomId' = ${roomId}
      AND (data->>'seq')::bigint <= ${through}
  `);
}
