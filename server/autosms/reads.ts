// Shared lookups for Auto SMS pages and agents. These never seed data, sync calendars or queue a message.
import { and, count, eq, gt, gte, inArray, lt, notInArray } from 'drizzle-orm';
import { smsEvents, smsOptOuts, smsRules, type SmsEvent } from '@shared/schema';
import type { Db } from '../db';
import { firstRuleFor, listTemplates, messagesForEvent, pickTemplate } from './core';
import { normalizePhone } from './parser';

export async function isOptedOut(db: Db, phone: string | null | undefined) {
  const n = phone ? normalizePhone(phone) ?? phone : null;
  if (!n) return false;
  return (await db.select({ id: smsOptOuts.id }).from(smsOptOuts).where(eq(smsOptOuts.phone, n))).length > 0;
}

export function eventTimeframe(timeframe: string, at: Date) {
  return timeframe === 'upcoming' ? gte(smsEvents.eventStart, at) : timeframe === 'past' ? lt(smsEvents.eventStart, at) : undefined;
}

export async function previewTemplate(db: Db, event: SmsEvent) {
  const rules = await db.select().from(smsRules);
  return pickTemplate(await listTemplates(db), event, firstRuleFor(rules, event));
}

export async function eventStats(db: Db, at: Date) {
  const n = async (where: ReturnType<typeof and>) => (await db.select({ n: count() }).from(smsEvents).where(where))[0]!.n;
  return {
    upcoming: await n(gt(smsEvents.eventStart, at)),
    sent: await n(inArray(smsEvents.status, ['sent', 'confirmed'])),
    confirmed: await n(eq(smsEvents.status, 'confirmed')),
    notSent: await n(and(lt(smsEvents.eventStart, at), notInArray(smsEvents.status, ['sent', 'confirmed', 'skipped']))),
  };
}

export async function waitingMessage(db: Db, event: SmsEvent) {
  if (event.status !== 'scheduled') return undefined;
  return (await messagesForEvent(db, event.id)).filter(m => m.direction === 'outbound' && (m.status === 'queued' || m.status === 'held')).pop();
}
