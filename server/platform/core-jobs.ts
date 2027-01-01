import { sql, and, isNotNull, lt, or } from 'drizzle-orm';
import { accountLinks, loginAttempts } from '@shared/schema';
import { pruneRecaps } from '../connect/recaps';
import { purgeExpiredActivity } from '../activity/capture';
import { purgeExpiredSessions } from '../auth/sessions';
import { purgeVideoParts } from '../photos/video';
import { purgeNoteVoice } from '../projects/note-voice';
import { registerJob } from './jobs';

registerJob({
  name: 'core-cleanup',
  schedule: '17 7 * * *',
  leaseSeconds: 300,
  async run({ db }) {
    await purgeExpiredSessions(db);
    const dayAgo = new Date(Date.now() - 864e5);
    await db.delete(loginAttempts).where(lt(loginAttempts.windowStart, dayAgo));
    await db.delete(accountLinks).where(or(lt(accountLinks.expiresAt, dayAgo), and(isNotNull(accountLinks.usedAt), lt(accountLinks.usedAt, dayAgo))));
    await purgeVideoParts(db, dayAgo);
    await purgeNoteVoice(db, dayAgo);
    await purgeExpiredActivity(db);
    await pruneRecaps(db);
    await db.execute(sql`delete from core.connect_presence where seen_at < now() - interval '5 minutes'`);
    await db.execute(sql`delete from core.connect_strokes as marks using core.connect_sessions as session
      where marks.session_id=session.id and session.expires_at < now()`);
    await db.execute(sql`update core.connect_sessions set sealed_join=null
      where expires_at < now() and sealed_join is not null`);
    return 'Expired sessions, login attempts, account links and recent activity records removed.';
  },
});
