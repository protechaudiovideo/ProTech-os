// ProTech OS login. There is no public sign-up (decision D-07): the first admin is created with
// the one-time SETUP_TOKEN, and everyone else is invited by an admin.
import { Router } from 'express';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { iphoneLockChoices, iphoneLockPreferences, roles, sessions, users } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest, clientIp, forbidden, HttpError, parseBody, unauthorized } from '../lib/http';
import { safeEqual, sha256 } from '../lib/crypto';
import { currentPrincipal, requireUser } from '../access/middleware';
import { audit } from '../core/audit';
import { ensureBuiltInRoles, userCount } from '../core/seed';
import { dummyVerify, hashPassword, passwordExpiry, passwordProblem, verifyPassword } from './password';
import { beginChallenge, cancelChallenge, challengeState, finishChallenge } from './mfa';
import { createVerifiedSession, destroySession, destroyUserSessions } from './sessions';
import { acceptLink, canSignIn, findLink } from './invite-acceptance';
import { googleConfigured } from './google';
import { clearFailures, isLocked, recordFailure } from './throttle';
import { endDeviceSession } from '../missioncontrol/devices';

const email = z.string().trim().toLowerCase().email().max(254);

export function authRoutes(db: Db) {
  const r = Router();

  r.use((_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  r.post('/mfa', async (req, res) => {
    res.json(await finishChallenge(db, req, res));
  });

  // @mcp skip The lock preference belongs only to the current signed-in person.
  r.get('/state', async (req, res) => {
    const needsSetup = (await userCount(db)) === 0;
    res.json({ challenge: await challengeState(db, req), needsSetup, setupEnabled: needsSetup && Boolean(env().SETUP_TOKEN), googleEnabled: googleConfigured(), user: req.principal ? await currentUserJson(db, req.principal) : null });
  });

  // @mcp skip Only a browser session receives the person's iPhone lock preference.
  r.get('/me', requireUser, async (req, res) => {
    res.json(await currentUserJson(db, currentPrincipal(req)));
  });

  // @mcp skip An agent cannot change a person's device protection.
  r.patch('/iphone-lock', requireUser, async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session' || !req.sessionId) throw forbidden();
    const body = parseBody(z.strictObject({ iphoneLock: z.enum(iphoneLockChoices) }), req);
    const saved = await db.transaction(async tx => {
      const [row] = await tx.insert(iphoneLockPreferences)
        .values({ userId: p.userId, ...body })
        .onConflictDoUpdate({ target: iphoneLockPreferences.userId, set: body })
        .returning({ iphoneLock: iphoneLockPreferences.iphoneLock });
      await audit(tx, req, {
        module: 'core', action: 'account.iphone_lock_changed', entity: 'user', entityId: p.userId, after: row,
      });
      return row;
    });
    res.json(saved);
  });

  r.post('/login', async (req, res) => {
    const body = parseBody(z.object({ email, password: z.string().min(1).max(200) }), req);
    const keys = [`email:${body.email}`, `ip:${clientIp(req)}`];
    if (await isLocked(db, keys)) {
      throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.', 'locked');
    }
    const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${body.email}`);
    const ok = user?.passwordHash && canSignIn(user, 'password') ? await verifyPassword(user.passwordHash, body.password) : (await dummyVerify(body.password), false);
    if (!user || !ok) {
      await Promise.all(keys.map((k) => recordFailure(db, k)));
      throw unauthorized('Email or password is not right.');
    }
    await clearFailures(db, keys[0]!);
    await beginChallenge(db, req, res, user.id, user.passwordHash!);
    res.json({ mfaRequired: true });
  });

  r.post('/logout', async (req, res) => {
    await cancelChallenge(db, req, res);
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
        .values({ email: body.email, name: body.name, passwordHash: await hashPassword(body.password), passwordChangedAt: new Date(), roleId: admin!.id })
        .returning();
      return created!;
    });
    await beginChallenge(db, req, res, user.id, user.passwordHash!);
    await audit(db, null, { module: 'core', action: 'setup.first_admin', entity: 'user', entityId: user.id, after: { email: user.email, name: user.name } });
    res.status(201).json({ mfaRequired: true });
  });

  // Invite and password-reset links issued by an admin.
  r.get('/link/:token', async (req, res) => {
    const { purpose, name, email, authMethod } = await findLink(db, req.params.token);
    res.set('Cache-Control', 'no-store').json({ purpose, name, email, authMethod });
  });

  r.post('/link/:token', async (req, res) => {
    const { password } = parseBody(z.object({ password: z.string() }), req);
    const problem = passwordProblem(password);
    if (problem) throw badRequest(problem, 'weak_password');
    const link = await findLink(db, req.params.token, 'password');
    const hash = await hashPassword(password);
    await acceptLink(db, link.id, link.userId, { method: 'password', passwordHash: hash, password });
    await beginChallenge(db, req, res, link.userId, hash);
    res.json({ mfaRequired: true });
  });

  r.post('/password', requireUser, async (req, res) => {
    const p = currentPrincipal(req);
    if (p.via !== 'session') throw forbidden();
    const body = parseBody(z.object({ current: z.string(), next: z.string() }), req);
    const [user] = await db.select().from(users).where(eq(users.id, p.userId));
    if (!user || !canSignIn(user, 'password')) throw forbidden();
    if (!(await verifyPassword(user.passwordHash, body.current))) throw badRequest('Your current password is not right.', 'wrong_password');
    const problem = passwordProblem(body.next);
    if (problem) throw badRequest(problem, 'weak_password');
    if (body.current === body.next) throw badRequest('Choose a different password.', 'password_reuse');
    const hash = await hashPassword(body.next);
    await db.transaction(async tx => {
      const now = new Date();
      const [locked] = await tx.select().from(users).where(eq(users.id, p.userId)).for('update');
      if (!locked || !canSignIn(locked, 'password') || locked.passwordHash !== user.passwordHash) throw forbidden();
      // Legacy accounts may use either sign-in method. Preserve the proof that
      // actually started this session when rotating its cookie.
      const [current] = await tx.select().from(sessions).where(eq(sessions.id, req.sessionId!));
      if (!current || current.userId !== p.userId || (!current.googleVerifiedAt && !current.mfaVerifiedAt)) throw forbidden();
      await tx.update(users).set({ passwordHash: hash, passwordChangedAt: now, updatedAt: now }).where(eq(users.id, p.userId));
      await destroyUserSessions(tx, p.userId);
      await createVerifiedSession(tx, req, res, p.userId, current.googleVerifiedAt
        ? { googleVerifiedAt: current.googleVerifiedAt }
        : { mfaVerifiedAt: current.mfaVerifiedAt!, passwordExpiresAt: passwordExpiry(now) });
    });
    await audit(db, req, { module: 'core', action: 'account.password_changed', entity: 'user', entityId: p.userId });
    res.json({ ok: true });
  });

  return r;
}

async function currentUserJson(db: Db, p: import('../access/permissions').Principal) {
  const user = meJson(p);
  if (p.via !== 'session') return user;
  const [preference] = await db.select({ iphoneLock: iphoneLockPreferences.iphoneLock })
    .from(iphoneLockPreferences).where(eq(iphoneLockPreferences.userId, p.userId));
  return { ...user, iphoneLock: preference?.iphoneLock ?? 'immediate' };
}

export function meJson(p: import('../access/permissions').Principal) {
  return { id: p.userId, name: p.name, email: p.email, authMethod: p.authMethod ?? null, role: p.roleName, isAdmin: p.isAdmin, access: p.access, kind: p.via === 'device' ? 'device' : 'user' };
}
