// Integrations API (plan 5.12; docs/features/integrations.md):
//  - /api/admin/integrations: the Integrations admin page (admins only): status, switches, Slack channels, last events
//    (the Google Calendar connection itself is /api/admin/integrations/google-calendar, ./calendar/routes.ts)
//  - /api/integrations/calendar: the calendar rule and conflict check (Customers view) and bookings (Customers edit)
//  - /api/webhooks/justcall, /api/webhooks/fireflies: provider webhooks. No login: a shared secret (in the URL, or
//    Fireflies' x-hub-signature HMAC), compared in constant time, plus a per-address rate limit. Only the creator sees a newly generated JustCall secret once.
import express, { Router, type Request } from 'express';
import { createHmac } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { calendarBookings, customers, CALENDAR_EVENT_TYPES, INTEGRATION_KEYS, SLACK_KINDS, type IntegrationKey } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { credential, saveCredential } from './credentials';
import { randomToken, safeEqual, sha256 } from '../lib/crypto';
import { badRequest, clientIp, forbidden, notFound, parseBody, uuidParam } from '../lib/http';
import { rateLimit } from '../lib/rate-limit';
import { currentPrincipal, requireAdmin, requireModule } from '../access/middleware';
import { audit } from '../core/audit';
import { eventCounts, missingCredentials, getIntegrationSetting, INTEGRATIONS, recentEvents, recordEvent, setIntegrationSetting, statusFor } from './settings';
import { handleInbound } from '../crm/inquiries/justcall';
import { handleFireflies } from './fireflies';
import { BookingRejected, bookingOrder, bookingPeriod, checkSlot, readableCalendarIds, saveBooking, writeBlockedReason } from './google-calendar';
import { calendarIntegrationStatus, connectionStatus } from './calendar';
import { notifySlack, SLACK_KIND_LABELS } from './slack';
import { plaudCardDetails, plaudStatus } from '../proposals/consultations/settings';

const WEBHOOK_PATHS: Partial<Record<IntegrationKey, string>> = {
  justcall: '/api/webhooks/justcall/<JUSTCALL_WEBHOOK_SECRET>',
  fireflies: '/api/webhooks/fireflies',
};

const channelName = z.string().trim().max(80).regex(/^$|^[#@]?[A-Za-z0-9._-]+$/, 'Use a channel name like #orders or a channel id');

export function integrationAdminRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  r.get('/', async (_req, res) => {
    const items = await Promise.all(INTEGRATIONS.map(async (def) => {
      const setting = await getIntegrationSetting(db, def.key);
      const [events, counts] = await Promise.all([recentEvents(db, def.key, 5), eventCounts(db, def.key)]);
      // Plaud's keys are made or pasted on the card itself (consultations, CNS-001), not in the settings.
      const plaud = def.key === 'plaud' ? await plaudCardDetails(db) : null;
      const calendar = def.key === 'google_calendar';
      return {
        key: def.key, name: def.name, description: def.description, envNeeded: def.envNeeded, sends: def.sends,
        enabled: setting.enabled, config: setting.config ?? {},
        status: plaud ? plaudStatus(plaud, setting.enabled) : calendar ? await calendarIntegrationStatus(db, setting.enabled) : statusFor(def.key, setting.enabled, await missingCredentials(db, def.key)),
        webhookPath: WEBHOOK_PATHS[def.key] ?? null, lastEvent: events[0] ?? null, recentEvents: events, counts,
        // The admin Google Calendar connection (D-44): Connect, the calendar picker, Disconnect.
        ...(calendar ? { calendars: await readableCalendarIds(db), connection: await connectionStatus(db) } : {}),
        ...(plaud ? { plaud } : {}),
      };
    }));
    res.json({ items, slackKinds: SLACK_KINDS.map((k) => ({ key: k, label: SLACK_KIND_LABELS[k] })) });
  });

  const storeKey = async (req: Request, key: Parameters<typeof saveCredential>[1], value: string) => {
    await db.transaction(async tx => {
      await saveCredential(tx, key, value, currentPrincipal(req).userId);
      await audit(tx, req, { module: 'core', action: 'integration.credentials', after: { key } });
    });
  };

  r.post('/justcall/secret', async (req, res) => {
    const secret = randomToken(32);
    await storeKey(req, 'JUSTCALL_WEBHOOK_SECRET', secret);
    res.set('Cache-Control', 'no-store').json({ secret });
  });

  r.put('/fireflies/keys/:which', async (req, res) => {
    const { which } = req.params;
    if (which !== 'api' && which !== 'webhook') throw notFound();
    const { key } = parseBody(z.object({ key: z.string().trim().min(16).max(4096).regex(/^[!-~]+$/) }), req);
    await storeKey(req, which === 'api' ? 'FIREFLIES_API_KEY' : 'FIREFLIES_WEBHOOK_SECRET', key);
    res.json({ ok: true });
  });

  r.patch('/:key', async (req, res) => {
    const key = z.enum(INTEGRATION_KEYS).safeParse(req.params.key);
    if (!key.success) throw notFound();
    const body = parseBody(z.object({
      enabled: z.boolean().optional(),
      channels: z.object(Object.fromEntries(SLACK_KINDS.map((k) => [k, channelName.optional()])) as Record<(typeof SLACK_KINDS)[number], z.ZodOptional<typeof channelName>>).optional(),
    }), req);
    if (key.data === 'google_calendar') throw badRequest('Use the shared read-only Calendar connection to choose calendars or disconnect.');
    if (body.channels && key.data !== 'slack') throw badRequest('Channels are a Slack setting.');
    const before = await getIntegrationSetting(db, key.data);
    const config = body.channels ? { ...(before.config ?? {}), channels: { ...((before.config as { channels?: object })?.channels ?? {}), ...body.channels } } : undefined;
    const row = await setIntegrationSetting(db, key.data, { enabled: body.enabled, config }, currentPrincipal(req).userId);
    await audit(db, req, { module: 'core', action: 'integration.updated', entity: 'integration', entityId: key.data, before: { enabled: before.enabled, config: before.config }, after: { enabled: row.enabled, config: row.config } });
    const status = statusFor(key.data, row.enabled, await missingCredentials(db, key.data));
    res.json({ key: row.key, enabled: row.enabled, config: row.config, status });
  });

  r.get('/:key/events', async (req, res) => {
    const key = z.enum(INTEGRATION_KEYS).safeParse(req.params.key);
    if (!key.success) throw notFound();
    res.json(await recentEvents(db, key.data, 50));
  });

  // Posts a test message to the "order shipped" channel (or held when sending is off).
  r.post('/slack/test', async (req, res) => {
    const result = await notifySlack(db, 'order_shipped', { orderLabel: 'Test from ProTech OS', note: 'This is a test message from the Integrations page.' });
    await audit(db, req, { module: 'core', action: 'integration.slack_test', after: result });
    res.json(result);
  });

  return r;
}

// ---------- Calendar ----------

const when = z.string().refine((v) => !Number.isNaN(new Date(v).getTime()), 'Invalid date').transform((v) => new Date(v));
const checkBody = z.object({
  start: when, end: when,
  title: z.string().max(300).optional(), description: z.string().max(2000).optional(), location: z.string().max(500).nullable().optional(),
  eventType: z.enum(CALENDAR_EVENT_TYPES).nullable().optional(), hasConference: z.boolean().optional(),
  ignoreId: z.string().max(200).nullable().optional(),
});
const bookingBody = z.object({
  title: z.string().trim().min(1).max(300), description: z.string().min(1).max(2000), location: z.string().max(500).nullable().optional(),
  start: when, end: when, eventType: z.enum(CALENDAR_EVENT_TYPES).nullable().optional(),
  customerId: z.string().uuid().nullable().optional(), projectId: z.string().uuid().nullable().optional(),
});

export function calendarRoutes(db: Db) {
  const r = Router();
  const view = requireModule('crm', 'view');
  const edit = requireModule('crm', 'edit');

  // @mcp calendar_check_slot calendar_availability
  r.post('/check', view, async (req, res) => {
    const b = parseBody(checkBody, req);
    if (b.end.getTime() <= b.start.getTime()) throw badRequest('The end must be after the start.');
    if (b.end.getTime() - b.start.getTime() > 31 * 24 * 3600_000) throw badRequest('Check at most 31 days at a time.');
    const event = b.title !== undefined || b.description !== undefined
      ? { title: b.title ?? '', description: b.description ?? '', location: b.location ?? null, eventType: b.eventType ?? null, hasConference: b.hasConference }
      : null;
    const actor = currentPrincipal(req);
    res.json(await checkSlot(db, { includeDetails: actor.via === 'session' && actor.isAdmin, start: b.start, end: b.end, ignoreId: b.ignoreId ?? null, event }));
  });

  // @mcp calendar_list_bookings
  r.get('/bookings', view, async (req, res) => {
    const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 7 * 24 * 3600_000);
    const to = req.query.to ? new Date(String(req.query.to)) : new Date(from.getTime() + 60 * 24 * 3600_000);
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw badRequest('Invalid dates.');
    const rows = await db.select().from(calendarBookings).where(bookingPeriod(from, to)).orderBy(...bookingOrder()).limit(500);
    res.json({ items: rows, writeBlocked: await writeBlockedReason(db) });
  });

  const save = async (req: Request, id?: string) => {
    const b = parseBody(bookingBody, req);
    if (b.customerId) {
      const [c] = await db.select({ id: customers.id }).from(customers).where(eq(customers.id, b.customerId));
      if (!c) throw badRequest('That customer does not exist.');
    }
    if (id) {
      const [existing] = await db.select({ id: calendarBookings.id }).from(calendarBookings).where(eq(calendarBookings.id, id));
      if (!existing) throw notFound();
    }
    const out = await saveBooking(db, { ...b, location: b.location ?? null }, currentPrincipal(req).userId, id);
    await audit(db, req, { module: 'crm', action: id ? 'calendar.booking_updated' : 'calendar.booking_created', entity: 'calendar_booking', entityId: out.booking.id, after: { title: b.title, start: b.start, end: b.end, sent: out.sent } });
    return out;
  };
  // Rule errors and overlaps come back as 400 with the full check, so the screen can list each problem.
  const rejected = (err: unknown, res: express.Response) => {
    if (!(err instanceof BookingRejected)) throw err;
    res.status(400).json({ error: err.message, code: 'calendar_rules', check: err.check });
  };

  r.post('/bookings', edit, async (req, res) => {
    try {
      res.status(201).json(await save(req));
    } catch (err) {
      rejected(err, res);
    }
  });

  r.patch('/bookings/:id', edit, async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    try {
      res.json(await save(req, id));
    } catch (err) {
      rejected(err, res);
    }
  });

  return r;
}

// ---------- Webhooks ----------

type RawReq = Request & { rawBody?: Buffer };

function secretMatches(given: string | undefined, secret: string): boolean {
  return Boolean(given) && safeEqual(sha256(String(given)), sha256(secret));
}

/** Fireflies signs the body with the webhook secret: x-hub-signature = hex HMAC-SHA256 (optionally "sha256=…"). */
export function firefliesSignatureOk(raw: Buffer | undefined, header: string | undefined, secret: string): boolean {
  if (!raw || !header) return false;
  const expected = createHmac('sha256', secret).update(raw).digest('hex');
  return safeEqual(header.replace(/^sha256=/i, '').trim().toLowerCase(), expected);
}

async function offAnswer(db: Db, key: IntegrationKey): Promise<boolean> {
  const s = await getIntegrationSetting(db, key);
  if (s.enabled) return false;
  await recordEvent(db, { integration: key, kind: 'webhook', status: 'ignored', summary: 'Received while switched off: not filed' });
  return true;
}

export function integrationWebhookRoutes(db: Db) {
  const r = Router();
  r.use(express.json({ limit: '1mb', verify: (req, _res, buf) => { (req as RawReq).rawBody = Buffer.from(buf); } }), express.urlencoded({ extended: false, limit: '1mb' }));
  r.use(async (req, _res, next) => {
    try {
      await rateLimit(db, `webhook:${req.path.split('/')[1] ?? 'x'}:${clientIp(req)}`, 300, 60_000);
      next();
    } catch (e) {
      next(e);
    }
  });

  // @mcp skip Authenticated provider delivery only. Use crm_inquiry_status for local health.
  r.post('/justcall/:secret', async (req, res) => {
    const secret = await credential(db, 'JUSTCALL_WEBHOOK_SECRET');
    if (!secret) throw notFound();
    if (!secretMatches(String(req.params.secret), secret)) throw forbidden();
    if (await offAnswer(db, 'justcall')) return res.json({ ok: true, ignored: 'switched_off' });
    const out = await handleInbound(db, req.body);
    res.json({ ok: true, status: out.status });
  });

  const fireflies = async (req: Request, res: express.Response) => {
    if (await offAnswer(db, 'fireflies')) return res.json({ ok: true, ignored: 'switched_off' });
    const out = await handleFireflies(db, req.body);
    res.json({ ok: true, status: out.status });
  };
  r.post('/fireflies/:secret', async (req, res) => {
    const secret = env().FIREFLIES_WEBHOOK_SECRET;
    if (!secret) throw notFound();
    if (!secretMatches(String(req.params.secret), secret)) throw forbidden();
    // Historical V1 URL delivery cannot stand in for a signed V2 event.
    const event = req.body?.event ?? req.body?.eventType ?? req.body?.event_type;
    if (event !== 'Transcription completed' &&
        !firefliesSignatureOk((req as RawReq).rawBody, req.get('x-hub-signature'), secret)) throw forbidden();
    await fireflies(req, res);
  });
  r.post('/fireflies', async (req, res) => {
    const secret = await credential(db, 'FIREFLIES_WEBHOOK_SECRET');
    if (!secret) throw notFound();
    const sig = req.get('x-hub-signature') ?? req.get('x-fireflies-signature');
    if (!firefliesSignatureOk((req as RawReq).rawBody, sig, secret)) throw forbidden();
    await fireflies(req, res);
  });
  return r;
}
