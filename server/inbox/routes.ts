// /api/inbox (TOD-010..TOD-016). Who: the inbox follows the Mission Control permission (it is Mission Control's question
// list, grown up): view = see it, edit = answer and post. Admins (Ben) have it; Project Managers and Technicians do
// not by default. Bots use the same routes through MCP (inbox_* tools) with a missioncontrol:read/write token, and can
// never settle an approval.
import { ownerSession } from './owner-questions';
import { Router } from 'express';
import { z } from 'zod';
import { inboxAnswerInput, inboxPostInput } from '@shared/inbox';
import type { Db } from '../db';
import { currentPrincipal, requireModule } from '../access/middleware';
import { notFound, parseBody, uuidParam } from '../lib/http';
import { actorFrom, answerInboxItem, getInboxItem, listInbox, openCount, postInboxItem } from './store';

const listQuery = z.object({
  lane: z.enum(['decision', 'waiting', 'activity']).optional(),
    status: z.enum(['open', 'settled', 'all']).default('open'),
  type: z.string().max(50).optional(),
  customerId: z.string().uuid().optional(),
  jobId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});

export function inboxRoutes(db: Db) {
  const r = Router();
  r.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  // @mcp inbox_list
  r.get('/', requireModule('missioncontrol', 'view'), async (req, res) => {
    const q = listQuery.parse(req.query);
    res.json(await listInbox(db, { includeOwner: await ownerSession(db, req.principal), lane: q.lane, status: q.status, type: q.type, customerId: q.customerId, coreProjectId: q.jobId, limit: q.limit }));
  });

  // @mcp inbox_list
  r.get('/count', requireModule('missioncontrol', 'view'), async (req, res) => {
    res.json({ open: await openCount(db, undefined, await ownerSession(db, req.principal)) });
  });

  // @mcp inbox_get
  r.get('/:id', requireModule('missioncontrol', 'view'), async (req, res) => {
    const item = await getInboxItem(db, uuidParam.parse(req.params.id), await ownerSession(db, req.principal));
    if (!item) throw notFound('That inbox item does not exist.');
    res.json(item);
  });

  // @mcp inbox_post
  r.post('/', requireModule('missioncontrol', 'edit'), async (req, res) => {
    const body = parseBody(inboxPostInput, req);
    const { item, created } = await postInboxItem(db, { ...body, createdBy: actorFrom(currentPrincipal(req)) });
    res.status(created ? 201 : 200).json({ created, item: await getInboxItem(db, item.id) });
  });

  // @mcp inbox_answer
  r.post('/:id/answer', requireModule('missioncontrol', 'edit'), async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(inboxAnswerInput, req);
    const { already } = await answerInboxItem(db, id, body, actorFrom(currentPrincipal(req)), { ownerInbox: true, req });
    res.json({ already, item: await getInboxItem(db, id, await ownerSession(db, req.principal)) });
  });

  return r;
}
