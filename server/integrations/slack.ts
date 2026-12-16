import { mayDeliver } from '../platform/delivery-controls';
// Slack team notifications (plan 5.12; INTG-040..INTG-044). Other modules call notifySlack(db, kind, payload) for:
// an order shipped, a payment received, a change order waiting, or a package problem. Each kind goes to the channel
// picked on the Integrations page. A message is posted only when SLACK_BOT_TOKEN is set, the Slack switch is on, a
// channel is picked for that kind AND OUTBOUND_ENABLED=true; with sending off it is logged as "held" (not sent).
// Never throws: a Slack problem must not break the order, payment or change order that triggered it.
import { and, eq } from 'drizzle-orm';
import { integrationEvents, SLACK_KINDS, type SlackKind } from '@shared/schema';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { getIntegrationSetting, missingEnv, recordEvent } from './settings';

export const SLACK_KIND_LABELS: Record<SlackKind, string> = {
  order_shipped: 'Order shipped',
  payment_received: 'Payment received',
  change_order_waiting: 'Change order waiting',
  package_exception: 'Package problem',
};

export interface SlackPayload {
  customerName?: string | null;
  jobName?: string | null;
  /** e.g. the vendor and order number, "Snap One order 1234" */
  orderLabel?: string | null;
  carrier?: string | null;
  trackingNumber?: string | null;
  amountCents?: number | null;
  invoiceNumber?: string | null;
  /** Path inside ProTech OS (/jobs/…) or a full https link. */
  url?: string | null;
  note?: string | null;
  /** Same key = posted once (e.g. `order:<id>:shipped`). */
  dedupeKey?: string | null;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;
let fetchImpl: FetchLike = (u, i) => fetch(u, i);
/** Tests hand in a fake; nothing in tests reaches Slack. */
export function setSlackFetch(f: FetchLike | null) {
  fetchImpl = f ?? ((u, i) => fetch(u, i));
}

const money = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function link(url: string | null | undefined): string | null {
  if (!url) return null;
  if (/^https:\/\//i.test(url)) return url;
  const base = env().APP_URL;
  return url.startsWith('/') && base ? `${base.replace(/\/$/, '')}${url}` : null;
}

/** The message text: one plain line, then details. Slack's mrkdwn special characters are escaped. */
export function slackText(kind: SlackKind, p: SlackPayload): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const who = [p.customerName, p.jobName].filter(Boolean).map((s) => esc(String(s))).join(' · ');
  const head: Record<SlackKind, string> = {
    order_shipped: `:package: Shipped${p.orderLabel ? `: ${esc(p.orderLabel)}` : ''}`,
    payment_received: `:moneybag: Payment received${p.amountCents != null ? `: ${money(p.amountCents)}` : ''}`,
    change_order_waiting: ':memo: Change order waiting for approval',
    package_exception: `:warning: Package problem${p.orderLabel ? `: ${esc(p.orderLabel)}` : ''}`,
  };
  const lines = [
    `*${head[kind]}*`,
    who || null,
    p.carrier || p.trackingNumber ? `${esc(p.carrier ?? 'Tracking')}${p.trackingNumber ? ` ${esc(p.trackingNumber)}` : ''}` : null,
    p.invoiceNumber ? `Invoice ${esc(p.invoiceNumber)}` : null,
    p.note ? esc(p.note).slice(0, 500) : null,
    link(p.url) ? `<${link(p.url)}|Open in ProTech OS>` : null,
  ];
  return lines.filter(Boolean).join('\n');
}

export type SlackResult = { status: 'sent' | 'held' | 'off' | 'no_channel' | 'duplicate' | 'error'; channel?: string; error?: string };

export async function notifySlack(db: Db, kind: SlackKind, payload: SlackPayload = {}): Promise<SlackResult> {
  try {
    if (!(SLACK_KINDS as readonly string[]).includes(kind)) return { status: 'off' };
    const setting = await getIntegrationSetting(db, 'slack');
    if (missingEnv('slack').length || !setting.enabled) return { status: 'off' };
    const channels = ((setting.config as { channels?: Partial<Record<SlackKind, string>> }).channels ?? {});
    const channel = channels[kind]?.trim();
    if (!channel) return { status: 'no_channel' };
    const text = slackText(kind, payload);
    const externalId = payload.dedupeKey ? `${kind}:${payload.dedupeKey}` : null;
    if (externalId) {
      const [seen] = await db.select({ id: integrationEvents.id }).from(integrationEvents).where(and(eq(integrationEvents.integration, 'slack'), eq(integrationEvents.externalId, externalId), eq(integrationEvents.status, 'sent')));
      if (seen) return { status: 'duplicate', channel };
    }
    const summary = `${SLACK_KIND_LABELS[kind]}${payload.customerName ? ` · ${payload.customerName}` : ''} → ${channel}`;
    if (!outboundEnabled() || !(await mayDeliver(db, 'slack', channel))) {
      await recordEvent(db, { integration: 'slack', kind, status: 'held', summary: `${summary} (delivery held)`, externalId: null, data: { channel, text } });
      return { status: 'held', channel };
    }
    const res = await fetchImpl('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: `Bearer ${env().SLACK_BOT_TOKEN}` },
      body: JSON.stringify({ channel, text, unfurl_links: false }),
    });
    const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !json.ok) {
      const error = String(json.error ?? `HTTP ${res.status}`).slice(0, 100);
      await recordEvent(db, { integration: 'slack', kind, status: 'error', summary: `${summary} failed: ${error}`, externalId: null, data: { channel } });
      return { status: 'error', channel, error };
    }
    await recordEvent(db, { integration: 'slack', kind, status: 'sent', summary, externalId, data: { channel } });
    return { status: 'sent', channel };
  } catch (err) {
    console.error('Slack notification failed', err instanceof Error ? err.message : 'error');
    return { status: 'error', error: 'Slack could not be reached' };
  }
}
