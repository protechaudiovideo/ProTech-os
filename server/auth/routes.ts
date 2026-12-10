// ProTech OS login. There is no public sign-up (decision D-07): the first admin is created with
// the one-time SETUP_TOKEN, and everyone else is invited by an admin.
import { Router } from 'express';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { accountLinks, roles, users } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest, clientIp, forbidden, HttpError, notFound, parseBody, unauthorized } from '../lib/http';
import { safeEqual, sha256 } from '../lib/crypto';
import { currentPrincipal, requireUser } from '../access/middleware';
import { audit } from '../core/audit';
import { ensureBuiltInRoles, userCount } from '../core/seed';
import { dummyVerify, hashPassword, passwordProblem, verifyPassword } from './password';
import { createSession, destroySession, destroyUserSessions } from './sessions';
import { googleConfigured } from './google';
import { clearFailures, isLocked, recordFailure } from './throttle';
import { endDeviceSession } from '../missioncontrol/devices';

const email = z.string().trim().toLowerCase().email().max(254);

export function authRoutes(db: Db) {
  const r = Router();

  r.get('/state', async (req, res) => {
    const needsSetup = (await userCount(db)) === 0;
    res.json({ needsSetup, setupEnabled: needsSetup && Boolean(env().SETUP_TOKEN), googleEnabled: googleConfigured(), user: req.principal ? meJson(req.principal) : null });
  });

  r.get('/me', requireUser, (req, res) => {
    res.json(meJson(currentPrincipal(req)));
  });

  r.post('/login', async (req, res) => {
    const body = parseBody(z.object({ email, password: z.string().min(1).max(200) }), req);
    const keys = [`email:${body.email}`, `ip:${clientIp(req)}`];
    if (await isLocked(db, keys)) {
      throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.', 'locked');
    }
    const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${body.email}`);
    const ok = user ? await verifyPassword(user.passwordHash, body.password) : (await dummyVerify(body.password), false);
    if (!user || !ok || !user.isActive) {
      await Promise.all(keys.map((k) => recordFailure(db, k)));
      throw unauthorized('Email or password is not right.');
    }
    await clearFailures(db, keys[0]!);
    // A new session id on every login (no session fixation, audit A-PRJ-05).
    if (req.sessionId) await destroySession(db, res, req.sessionId);
    await createSession(db, req, res, user.id);
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    res.json({ ok: true });
  });

  r.post('/logout', async (req, res) => {
    if (req.principal?.via === 'device') await endDeviceSession(db, res, req.principal.deviceId);
    await destroySession(db, res, req.sessionId);
    res.json({ ok: true });
  });

  // First run only: creates the first admin when the database has no users.
  r.post('/setup', async (req, res) => {
    const body = parseBody(
      z.object({ token: z.string().min(1), name: z.string().trim().min(1).max(120), email, password: z.string() }),
      req,
    );
    const expected = env().SETUP_TOKEN;
    if (!expected) throw forbidden('Setup is not enabled on this server.');
    if (!safeEqual(sha256(body.token), sha256(expected))) throw forbidden('The setup code is not right.');
    const problem = passwordProblem(body.password);
    if (problem) throw badRequest(problem, 'weak_password');
    await ensureBuiltInRoles(db);
    const user = await db.transaction(async (tx) => {
      // Serialize concurrent setup attempts, then re-check that there is still no user.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('protech-os-setup'))`);
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(users)) as [{ n: number }];
      if (n > 0) throw forbidden('Setup has already been done.');
      const [admin] = await tx.select().from(roles).where(eq(roles.key, 'admin'));
      const [created] = await tx
        .insert(users)
        .values({ email: body.email, name: body.name, passwordHash: await hashPassword(body.password), roleId: admin!.id })
        .returning();
      return created!;
    });
    await createSession(db, req, res, user.id);
    await audit(db, null, { module: 'core', action: 'setup.first_admin', entity: 'user', entityId: user.id, after: { email: user.email, name: user.name } });
    res.status(201).json({ ok: true });
  });

  // Invite and password-reset links issued by an admin.
  r.get('/link/:token', async (req, res) => {
    const link = await findLink(db, req.params.token);
    const [user] = await db.select().from(users).where(eq(users.id, link.userId));
    res.json({ purpose: link.purpose, name: user?.name, email: user?.email });
  });

  r.post('/link/:token', async (req, res) => {
    const { password } = parseBody(z.object({ password: z.string() }), req);
    const problem = passwordProblem(password);
    if (problem) throw badRequest(problem, 'weak_password');
    const link = await findLink(db, req.params.token);
    const used = await db
      .update(accountLinks)
      .set({ usedAt: new Date() })
      .where(and(eq(accountLinks.id, link.id), isNull(accountLinks.usedAt)))
      .returning();
    if (!used.length) throw notFound('This link has already been used.');
    await db.update(users).set({ passwordHash: await hashPassword(password), updatedAt: new Date() }).where(eq(users.id, link.userId));
    await destroyUserSessions(db, link.userId);
    await createSession(db, req, res, link.userId);
    await audit(db, null, { module: 'core', action: `account.${link.purpose}_completed`, entity: 'user', entityId: link.userId });
    res.json({ ok: true });
  });

  r.post('/password', requireUser, async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const body = parseBody(z.object({ current: z.string(), next: z.string() }), req);
    const [user] = await db.select().from(users).where(eq(users.id, p.userId));
    if (!(await verifyPassword(user?.passwordHash ?? null, body.current))) throw badRequest('Your current password is not right.', 'wrong_password');
    const problem = passwordProblem(body.next);
    if (problem) throw badRequest(problem, 'weak_password');
    await db.update(users).set({ passwordHash: await hashPassword(body.next), updatedAt: new Date() }).where(eq(users.id, p.userId));
    await destroyUserSessions(db, p.userId);
    await createSession(db, req, res, p.userId);
    await audit(db, req, { module: 'core', action: 'account.password_changed', entity: 'user', entityId: p.userId });
    res.json({ ok: true });
  });

  return r;
}

async function findLink(db: Db, token: string | undefined) {
  if (!token) throw notFound();
  const [link] = await db
    .select()
    .from(accountLinks)
    .where(and(eq(accountLinks.tokenHash, sha256(token)), isNull(accountLinks.usedAt), gt(accountLinks.expiresAt, new Date())));
  if (!link) throw notFound('This link has expired or was already used. Ask an admin for a new one.');
  return link;
}

export function meJson(p: import('../access/permissions').Principal) {
  return { id: p.userId, name: p.name, email: p.email, role: p.roleName, isAdmin: p.isAdmin, access: p.access, kind: p.via === 'device' ? 'device' : 'user' };
}
