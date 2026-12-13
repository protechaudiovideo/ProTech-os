// Rule "Return requested: tell GrokBot" (Ben, Dec 13; docs/features/purchasing.md PUR-140). When someone requests a
// return on Purchasing → Returns, one short push goes to GrokBot through the same webhook and outbox as the order push
// (grokbot.ts): the item, quantity, vendor, order number and reason, and that Remy should take it with returns_ready /
// return_claim and report the label with return_report_label. Once per request (a request sent again after a failure
// is a new request).
// It leaves ProTech OS, so it is held (recorded, not sent) unless the switch is on AND OUTBOUND_ENABLED=true AND the
// webhook is set up. The outbox (automations-frequent) sends held and failed pushes once all are on, while the return
// is still requested and unclaimed for that same request; a push GrokBot no longer needs is marked so, never sent.
import { and, eq, inArray } from 'drizzle-orm';
import { automationFirings, purchaseReturns, type PurchaseReturn } from '@shared/schema';
import type { Db } from '../db';
import { outboundEnabled } from '../env';
import { postToWebhook } from '../missioncontrol/webhook';
import { onReturnRequested, REASON_LABELS, RETURN_PUSH_RULE, returnPushKey } from '../purchasing/returns';
import { webhookReady } from './grokbot';
import { finishFiring, isRuleOn, runSafely } from './store';

const RULE = RETURN_PUSH_RULE;

export function returnPayload(r: PurchaseReturn): Record<string, unknown> {
  return {
    type: 'return_requested',
    source: 'protech-os-automations',
    return_id: r.id,
    item: r.itemName,
    quantity: r.quantity,
    vendor: r.vendor,
    order_number: r.orderNumber,
    order_date: r.orderDate,
    po_name: r.poName,
    reason: r.reasonKind ? REASON_LABELS[r.reasonKind] ?? r.reasonKind : null,
    requested_at: r.requestedAt?.toISOString() ?? null,
    requested_by: r.createdByName,
    claim_with: { list: 'returns_ready', claim: 'return_claim', report: 'return_report_label' },
    text: `Return requested: ${r.quantity} × ${r.itemName}${r.vendor ? ` from ${r.vendor}` : ''}${r.orderNumber ? ` (order ${r.orderNumber})` : ''}. Read it with returns_ready, claim it with return_claim, get the return label on the vendor's site and report it with return_report_label.`,
  };
}

/** Why a push is held right now (short, for the return page), or null when it may be sent. */
async function holdReason(db: Db): Promise<string | null> {
  if (!(await isRuleOn(db, RULE))) return 'GrokBot switch off';
  if (!outboundEnabled()) return 'sending is off (OUTBOUND_ENABLED)';
  if (!webhookReady()) return 'the GrokBot webhook is not set up';
  return null;
}

const describe = (r: PurchaseReturn) => `Return of ${r.quantity} × ${r.itemName}${r.vendor ? ` (${r.vendor})` : ''}`;

async function attempt(payload: Record<string, unknown>, label: string) {
  let last: { httpStatus: number | null; error: string | null } = { httpStatus: null, error: null };
  const ok = await postToWebhook(payload, { afterAttempt: async (res) => { last = res; } }, { attempts: 1 });
  return ok
    ? { status: 'sent' as const, summary: `${label}: sent to GrokBot.`, patch: { sentAt: new Date(), error: null, lastAttemptAt: new Date() } }
    : { status: 'queued' as const, summary: `${label}: GrokBot did not take it yet; it is retried.`, patch: { error: last.error ?? 'Not sent', lastAttemptAt: new Date() } };
}

export async function pushRequestedReturn(db: Db, r: PurchaseReturn): Promise<void> {
  if (r.status !== 'requested') return;
  await runSafely(db, RULE, returnPushKey(r), { id: null, name: r.jobName }, async () => {
    const payload = returnPayload(r);
    const held = await holdReason(db);
    if (held) return { status: 'held', summary: `${describe(r)}: held, not sent (${held}).`, patch: { payload, detail: { returnId: r.id, heldReason: held } } };
    const out = await attempt(payload, describe(r));
    return { ...out, patch: { ...out.patch, payload, detail: { returnId: r.id } } };
  }, { returnId: r.id });
}

/** The outbox: held and failed pushes go out once allowed, while the return still waits for that same request. */
export async function sendQueuedReturnPushes(db: Db): Promise<{ sent: number; waiting: number; dropped: number }> {
  const rows = await db.select().from(automationFirings).where(and(eq(automationFirings.rule, RULE), inArray(automationFirings.status, ['held', 'queued']))).limit(100);
  let sent = 0, waiting = 0, dropped = 0;
  if (!rows.length) return { sent, waiting, dropped };
  const held = await holdReason(db);
  for (const f of rows) {
    const id = String(f.detail.returnId ?? '');
    const [r] = id ? await db.select().from(purchaseReturns).where(eq(purchaseReturns.id, id)) : [];
    if (!r || r.status !== 'requested' || r.claimedBy || returnPushKey(r) !== f.dedupeKey) {
      await finishFiring(db, f.id, 'skipped', `${r ? describe(r) : 'Return'}: no longer needed (${r ? (r.claimedBy && r.status === 'requested' ? 'GrokBot already has it' : `it is ${r.status.replace('_', ' ')} now`) : 'it is gone'}); not sent.`);
      dropped++;
      continue;
    }
    if (held) {
      if (f.status === 'held' && f.detail.heldReason !== held) {
        await db.update(automationFirings).set({ detail: { ...f.detail, heldReason: held }, summary: `${describe(r)}: held, not sent (${held}).`, updatedAt: new Date() }).where(eq(automationFirings.id, f.id));
      }
      waiting++;
      continue;
    }
    const out = await attempt(f.payload ?? returnPayload(r), describe(r));
    await finishFiring(db, f.id, out.status, out.summary, { ...out.patch, attempts: f.attempts + 1, detail: { returnId: r.id } });
    if (out.status === 'sent') sent++;
    else waiting++;
  }
  return { sent, waiting, dropped };
}

onReturnRequested((db, r) => pushRequestedReturn(db, r));
