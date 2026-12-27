import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { featureSettings, items } from '@shared/schema/projects';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { forbidden } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { notify } from '../platform/notifications';
import { validInventoryNote } from '../projects/inventory-reserved-notes';
import { readProjectReservedNotes } from './integrations/project-reserved-notes';
import { reservationOverview } from './reservation-overview';
import { storage } from './storage';

const projectsAllowed = (p: Principal) => atLeast(p.access.projects ?? 'none', 'view') && hasScope(p, 'projects', 'view');
const projectKey = z.string().trim().min(1).max(500).regex(/^[^,\u0000]+$/);
const page = { offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(100).default(50) };

registerTool({
  name: 'inventory_audit_user_choices', module: 'inventory', access: 'read', strictInput: true,
  permitted: p => p.access.inventory === 'manage',
  description: 'Find user IDs and names for the inventory_list_audit_logs userId filter. Inventory manage only. No account settings or contact information.',
  input: { query: z.string().trim().min(1).max(100).optional(), ...page },
  async handler({ query, offset, limit }) {
    const users = (await storage.getAllUsers()).filter(u => !query || u.name.toLowerCase().includes(query.toLowerCase()))
      .map(({ id, name }) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return { items: users.slice(offset, offset + limit), nextOffset: offset + limit < users.length ? offset + limit : null };
  },
});

registerTool({
  name: 'inventory_reservation_overview', module: 'inventory', access: 'read', strictInput: true,
  description: 'Review physical reservation folders and origin gaps. With Projects read and integration enabled, also show related job links and pending stock promises. When disconnected, pending demand is unknown. Offset pages both collections.',
  input: { projectId: projectKey.optional(), ...page },
  async handler({ projectId, offset, limit }, { principal, db }) {
    const canRead = projectsAllowed(principal);
    if (projectId && !canRead) throw forbidden('Project filtering requires Projects read.');
    const { connected, folders, pending } = await reservationOverview(canRead, projectId, db);
    pending.sort((a, b) => a.projectItemId.localeCompare(b.projectItemId));
    return { connected, folders: folders.slice(offset, offset + limit), pending: connected ? pending.slice(offset, offset + limit) : null,
      nextOffset: offset + limit < Math.max(folders.length, pending.length) ? offset + limit : null };
  },
});

registerTool({
  name: 'inventory_project_reserved_notes', module: 'inventory', access: 'read', strictInput: true,
  permitted: projectsAllowed,
  description: 'Inspect current reservation notes by Projects item IDs for one project. Requires both modules and enabled integration. Missing or withheld notes do not indicate availability. The Projects screen can retain its last note after a failed or mismatched refresh. Verify the exact line and physical stock before ordering. No sync, cache update, or stock change.',
  input: { projectId: projectKey, projectItemIds: z.array(projectKey).min(1).max(100) },
  async handler({ projectId, projectItemIds }, { db }) {
    const [active] = await db.select({ id: featureSettings.id }).from(featureSettings)
      .where(and(eq(featureSettings.id, 'inventory_app'), eq(featureSettings.enabled, true)));
    if (!active) return { connected: false, items: [] };
    const ids = [...new Set(projectItemIds)];
    const lines = await db.select({ id: items.id }).from(items).where(and(eq(items.projectId, projectId), inArray(items.id, ids)));
    const matching = lines.map(row => row.id);
    const notes: Record<string, string> = matching.length ? await readProjectReservedNotes(matching) : {};
    return { connected: true, items: ids.map(projectItemId => {
      const note = matching.includes(projectItemId) && Object.hasOwn(notes, projectItemId) ? notes[projectItemId] : undefined;
      return { projectItemId, note: validInventoryNote(note, matching) ? note : null };
    }) };
  },
});

registerTool({
  name: 'inventory_send_private_reservation_test', module: 'inventory', access: 'write', strictInput: true, tokenOnly: true,
  description: 'On explicit request only, send one fixed test reservation alert to the token owner through ProTech OS notifications. Honors user preferences. No Gavin webhook, project data or stock changes. Reuse requestId on retries. Created does not confirm device delivery.',
  input: { requestId: z.string().uuid() },
  async handler({ requestId }, { principal, db }) {
    const created = await notify(db, {
      userIds: [principal.userId], module: 'inventory', kind: 'test', category: 'other',
      title: '[TEST] Reserved stock conflict', body: 'Sample only. No stock was deducted.',
      url: '/inventory/reservations', dedupeKey: 'inventory:private-test:' + requestId.toLowerCase(),
    });
    return { created: created > 0 };
  },
});
