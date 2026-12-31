import { and, isNotNull, lt, or } from 'drizzle-orm';
import { accountLinks, loginAttempts } from '@shared/schema';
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
    return 'Expired sessions, login attempts, account links and recent activity records removed.';
  },
});
