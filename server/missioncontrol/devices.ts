// Device links (decision D-30b): a TV or wall screen gets its own long-lived login that can open Mission Control and
// nothing else. It replaces the app's secret `/k/<token>` link (MC-007) and its 400-day TV sessions (MC-004).
//
//  - An admin (Mission Control manage, signed in normally) creates a link with a name. The link token is shown once;
//    only its SHA-256 hash is stored. The link must be opened within 7 days and works once: the screen that opens it
//    gets a separate session token (cookie `pt_device`), also stored only as a hash.
//  - The device session lasts 400 days and rolls forward (renewed at most once an hour), like the app's TV sessions.
//  - Revoking the link ends the screen's session at once (checked on every request, like the app's live allow-list).
//  - The screen's principal has `via: 'device'` and access { missioncontrol: 'edit' } only; `deviceGuard` refuses every
//    other API path, and admin routes, bot tokens and MCP already require a person's session or a bot token.
import type { Request, RequestHandler, Response } from 'express';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { parseCookie, stringifySetCookie } from 'cookie';
import { MODULES, type AccessLevel } from '@shared/modules';
import { mcDeviceLinks, users, type McDeviceLink } from '@shared/schema';
import type { DeviceLinkRow } from '@shared/missioncontrol/api';
import type { Db } from '../db';
import { isProduction } from '../env';
import { randomToken, safeEqual, sha256 } from '../lib/crypto';
import { forbidden, notFound } from '../lib/http';
import type { Principal } from '../access/permissions';

export const DEVICE_COOKIE = 'pt_device';
const LINK_DAYS = 7;
const SESSION_DAYS = 400;
const RENEW_AFTER_MS = 60 * 60 * 1000;
const LAST_USED_EVERY_MS = 60 * 1000;

/** What a device screen may open: Mission Control (to see, answer and ask Grok to sync), nothing else. */
export function deviceAccess(): Record<string, AccessLevel> {
  const access: Record<string, AccessLevel> = {};
  for (const m of MODULES) access[m.key] = m.key === 'missioncontrol' ? 'edit' : 'none';
  return access;
}

function devicePrincipal(row: McDeviceLink): Principal {
  return {
    userId: row.id,
    name: row.name,
    email: '',
    roleId: '',
    roleName: 'Mission Control screen',
    isAdmin: false,
    access: deviceAccess(),
    via: 'device',
    deviceId: row.id,
  };
}

export async function createDeviceLink(db: Db, name: string, createdById: string) {
  const token = randomToken();
  const [row] = await db
    .insert(mcDeviceLinks)
    .values({ name, linkHash: sha256(token), linkExpiresAt: new Date(Date.now() + LINK_DAYS * 864e5), createdById })
    .returning();
  return { row: row!, token };
}

export function deviceStatus(row: McDeviceLink, now = new Date()): DeviceLinkRow['status'] {
  if (row.revokedAt) return 'revoked';
  if (row.redeemedAt) return row.sessionExpiresAt && row.sessionExpiresAt > now ? 'active' : 'expired';
  return row.linkExpiresAt > now ? 'waiting' : 'expired';
}

export async function listDeviceLinks(db: Db): Promise<DeviceLinkRow[]> {
  const rows = await db
    .select({ link: mcDeviceLinks, createdBy: users.name })
    .from(mcDeviceLinks)
    .leftJoin(users, eq(users.id, mcDeviceLinks.createdById))
    .orderBy(desc(mcDeviceLinks.createdAt), sql`${mcDeviceLinks.name} collate "C"`);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return rows.map(({ link, createdBy }) => ({
    id: link.id, name: link.name, status: deviceStatus(link), createdAt: link.createdAt.toISOString(), createdBy,
    redeemedAt: iso(link.redeemedAt), lastUsedAt: iso(link.lastUsedAt), linkExpiresAt: link.linkExpiresAt.toISOString(),
    sessionExpiresAt: iso(link.sessionExpiresAt), revokedAt: iso(link.revokedAt), userAgent: link.userAgent,
  }));
}

export async function revokeDeviceLink(db: Db, id: string) {
  const [row] = await db.update(mcDeviceLinks).set({ revokedAt: sql`coalesce(${mcDeviceLinks.revokedAt}, now())` }).where(eq(mcDeviceLinks.id, id)).returning();
  if (!row) throw notFound('Device link not found.');
  return row;
}

const UNUSABLE = 'This link has expired or was already used. Ask an admin for a new one.';

/** A link that can still be opened, looked up by hash and compared in constant time. */
export async function findOpenLink(db: Db, token: string): Promise<McDeviceLink> {
  const hash = sha256(token);
  const [row] = await db
    .select()
    .from(mcDeviceLinks)
    .where(and(eq(mcDeviceLinks.linkHash, hash), isNull(mcDeviceLinks.redeemedAt), isNull(mcDeviceLinks.revokedAt), gt(mcDeviceLinks.linkExpiresAt, new Date())));
  if (!row || !safeEqual(row.linkHash, hash)) throw notFound(UNUSABLE);
  return row;
}

/** Turns this browser into the device: single use, then a 400-day session cookie for this screen only. */
export async function redeemDeviceLink(db: Db, req: Request, res: Response, token: string): Promise<McDeviceLink> {
  const link = await findOpenLink(db, token);
  const sessionToken = randomToken();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_DAYS * 864e5);
  const [row] = await db
    .update(mcDeviceLinks)
    .set({
      redeemedAt: now, sessionHash: sha256(sessionToken), sessionExpiresAt: expires, sessionRenewedAt: now, lastUsedAt: now,
      userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) || null,
    })
    .where(and(eq(mcDeviceLinks.id, link.id), isNull(mcDeviceLinks.redeemedAt), isNull(mcDeviceLinks.revokedAt)))
    .returning();
  if (!row) throw notFound(UNUSABLE);
  setDeviceCookie(res, sessionToken, expires);
  return row;
}

/** Reads the device cookie; null (and the cookie cleared) when it is missing, revoked or expired. */
export async function readDeviceSession(db: Db, req: Request, res: Response): Promise<Principal | null> {
  const token = parseCookie(req.headers.cookie ?? '')[DEVICE_COOKIE];
  if (!token) return null;
  const hash = sha256(token);
  const now = new Date();
  const [row] = await db.select().from(mcDeviceLinks).where(eq(mcDeviceLinks.sessionHash, hash));
  if (!row || !row.sessionHash || !safeEqual(row.sessionHash, hash) || row.revokedAt || !row.sessionExpiresAt || row.sessionExpiresAt <= now) {
    clearDeviceCookie(res);
    return null;
  }
  if (!row.sessionRenewedAt || now.getTime() - row.sessionRenewedAt.getTime() > RENEW_AFTER_MS) {
    // Rolling expiry, written at most once an hour; the predicate stops two requests renewing at once.
    const expires = new Date(now.getTime() + SESSION_DAYS * 864e5);
    const renewed = await db
      .update(mcDeviceLinks)
      .set({ sessionExpiresAt: expires, sessionRenewedAt: now, lastUsedAt: now })
      .where(and(eq(mcDeviceLinks.id, row.id), row.sessionRenewedAt ? eq(mcDeviceLinks.sessionRenewedAt, row.sessionRenewedAt) : isNull(mcDeviceLinks.sessionRenewedAt)))
      .returning({ id: mcDeviceLinks.id });
    if (renewed.length) setDeviceCookie(res, token, expires);
  } else if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_EVERY_MS) {
    await db.update(mcDeviceLinks).set({ lastUsedAt: now }).where(eq(mcDeviceLinks.id, row.id));
  }
  return devicePrincipal(row);
}

/** "Log out" on the screen ends this device's login; the admin makes a new link to sign it in again. */
export async function endDeviceSession(db: Db, res: Response, deviceId: string | undefined) {
  if (deviceId) await db.update(mcDeviceLinks).set({ revokedAt: sql`coalesce(${mcDeviceLinks.revokedAt}, now())` }).where(eq(mcDeviceLinks.id, deviceId));
  clearDeviceCookie(res);
}

/** Old device rows: never-opened links a month past expiry, and revoked or expired screens after a year. */
export async function purgeDeviceLinks(db: Db) {
  await db.execute(sql`
    DELETE FROM missioncontrol.device_links
    WHERE (redeemed_at IS NULL AND link_expires_at < now() - interval '30 days')
       OR (revoked_at IS NOT NULL AND revoked_at < now() - interval '365 days')
       OR (session_expires_at IS NOT NULL AND session_expires_at < now() - interval '365 days')`);
}

const DEVICE_API = [/^\/missioncontrol\/(?!devices(\/|$))/, /^\/public\/missioncontrol\/device-link\//];
const DEVICE_AUTH = new Set(['GET /auth/state', 'GET /auth/me', 'POST /auth/logout']);

/**
 * Mounted on /api (and /mcp) right after authentication: a device may call Mission Control's own routes and read or end
 * its sign-in. Everything else is refused, whatever that route itself would check.
 */
export const deviceGuard: RequestHandler = (req, _res, next) => {
  if (req.principal?.via !== 'device') return next();
  const path = req.path.toLowerCase().replace(/\/+/g, '/');
  if (DEVICE_AUTH.has(`${req.method} ${path}`) || DEVICE_API.some((r) => r.test(path))) return next();
  next(forbidden('This screen can only open Mission Control.'));
};

function setDeviceCookie(res: Response, token: string, expires: Date) {
  res.append('Set-Cookie', stringifySetCookie({ name: DEVICE_COOKIE, value: token, httpOnly: true, secure: isProduction(), sameSite: 'lax', path: '/', expires }));
}

function clearDeviceCookie(res: Response) {
  res.append('Set-Cookie', stringifySetCookie({ name: DEVICE_COOKIE, value: '', httpOnly: true, secure: isProduction(), sameSite: 'lax', path: '/', expires: new Date(0) }));
}
