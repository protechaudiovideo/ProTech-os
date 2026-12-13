// Rule "Parking ticket ready: tell Penny" (PKT-050..PKT-053), the same webhook and outbox as the automations'
// order push (AUT-020..AUT-024): when a ticket becomes Ready to pay, one short push is queued for GrokBot through
// GROK_WEBHOOK_URL (ticket number, plate, amount, due date and how to claim it). Once per time it becomes ready
// (dedupe key: ticket + readyAt). It leaves ProTech OS, so it is held unless the switch (Admin → Automations,
// default off) is on AND OUTBOUND_ENABLED=true AND the webhook is set up. The outbox (scheduled run) sends held and
// failed pushes once all three are true, while the ticket is still ready to pay for that same approval; others are
// "no longer needed". Firing summaries carry no amounts (project managers read the Automations page).
import { and, eq, inArray } from 'drizzle-orm';
import { automationFirings, parkingTickets, type ParkingTicket } from '@shared/schema';
import { payAmountCents } from '@shared/parking-tickets';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { postToWebhook } from '../missioncontrol/webhook';
import { finishFiring, isRuleOn, runSafely } from '../automations/store';
import { webhookReady } from '../automations/grokbot';
import { setParkingHooks } from './service';

const RULE = 'parking_ticket_grokbot' as const;
export const ticketPushKey = (t: Pick<ParkingTicket, 'id' | 'readyAt'>) => `parking:${t.id}:${t.readyAt ? t.readyAt.getTime() : 0}`;

const appUrl = () => env().APP_URL?.replace(/\/+$/, '') ?? null;

export function ticketPayload(t: ParkingTicket): Record<string, unknown> {
  const amount = t.approvedAmountCents ?? payAmountCents(t);
  return {
    type: 'parking_ticket_ready',
    source: 'protech-os-parking-tickets',
    ticket_id: t.id,
    citation_number: t.citationNumber,
    plate: t.plate,
    plate_state: t.plateState,
    amount: amount == null ? null : amount / 100,
    due_date: t.dueDate,
    agency: t.agency,
    approved_by: t.approvedAuto ? 'auto-pay limit' : t.approvedByName,
    link: appUrl() ? `${appUrl()}/parking-tickets/${t.id}` : `/parking-tickets/${t.id}`,
    claim_with: { list: 'parking_tickets_ready', claim: 'parking_ticket_claim' },
    text: `Parking ticket #${t.citationNumber} (plate ${t.plate} ${t.plateState}) is approved and ready to pay on the PPA site. Read it with parking_tickets_ready and claim it with parking_ticket_claim before paying.`,
  };
}

async function holdReason(db: Db): Promise<string | null> {
  if (!(await isRuleOn(db, RULE))) return 'the Penny switch is off';
  if (!outboundEnabled()) return 'sending is off (OUTBOUND_ENABLED)';
  if (!webhookReady()) return 'the GrokBot webhook is not set up';
  return null;
}

const describe = (t: ParkingTicket) => `Ticket #${t.citationNumber ?? '?'}${t.plate ? ` (plate ${t.plate})` : ''}`;

async function attempt(payload: Record<string, unknown>, label: string) {
  let last: { httpStatus: number | null; error: string | null } = { httpStatus: null, error: null };
  const ok = await postToWebhook(payload, { afterAttempt: async (r) => { last = r; } }, { attempts: 1 });
  return ok
    ? { status: 'sent' as const, summary: `${label}: sent to GrokBot for Penny.`, patch: { sentAt: new Date(), error: null, lastAttemptAt: new Date() } }
    : { status: 'queued' as const, summary: `${label}: GrokBot did not take it yet; it is retried.`, patch: { error: last.error ?? 'Not sent', lastAttemptAt: new Date() } };
}

export async function pushReadyTicket(db: Db, t: ParkingTicket): Promise<void> {
  if (t.status !== 'ready_to_pay') return;
  await runSafely(db, RULE, ticketPushKey(t), { id: t.jobId, name: null }, async () => {
    const payload = ticketPayload(t);
    const label = describe(t);
    const held = await holdReason(db);
    if (held) return { status: 'held', summary: `${label}: held, not sent (${held}).`, patch: { payload, detail: { ticketId: t.id } } };
    const out = await attempt(payload, label);
    return { ...out, patch: { ...out.patch, payload, detail: { ticketId: t.id } } };
  }, { ticketId: t.id });
}

/** The outbox: held and failed pushes go once allowed, while the ticket is still ready for that same approval. */
export async function sendQueuedTicketPushes(db: Db): Promise<{ sent: number; waiting: number; dropped: number }> {
  const rows = await db.select().from(automationFirings).where(and(eq(automationFirings.rule, RULE), inArray(automationFirings.status, ['held', 'queued']))).limit(100);
  let sent = 0, waiting = 0, dropped = 0;
  if (!rows.length) return { sent, waiting, dropped };
  const held = await holdReason(db);
  for (const f of rows) {
    const id = String(f.detail.ticketId ?? '');
    const [t] = id ? await db.select().from(parkingTickets).where(eq(parkingTickets.id, id)) : [];
    if (!t || t.status !== 'ready_to_pay' || ticketPushKey(t) !== f.dedupeKey) {
      await finishFiring(db, f.id, 'skipped', `${f.summary.split(':')[0] ?? 'Ticket'}: no longer needed (the ticket is ${t ? t.status.replace(/_/g, ' ') : 'gone'} now); not sent.`);
      dropped++;
      continue;
    }
    if (held) { waiting++; continue; }
    const out = await attempt(f.payload ?? ticketPayload(t), describe(t));
    await finishFiring(db, f.id, out.status, out.summary, { ...out.patch, attempts: f.attempts + 1 });
    if (out.status === 'sent') sent++;
    else waiting++;
  }
  return { sent, waiting, dropped };
}

setParkingHooks({ onReady: (db, t) => pushReadyTicket(db, t) });
