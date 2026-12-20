// Every change records who made it (audit A-PRJ-03: the old Projects app lost the actor).
import type { Request } from 'express';
import { auditLog } from '@shared/schema';
import type { Db } from '../db';
import { clientIp } from '../lib/http';

export interface AuditEntry {
  module: string;
  action: string;
  entity?: string;
  entityId?: string;
  before?: unknown;
  after?: unknown;
}

const SECRET_KEYS = /password|token|secret|hash|p256dh|auth$|base64$|^(?:receipt|confirmation)(?:Text|Url)$|^attachmentName$|^expectedRecipients$/i;

/** Removes secret-looking fields so they never land in the audit log. */
export function redact(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(redact);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEYS.test(k) ? '[redacted]' : redact(v);
  return out;
}

export async function audit(db: Db, req: Request | null, entry: AuditEntry) {
  const p = req?.principal;
  await db.insert(auditLog).values({
    actorUserId: p?.via === 'device' ? null : (p?.userId ?? null),
    actorKind: p ? (p.via === 'token' ? 'bot' : p.via === 'device' ? 'device' : 'user') : 'system',
    actorLabel: p ? (p.via === 'token' ? `${p.name} (token: ${p.tokenName})` : p.via === 'device' ? `${p.name} (screen)` : p.name) : 'System',
    module: entry.module,
    action: entry.action,
    entity: entry.entity,
    entityId: entry.entityId,
    before: entry.before === undefined ? null : redact(entry.before),
    after: entry.after === undefined ? null : redact(entry.after),
    ip: req ? clientIp(req) : null,
  });
}
