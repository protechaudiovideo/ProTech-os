// Outside tools (Google, Slack, OvrC, UniFi, D-Tools, Notion, Dale…): every account is created by hand by
// a manager, so the state says honestly where it is. The technician can ask for access or say "I can log in"; only a
// manager marks it verified, with how it was checked and the permission level actually given. Apps that became ProTech
// OS modules generally have no setup. The Photos access check preserves assigned steps
// without granting module permissions or provisioning a separate account.
import { and, eq, sql } from 'drizzle-orm';
import { onbAppAccess, onbAppAccessEvents, onbApps, onbPeople, users } from '@shared/schema';
import { ACCESS_LABEL, type OnbAccessState } from '@shared/onboarding';
import type { Db } from '../db';
import { badRequest, conflict, notFound } from '../lib/http';
import { assertManage, onbAudit, type Actor, type OnbNotice, type Tx } from './common';
import { onboardingWebUrl, photosTool, photoToolGuidance } from './curriculum';

const appName = sql<string>`case when ${onbApps.key} = 'companycam' and ${onbApps.name} = 'CompanyCam'
  then 'Photos' else ${onbApps.name} end`;

const TECH_TRANSITIONS: Partial<Record<OnbAccessState, OnbAccessState[]>> = {
  not_requested: ['requested', 'user_reports_access'],
  requested: ['user_reports_access'],
  invitation_sent: ['user_reports_access'],
  blocked: ['requested'],
};
const MANAGER_TRANSITIONS: Partial<Record<OnbAccessState, OnbAccessState[]>> = {
  not_requested: ['requested', 'invitation_sent', 'verified', 'blocked', 'not_required'],
  requested: ['invitation_sent', 'verified', 'blocked', 'not_required'],
  invitation_sent: ['verified', 'blocked', 'invitation_sent'],
  user_reports_access: ['verified', 'blocked', 'invitation_sent'],
  blocked: ['requested', 'invitation_sent', 'verified', 'not_required'],
  not_required: ['not_requested', 'requested'],
  verified: ['revoked', 'blocked'],
  revoked: ['requested'],
};

export const VERIFY_METHODS = ['manager_confirmation', 'provider_lookup', 'access_check'] as const;

export function allowedManagerMoves(state: string): OnbAccessState[] {
  return MANAGER_TRANSITIONS[state as OnbAccessState] ?? [];
}

async function transition(
  tx: Tx, actor: Actor, row: typeof onbAppAccess.$inferSelect, to: OnbAccessState, method: string,
  extra: { note?: string | null; grantedRole?: string | null; expectedVersion?: number },
) {
  const set: Record<string, unknown> = { state: to, updatedAt: new Date(), version: sql`${onbAppAccess.version} + 1` };
  if (to === 'verified') {
    set.verifiedAt = new Date();
    set.verifiedByName = actor.name;
    set.verificationMethod = method;
    set.grantedRole = extra.grantedRole ?? null;
  }
  if (to === 'blocked') set.blockedReason = extra.note ?? null;
  const res = await tx.update(onbAppAccess).set(set)
    .where(and(eq(onbAppAccess.id, row.id), eq(onbAppAccess.state, row.state), extra.expectedVersion !== undefined ? eq(onbAppAccess.version, extra.expectedVersion) : sql`true`))
    .returning({ id: onbAppAccess.id });
  if (!res.length) throw conflict('Someone else just changed this. Reload and try again.', 'stale');
  await tx.insert(onbAppAccessEvents).values({ accessId: row.id, fromState: row.state, toState: to, actorName: actor.name, method, note: extra.note ?? null });
  await onbAudit(tx, actor, `access.${to}`, { type: 'app_access', id: row.id, subjectUserId: row.userId }, { reason: extra.note ?? null, data: { from: row.state, to, method } });
}

/** The technician's own outside-tool list: no admin notes or admin setup links. */
export async function myApps(db: Db, userId: string) {
  const rows = await db
    .select({
      accessId: onbAppAccess.id, state: onbAppAccess.state, blockedReason: onbAppAccess.blockedReason, verifiedAt: onbAppAccess.verifiedAt,
      id: onbApps.id, key: onbApps.key, name: appName, description: onbApps.description, icon: onbApps.icon, category: onbApps.category,
      webUrl: onbApps.webUrl, iosUrl: onbApps.iosUrl, androidUrl: onbApps.androidUrl, trainingUrl: onbApps.trainingUrl,
      setupInstructions: onbApps.setupInstructions, troubleshooting: onbApps.troubleshooting, mfaNotes: onbApps.mfaNotes, blocksFirstDay: onbApps.blocksFirstDay,
    })
    .from(onbAppAccess)
    .innerJoin(onbApps, eq(onbApps.id, onbAppAccess.appId))
    .where(and(eq(onbAppAccess.userId, userId), eq(onbApps.status, 'active'), eq(onbApps.technicianVisible, true)))
    .orderBy(onbApps.sortOrder, onbApps.name);
  return rows.map(row => ({ ...photoToolGuidance(row), webUrl: onboardingWebUrl(row.key, row.webUrl) }));
}

export async function technicianAccessAction(db: Db, actor: Actor, accessId: string, action: 'request' | 'report_access', note?: string): Promise<OnbNotice[]> {
  const [row] = await db.select().from(onbAppAccess).where(eq(onbAppAccess.id, accessId));
  if (!row || row.userId !== actor.userId) throw notFound('Tool not found.');
  const to: OnbAccessState = action === 'request' ? 'requested' : 'user_reports_access';
  if (!(TECH_TRANSITIONS[row.state as OnbAccessState] ?? []).includes(to)) throw conflict(`Can't do that while it is "${ACCESS_LABEL[row.state as OnbAccessState] ?? row.state}".`);
  const [app] = await db.select({ name: appName }).from(onbApps).where(eq(onbApps.id, row.appId));
  await db.transaction((tx) => transition(tx, actor, row, to, action === 'request' ? 'technician_request' : 'self_report', { note: note?.slice(0, 500) ?? null }));
  const [p] = await db.select({ manager: onbPeople.managerId }).from(onbPeople).where(eq(onbPeople.userId, actor.userId));
  return [{
    userIds: [p?.manager], title: action === 'request' ? `${actor.name} asked for ${app!.name} access` : `${actor.name} can log in to ${app!.name}: please verify`,
    url: `/onboarding/people/${actor.userId}`, topic: 'access', dedupeKey: `onb-access:${row.id}:${to}:${Math.floor(Date.now() / 60_000)}`,
  }];
}

export async function managerAccessAction(
  db: Db, actor: Actor, accessId: string,
  input: { to: OnbAccessState; method?: string; note?: string; grantedRole?: string; expectedVersion?: number },
): Promise<OnbNotice[]> {
  assertManage(actor);
  const [row] = await db.select().from(onbAppAccess).where(eq(onbAppAccess.id, accessId));
  if (!row) throw notFound('Access record not found.');
  if (!allowedManagerMoves(row.state).includes(input.to)) throw conflict(`Can't move from "${ACCESS_LABEL[row.state as OnbAccessState]}" to "${ACCESS_LABEL[input.to]}".`);
  let method = 'manager_update';
  if (input.to === 'verified') {
    if (!input.method || !(VERIFY_METHODS as readonly string[]).includes(input.method)) throw badRequest('Say how you checked the access.');
    if (!input.grantedRole?.trim()) throw badRequest('Record the permission level actually given.');
    method = input.method;
  }
  if (input.to === 'invitation_sent') method = 'manager_recorded_invite';
  if (['blocked', 'not_required', 'revoked'].includes(input.to) && !input.note?.trim()) throw badRequest('A reason is needed.');
  await db.transaction((tx) => transition(tx, actor, row, input.to, method, { note: input.note?.trim() || null, grantedRole: input.grantedRole?.trim() || null, expectedVersion: input.expectedVersion }));
  const [app] = await db.select({ name: appName }).from(onbApps).where(eq(onbApps.id, row.appId));
  const msg: Partial<Record<OnbAccessState, string>> = {
    invitation_sent: `${app!.name}: your invitation was sent. Check your inbox.`,
    verified: `${app!.name} access verified.`,
    blocked: `${app!.name} access is blocked: ${input.note ?? ''}`,
  };
  const title = msg[input.to];
  return title ? [{ userIds: [row.userId], title, url: '/onboarding/tools', topic: 'access', dedupeKey: `onb-access-n:${row.id}:${input.to}:${Date.now()}` }] : [];
}

/** A person's outside tools for the manager: with the admin setup link and notes, and the moves allowed now. */
export async function appsForManager(db: Db, userId: string) {
  const rows = await db
    .select({
      accessId: onbAppAccess.id, state: onbAppAccess.state, version: onbAppAccess.version, grantedRole: onbAppAccess.grantedRole, verifiedByName: onbAppAccess.verifiedByName,
      verifiedAt: onbAppAccess.verifiedAt, blockedReason: onbAppAccess.blockedReason, key: onbApps.key, name: appName, adminSetupUrl: onbApps.adminSetupUrl,
      permissionLevel: onbApps.permissionLevel, verificationMethod: onbApps.verificationMethod, adminNotes: onbApps.adminNotes, blocksFirstDay: onbApps.blocksFirstDay,
    })
    .from(onbAppAccess).innerJoin(onbApps, eq(onbApps.id, onbAppAccess.appId)).where(eq(onbAppAccess.userId, userId)).orderBy(onbApps.sortOrder);
  return rows.map(({ key, ...r }) => ({
    ...r, verifiedAt: r.verifiedAt?.toISOString() ?? null,
    verificationMethod: key === 'companycam' && r.verificationMethod === 'Manager sees the user in CompanyCam.' ? photosTool.verify : r.verificationMethod,
    moves: allowedManagerMoves(r.state).filter(move => key !== 'companycam' || move !== 'invitation_sent'),
  }));
}

/** Everyone who said they can log in, or asked, and is waiting for a manager. */
export async function accessWaiting(db: Db) {
  return db
    .select({ accessId: onbAppAccess.id, state: onbAppAccess.state, userId: onbAppAccess.userId, person: users.name, app: appName, updatedAt: onbAppAccess.updatedAt })
    .from(onbAppAccess)
    .innerJoin(onbApps, eq(onbApps.id, onbAppAccess.appId))
    .innerJoin(users, eq(users.id, onbAppAccess.userId))
    .where(and(sql`${onbAppAccess.state} in ('requested','user_reports_access')`, eq(users.isActive, true)))
    .orderBy(onbAppAccess.updatedAt);
}
