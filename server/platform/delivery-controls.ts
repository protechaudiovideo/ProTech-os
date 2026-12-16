// A second, environment-scoped gate at each channel's dispatch point. The launch
// switches remain hard stops. Account invitations have their own isolated sender.
import { Router } from 'express';
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { integrationSettings } from '@shared/schema';
import { currentPrincipal, requireAdmin } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { conflict, notFound, parseBody } from '../lib/http';

const channels = [
  ['push', 'Device notifications', 'Opted-in devices. In-app alerts continue while paused.'],
  ['sign', 'Signature email', 'Signature requests and document updates.'],
  ['portal', 'Client portal email', 'Proposals and change orders.'],
  ['project', 'Project email', 'Client updates and follow-ups.'],
  ['billing', 'Billing email', 'Invoices, receipts and reminders.'],
  ['sms', 'Text messages', 'ClickSend delivery across apps.'],
  ['slack', 'Slack', 'Team channel notifications.'],
  ['bot', 'Grokbot', 'Webhook deliveries, including approved overtime.'],
] as const;
export type Channel = typeof channels[number][0];
const key = (id: Channel) => 'delivery:' + (env().VERCEL_ENV ?? 'local') + ':' + id;

// Keep the pilot destination list in the deployment, outside the dashboard.
// No wildcard or partial matching. A later rollout must explicitly widen delivery.
function destinations(id: Channel) {
  return (process.env['DELIVERY_' + id.toUpperCase() + '_PILOT'] ?? '')
    .split(',').map(s => s.trim()).filter(Boolean);
}
function blocked(id: Channel) {
  const e = env();
  if (id !== 'push' && !outboundEnabled()) return 'External sending is locked for this environment.';
  const configured = id === 'push' ? e.VAPID_PUBLIC_KEY && e.VAPID_PRIVATE_KEY
    : id === 'sms' ? e.CLICKSEND_API_KEY && e.CLICKSEND_USERNAME && e.CLICKSEND_FROM
    : id === 'bot' ? e.GROK_WEBHOOK_URL && e.GROK_WEBHOOK_KEY
    : id === 'slack' ? e.SLACK_BOT_TOKEN : e.RESEND_API_KEY;
  if (!configured) return 'Finish service setup first.';
  if (e.VERCEL_ENV && !destinations(id).length) return 'No pilot destination has been approved.';
  return null;
}
export async function deliveryHealth(db: Db) {
  const rows = await db.select({ key: integrationSettings.key, enabled: integrationSettings.enabled })
    .from(integrationSettings).where(inArray(integrationSettings.key, channels.map(([id]) => key(id))));
  return channels.map(([id, name, detail]) => {
    const enabled = rows.some(r => r.key === key(id) && r.enabled);
    const blockedReason = blocked(id);
    return { id, name, detail, enabled, active: enabled && !blockedReason, blockedReason };
  });
}
export async function mayDeliver(db: Db, id: Channel, destination: string) {
  // Preserve the existing injected delivery adapters in local tests.
  if (!env().VERCEL_ENV && env().NODE_ENV === 'test') return true;
  if (blocked(id) || (env().VERCEL_ENV && !destinations(id).includes(destination))) return false;
  const [row] = await db.select({ enabled: integrationSettings.enabled }).from(integrationSettings)
    .where(inArray(integrationSettings.key, [key(id)]));
  return !!row?.enabled;
}
export function deliveryRoutes(db: Db) {
  const r = Router();
  r.use(requireAdmin);
  r.post('/:id', async (req, res) => {
    const id = channels.find(([id]) => id === req.params.id)?.[0];
    if (!id) throw notFound();
    const {enabled} = parseBody(z.object({enabled:z.boolean()}).strict(), req);
    const reason = blocked(id);
    if (enabled && reason) throw conflict(reason);
    const data = { enabled, updatedById: currentPrincipal(req).userId, updatedAt: new Date() };
    await db.transaction(async tx => {
      await tx.insert(integrationSettings).values({key:key(id), ...data})
        .onConflictDoUpdate({target:integrationSettings.key, set:data});
      await audit(tx, req, {module:'core', action:'delivery.switch', entity:'channel', entityId:key(id), after:{enabled}});
    });
    res.json({id,enabled});
  });
  return r;
}
