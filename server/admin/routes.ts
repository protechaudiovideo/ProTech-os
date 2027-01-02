// Admin screens: users (invite, role, deactivate, per-user overrides), roles (create, edit the
// module grid) and bot tokens. Admins only, and only through a signed-in session.
import { Router } from 'express';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ACCESS_LEVELS, MODULE_KEYS } from '@shared/modules';
import { accountLinks, apiTokens, auditLog, rolePermissions, roles, userPermissionOverrides, users } from '@shared/schema';
import type { Db } from '../db';
import { googleConfigured } from '../auth/google';
import { canSignIn } from '../auth/invite-acceptance';
import { deliverLink, issueLink, revokeLinks } from './invitations';
import { badRequest, conflict, notFound, parseBody, uuidParam } from '../lib/http';
import { randomToken, sha256 } from '../lib/crypto';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import { ESTIMATING_READ_SCOPE, MESSAGE_SCOPES } from '../access/dedicated-scopes';
import { loadPrincipal } from '../access/permissions';
import { audit } from '../core/audit';
import { destroyUserSessions } from '../auth/sessions';
import { TOKEN_PREFIX } from '../auth/authenticate';
import { BOT_SCOPES } from '../platform/mcp';

const level = z.enum(ACCESS_LEVELS);
const moduleKey = z.string().refine((k) => MODULE_KEYS.includes(k), 'Unknown module');

export function adminRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);

  // ---------- Users ----------

  r.get('/users', async (_req, res) => {
    const rows = await db
      .select({
        id: users.id, name: users.name, email: users.email, roleId: users.roleId, roleName: roles.name,
        isActive: users.isActive, hasPassword: sql<boolean>`${users.passwordHash} is not null`,
        authMethod: users.authMethod,
        inviteStatus: sql<'pending' | 'expired' | 'revoked' | null>`case
          when ${users.authMethod} is null or ${users.inviteAcceptedAt} is not null then null
          else coalesce((select case when l.expires_at > now() then 'pending' else 'expired' end
            from core.account_links l where l.user_id = ${users.id} and l.purpose = 'invite' and l.used_at is null
            order by l.created_at desc limit 1), 'revoked') end`,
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
    const body = parseBody(z.object({
      name: z.string().trim().min(1).max(120), email: z.string().trim().toLowerCase().email().max(254),
      roleId: z.string().uuid(), authMethod: z.enum(['google', 'password']).default('password'),
      sendEmail: z.boolean().default(false),
    }), req);
    if (body.authMethod === 'google' && !googleConfigured()) throw badRequest('Google sign-in is not configured.');
    const actor = currentPrincipal(req).userId;
    const grant = await db.transaction(async tx => {
      await mustRole(tx, body.roleId);
      const { sendEmail, ...profile } = body;
      const [user] = await tx.insert(users).values({ ...profile, createdById: actor }).onConflictDoNothing().returning();
      if (!user) throw conflict('Someone already has that email.', 'email_taken');
      const invitation = await issueLink(tx, user, 'invite', actor, req);
      await audit(tx, req, { module: 'core', action: 'user.invited', entity: 'user', entityId: user.id, after: profile });
      return invitation;
    });
    res.status(201).json(await deliverLink(grant, body.sendEmail));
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
    const after = await db.transaction(async tx => {
      const [updated] = await tx.update(users).set({ ...body, updatedAt: new Date() }).where(eq(users.id, id)).returning();
      if (body.isActive === false) {
        await revokeLinks(tx, id);
        await destroyUserSessions(tx, id);
      }
      return updated;
    });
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
    const [user] = await db.select({ method: users.authMethod }).from(users).where(eq(users.id, id));
    if (user?.method) throw badRequest('This account has a required sign-in method.');
    const [row] = await db.update(users).set({ googleSub: null, updatedAt: new Date() }).where(eq(users.id, id)).returning();
    if (!row) throw notFound();
    await audit(db, req, { module: 'core', action: 'user.google_unlinked', entity: 'user', entityId: id });
    res.json({ ok: true });
  });

  r.post('/users/:id/link', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const { sendEmail } = parseBody(z.object({ sendEmail: z.boolean().default(false) }), req);
    const grant = await db.transaction(async tx => {
      const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!user) throw notFound();
      if (!user.isActive) throw badRequest('Reactivate the account first.');
      if (user.authMethod === 'google' && user.inviteAcceptedAt) throw badRequest('Google-only accounts cannot reset a password.');
      const purpose = user.passwordHash ? 'reset' : 'invite';
      const link = await issueLink(tx, user, purpose, currentPrincipal(req).userId, req);
      await audit(tx, req, { module: 'core', action: `user.${purpose}_link_issued`, entity: 'user', entityId: id });
      return link;
    });
    res.json(await deliverLink(grant, sendEmail));
  });

  r.post('/users/:id/revoke-invite', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    await db.transaction(async tx => {
      const [user] = await tx.select().from(users).where(eq(users.id, id)).for('update');
      if (!user) throw notFound();
      if (!user.authMethod || user.inviteAcceptedAt) throw badRequest('This account has no pending invitation.');
      await revokeLinks(tx, id);
      await audit(tx, req, { module: 'core', action: 'user.invite_revoked', entity: 'user', entityId: id });
    });
    res.json({ ok: true });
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
    if (!canSignIn(user)) throw badRequest('Only active users who have accepted can receive tokens.');
    if (body.scopes.some(scope => MESSAGE_SCOPES.includes(scope))) {
      if (body.scopes.length !== 1) throw badRequest('Use one Messages scope by itself.');
      if (user.id !== currentPrincipal(req).userId) throw badRequest('Use your own account for a Messages token.');
    }
    if (body.scopes.includes(ESTIMATING_READ_SCOPE)) {
      if (body.scopes.length !== 1) throw badRequest('Use the estimating report scope alone.');
      const recipient = await loadPrincipal(db, user.id, 'token');
      if (recipient?.access.proposals !== 'manage') throw badRequest('Estimating reports require Proposals manage access.');
    }
    if (body.scopes.includes('dispatch:write') && body.scopes.length !== 1) throw badRequest('Use the scheduling scope alone.');
    if (body.scopes.includes('operations:read') && body.scopes.length !== 1) throw badRequest('Use the operations lookup scope alone.');
    if (body.scopes.includes('bridge:read') && body.scopes.length!==1) throw badRequest('Use the GrokBot bridge scope alone.');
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

  // @mcp skip Only the signed-in admin who owns this bridge can change its access. Never delegate token grants.
  r.post('/tokens/:id/scheduling', async (req, res) => {
    const id = uuidParam.parse(req.params.id);
    const { enabled } = parseBody(z.strictObject({ enabled: z.boolean() }), req);
    const principal = currentPrincipal(req);
    if (enabled && principal.access.timeclock !== 'manage') throw badRequest('Timeclock management is required.');
    const basic = ['bridge:read'];
    const scheduling = ['bridge:read', 'dispatch:write'];
    const scopes = enabled ? scheduling : basic;
    await db.transaction(async tx => {
      const [token] = await tx.update(apiTokens).set({ scopes }).where(and(
        eq(apiTokens.id, id), eq(apiTokens.userId, principal.userId),
        eq(apiTokens.scopes, enabled ? basic : scheduling),
        sql`${apiTokens.revokedAt} is null and (${apiTokens.expiresAt} is null or ${apiTokens.expiresAt} > now())`,
      )).returning({ id: apiTokens.id });
      if (!token) throw conflict('Refresh and select your active GrokBot bridge.');
      await audit(tx, req, { module: 'core', action: 'token.scheduling', entity: 'api_token', entityId: id,
        after: { enabled, scopes } });
    });
    res.json({ id, scopes });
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
    .where(and(eq(roles.isAdmin, true), eq(users.isActive, true), sql`(${users.authMethod} is null or ${users.inviteAcceptedAt} is not null)`))) as [{ n: number }];
  if (n <= 1) throw badRequest('There must always be at least one active admin.', 'last_admin');
}

function pick(u: typeof users.$inferSelect) {
  return { name: u.name, email: u.email, roleId: u.roleId, isActive: u.isActive };
}
