import { sampleDelivery } from '../protrack/delivery-message';
import { registeredHere } from './push-registration';
import { mayDeliver } from '../platform/delivery-controls';
// Team notifications (decision D-16): every module notifies people here instead of Slack.
// Each notification shows in the app and is pushed to the person's phones with Web Push, which
// works for ProTech OS saved to an iPhone home screen. A native iOS app can add its own channel later.
import { Router } from 'express';
import { and, desc, eq, gte, inArray, isNull, max, sql } from 'drizzle-orm';
import { z } from 'zod';
import { sendNotification } from 'web-push';
import { notificationPreferences, notifications, pushSubscriptions, users } from '@shared/schema';
import { appSettings as packageSettings } from '@shared/schema/protrack';
import { notificationCategory } from '@shared/notifications';
import { eventFor, muteKey, notificationSettings } from './notification-events';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest, conflict, forbidden, parseBody, uuidParam } from '../lib/http';
import { currentPrincipal } from '../access/middleware';
import { crewSignal } from '../timeclock/crew-signal';
import { loadPrincipal, type Principal } from '../access/permissions';
import { notificationVisibility, recipientCheck } from './notification-privacy';

export interface NotifyInput {
  userIds: string[];
  module: string;
  kind: string;
  /** Stable subtype where multiple senders share a historical feed kind. */
  preferenceKind?: string;
  title: string;
  body?: string;
  /** Path inside ProTech OS to open, e.g. /m/timeclock */
  url?: string;
  data?: Record<string, unknown>;
  /** Same key for the same user is stored once (replaces the old apps' "send once" markers). */
  dedupeKey?: string;
  /**
   * Preference category (shared/notifications.ts, TOD-031): a person can turn a category off in the app or change its
   * phone push. Without one it is "other" (pushed, as before).
   */
  category?: string;
  /** Phone push for this notification when the person has not chosen for its category (default: the category's). */
  push?: boolean;
}

export function pushConfigured(): boolean {
  return Boolean(env().VAPID_PUBLIC_KEY && env().VAPID_PRIVATE_KEY);
}

/** Pluggable sender so tests never reach a real push service (plan §7). */
export type PushSender = (sub: { endpoint: string; p256dh: string; auth: string }, payload: string) => Promise<{ gone?: boolean }>;

let sender: PushSender = async (sub, payload) => {
  try {
    await sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
      vapidDetails: { subject: env().VAPID_SUBJECT, publicKey: env().VAPID_PUBLIC_KEY!, privateKey: env().VAPID_PRIVATE_KEY! },
      TTL: 60 * 60 * 24,
    });
    return {};
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) return { gone: true };
    throw err;
  }
};

export function setPushSender(s: PushSender) {
  sender = s;
}

export async function notify(db: Db, input: NotifyInput): Promise<number> {
  return dispatch(db, input);
}

/** Private in-app correspondence must stay local even when phone delivery is enabled. */
export async function notifyInApp(db: Db, input: Omit<NotifyInput, 'push'>): Promise<number> {
  return dispatch(db, input, undefined, true);
}

// For a signed-in person's test, report what the push service actually accepted.
// This is not a receipt from a device. Never return endpoints or provider errors.
type PushReport = { accepted: number; expired: number; failed: number; reason?: string };

async function dispatch(db: Db, input: NotifyInput, report?: PushReport, inAppOnly = false): Promise<number> {
  if (!input.userIds.length) return 0;
  const event = eventFor(input.module, input.preferenceKind ?? input.kind);
  const appKey = muteKey(event?.app ?? input.module);
  // Only a fixed, session-initiated general test checks device setup independently
  // of event choices. Package and reservation tests use their real event switches.
  const generalTest = report && input.module === 'core' && input.kind === 'test';
  const category = notificationCategory(input.category);
  const candidates = await db.select({ id: users.id }).from(users).where(and(inArray(users.id, input.userIds), eq(users.isActive, true)));
  const allowed = recipientCheck(input);
  const active = [];
  for (const user of candidates) {
    if (allowed) {
      const p = await loadPrincipal(db, user.id);
      if (!p || !allowed(p)) continue;
    }
    active.push(user);
  }
  if (!active.length) return 0;
  const keys = [appKey, category.key, ...(event ? [event.category] : [])];
  const rows = generalTest ? [] : await db.select().from(notificationPreferences).where(and(
    inArray(notificationPreferences.userId, active.map(u => u.id)), inArray(notificationPreferences.category, keys),
  ));
  const prefs = new Map(rows.map(r => [r.userId + ':' + r.category, r]));
  function choice(id: string) {
    const saved = event && prefs.get(id + ':' + event.category);
    return saved ?? prefs.get(id + ':' + category.key);
  }
  const wanted = active.filter(u => prefs.get(u.id + ':' + appKey)?.inApp !== false && choice(u.id)?.inApp !== false);
  if (!wanted.length) return 0;
  const inserted = await db
    .insert(notifications)
    .values(wanted.map((u) => ({ userId: u.id, module: input.module, kind: input.kind, title: input.title, body: input.body, url: input.url, data: input.data, dedupeKey: input.dedupeKey })))
    .onConflictDoNothing()
    .returning();
  if (inAppOnly || event?.pushSupported === false) return inserted.length;
  if (pushConfigured()) {
    for (const n of inserted) {
      const push = choice(n.userId)?.push ?? input.push ?? category.push;
      if (push) await pushOne(db, n, report).catch(() => {
        if (report) report.reason = 'Could not finish checking push delivery. Check your device before retrying.';
        console.error('Could not finish push delivery');
      });
      else if (report) report.reason = 'Enable Phone for Delivered in Package Track.';
    }
  } else if (report) report.reason = 'Phone notifications need administrator setup.';
  return inserted.length;
}

async function pushOne(db: Db, n: typeof notifications.$inferSelect, report?: PushReport) {
  if (!(await mayDeliver(db, 'push', n.userId))) {
    if (report) report.reason = 'Phone delivery is paused or unavailable for your account. Ask an admin to check Integration Health.';
    return;
  }
  const subs = await db.select().from(pushSubscriptions).where(and(eq(pushSubscriptions.userId, n.userId), registeredHere(pushSubscriptions.createdAt)));
  if (!subs.length) {
    if (report) report.reason = 'No devices registered. Turn on notifications on your phone first.';
    return;
  }
  const p = await loadPrincipal(db, n.userId);
  if (!p || recipientCheck(n)?.(p) === false) return;
  const [{ unread }] = (await db
    .select({ unread: sql<number>`count(*)::int` })
    .from(notifications)
    .where(and(eq(notifications.userId, n.userId), notificationVisibility(p), isNull(notifications.readAt)))) as [{ unread: number }];
  const payload = JSON.stringify({ id: n.id, title: n.title, body: n.body ?? '', url: n.url ?? '/notifications', badge: unread });
  if (await deliverPush(db, subs, payload, report)) {
    await db.update(notifications).set({ pushedAt: new Date() }).where(eq(notifications.id, n.id));
  }
}

// Messages has its own read positions. Avoid a second per-message inbox and never
// put a name, room title, message text or attachment in a lock-screen alert.
export async function pushMessage(db: Db, userId: string,
  recheck: () => Promise<{ roomId: string; id: string; seq: number } | undefined>) {
  if (!pushConfigured() || !(await mayDeliver(db, 'push', userId))) return;
  const subs = await db.select().from(pushSubscriptions).where(and(
    eq(pushSubscriptions.userId, userId), registeredHere(pushSubscriptions.createdAt)));
  if (!subs.length) return;
  const post = await recheck();
  if (!post) return;
  await deliverPush(db, subs, JSON.stringify({
    id: `message:${post.roomId}:${post.seq}`,
    title: 'ProTech OS', body: 'You have a new message.',
    url: `/messages?room=${post.roomId}&post=${post.id}`,
  }));
}

async function deliverPush(db: Db, subs: (typeof pushSubscriptions.$inferSelect)[], payload: string, report?: PushReport) {
  let delivered = false;
  for (const s of subs) {
    const result = await sender(s, payload).catch(() => {
      console.error('Push service did not accept notification');
      return { gone: false, failed: true };
    });
    if (result.gone) {
      if (report) report.expired++;
      await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.id, s.id), eq(pushSubscriptions.userId, s.userId)));
    } else if ('failed' in result) {
      if (report) report.failed++;
    } else {
      if (report) report.accepted++;
      delivered = true;
      await db.update(pushSubscriptions).set({ lastSuccessAt: new Date() }).where(and(eq(pushSubscriptions.id, s.id), eq(pushSubscriptions.userId, s.userId)));
    }
  }
  return delivered;
}

/** Only the authenticated core account receives this fixed sample. Callers enforce transport and scope. */
export async function sendPrivateTestNotification(db: Db, p: Principal, kind: 'general' | 'package') {
  if (kind === 'package') {
    if ((p.access.protrack ?? 'none') === 'none') throw forbidden();
    const [settings] = await db.select().from(packageSettings).where(eq(packageSettings.id, 'default'));
    if (settings?.slackNotificationsEnabled === false || settings?.slackDeliveredNotifications === false) {
      throw conflict('Delivery alerts are off in Package Track settings.');
    }
  }
  const report: PushReport = { accepted: 0, expired: 0, failed: 0 };
  const created = await dispatch(db, {
    userIds: [p.userId], kind: 'test',
    ...(kind === 'package'
      ? { module: 'protrack', ...sampleDelivery(new Date()), url: '/protrack' }
      : { module: 'core', title: 'Test notification', body: 'Tap to open ProTech OS notifications.', url: '/notifications' }),
  }, report);
  if (!created) report.reason = 'Enable Package Track and In the app for Delivered.';
  return { ok: !!created, pushed: report.accepted > 0, ...report };
}

export function notificationRoutes(db: Db) {
  const r = Router();

  // Only an interactive session can receive raw messages, change read
  // receipts or enroll devices. Agents have scoped metadata-only tools.
  r.use((req, res, next) => {
    if (currentPrincipal(req).via !== 'session') return next(forbidden('Use core_notifications for scoped alert metadata.'));
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  // @mcp core_notifications timeclock_list_dispatch
  r.get('/', async (req, res) => {
    const p = currentPrincipal(req);
    const visible = and(eq(notifications.userId, p.userId), notificationVisibility(p));
    const myChanges = p.access.timeclock && p.access.timeclock !== 'none' ? crewSignal(p.userId) : sql<null>`null`;
    const [items, counts] = await Promise.all([
      db.select().from(notifications).where(visible).orderBy(desc(notifications.createdAt)).limit(50),
      db.select({ unread: sql<number>`count(*)::int`, myChanges }).from(notifications).where(and(visible, isNull(notifications.readAt))),
    ]);
    res.json({ items, unread: counts[0]?.unread ?? 0, crewSignal: counts[0]?.myChanges ?? undefined });
  });

  r.post('/read-all', async (req, res) => {
    const p = currentPrincipal(req);
    await db.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.userId, p.userId), notificationVisibility(p), isNull(notifications.readAt)));
    res.json({ ok: true });
  });

  r.post('/:id/read', async (req, res) => {
    const p = currentPrincipal(req);
    await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, uuidParam.parse(req.params.id)), eq(notifications.userId, p.userId), notificationVisibility(p), isNull(notifications.readAt)));
    res.json({ ok: true });
  });

  // Per-person choices for each kind of notification (TOD-031).
  // @mcp core_notification_preferences
  r.get('/preferences', async (req, res) => {
    const p = currentPrincipal(req);
    res.json(await notificationSettings(db, p));
  });

  // @mcp skip Only a signed-in person may change their personal choices.
  r.put('/preferences', async (req, res) => {
    const p = currentPrincipal(req);
    const body = parseBody(z.union([
      z.object({ module: z.string().min(1).max(80), enabled: z.boolean() }).strict(),
      z.object({
        category: z.string().min(1).max(128),
        inApp: z.boolean().optional(), push: z.boolean().optional(),
      }).strict().refine(b => b.inApp !== undefined || b.push !== undefined),
    ]), req);
    const current = await notificationSettings(db, p);
    let category: string, inApp: boolean | undefined, push: boolean | undefined;
    let initialInApp = true, initialPush: boolean | null = null;
    if ('module' in body) {
      const app = current.apps.find(a => a.module === body.module);
      if (!app?.events.length) throw forbidden();
      category = muteKey(app.module);
      inApp = body.enabled;
    } else {
      const event = current.apps.flatMap(a => a.events).find(e => e.category === body.category);
      if (!event && !current.categories.some(c => c.category === body.category)) throw forbidden();
      if (event && !event.pushSupported && body.push !== undefined) throw badRequest('This alert stays in the app.');
      category = body.category;
      inApp = body.inApp;
      push = body.push;
      // First edit inherits both channels. Changing push must never restore a
      // previously muted category, even if it was muted under an old key.
      if (event) { initialInApp = event.inApp; initialPush = event.push; }
    }
    const set = { ...(inApp === undefined ? {} : { inApp }), ...(push === undefined ? {} : { push }), updatedAt: new Date() };
    await db.insert(notificationPreferences).values({ userId: p.userId, category, inApp: inApp ?? initialInApp, push: push ?? initialPush })
      .onConflictDoUpdate({ target: [notificationPreferences.userId, notificationPreferences.category], set });
    res.json(await notificationSettings(db, p));
  });

  r.get('/push', (_req, res) => {
    res.json({ configured: pushConfigured(), publicKey: env().VAPID_PUBLIC_KEY ?? null });
  });

  // Only the latest real delivery after this person's most recent phone enrollment.
  // pushedAt records acceptance for at least one device, never a phone display receipt.
  r.get('/package-delivery', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session' || (p.access.protrack ?? 'none') === 'none') throw forbidden();
    const phone = db.select({ enrolledAt: max(pushSubscriptions.createdAt).as('enrolled_at') })
      .from(pushSubscriptions).where(and(
        eq(pushSubscriptions.userId, p.userId), registeredHere(pushSubscriptions.createdAt),
        sql`${pushSubscriptions.userAgent} ~* '(iPhone|Android.*Mobile|Windows Phone)'`,
      )).as('phone');
    const [latest] = await db.select({
      enrolledAt: phone.enrolledAt, inAppAt: notifications.createdAt, pushAcceptedAt: notifications.pushedAt,
    }).from(phone).leftJoin(notifications, and(
      eq(notifications.userId, p.userId), eq(notifications.module, 'protrack'),
      eq(notifications.kind, 'delivered'), gte(notifications.createdAt, phone.enrolledAt),
    )).orderBy(desc(notifications.createdAt)).limit(1);
    res.set('Cache-Control', 'private, no-store').json(latest);
  });

  // A local subscription can outlive its registration or belong to a different sign-in.
  r.post('/push/status', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const { endpoint } = parseBody(z.object({ endpoint: z.string().url().max(1000) }).strict(), req);
    const [mine] = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, p.userId), eq(pushSubscriptions.endpoint, endpoint), registeredHere(pushSubscriptions.createdAt)));
    res.json({ registered: !!mine });
  });

  r.post('/push/subscribe', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const body = parseBody(
      z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }),
      req,
    );
    await db
      .insert(pushSubscriptions)
      .values({ userId: p.userId, endpoint: body.endpoint, p256dh: body.keys.p256dh, auth: body.keys.auth, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) })
      .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { userId: p.userId, p256dh: body.keys.p256dh, auth: body.keys.auth, createdAt: sql`now()`, lastSuccessAt: null, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) } });
    res.json({ ok: true });
  });

  r.post('/push/unsubscribe', async (req, res) => {
    const p = currentPrincipal(req);
    const { endpoint } = parseBody(z.object({ endpoint: z.string() }), req);
    await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.endpoint, endpoint), eq(pushSubscriptions.userId, p.userId)));
    res.json({ ok: true });
  });

  // Use the real notification pipeline but never create a package or notify the team.
  // @mcp protrack_send_test_delivery_notification
  r.post('/test', async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const { kind } = parseBody(z.object({ kind: z.enum(['general', 'package']).default('general') }).strict(), req);
    res.json(await sendPrivateTestNotification(db, p, kind));
  });

  return r;
}
