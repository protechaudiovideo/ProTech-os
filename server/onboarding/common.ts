// Shared bits of the Onboarding module (docs/features/onboarding.md): who is acting, what they may see, the
// append-only audit trail and notifications (ProTech OS's own, in-app; Launchpad's Slack and email are gone).
import { eq } from 'drizzle-orm';
import { atLeast, type AccessLevel } from '@shared/modules';
import { onbAuditEvents, onbPeople } from '@shared/schema';
import type { Db } from '../db';
import type { Principal } from '../access/permissions';
import { getOperationsOwnerId } from '../access/owner';
import { forbidden, notFound } from '../lib/http';
import { notify } from '../platform/notifications';

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type Conn = Db | Tx;

/** The person acting, resolved on the server from their session (never from the request body). */
export interface Actor {
  userId: string;
  name: string;
  level: AccessLevel;
  isAdmin: boolean;
}

export function actorOf(p: Principal): Actor {
  return { userId: p.userId, name: p.name, level: p.access.onboarding ?? 'none', isAdmin: p.isAdmin && p.via === 'session' };
}

export const canManage = (a: Actor) => atLeast(a.level, 'manage');
export const canMentor = (a: Actor) => atLeast(a.level, 'edit');

/** actorOf never gives a token or device the session-only administrator flag. */
export async function canApproveAsOwner(db: Db, actor: Actor) {
  return canManage(actor) && actor.isAdmin && (await getOperationsOwnerId(db)) === actor.userId;
}

export async function assertOwner(db: Db, actor: Actor) {
  if (!await canApproveAsOwner(db, actor)) throw forbidden('Only the signed-in company owner can approve this.');
}

export function assertManage(a: Actor, what = 'Only people who manage onboarding can do that.') {
  if (!canManage(a)) throw forbidden(what);
}

/**
 * Who may see a person's training. Managers: everyone. Mentors (edit): people whose mentor or manager they are.
 * Everyone: themself. `purpose` 'manage' needs the manage level unless it is your own record.
 */
export async function assertCanSee(db: Conn, a: Actor, userId: string, purpose: 'training' | 'manage' = 'training') {
  if (canManage(a)) return;
  if (purpose === 'manage') throw forbidden('Only people who manage onboarding can do that.');
  if (canMentor(a)) {
    const [p] = await db.select({ m: onbPeople.managerId, t: onbPeople.mentorId }).from(onbPeople).where(eq(onbPeople.userId, userId));
    if (p && (p.m === a.userId || p.t === a.userId)) return;
  }
  throw notFound('Person not found.');
}

/** Append-only audit (the table refuses UPDATE, DELETE and TRUNCATE). Never pass secrets in `data`. */
export async function onbAudit(
  db: Conn,
  actor: { userId: string | null; name: string },
  action: string,
  entity: { type: string; id?: string | null; subjectUserId?: string | null },
  details: { reason?: string | null; data?: Record<string, unknown> } = {},
) {
  await db.insert(onbAuditEvents).values({
    actorId: actor.userId,
    actorName: actor.name,
    action,
    entityType: entity.type,
    entityId: entity.id ?? null,
    subjectUserId: entity.subjectUserId ?? null,
    reason: details.reason ?? null,
    data: details.data ?? {},
  });
}

export interface OnbNotice {
  topic: 'access' | 'training' | 'signoff' | 'readiness' | 'help' | 'equipment';
  userIds: (string | null | undefined)[];
  title: string;
  body?: string;
  url: string;
  dedupeKey: string;
}

/** In-app notifications through ProTech OS (push only where the person already has it). Never fails the action. */
export async function sendNotices(db: Db, notices: OnbNotice[]) {
  for (const n of notices) {
    const userIds = [...new Set(n.userIds.filter((x): x is string => !!x))];
    if (!userIds.length) continue;
    await notify(db, { userIds, module: 'onboarding', kind: 'onboarding', preferenceKind: n.topic, title: n.title, body: n.body, url: n.url, dedupeKey: n.dedupeKey })
      .catch((err) => console.error('Onboarding notice failed', err));
  }
}

/** Today in New York (the company's time zone), as YYYY-MM-DD. */
export function todayNY(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
}

export function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Admin-entered links: http(s) only, no credentials in the URL. */
export function safeHttpUrl(input: string | null | undefined): string | null {
  if (!input) return null;
  const s = input.trim();
  if (!s) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password) return null;
  return u.toString();
}

/** Looks like a password or code: refused in help requests and replies. */
export function looksSecret(text: string) {
  return /(password|passcode|pin|alarm code|gate code|door code|recovery code|mfa|2fa)\s*(is|:|=)\s*\S{3,}/i.test(text);
}
