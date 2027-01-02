import { and, eq, isNull, sql } from 'drizzle-orm';
import { DEVICE_MAP } from '@shared/layout/devices';
import { roomOf } from '@shared/layout/geometry';
import { atLeast } from '@shared/modules';
import { layoutPlans } from '@shared/schema/layout';
import { socketWireCode, type FloorLink, type FloorLinks } from '@shared/signal-floor-links';
import { hasScope } from '../../access/middleware';
import type { Principal } from '../../access/permissions';
import { getDb } from '../../db';
import type { RackView } from './racks';

type FloorContext = Pick<RackView, 'id' | 'version' | 'viewingVersion' | 'locked' | 'wiring'> & {
  project: Pick<RackView['project'], 'coreProjectId'>;
  job: { id: string } | null;
};

/**
 * Floor Plans and Projects have separate device IDs. Only an exact, unique wire
 * code on a live plan for THIS job can bridge the two. Keep this optional data
 * on the authorized response, never on the saved wiring or its revision.
 */
export async function floorLinksFor(view: FloorContext, principal?: Principal): Promise<FloorLinks | undefined> {
  const jobId = view.project.coreProjectId;
  if (!jobId || jobId !== view.job?.id || view.locked || view.version !== view.viewingVersion) return;
  if (!principal || principal.via === 'device' ||
      !['rackbuilder', 'layout'].every(key => atLeast(principal.access[key] ?? 'none', 'view') && hasScope(principal, key, 'view'))) return;

  const codes = new Set<string>();
  for (const cable of view.wiring.signals?.links ?? []) {
    if (!cable.issue && cable.label?.trim()) codes.add(cable.label.trim());
  }
  for (const panel of view.wiring.panels) for (const socket of panel.sockets) {
    const code = socketWireCode(socket);
    if (code) codes.add(code);
  }
  if (!codes.size) return;

  // Filter before transferring drawing data. A duplicated design can retain
  // the original wire codes, so checking only the newest plan isn't enough.
  const requested = JSON.stringify(Object.fromEntries(Array.from(codes, code => [code, true])));
  const plans = await getDb().select({
    id: layoutPlans.id, name: layoutPlans.name, version: layoutPlans.version, doc: layoutPlans.doc,
  }).from(layoutPlans).where(and(
    eq(layoutPlans.coreProjectId, jobId), isNull(layoutPlans.deletedAt), eq(layoutPlans.status, 'current'),
    sql`exists (select from jsonb_array_elements(${layoutPlans.doc}->'devices') as symbol
                where ${requested}::jsonb ? (symbol->>'wireLabel'))`,
  ));

  const matches = new Map<string, FloorLink | null>();
  for (const plan of plans) for (const device of plan.doc.devices) {
    const code = device.wireLabel;
    if (!code || !codes.has(code)) continue;
    const floor = plan.doc.floors.find(f => f.id === device.floorId);
    if (!floor || matches.has(code)) {
      matches.set(code, null);
      continue;
    }
    const room = roomOf(device, plan.doc.rooms);
    const query = new URLSearchParams({ device:device.id, rack:view.id, version:String(plan.version) });
    matches.set(code, {
      planId: plan.id, planVersion: plan.version, planName: plan.name,
      deviceId: device.id, deviceName: device.label?.trim() || DEVICE_MAP[device.type]?.name || 'Device',
      floorId: floor.id, floorName: floor.name, roomId: room?.id ?? null, roomName: room?.name ?? null,
      wireLabel: code, href: '/layout/plans/' + plan.id + '?' + query,
    });
  }
  const unique = [...matches].filter((pair): pair is [string, FloorLink] => pair[1] !== null);
  return unique.length ? Object.fromEntries(unique) : undefined;
}
