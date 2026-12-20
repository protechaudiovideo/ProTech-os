// Mission Control routes (`/api/missioncontrol/...`): the app's `routes/questions.ts` with the same paths under the
// module, the same request bodies and the same answers (MC-012 – MC-032). ProTech OS changes:
//  - GrokBot pushes with a ProTech OS bot token that has the `missioncontrol:write` scope (D-30c) instead of
//    MC_PUSH_KEY; GET /tasks also takes a token with `missioncontrol:read`
//  - Ben answers with his ProTech OS login (D-30a) or a device screen (D-30b); answering and sync need edit
//  - the device links for TV screens are managed here (`/devices`, Mission Control manage, a person's own session)
import { Router, type ErrorRequestHandler, type RequestHandler } from 'express';
import { z } from 'zod';
import { answeredChatBody, DEVICE_LINK_PATH, questionPushBody, sendAnswerBody, tasksPushBody } from '@shared/missioncontrol/api';
import type { Db } from '../db';
import { env } from '../env';
import { currentPrincipal, requireModule } from '../access/middleware';
import { forbidden, HttpError, parseBody, uuidParam } from '../lib/http';
import { audit } from '../core/audit';
import { assertWebhookConfigured } from './webhook';
import './tools';
import { deliverAnswer, listQuestions, listTasks, markAnsweredInChat, replaceQuestions, replaceTasks, requestSync, slug, type StoredQuestion } from './store';
import { createDeviceLink, deviceStatus, findOpenLink, listDeviceLinks, redeemDeviceLink, revokeDeviceLink } from './devices';
import { destroySession } from '../auth/sessions';
import { actorFrom, answerInboxItem } from '../inbox/store';
import { inboxIdFromQuestionId, isInboxQuestionId, settledQuestionIds, settleQuestion, syncQuestionsToInbox } from '../inbox/missioncontrol';

/** The inbox mirror never breaks Mission Control: a failure there is logged without details and skipped. */
const logInboxError = (err: unknown) => {
  console.error('Mission Control: inbox mirror failed', err instanceof Error ? err.message.slice(0, 200) : 'unknown error');
};

/** MC-010: every Mission Control answer is private and never cached. */
const privateHeaders: RequestHandler = (_req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'SAMEORIGIN' });
  next();
};

/** The push routes are GrokBot's (the app's push key): a bot token only. */
const botOnly: RequestHandler = (req, _res, next) => {
  if (currentPrincipal(req).via !== 'token') return next(forbidden('Only a ProTech OS bot token can push to Mission Control.'));
  next();
};

/** Answering and the inbox are Ben's (a person or a device screen), not a bot's. */
const peopleOnly: RequestHandler = (req, _res, next) => {
  if (currentPrincipal(req).via === 'token') return next(forbidden('Bot tokens cannot use this route.'));
  next();
};

/** MC-009: Ben's actions must be same-origin JSON (ProTech OS's own same-origin check also runs). */
const sameOriginJson: RequestHandler = (req, res, next) => {
  const site = req.get('sec-fetch-site');
  if (!req.is('application/json') || !req.get('origin') || (site && !['same-origin', 'none'].includes(site))) {
    res.status(403).json({ error: 'Request must use same-origin JSON' });
    return;
  }
  next();
};

/** Device links: Mission Control manage, from a person's own session (never a token or a screen). */
const manageDevices: RequestHandler[] = [
  requireModule('missioncontrol', 'manage'),
  (req, _res, next) => (currentPrincipal(req).via === 'session' ? next() : next(forbidden('Sign in as a person to manage screens.'))),
];

/** MC-010: errors other than the module's own answers are logged without details (they can hold answers). */
const withheld: ErrorRequestHandler = (err, _req, res, next) => {
  if (err instanceof HttpError) return next(err);
  console.error('Mission Control: request failed; details withheld to protect private data');
  res.status(500).json({ error: 'Request failed' });
};

export function missionControlRoutes(db: Db) {
  const r = Router();
  r.use(privateHeaders);

  // ---------- GrokBot (MC-012 – MC-020) ----------

  // MCP allows only targeted scheduling edits. Whole-feed replacement stays with the push integration.
  // @mcp missioncontrol_update_task
  r.post('/tasks', requireModule('missioncontrol', 'edit'), botOnly, async (req, res) => {
    const parsed = tasksPushBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid tasks: ' + parsed.error.issues.map((i) => i.message).join('; ') });
      return;
    }
    res.json(await replaceTasks(db, parsed.data.tasks));
  });

  // @mcp missioncontrol_list_tasks
  r.get('/tasks', requireModule('missioncontrol', 'view'), async (_req, res) => {
    res.json(await listTasks(db));
  });

  // The specific route before the full-list push, as in the app.
  r.post('/questions/answered', requireModule('missioncontrol', 'edit'), botOnly, async (req, res) => {
    const parsed = answeredChatBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide either question_id or a question_ids array containing 1 to 200 non-empty ids' });
      return;
    }
    const ids = 'question_id' in parsed.data ? [parsed.data.question_id] : parsed.data.question_ids;
    const result = await markAnsweredInChat(db, ids);
    // TOD-023: the mirrored inbox items are settled with the same words.
    for (const r of result.results) {
      if (r.status !== 'not_found') await settleQuestion(db, r.question_id, 'Answered in Grok chat', actorFrom(currentPrincipal(req))).catch(logInboxError);
    }
    res.status(result.ok ? 200 : 404).json(result);
  });

  r.post('/questions', requireModule('missioncontrol', 'edit'), botOnly, async (req, res) => {
    const parsed = questionPushBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
      return;
    }
    const rows: StoredQuestion[] = [];
    for (const group of parsed.data.open) {
      for (const q of group.qs) rows.push({ ...q, client: group.client, section: 'open', sort_order: rows.length, question_id: q.question_id ?? slug(group.client, q.name) });
    }
    for (const q of parsed.data.older) rows.push({ ...q, section: 'older', sort_order: rows.length, question_id: q.question_id ?? slug(q.client, q.name) });
    if (rows.length > 1000 || rows.some((q) => !q.question_id || q.question_id.length > 300) || new Set(rows.map((q) => q.question_id)).size !== rows.length) {
      res.status(400).json({ error: 'At most 1000 questions; question ids must be non-empty, unique, and at most 300 characters' });
      return;
    }
    // TOD-021: a question whose inbox item is settled is never shown again, like an answered one.
    const settled = await settledQuestionIds(db, rows.map((q) => q.question_id)).catch((err) => {
      logInboxError(err);
      return new Set<string>();
    });
    const { kept, ...result } = await replaceQuestions(db, rows, settled);
    await syncQuestionsToInbox(db, kept, actorFrom(currentPrincipal(req))).catch(logInboxError);
    res.json(result);
  });

  // ---------- Ben (MC-018, MC-022 – MC-032) ----------

  // @mcp skip The peopleOnly guard prohibits bot access to questions, private answers and mirrored Inbox items.
  r.get('/questions', requireModule('missioncontrol', 'view'), peopleOnly, async (_req, res) => {
    res.json(await listQuestions(db));
  });

  r.post('/sync-request', requireModule('missioncontrol', 'edit'), peopleOnly, sameOriginJson, async (_req, res) => {
    assertWebhookConfigured();
    const result = await requestSync(db);
    res.status(result.status).json(result.body);
  });

  r.post('/answer', requireModule('missioncontrol', 'edit'), peopleOnly, sameOriginJson, async (req, res) => {
    const parsed = sendAnswerBody.safeParse(req.body);
    // TOD-022: an inbox item shown on the TV is answered through the inbox (no Grok webhook involved).
    if (parsed.success && isInboxQuestionId(parsed.data.question_id) && parsed.data.answer.trim()) {
      const { already } = await answerInboxItem(db, inboxIdFromQuestionId(parsed.data.question_id), { answer: parsed.data.answer }, actorFrom(currentPrincipal(req)), { req });
      res.json(already ? { ok: true, already_answered: true } : { ok: true });
      return;
    }
    assertWebhookConfigured();
    if (!parsed.success || !parsed.data.answer.trim() || !parsed.data.question_id.trim()) {
      res.status(400).json({ error: 'A question id and non-empty answer are required' });
      return;
    }
    const result = await deliverAnswer(db, parsed.data.question_id, parsed.data.answer);
    // TOD-023: answered on the TV or in Mission Control → the mirrored inbox item is settled too.
    if (result.status === 200) await settleQuestion(db, parsed.data.question_id, parsed.data.answer, actorFrom(currentPrincipal(req))).catch(logInboxError);
    res.status(result.status).json(result.body);
  });

  // ---------- TV / wall-screen device links (D-30b) ----------

  r.get('/devices', ...manageDevices, async (_req, res) => {
    res.json({ devices: await listDeviceLinks(db) });
  });

  r.post('/devices', ...manageDevices, async (req, res) => {
    const { name } = parseBody(z.object({ name: z.string().trim().min(1).max(80) }), req);
    const { row, token } = await createDeviceLink(db, name, currentPrincipal(req).userId);
    await audit(db, req, { module: 'missioncontrol', action: 'device_link.created', entity: 'device_link', entityId: row.id, after: { name } });
    const base = env().APP_URL ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
    // The token travels in the URL fragment, so it is never sent to a server or kept in its logs; shown once.
    res.status(201).json({ id: row.id, name: row.name, url: `${base}${DEVICE_LINK_PATH}#${token}`, linkExpiresAt: row.linkExpiresAt.toISOString(), status: deviceStatus(row) });
  });

  r.post('/devices/:id/revoke', ...manageDevices, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const row = await revokeDeviceLink(db, id);
    await audit(db, req, { module: 'missioncontrol', action: 'device_link.revoked', entity: 'device_link', entityId: id, before: { name: row.name } });
    res.json({ ok: true });
  });

  r.use(withheld);
  return r;
}

/** No login needed: the screen proves itself with the link token (POSTed, never in a URL). */
export function publicMissionControlRoutes(db: Db) {
  const r = Router();
  r.use(privateHeaders);
  const tokenBody = z.object({ token: z.string().min(20).max(200) });

  r.post('/device-link/check', async (req, res) => {
    const { token } = parseBody(tokenBody, req);
    const link = await findOpenLink(db, token);
    res.json({ name: link.name });
  });

  r.post('/device-link/redeem', async (req, res) => {
    const { token } = parseBody(tokenBody, req);
    // A screen that was already a device (another link) gives up its old login.
    const before = req.principal?.via === 'device' ? req.principal.deviceId : undefined;
    const row = await redeemDeviceLink(db, req, res, token);
    if (before && before !== row.id) await revokeDeviceLink(db, before);
    // This browser is now the screen: any person signed in here is signed out.
    if (req.sessionId) await destroySession(db, res, req.sessionId);
    await audit(db, null, { module: 'missioncontrol', action: 'device_link.opened', entity: 'device_link', entityId: row.id, after: { name: row.name } });
    res.json({ ok: true, name: row.name });
  });

  return r;
}
