// /api/admin/integrations/google-calendar: the admin Google Calendar connection (INTG-045..INTG-049). Admins only,
// signed in with a session (not a bot token).
//  GET    /connect     → 302 to Google (the browser goes there when the admin presses "Connect Google Calendar")
//  GET    /connection  → the status line and the picker (from the stored list; no call to Google)
//  POST   /calendars/refresh → lists the account's calendars again from Google
//  POST   /check      → prove event read access without fetching event details
//  PUT    /calendars   → { calendarIds, defaultCalendarId } which calendars ProTech OS reads
//  DELETE /connection  → forget the tokens for this environment
import { Router } from 'express';
import { z } from 'zod';
import type { Db } from '../../db';
import { HttpError, parseBody } from '../../lib/http';
import { currentPrincipal, requireAdmin } from '../../access/middleware';
import { audit } from '../../core/audit';
import { googleRedirectUri } from '../../auth/google';
import { ADMIN_PAGE, connectionStatus, disconnectCalendar, refreshCalendarList, saveCalendarChoice, startCalendarConnect } from './connection';
import { checkCalendarReads } from './service';
import { GoogleCalendarError } from './http';

export function calendarConnectionRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  r.get('/connect', async (req, res) => {
    try {
      const url = await startCalendarConnect(db, { userId: currentPrincipal(req).userId, redirectUri: googleRedirectUri(req) });
      res.redirect(302, url);
    } catch (err) {
      if (err instanceof HttpError && err.code === 'not_configured') return void res.redirect(302, `${ADMIN_PAGE}?section=google_calendar&calendar_error=not_configured`);
      throw err;
    }
  });

  r.get('/connection', async (_req, res) => {
    res.json(await connectionStatus(db));
  });

  r.post('/check', async (_req, res) => {
    try {
      res.json(await checkCalendarReads(db));
    } catch (err) {
      if (err instanceof GoogleCalendarError) return void res.status(502).json({ error: err.message, code: 'google_error' });
      throw err;
    }
  });

  r.post('/calendars/refresh', async (_req, res) => {
    try {
      await refreshCalendarList(db);
    } catch (err) {
      if (err instanceof GoogleCalendarError) return void res.status(502).json({ error: `Google Calendar could not be read: ${err.message}`, code: 'google_error', status: await connectionStatus(db) });
      throw err;
    }
    res.json(await connectionStatus(db));
  });

  r.put('/calendars', async (req, res) => {
    const body = parseBody(z.object({ calendarIds: z.array(z.string().min(1).max(300)).max(100), defaultCalendarId: z.string().min(1).max(300).nullable().optional() }), req);
    const before = await connectionStatus(db);
    const row = await saveCalendarChoice(db, body);
    await audit(db, req, { module: 'core', action: 'integration.google_calendar_calendars', entity: 'integration', entityId: 'google_calendar', before: { calendarIds: before.calendarIds, defaultCalendarId: before.defaultCalendarId }, after: { calendarIds: row.calendarIds, defaultCalendarId: row.defaultCalendarId } });
    res.json(await connectionStatus(db));
  });

  r.delete('/connection', async (req, res) => {
    const out = await disconnectCalendar(db);
    await audit(db, req, { module: 'core', action: 'integration.google_calendar_disconnected', entity: 'integration', entityId: 'google_calendar', after: out });
    res.json({ ...out, status: await connectionStatus(db) });
  });

  return r;
}
