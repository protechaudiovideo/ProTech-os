// Admin screens: users (invite, role, deactivate, per-user overrides), roles (create, edit the
// module grid) and bot tokens. Admins only, and only through a signed-in session.
import { Router } from 'express';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ACCESS_LEVELS, MODULE_KEYS } from '@shared/modules';
import { accountLinks, apiTokens, auditLog, rolePermissions, roles, userPermissionOverrides, users } from '@shared/schema';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest, conflict, notFound, parseBody, uuidParam } from '../lib/http';
import { randomToken, sha256 } from '../lib/crypto';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import { audit } from '../core/audit';
import { destroyUserSessions } from '../auth/sessions';
import { TOKEN_PREFIX } from '../auth/authenticate';
import { BOT_SCOPES } from '../platform/mcp';

const level = z.enum(ACCESS_LEVELS);
const moduleKey = z.string().refine((k) => MODULE_KEYS.includes(k), 'Unknown module');
const LINK_DAYS = { invite: 7, reset: 1 } as const;

export function adminRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  // ---------- Users ----------

  r.get('/users', async (_req, res) => {
    const rows = await db
      .select({
        id: users.id, name: users.name, email: users.email, roleId: users.roleId, roleName: roles.name,
        isActive: users.isActive, hasPassword: sql<boolean>`${users.passwordHash} is not null`,
        googleLinked: sql<boolean>`${users.googleSub} is not null`,
        lastLoginAt: users.lastLoginAt, createdAt: users.createdAt,
      })
      .from(users)
      .innerJoin(roles, eq(users.roleId, roles.id))
      .orderBy(asc(users.name));
    const overrides = await db.select().from(userPermissionOverrides);
    res.json(rows.map((u) => ({ ...u, overrides: Object.fromEntries(overrides.filter((o) => o.userId === u.id).map((o) => [o.module, o.level])) })));
  });

  r.post('/users', async (req, res) => {
    const body = parseBody(
      z.object({ name: z.string().trim().min(1).max(120), email: z.string().trim().toLowerCase().email(), roleId: z.string().uuid() }),
      req,
    );
    const [dupe] = await db.select({ id: users.id }).from(users).where(sql`lower(${users.email}) = ${body.email}`);
    if (dupe) throw conflict('Someone already has that email.', 'email_taken');
    await mustRole(db, body.roleId);
    const [user] = await db
      .insert(users)
      .values({ name: body.name, email: body.email, roleId: body.roleId, createdById: currentPrincipal(req).userId })
      .returning();
    const link = await issueLink(db, user!.id, 'invite', currentPrincipal(req).userId, req);
    await audit(db, req, { module: 'core', action: 'user.invited', entity: 'user', entityId: user!.id, after: body });
    res.status(201).json({ id: user!.id, link });
  });

  r.patch('/users/:id', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(
      z.object({ name: z.string().trim().min(1).max(120).optional(), roleId: z.string().uuid().optional(), isActive: z.boolean().optional() }),
      req,
    );
    const [before] = await db.select().from(users).where(eq(users.id, id));
    if (!before) throw notFound();
    const me = currentPrincipal(req);
    if (id === me.userId && (body.isActive === false || (body.roleId && body.roleId !== before.roleId))) {
      throw badRequest('You cannot deactivate yourself or change your own role.', 'self_change');
    }
    if (body.roleId) await mustRole(db, body.roleId);
    await keepOneAdmin(db, id, body);
    const [after] = await db.update(users).set({ ...body, updatedAt: new Date() }).where(eq(users.id, id)).returning();
    if (body.isActive === false) await destroyUserSessions(db, id);
    await audit(db, req, { module: 'core', action: 'user.updated', entity: 'user', entityId: id, before: pick(before), after: pick(after!) });
    res.json({ ok: true });
  });

  r.put('/users/:id/overrides', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(z.record(moduleKey, level.nullable()), req);
    const before = await db.select().from(userPermissionOverrides).where(eq(userPermissionOverrides.userId, id));
    await db.transaction(async (tx) => {
      for (const [module, lvl] of Object.entries(body)) {
        await tx.delete(userPermissionOverrides).where(and(eq(userPermissionOverrides.userId, id), eq(userPermissionOverrides.module, module)));
        if (lvl) await tx.insert(userPermissionOverrides).values({ userId: id, module, level: lvl });
      }
    });
    await audit(db, req, { module: 'core', action: 'user.overrides_changed', entity: 'user', entityId: id, before, after: body });
    res.json({ ok: true });
  });

  r.post('/users/:id/google-unlink', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [row] = await db.update(users).set({ googleSub: null, updatedAt: new Date() }).where(eq(users.id, id)).returning();
    if (!row) throw notFound();
    await audit(db, req, { module: 'core', action: 'user.google_unlinked', entity: 'user', entityId: id });
    res.json({ ok: true });
  });

  r.post('/users/:id/link', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [user] = await db.select().from(users).where(eq(users.id, id));
    if (!user) throw notFound();
    const purpose = user.passwordHash ? 'reset' : 'invite';
    const link = await issueLink(db, id, purpose, currentPrincipal(req).userId, req);
    await audit(db, req, { module: 'core', action: `user.${purpose}_link_issued`, entity: 'user', entityId: id });
    res.json({ link, purpose });
  });

  // ---------- Roles ----------

  r.get('/roles', async (_req, res) => {
    const [rows, perms, counts] = await Promise.all([
      db.select().from(roles).orderBy(asc(roles.createdAt)),
      db.select().from(rolePermissions),
      db.select({ roleId: users.roleId, n: sql<number>`count(*)::int` }).from(users).groupBy(users.roleId),
    ]);
    res.json(
      rows.map((role) => ({
        ...role,
        userCount: counts.find((c) => c.roleId === role.id)?.n ?? 0,
        permissions: Object.fromEntries(MODULE_KEYS.map((m) => [m, role.isAdmin ? 'manage' : (perms.find((p) => p.roleId === role.id && p.module === m)?.level ?? 'none')])),
      })),
    );
  });

  r.post('/roles', async (req, res) => {
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(60), copyFromRoleId: z.string().uuid().optional() }), req);
    const key = `custom_${body.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}_${randomToken(3)}`;
    const [role] = await db.insert(roles).values({ key, name: body.name }).returning();
    let source: Array<{ module: string; level: (typeof ACCESS_LEVELS)[number] }> = [];
    if (body.copyFromRoleId) source = await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, body.copyFromRoleId));
    await db.insert(rolePermissions).values(MODULE_KEYS.map((m) => ({ roleId: role!.id, module: m, level: source.find((s) => s.module === m)?.level ?? 'none' })));
    await audit(db, req, { module: 'core', action: 'role.created', entity: 'role', entityId: role!.id, after: body });
    res.status(201).json({ id: role!.id });
  });

  r.patch('/roles/:id', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(z.object({ name: z.string().trim().min(1).max(60) }), req);
    const role = await mustRole(db, id);
    await db.update(roles).set({ name: body.name, updatedAt: new Date() }).where(eq(roles.id, id));
    await audit(db, req, { module: 'core', action: 'role.renamed', entity: 'role', entityId: id, before: { name: role.name }, after: body });
    res.json({ ok: true });
  });

  r.put('/roles/:id/permissions', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const body = parseBody(z.record(moduleKey, level), req);
    const role = await mustRole(db, id);
    if (role.isAdmin) throw badRequest('The Admin role always has full access.', 'admin_role');
    const before = await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, id));
    await db.transaction(async (tx) => {
      for (const [module, lvl] of Object.entries(body)) {
        await tx
          .insert(rolePermissions)
          .values({ roleId: id, module, level: lvl })
          .onConflictDoUpdate({ target: [rolePermissions.roleId, rolePermissions.module], set: { level: lvl } });
      }
    });
    await audit(db, req, { module: 'core', action: 'role.permissions_changed', entity: 'role', entityId: id, before, after: body });
    res.json({ ok: true });
  });

  r.delete('/roles/:id', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const role = await mustRole(db, id);
    if (role.isBuiltIn) throw badRequest('Built-in roles cannot be deleted.', 'built_in');
    const [{ n }] = (await db.select({ n: sql<number>`count(*)::int` }).from(users).where(eq(users.roleId, id))) as [{ n: number }];
    if (n > 0) throw conflict('Move the users in this role to another role first.', 'role_in_use');
    await db.delete(roles).where(eq(roles.id, id));
    await audit(db, req, { module: 'core', action: 'role.deleted', entity: 'role', entityId: id, before: { name: role.name } });
    res.json({ ok: true });
  });

  // ---------- Bot tokens (GrokBot) ----------

  r.get('/tokens', async (_req, res) => {
    const rows = await db
      .select({
        id: apiTokens.id, name: apiTokens.name, tokenPrefix: apiTokens.tokenPrefix, scopes: apiTokens.scopes,
        userId: apiTokens.userId, userName: users.name, expiresAt: apiTokens.expiresAt, lastUsedAt: apiTokens.lastUsedAt,
        revokedAt: apiTokens.revokedAt, createdAt: apiTokens.createdAt,
      })
      .from(apiTokens)
      .innerJoin(users, eq(apiTokens.userId, users.id))
      .orderBy(desc(apiTokens.createdAt));
    res.json({ tokens: rows, availableScopes: BOT_SCOPES });
  });

  r.post('/tokens', async (req, res) => {
    const body = parseBody(
      z.object({
        name: z.string().trim().min(1).max(80),
        userId: z.string().uuid(),
        scopes: z.array(z.string().refine((s) => BOT_SCOPES.includes(s), 'Unknown scope')).min(1),
        expiresInDays: z.number().int().min(1).max(3650).nullable().default(365),
      }),
      req,
    );
    const [user] = await db.select().from(users).where(eq(users.id, body.userId));
    if (!user) throw notFound('User not found.');
    const token = TOKEN_PREFIX + randomToken();
    const [row] = await db
      .insert(apiTokens)
      .values({
        name: body.name, userId: body.userId, scopes: body.scopes, tokenHash: sha256(token), tokenPrefix: token.slice(0, 12),
        expiresAt: body.expiresInDays ? new Date(Date.now() + body.expiresInDays * 864e5) : null, createdById: currentPrincipal(req).userId,
      })
      .returning();
    await audit(db, req, { module: 'core', action: 'token.created', entity: 'api_token', entityId: row!.id, after: { name: body.name, userId: body.userId, scopes: body.scopes } });
    // The token is shown once and never stored in readable form.
    res.status(201).json({ id: row!.id, token });
  });

  r.post('/tokens/:id/revoke', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const [row] = await db.update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, id)).returning();
    if (!row) throw notFound();
    await audit(db, req, { module: 'core', action: 'token.revoked', entity: 'api_token', entityId: id });
    res.json({ ok: true });
  });

  // ---------- Audit log ----------

  r.get('/audit', async (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 100) || 100, 500);
    res.json(await db.select().from(auditLog).orderBy(desc(auditLog.at)).limit(limit));
  });

  return r;
}

async function mustRole(db: Db, id: string) {
  const [role] = await db.select().from(roles).where(eq(roles.id, id));
  if (!role) throw notFound('Role not found.');
  return role;
}

/** There must always be at least one active admin. */
async function keepOneAdmin(db: Db, userId: string, change: { roleId?: string; isActive?: boolean }) {
  const [current] = await db.select({ isAdmin: roles.isAdmin }).from(users).innerJoin(roles, eq(users.roleId, roles.id)).where(eq(users.id, userId));
  if (!current?.isAdmin) return;
  const losesAdmin = change.isActive === false || (change.roleId ? !(await mustRole(db, change.roleId)).isAdmin : false);
  if (!losesAdmin) return;
  const [{ n }] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(users)
    .innerJoin(roles, eq(users.roleId, roles.id))
    .where(and(eq(roles.isAdmin, true), eq(users.isActive, true)))) as [{ n: number }];
  if (n <= 1) throw badRequest('There must always be at least one active admin.', 'last_admin');
}

async function issueLink(db: Db, userId: string, purpose: 'invite' | 'reset', createdById: string, req: import('express').Request) {
  const token = randomToken();
  await db.insert(accountLinks).values({
    userId, purpose, tokenHash: sha256(token), createdById, expiresAt: new Date(Date.now() + LINK_DAYS[purpose] * 864e5),
  });
  const base = env().APP_URL ?? `${req.protocol}://${req.headers['x-forwarded-host'] ?? req.headers.host}`;
  // Nothing is emailed during the build (plan §1): the admin copies the link and sends it.
  return `${base}/account/${token}`;
}

function pick(u: typeof users.$inferSelect) {
  return { name: u.name, email: u.email, roleId: u.roleId, isActive: u.isActive };
}
