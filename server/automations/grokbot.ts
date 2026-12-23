// Rule "Order approved: tell GrokBot" (AUT-020..AUT-024). When a purchasing order becomes Approved (by the purchase
// rules or by Ben) a short push is queued for GrokBot through Mission Control's webhook (GROK_WEBHOOK_URL /
// GROK_WEBHOOK_KEY): the order id, vendor, PO name, job, line count and needed-by date, and that it should be
// claimed with purchasing_orders_ready / purchasing_order_claim (the full order stays in those tools). Once per
// approval (an order approved again after a change is a new approval).
// It leaves ProTech OS, so it is held (recorded, not sent) unless the switch is on AND OUTBOUND_ENABLED=true, like
// Mission Control's answers (TOD-023). The outbox (scheduled run) sends held and failed pushes once both are on,
// while the order is still approved and unclaimed; a push for an order GrokBot no longer needs is marked so and
// never sent. ProTech OS never places an order itself.
import { and, eq, inArray } from 'drizzle-orm';
import { automationFirings, purchaseOrders, type PurchaseOrder } from '@shared/schema';
import type { Db } from '../db';
import { outboundEnabled } from '../env';
import { assertWebhookConfigured, postToWebhook } from '../missioncontrol/webhook';
import { claimChecks } from '../purchasing/procurement';
import { onOrderApproved, orderLines } from '../purchasing/orders';
import { finishFiring, isRuleOn, runSafely } from './store';

const RULE = 'order_approved_grokbot' as const;
export const orderPushKey = (o: Pick<PurchaseOrder, 'id' | 'approvedAt'>) => `order:${o.id}:${o.approvedAt ? o.approvedAt.getTime() : 0}`;

export function webhookReady(): boolean {
  const log = console.error;
  try {
    console.error = () => undefined; // the "missing setting" line is for Mission Control's own refusals
    assertWebhookConfigured();
    return true;
  } catch {
    return false;
  } finally {
    console.error = log;
  }
}

export async function orderPayload(db: Db, order: PurchaseOrder): Promise<Record<string, unknown>> {
  const lines = await orderLines(db, order.id);
  return {
    type: 'order_approved',
    source: 'protech-os-automations',
    order_id: order.id,
    order_number: order.number,
    vendor: order.vendor,
    po_name: order.poName,
    job_id: order.coreProjectId,
    job_name: order.jobName ?? order.customerName ?? null,
    customer_name: order.customerName,
    line_count: lines.length,
    needed_by: order.installDate,
    order_by: order.orderBy,
    courier: order.courier,
    approved_at: order.approvedAt?.toISOString() ?? null,
    approved_by: order.approvedAuto ? 'purchase rules' : order.approvedByName,
    claim_with: { list: 'purchasing_orders_ready', claim: 'purchasing_order_claim' },
    text: `Order ${order.number} (${order.vendor}, PO "${order.poName}") was approved. Check purchasing_orders_ready. Only for an authorized purchase, claim once and run purchasing_order_check_checkout before submitting. Reconcile uncertain vendor results before retrying.`,
  };
}

/** Why a push is held right now, or null when it may be sent. */
async function readyToNotify(db:Db,snapshot:PurchaseOrder) {
  const [order]=await db.select().from(purchaseOrders).where(eq(purchaseOrders.id,snapshot.id));
  if (!order || order.status!=='approved' || orderPushKey(order)!==orderPushKey(snapshot)) return false;
  const {holds}=await claimChecks(db,order,await orderLines(db,order.id));
  return !holds.length;
}

async function holdReason(db: Db): Promise<string | null> {
  if (!(await isRuleOn(db, RULE))) return 'the GrokBot switch is off';
  if (!outboundEnabled()) return 'sending is off (OUTBOUND_ENABLED)';
  if (!webhookReady()) return 'the GrokBot webhook is not set up';
  return null;
}

const describe = (o: PurchaseOrder, lines: number) => `Order ${o.number}: ${o.vendor}, PO “${o.poName}”, ${lines} line${lines === 1 ? '' : 's'}${o.installDate ? `, needed by ${o.installDate}` : ''}`;

/** One send attempt for a firing; returns the outcome to record. */
async function attempt(payload: Record<string, unknown>, label: string) {
  let last: { httpStatus: number | null; error: string | null } = { httpStatus: null, error: null };
  const ok = await postToWebhook(payload, { afterAttempt: async (r) => { last = r; } }, { attempts: 1 });
  return ok
    ? { status: 'sent' as const, summary: `${label}: sent to GrokBot.`, patch: { sentAt: new Date(), error: null, lastAttemptAt: new Date() } }
    : { status: 'queued' as const, summary: `${label}: GrokBot did not take it yet; it is retried.`, patch: { error: last.error ?? 'Not sent', lastAttemptAt: new Date() } };
}

export async function pushApprovedOrder(db: Db, order: PurchaseOrder): Promise<void> {
  if (order.status !== 'approved') return;
  await runSafely(db, RULE, orderPushKey(order), { id: order.coreProjectId, name: order.jobName ?? order.customerName }, async () => {
    const payload = await orderPayload(db, order);
    const label = describe(order, Number(payload.line_count));
    const held = await holdReason(db) ?? (await readyToNotify(db,order) ? null : 'the approval or a purchase condition changed');
    if (held) return { status: 'held', summary: `${label}: held, not sent (${held}).`, patch: { payload, detail: { orderId: order.id } } };
    const out = await attempt(payload, label);
    return { ...out, patch: { ...out.patch, payload, detail: { orderId: order.id } } };
  }, { orderId: order.id });
}

/**
 * The outbox (scheduled run): held and failed pushes go out once the switch and OUTBOUND_ENABLED are both on, while
 * their order is still approved for that same approval. Others are marked "no longer needed".
 */
export async function sendQueuedPushes(db: Db): Promise<{ sent: number; waiting: number; dropped: number }> {
  const rows = await db.select().from(automationFirings).where(and(eq(automationFirings.rule, RULE), inArray(automationFirings.status, ['held', 'queued']))).limit(100);
  let sent = 0, waiting = 0, dropped = 0;
  if (!rows.length) return { sent, waiting, dropped };
  const held = await holdReason(db);
  for (const f of rows) {
    const orderId = String(f.detail.orderId ?? '');
    const [order] = orderId ? await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, orderId)) : [];
    if (!order || order.status !== 'approved' || orderPushKey(order) !== f.dedupeKey) {
      await finishFiring(db, f.id, 'skipped', `${f.summary.split(':')[0] ?? 'Order'}: no longer needed (the order is ${order ? order.status.replace('_', ' ') : 'gone'} now); not sent.`);
      dropped++;
      continue;
    }
    if (held || !await readyToNotify(db,order)) {
      waiting++;
      continue;
    }
    const out = await attempt(await orderPayload(db, order), describe(order, Number(f.payload?.line_count ?? 0)));
    await finishFiring(db, f.id, out.status, out.summary, { ...out.patch, attempts: f.attempts + 1 });
    if (out.status === 'sent') sent++;
    else waiting++;
  }
  return { sent, waiting, dropped };
}

onOrderApproved((db, order) => pushApprovedOrder(db, order));
