// The four communications connections (plan 5.12; docs/features/integrations.md INTG-001..INTG-006): what each
// needs, its on/off switch (stored in core.integration_settings, default off) and its event log.
// A connection is "Connected" only when its keys are available AND its switch is on. Anything that
// reaches the outside world (Slack messages) also needs OUTBOUND_ENABLED=true.
import { credential, isStoredCredential } from './credentials';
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
    description: 'Calls and voicemails match clients by phone. Unknown numbers go to review. Sales texts require a separate opt-in under Pipeline → Inquiry sources.',
  },
  {
    key: 'fireflies', name: 'Fireflies', sends: false, envNeeded: ['FIREFLIES_WEBHOOK_SECRET', 'FIREFLIES_API_KEY'],
    description: 'Fireflies sends meeting.summarized events. Summaries and action items are filed once per meeting.',
  },
  {
    key: 'google_calendar', name: 'Google Calendar', sends: false, envNeeded: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'DATA_ENCRYPTION_KEY'],
    description: 'Choose work calendars once for Projects, Time Clock, Auto SMS, consultations and availability checks. This connection reads schedules only. It never sends texts or adds Google events.',
  },
  {
    key: 'slack', name: 'Slack', sends: true, envNeeded: ['SLACK_BOT_TOKEN'],
    description: 'Team messages for orders shipped, payments received, change orders waiting and package problems, each to the channel you pick.',
  },
  {
    // Consultations (docs/features/consultations.md CNS-001): its keys are made or pasted on the card itself.
    key: 'plaud', name: 'Plaud recorder', sends: false, envNeeded: [],
    description: 'Save consultation notes. With sales drafts enabled, new [Sales] recordings also create an internal draft for review.',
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
    return false;
  });
}

export async function missingCredentials(db: Db, key: IntegrationKey) {
  const missing = missingEnv(key);
  const ready = await Promise.all(missing.map(name => isStoredCredential(name) ? credential(db, name).then(Boolean) : false));
  return missing.filter((_, i) => !ready[i]);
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
  if ((await missingCredentials(db, key)).length) return false;
  return (await getIntegrationSetting(db, key)).enabled;
}

export type IntegrationState = 'needs_keys' | 'off' | 'connected';

export function statusFor(key: IntegrationKey, enabled: boolean, missing = missingEnv(key)) {
  const def = integrationDef(key);
  const state: IntegrationState = key === 'slack' && !enabled ? 'off' : missing.length ? 'needs_keys' : enabled ? 'connected' : 'off';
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
