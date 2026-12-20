// Penny's tools (PKT-070..PKT-076): MCP on the ProTech OS endpoint (/mcp; REST mirror /api/agent/tools/<name>).
// Penny's bot token needs the scopes parkingtickets:read / parkingtickets:write and belongs to a person with
// Parking tickets "manage" (Ben). ProTech OS decided the ticket may be paid; Penny pays it on the PPA site with the
// card in her own vault and reports back. No card data ever passes through these tools.
// Her standing rules for Ben to paste: docs/features/parking-tickets.md, "For Penny".
import { z } from 'zod';
import './review-tools';
import { payAmountCents, PARKING_STATUS_LABELS, type ParkingStatus } from '@shared/parking-tickets';
import type { ParkingTicket } from '@shared/schema';
import { and, asc, eq } from 'drizzle-orm';
import { parkingTicketImages } from '@shared/schema';
import { registerTool } from '../platform/mcp';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { env } from '../env';
import { badRequest, forbidden } from '../lib/http';
import { canManage, claimantOf, claimTicket, getTicket, readyTickets, reportChanged, reportFailed, reportPaid } from './service';

export const PENNY_RULES = [
  'Pay only tickets listed by parking_tickets_ready, only on the official Philadelphia Parking Authority site, only for the amount given.',
  'Claim the ticket with parking_ticket_claim before you open the PPA site. If the claim is refused, leave it: someone else has it.',
  'Check the ticket number and plate on the PPA site match. If the PPA amount is different from "amount" (a penalty was added), call parking_ticket_report_changed with the PPA amount before paying, and pay only if it answers payNow: true.',
  'After paying, call parking_ticket_report_paid with the PPA confirmation number, the amount charged, when it was paid and the receipt (text, link or file). If you cannot pay it, call parking_ticket_report_failed with the reason.',
  'Never send card numbers to ProTech OS.',
];

const money = (c: number | null | undefined) => (c == null ? null : Math.round(c) / 100);
const base = () => env().APP_URL?.replace(/\/+$/, '') ?? '';

function assertManager(p: Principal) {
  if (!canManage(p)) throw forbidden('This token’s person needs Parking tickets "manage" (use Ben’s account).');
}

async function ticketForBot(db: Db, t: ParkingTicket) {
  const imgs = await db.select({ id: parkingTicketImages.id }).from(parkingTicketImages).where(and(eq(parkingTicketImages.ticketId, t.id))).orderBy(asc(parkingTicketImages.position));
  return {
    ticketId: t.id, status: t.status, statusLabel: PARKING_STATUS_LABELS[t.status as ParkingStatus] ?? t.status,
    citationNumber: t.citationNumber, plate: t.plate, plateState: t.plateState, agency: t.agency,
    amount: money(t.approvedAmountCents ?? payAmountCents(t)),
    fine: money(t.fineCents), penalty: money(t.penaltyCents), amountDueOnTicket: money(t.amountDueCents), ppaAmountReported: money(t.ppaAmountCents),
    issueDate: t.issueDate, issueTime: t.issueTime, violation: [t.violationCode, t.violationText].filter(Boolean).join(' ') || null, location: t.location,
    dueDate: t.dueDate,
    photos: imgs.map((i) => `${base()}/api/parking-tickets/${t.id}/images/${i.id}/full`),
    claim: t.status === 'sent_to_penny' && t.claimedByName ? { by: t.claimedByName, until: t.claimExpiresAt?.toISOString() ?? null } : null,
    rules: PENNY_RULES,
  };
}

/** Card numbers never get stored: any 13–19 digit run that passes the Luhn check is replaced. */
export function redactCards(text: string): string {
  return text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, (m) => {
    const digits = m.replace(/\D/g, '');
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
    }
    return sum % 10 === 0 ? '[card number removed]' : m;
  });
}

const ticketId = z.string().uuid();
const dollars = z.number().min(0).max(100_000);

registerTool({
  name: 'parking_tickets_ready', module: 'parkingtickets', prefix: 'parking', permitted: canManage, strictInput: true, access: 'read',
  description: 'Parking tickets Ben approved that nobody is paying yet (plus any this token already claimed, and claims that ran out). Each has the ticket number, plate and state, the amount to pay, the due date and photo links (open them with this token as a Bearer header). Claim one with parking_ticket_claim before paying it on the PPA site.',
  input: {},
  async handler(_args, { db, principal }) {
    assertManager(principal);
    const rows = await readyTickets(db, claimantOf(principal));
    return { tickets: await Promise.all(rows.map((t) => ticketForBot(db, t))), rules: PENNY_RULES };
  },
});

registerTool({
  name: 'parking_ticket_claim', module: 'parkingtickets', prefix: 'parking', permitted: canManage, strictInput: true, access: 'write',
  description: 'Lock a ready-to-pay parking ticket for this bot before paying it, so it is never paid twice. The claim lasts about an hour. Fails if the ticket is not ready to pay or another bot holds it.',
  input: { ticketId },
  async handler(args, { db, principal }) {
    assertManager(principal);
    return ticketForBot(db, await claimTicket(db, args.ticketId, claimantOf(principal)));
  },
});

registerTool({
  name: 'parking_ticket_report_paid', module: 'parkingtickets', prefix: 'parking', permitted: canManage, strictInput: true, access: 'write',
  description: 'Report a claimed ticket as paid on the PPA site. Required: confirmationNumber (the PPA confirmation number), amountPaid (dollars charged), paidAt (ISO date and time) and a receipt: receiptText (paste it), receiptUrl, or an attachment (base64 PDF/PNG/JPEG/text under 3 MB). Never include card numbers.',
  input: {
    ticketId,
    confirmationNumber: z.string().trim().min(3).max(80),
    amountPaid: dollars,
    paidAt: z.string().datetime({ offset: true }),
    receiptText: z.string().max(20_000).optional(),
    receiptUrl: z.string().url().max(2000).optional(),
    attachmentBase64: z.string().max(4_500_000).optional(),
    attachmentName: z.string().max(200).optional(),
    attachmentType: z.enum(['application/pdf', 'image/png', 'image/jpeg', 'text/plain', 'text/html']).optional(),
  },
  async handler(args, { db, principal }) {
    assertManager(principal);
    if (!args.receiptText?.trim() && !args.receiptUrl && !args.attachmentBase64) throw badRequest('Add the receipt: receiptText, receiptUrl or an attachment.');
    if (args.receiptUrl && !/^https:\/\//i.test(args.receiptUrl)) throw badRequest('The receipt link must start with https://.');
    let attachment = null;
    if (args.attachmentBase64) {
      const data = Buffer.from(args.attachmentBase64, 'base64');
      if (!data.length || data.length > 3_000_000) throw badRequest('The attachment must be under 3 MB.');
      attachment = { data, name: args.attachmentName ?? 'receipt', contentType: args.attachmentType ?? 'application/pdf' };
    }
    const paidAt = new Date(args.paidAt);
    if (paidAt.getTime() > Date.now() + 3600_000) throw badRequest('paidAt is in the future.');
    const out = await reportPaid(db, args.ticketId, claimantOf(principal), {
      confirmationNumber: args.confirmationNumber, amountPaidCents: Math.round(args.amountPaid * 100), paidAt,
      receiptText: redactCards(args.receiptText?.trim() ?? '') || null, receiptUrl: args.receiptUrl ?? null, attachment,
    });
    return { status: out.ticket.status, differences: out.differences, message: out.differences.length ? 'Recorded. The difference was flagged for Ben.' : 'Recorded. Ben and the technician were told.' };
  },
});

registerTool({
  name: 'parking_ticket_report_failed', module: 'parkingtickets', prefix: 'parking', permitted: canManage, strictInput: true, access: 'write',
  description: 'Report that a claimed ticket could not be paid (PPA site down, ticket not found, card declined…). Releases the claim; Ben is told and can send it again.',
  input: { ticketId, reason: z.string().trim().min(3).max(2000) },
  async handler(args, { db, principal }) {
    assertManager(principal);
    const t = await reportFailed(db, args.ticketId, claimantOf(principal), args.reason);
    return { status: t.status, message: 'Recorded. Ben was told.' };
  },
});

registerTool({
  name: 'parking_ticket_report_changed', module: 'parkingtickets', prefix: 'parking', permitted: canManage, strictInput: true, access: 'write',
  description: 'The PPA site shows a different amount than the ticket (a penalty was added). Send the PPA amount (dollars) and what it says. Answers payNow: true when it is within what Ben approved (or within the auto-pay limit): then pay it. payNow: false means it went back to Ben and the claim was released: do NOT pay it.',
  input: { ticketId, ppaAmount: dollars, detail: z.string().trim().min(2).max(1000) },
  async handler(args, { db, principal }) {
    assertManager(principal);
    const out = await reportChanged(db, args.ticketId, claimantOf(principal), { ppaAmountCents: Math.round(args.ppaAmount * 100), detail: args.detail });
    return { status: out.ticket.status, payNow: out.payNow, amount: money(out.ticket.approvedAmountCents), message: out.message };
  },
});

registerTool({
  name: 'parking_ticket_get', module: 'parkingtickets', prefix: 'parking', permitted: canManage, strictInput: true, access: 'read',
  description: 'One parking ticket: number, plate, amount, due date, status and claim.',
  input: { ticketId },
  async handler(args, { db, principal }) {
    assertManager(principal);
    return ticketForBot(db, await getTicket(db, args.ticketId));
  },
});
