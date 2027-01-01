import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { core, users } from './core';
import { inboxItems } from './inbox';
import type { ConnectCall, ConnectCapture, ConnectMethod, ConnectRecapState, ConnectScope } from '../connect';
import type { ViewRef } from '../connect-views';

const ts = (name: string) => timestamp(name, { withTimezone: true });
export const connectSessions = core.table('connect_sessions', {
  id: uuid('id').primaryKey().defaultRandom(),
  jobId: uuid('job_id').notNull(),
  customerId: uuid('customer_id').notNull(),
  propertyId: uuid('property_id').notNull(),
  propertyKey: text('property_key').notNull(),
  ownerId: uuid('owner_id').notNull().references(() => users.id),
  ownerEmail: text('owner_email').notNull(),
  requestId: uuid('request_id').notNull(),
  requestHash: text('request_hash').notNull(),
  purpose: text('purpose').notNull(),
  sources: jsonb('sources').$type<ViewRef[]>().notNull().default([]),
  provider: text('provider').notNull().default('zoom'),
  existing: boolean('existing').notNull().default(false),
  roomId: text('room_id').unique(),
  occurrenceId: text('occurrence_id'),
  sealedJoin: text('sealed_join'),
  call: text('call').$type<ConnectCall>().notNull().default('creating'),
  scope: text('scope').$type<ConnectScope>().notNull().default('off'),
  method: text('method').$type<ConnectMethod>().notNull().default('fireflies'),
  capture: text('capture').$type<ConnectCapture>().notNull().default('off'),
  recap: text('recap').$type<ConnectRecapState>().notNull().default('none'),
  retentionDays: integer('retention_days'),
  version: integer('version').notNull().default(1),
  createdAt: ts('created_at').notNull().defaultNow(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
  expiresAt: ts('expires_at').notNull().default(sql`now() + interval '24 hours'`),
  botAt: ts('bot_at'),
  recordingAt: ts('recording_at'),
  stoppedAt: ts('stopped_at'),
  endedAt: ts('ended_at'),
}, t => [
  unique().on(t.ownerId, t.requestId),
  index('connect_session_job').on(t.jobId, t.createdAt),
  uniqueIndex('connect_session_occurrence').on(t.ownerId, t.occurrenceId).where(sql`${t.occurrenceId} IS NOT NULL`),
]);
export type ConnectSession = typeof connectSessions.$inferSelect;

export const connectMembers = core.table('connect_members', {
  sessionId: uuid('session_id').notNull().references(() => connectSessions.id, { onDelete: 'cascade' }),
  userId: uuid('user_id').notNull().references(() => users.id),
  email: text('email').notNull(),
  role: text('role').$type<'owner'|'participant'>().notNull(),
  consent: text('consent').$type<ConnectScope>(),
  invitedAt: ts('invited_at').notNull().defaultNow(),
  consentAt: ts('consent_at'),
  launchedAt: ts('launched_at'),
  joinedAt: ts('joined_at'),
  revokedAt: ts('revoked_at'),
}, t => [
  primaryKey({columns:[t.sessionId, t.userId]}),
  index('connect_member_user').on(t.userId, t.sessionId).where(sql`${t.revokedAt} IS NULL`),
]);
export const connectAudits = core.table('connect_audit', {
  id: uuid('id').primaryKey().defaultRandom(),
  sessionId: uuid('session_id').notNull().references(() => connectSessions.id),
  userId: uuid('user_id').references(() => users.id),
  action: text('action').notNull(),
  evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull().default({}),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [index('connect_audit_history').on(t.sessionId,t.createdAt)]);

export const connectReviews = core.table('connect_reviews', {
  candidateId: text('candidate_id').primaryKey(),
  sessionId: uuid('session_id').notNull().references(() => connectSessions.id),
  inboxId: uuid('inbox_id').unique().references(() => inboxItems.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
});
export const connectProviderLimits = core.table('connect_provider_limits', {
  bucket: text('bucket').primaryKey(),
  attempts: ts('attempts').array().notNull().default(sql`'{}'`),
  blockedUntil: ts('blocked_until'),
});
