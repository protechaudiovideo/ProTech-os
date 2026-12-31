import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { MODULES, atLeast } from '@shared/modules';
import { notifications as n } from '@shared/schema';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { forbidden } from '../lib/http';
import { pushConfigured } from './notifications';
import { notificationSettings } from './notification-events';
import { notificationVisibility } from './notification-privacy';
import { registerTool } from './mcp';

function visibleAccess(p: Principal) {
  return Object.fromEntries(MODULES.filter(({ key }) =>
    atLeast(p.access[key] ?? 'none', 'view') && hasScope(p, key, 'view'),
  ).map(({ key }) => [key, p.access[key]!]));
}

registerTool({
  name: 'core_notifications', module: 'core', access: 'read', strictInput: true,
  description: 'List your own notification types and read status in one accessible module. Receipts and billing notices also require Balances access and balances:read. Scope prices require matching Proposals or Balances access. Message content, links and attached data stay private. Supply id to check a specific notice.',
  input: { module: z.string().min(1).max(64), id: z.string().uuid().optional(),
    unreadOnly: z.boolean().optional(), limit: z.number().int().min(1).max(50).optional(),
    offset: z.number().int().min(0).max(10000).optional() },
  async handler({ module, id, unreadOnly, limit, offset }, { db, principal: p }) {
    if (!Object.hasOwn(visibleAccess(p), module)) throw forbidden('Module access required.');
    return db.select({ id: n.id, kind: n.kind, createdAt: n.createdAt, readAt: n.readAt })
      .from(n).where(and(eq(n.userId, p.userId), eq(n.module, module), notificationVisibility(p, module),
        id ? eq(n.id, id) : undefined, unreadOnly ? isNull(n.readAt) : undefined))
      .orderBy(desc(n.createdAt), desc(n.id)).limit(limit ?? 25).offset(offset ?? 0);
  },
});

registerTool({
  name: 'core_notification_preferences', module: 'core', access: 'read', strictInput: true,
  description: 'Review your own notification preferences. Use includeApps for app master switches and individual in-app and phone choices. App mutes override saved event choices. The default list only describes legacy category defaults. Include delivery information to distinguish preferences from device support. A push preference does not prove enrollment or delivery. Preference changes and enrollment require a signed-in person.',
  input: { includeApps: z.boolean().optional().describe('Return accessible apps and saved per-event choices. Empty apps have no configurable alerts.'),
    includeDeliveryInfo: z.boolean().optional().describe('Return categories and channel capabilities instead of the legacy category list.') },
  async handler({ includeApps, includeDeliveryInfo }, { db, principal: p }) {
    const { categories, apps } = await notificationSettings(db, { ...p, access: visibleAccess(p) });
    if (!includeDeliveryInfo) return includeApps ? { apps, categories } : categories;
    // This describes server support, never the current phone's permission or actual delivery.
    return { categories, ...(includeApps && { apps }), channels: { inApp: true, webPushConfigured: pushConfigured(), nativeIOSPushSupported: false }, deviceEnrollment: 'unknown' };
  },
});
