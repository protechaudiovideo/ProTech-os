import { Router, type ErrorRequestHandler } from 'express';
import { z } from 'zod';
import type { Db } from '../db';
import { currentPrincipal, requireModule } from '../access/middleware';
import { conflict, forbidden, HttpError, notFound, parseBody } from '../lib/http';
import { connectAudit, idParam, phone, requireDesktop, requireSession, sameSite, findSite } from './access';
import { actionInput, performAction, requireVersion } from './actions';
import { readRecap, playbackRecap, reviewRecaps } from './recaps';
import { reviewDetail } from './review';
import { createInput, createRoom } from './rooms';
import { card, host, sessionIndex } from './sessions';
import { viewsRoutes } from './views';

// Drizzle and transport errors can contain sensitive parameters. No raw errors are
// forwarded to the shared logger, even if an external write has an uncertain outcome.
const protect: ErrorRequestHandler = (err,_req,_res,next) => {
  next(err instanceof HttpError ? err : new HttpError(503,'Could not confirm the session. Check its status before trying again.'));
};

export function workingSessionRoutes(db:Db) {
  const r = Router({mergeParams:true});
  r.use((req,res,next) => {
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
    if (currentPrincipal(req).via !== 'session') throw forbidden();
    next();
  },requireModule('crm','view'));

  // @mcp skip The signed-in member's job and session history is private. Setup only via connect_status.
  r.get('/', async(req,res) => {
    res.json(await sessionIndex(db,currentPrincipal(req),idParam(req,'jobId'),phone(req)));
  });

  // @mcp skip Only the named host can select a room and invite staff.
  r.post('/', async(req,res) => {
    requireDesktop(req);
    const p = currentPrincipal(req);
    const jobId = idParam(req,'jobId');
    const s = await createRoom(db,p,jobId,parseBody(createInput,req));
    if (!sameSite(s,await findSite(db,jobId))) throw notFound();
    res.status(201).json(await card(db,p,s));
  });

  // @mcp skip Membership and status are private even for employees with general CRM access.
  r.get('/:sessionId', async(req,res) => {
    const {session,principal} = await requireSession(db,req,'history');
    res.json(await card(db,principal,session,phone(req)?[]:undefined));
  });

  // @mcp skip Attended join, consent, provider actions and corrections always require a person.
  r.post('/:sessionId', async(req,res) => {
    requireDesktop(req);
    const {session,principal,url} = await performAction(db,req,parseBody(actionInput,req));
    res.json({session:await card(db,principal,session),url});
  });

  // @mcp skip Private Fireflies summary and action candidates require source revalidation.
  r.get('/:sessionId/recap', async(req,res) => {
    const {session,principal} = await requireSession(db,req,'history');
    const recap = await readRecap(db,principal,session);
    if (!recap) return res.json(null);
    const detail = await reviewDetail(db,session,recap);
    const fresh = await requireSession(db,req,'history');
    requireVersion(fresh.session,session.version);
    res.json(detail);
  });

  // @mcp skip Never offer protected playback to an agent.
  r.post('/:sessionId/playback', async(req,res) => {
    const {session,principal} = await requireSession(db,req,'history');
    requireVersion(session,parseBody(z.strictObject({expectedVersion:z.int().positive()}),req).expectedVersion);
    const url = await playbackRecap(db,principal,session);
    const fresh = await requireSession(db,req,'history');
    if (fresh.session.version !== session.version) throw conflict('Check the updated recap.');
    await connectAudit(db,session.id,principal.userId,'recap.open_requested');
    res.json({url});
  });

  // @mcp skip Recording identifiers may only be resolved by the signed-in host.
  r.get('/:sessionId/repair', async(req,res) => {
    requireDesktop(req);
    const {session,principal} = await requireSession(db,req,'history');
    if (!host(principal)) throw notFound();
    res.json(await reviewRecaps(db,principal,session));
  });
  r.use('/:sessionId/views',viewsRoutes(db));
  r.use(protect);
  return r;
}
