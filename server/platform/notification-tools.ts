import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { MODULES, atLeast } from '@shared/modules';
import { notifications as n } from '@shared/schema';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { forbidden } from '../lib/http';
import { preferencesFor } from './notifications';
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
  description: 'Review your own in-app and phone alert choices for accessible categories. Preference changes and device enrollment require a signed-in person.',
  input: {},
  handler: (_, { db, principal: p }) => preferencesFor(db, p.userId, visibleAccess(p)),
});
