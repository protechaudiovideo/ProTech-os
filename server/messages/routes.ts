import { Router, type ErrorRequestHandler } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { currentPrincipal } from '../access/middleware';
import type { Db } from '../db';
import { conflict, forbidden, HttpError, parseBody } from '../lib/http';
import { messageFileRoutes } from './files';
import { chatHome, roomAccess, roomAction } from './rooms';
import { postAction, searchPosts } from './posts';

const id = z.string().uuid();
const ids = z.array(id).max(500);
const seq = z.number().int().positive();
const safeText = (limit: number) => z.string().max(limit).refine(v => !v.includes('\0'), 'Invalid text.');
const name = safeText(80);
const text = safeText(8000);
const time = z.string().max(5).nullable();
const query = z.strictObject({
  roomId: id.optional(), authorId: id.optional(), parentId: id.optional(), around: id.optional(),
  q: safeText(200).optional(), from: safeText(40).optional(), to: safeText(40).optional(),
  before: seq.optional(), after: z.number().int().nonnegative().optional(),
  filter: z.enum(['mentions','saved','threads','pins','photos','files','unread']).optional(),
});
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), kind: z.enum(['channel','project','direct','group']),
    name: name.default(''), private: z.boolean().default(false), members: ids.default([]), announcement: z.boolean().optional() }),
  z.strictObject({ action: z.literal('manage'), roomId:id, name:name.optional(), archived:z.boolean().optional(),
    members:ids.optional(), announcement:z.boolean().optional() }),
  z.strictObject({ action: z.literal('room'), roomId:id, favorite:z.boolean().optional(), notify:z.enum(['default','all','mute']).optional() }),
  z.strictObject({ action: z.literal('prefs'), prefs:z.strictObject({ quietStart:time, quietEnd:time, notifyDM:z.boolean(),
    notifyMentions:z.boolean(), notifyReplies:z.boolean(), notifyReactions:z.boolean(), receipts:z.boolean(), channelReceipts:z.boolean().optional() }) }),
  z.strictObject({ action: z.literal('read'), roomId:id, seq }),
  z.strictObject({ action: z.literal('send'), post:z.strictObject({ roomId:id, requestId:id, text, parentId:id.optional(),
    mentions:ids.optional(), everyone:z.boolean().optional(), fileIds:z.array(id).max(12).optional(), forwardId:id.optional() }) }),
  z.strictObject({ action: z.literal('edit'), id, text }),
  z.strictObject({ action: z.enum(['pin','save','delete']), id }),
  z.strictObject({ action: z.literal('react'), id, emoji:safeText(40) }),
]);

// Never put the SQL driver's query arguments (message text, file names, etc.) in platform logs.
const messageError: ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof HttpError || err?.type === 'entity.too.large') return next(err);
  const code = err?.cause?.code ?? err?.code;
  if (code === '23505') return next(conflict('That item already exists. Refresh and try again.'));
  if (res.headersSent) return res.destroy();
  console.error('Messages request failed', /^[A-Z0-9]{5}$/.test(code) ? code : 'unknown');
  res.status(500).json({ error:'Messages unavailable. Please try again.' });
};

export function messageRoutes(db: Db) {
  const router = Router();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const p = currentPrincipal(req);
    if (p.via !== 'session') return next(forbidden());
    if (req.get('X-Message-User') && req.get('X-Message-User') !== p.userId)
      return next(conflict('Your account changed. Reload before continuing.'));
    next();
  });
  // @mcp skip Personal shell badge only. No chat content leaves this endpoint.
  router.get('/badge', async (req,res) => {
    const p = currentPrincipal(req);
    const { rows } = await db.execute(sql`
      select count(*)::int as unread from core.chat_rooms r
      left join core.chat_members m on m.room_id=r.id and m.user_id=${p.userId}
      join core.chat_posts s on s.room_id=r.id and s.seq>coalesce(m.last_read,0)
      where ${roomAccess(p)} and not r.archived and not s.deleted and s.author_id<>${p.userId}`);
    res.json(rows[0]);
  });
  // @mcp skip A mobile window going into the background should stop suppressing alerts.
  router.post('/away', async (req,res) => {
    const {roomId} = parseBody(z.strictObject({roomId:id}),req);
    await db.execute(sql`update core.chat_prefs set active_room=null
      where user_id=${currentPrincipal(req).userId} and active_room=${roomId}`);
    res.sendStatus(204);
  });
  // @mcp messages_list
  router.post('/home', async (req,res) => {
    const { roomId } = parseBody(z.strictObject({roomId:id.optional()}),req);
    res.json(await chatHome(db,currentPrincipal(req),roomId));
  });
  // @mcp messages_search
  router.post('/search', async (req,res) => {
    res.json(await searchPosts(db,currentPrincipal(req),parseBody(query,req)));
  });
  // @mcp messages_send
  router.post('/action', async (req,res) => {
    const a = parseBody(command,req);
    const p = currentPrincipal(req);
    switch (a.action) {
      case 'create': case 'manage': case 'prefs': case 'room': case 'read':
        res.json(await roomAction(db,p,a)); break;
      default: res.json(await postAction(db,p,a));
    }
  });
  router.use('/files',messageFileRoutes(db));
  router.use(messageError);
  return router;
}
