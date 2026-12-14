// The four communications connections (plan 5.12; docs/features/integrations.md INTG-001..INTG-006): what each
// needs, its on/off switch (stored in core.integration_settings, default off) and its event log.
// A connection is "Connected" only when its keys are in the environment AND its switch is on. Anything that
// reaches the outside world (Slack messages, Google Calendar writes) also needs OUTBOUND_ENABLED=true.
import { and, desc, eq, sql } from 'drizzle-orm';
import { integrationEvents, integrationSettings, INTEGRATION_KEYS, type IntegrationKey } from '@shared/schema';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';

export interface IntegrationDef {
  key: IntegrationKey;
  name: string;
  description: string;
  /** Environment settings it needs; their values are never shown or logged. */
  envNeeded: Array<keyof ReturnType<typeof env>>;
  /** True when it can send to the outside world (then OUTBOUND_ENABLED applies too). */
  sends: boolean;
}

export const INTEGRATIONS: readonly IntegrationDef[] = [
  {
    key: 'justcall', name: 'JustCall', sends: false, envNeeded: ['JUSTCALL_WEBHOOK_SECRET'],
    description: 'Calls and texts land on the customer’s timeline, matched by phone number. Unknown numbers go to the review list. Business texts are still sent only through Auto SMS.',
  },
  {
    key: 'fireflies', name: 'Fireflies', sends: false, envNeeded: ['FIREFLIES_WEBHOOK_SECRET', 'FIREFLIES_API_KEY'],
    description: 'When a meeting transcript is ready, its summary and action items are filed as a meeting note on the customer. Each meeting is filed once.',
  },
  {
    // The admin connection (Connect Google Calendar, D-44) needs no keys here; the service-account keys are the fallback.
    key: 'google_calendar', name: 'Google Calendar', sends: true, envNeeded: ['GOOGLE_CALENDAR_CREDENTIALS', 'GOOGLE_CALENDAR_IDS'],
    description: 'Your Google Calendar, connected once for all of ProTech OS: Auto SMS, Time Clock, Projects and the calendar check read the calendars you tick here. Jobs, service calls and consultations are checked against the calendar rules before booking. Events are written to Google only when this switch is on and sending is on.',
  },
  {
    key: 'slack', name: 'Slack', sends: true, envNeeded: ['SLACK_BOT_TOKEN'],
    description: 'Team messages for orders shipped, payments received, change orders waiting and package problems, each to the channel you pick.',
  },
  {
    // Consultations (docs/features/consultations.md CNS-001): its keys are made or pasted on the card itself.
    key: 'plaud', name: 'Plaud recorder', sends: false, envNeeded: [],
    description: 'Consultations recorded on the Plaud pin arrive here (from your Zapier Zap or Plaud’s own webhook), get a transcript, and Claude drafts a proposal from the ProTech OS catalog for you to review. Nothing goes to a client.',
  },
];

export const integrationDef = (key: IntegrationKey) => INTEGRATIONS.find((i) => i.key === key)!;

export const isIntegrationKey = (v: unknown): v is IntegrationKey => typeof v === 'string' && (INTEGRATION_KEYS as readonly string[]).includes(v);

/** Names of the environment settings this connection still needs (a set but unusable value counts as missing). */
export function missingEnv(key: IntegrationKey): string[] {
  const e = env();
  return integrationDef(key).envNeeded.filter((name) => {
    const v = e[name];
    if (typeof v !== 'string' || !v.trim()) return true;
    if (name === 'GOOGLE_CALENDAR_CREDENTIALS') return !validServiceAccount(v);
    return false;
  });
}

function validServiceAccount(raw: string): boolean {
  try {
    const j = JSON.parse(raw) as { client_email?: unknown; private_key?: unknown };
    return typeof j.client_email === 'string' && typeof j.private_key === 'string';
  } catch {
    return false;
  }
}

export async function getIntegrationSetting(db: Db, key: IntegrationKey) {
  const [row] = await db.select().from(integrationSettings).where(eq(integrationSettings.key, key));
  return row ?? { key, enabled: false, config: {} as Record<string, unknown>, updatedById: null, updatedAt: null };
}

export async function setIntegrationSetting(db: Db, key: IntegrationKey, patch: { enabled?: boolean; config?: Record<string, unknown> }, userId: string | null) {
  const current = await getIntegrationSetting(db, key);
  const next = { enabled: patch.enabled ?? current.enabled, config: patch.config ?? current.config ?? {} };
  const [row] = await db
    .insert(integrationSettings)
    .values({ key, ...next, updatedById: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: integrationSettings.key, set: { ...next, updatedById: userId, updatedAt: new Date() } })
    .returning();
  return row!;
}

/** Keys present and the switch on. */
export async function integrationActive(db: Db, key: IntegrationKey): Promise<boolean> {
  if (missingEnv(key).length) return false;
  return (await getIntegrationSetting(db, key)).enabled;
}

export type IntegrationState = 'needs_keys' | 'off' | 'connected';

export function statusFor(key: IntegrationKey, enabled: boolean) {
  const missing = missingEnv(key);
  const def = integrationDef(key);
  const state: IntegrationState = missing.length ? 'needs_keys' : enabled ? 'connected' : 'off';
  const label =
    state === 'needs_keys' ? `Off — add ${missing.join(' and ')} in settings to turn on`
      : state === 'off' ? 'Off — switch it on to start'
        : 'Connected';
  const sendingHeld = def.sends && state === 'connected' && !outboundEnabled();
  return { state, label, missing, sendingHeld, outboundEnabled: outboundEnabled() };
}

// ---------- Event log ----------

export interface EventInput {
  integration: IntegrationKey;
  kind: string;
  status: string;
  summary: string;
  externalId?: string | null;
  customerId?: string | null;
  data?: Record<string, unknown> | null;
}

export async function recordEvent(db: Db, e: EventInput) {
  const [row] = await db
    .insert(integrationEvents)
    .values({ integration: e.integration, kind: e.kind, status: e.status, summary: e.summary.slice(0, 500), externalId: e.externalId ?? null, customerId: e.customerId ?? null, data: e.data ?? null })
    .returning();
  return row!;
}

/**
 * Claims a provider id so a webhook that fires twice is handled once (Zapier used to re-fire Fireflies). Returns
 * the claimed row, or null when that id was already handled. An id whose earlier attempt failed can be retried.
 */
export async function claimExternal(db: Db, integration: IntegrationKey, kind: string, externalId: string) {
  const [row] = await db
    .insert(integrationEvents)
    .values({ integration, kind, externalId, status: 'processing', summary: 'Received, being filed' })
    .onConflictDoNothing()
    .returning();
  if (row) return row;
  const [retry] = await db
    .update(integrationEvents)
    .set({ status: 'processing', createdAt: new Date() })
    .where(and(eq(integrationEvents.integration, integration), eq(integrationEvents.externalId, externalId), eq(integrationEvents.status, 'error')))
    .returning();
  return retry ?? null;
}

export async function finishEvent(db: Db, id: string, patch: { status: string; summary: string; customerId?: string | null; data?: Record<string, unknown> | null; kind?: string }) {
  await db.update(integrationEvents).set({ ...patch, summary: patch.summary.slice(0, 500) }).where(eq(integrationEvents.id, id));
}

export async function recentEvents(db: Db, integration: IntegrationKey, limit = 5) {
  return db
    .select({
      id: integrationEvents.id, kind: integrationEvents.kind, status: integrationEvents.status, summary: integrationEvents.summary,
      customerId: integrationEvents.customerId, createdAt: integrationEvents.createdAt,
    })
    .from(integrationEvents)
    .where(eq(integrationEvents.integration, integration))
    .orderBy(desc(integrationEvents.createdAt))
    .limit(limit);
}

export async function eventCounts(db: Db, integration: IntegrationKey) {
  const [row] = await db
    .select({ total: sql<number>`count(*)::int`, last30: sql<number>`count(*) filter (where created_at > now() - interval '30 days')::int` })
    .from(integrationEvents)
    .where(eq(integrationEvents.integration, integration));
  return row ?? { total: 0, last30: 0 };
}
