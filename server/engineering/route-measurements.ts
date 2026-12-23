import { randomUUID } from 'node:crypto';
import { and, desc, eq, like, sql } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { auditLog } from '@shared/schema';
import { engineeringTests as tests } from '@shared/schema/engineering-tests';
import type { QuoteContent } from '@shared/proposals/schemas';
import { loadPrincipal, type Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { PROTECH_TENANT } from '../proposals/services/tenants';
import { addTest, basis, kit } from './bench-sync';
import { quoteContext } from './design-holds';
import { wireRuns } from './wire-routes';

export const routeSteps = [
  {
    action: 'Measure the actual route from the closet or source to each endpoint.',
    expected: 'Record both ends and the measured length with units for each run.',
  },
  {
    action: 'Check the cable and installation work.',
    expected: 'Record wire type, access, connectors, labeling, testing and labor.',
  },
];
export const routeTitle = (room: string, name: string) =>
  ('Measure cable route · ' + room + ' · ' + name).slice(0, 160);
const auto = 'route:auto:';

// Evidence validation uses the endpoint quantity, never a spool count or
// per-foot material quantity. Keep the endpoint first regardless of BOM order.
export function routeEquipment(
  ctx: ReturnType<typeof quoteContext>,
  endpoint: string,
  cableIds: string[] = [],
) {
  return kit(ctx, [endpoint, ...cableIds]).sort(
    (a, b) => Number(b.id === endpoint) - Number(a.id === endpoint),
  );
}

// Called only inside authorized native proposal writes and local Engineering
// saves. Reuse the ordinary bench record, its installer assignment and history.
export async function syncRouteMeasurements(
  tx: Db,
  principal: Pick<Principal, 'userId' | 'via'>,
  quoteId: string,
  quoteRevision: number,
  saved?: QuoteContent,
) {
  if (principal.via === 'device' || !z.uuid().safeParse(principal.userId).success) return;
  const content =
    saved ??
    (
      await tx.execute<{ content: QuoteContent }>(sql`
    select core.engineering_quote_content(q.id) as content from proposals.quotes q
    where q.id=${quoteId} and q.tenant_id=${PROTECH_TENANT} and q.rev=${quoteRevision}
    and q.status in ('open','accepted') and q.source is distinct from 'dtools' for share`)
    ).rows[0]?.content;
  if (!content) return;
  const runs = wireRuns(content);
  const prior = await tx
    .select()
    .from(tests)
    .where(and(eq(tests.quoteId, quoteId), like(tests.findingId, 'route:%')))
    .orderBy(desc(tests.updatedAt))
    .for('update');
  if (!runs.length && !prior.length) return;
  const actor = await loadPrincipal(tx, principal.userId, principal.via);
  if (!actor || !atLeast(actor.access.proposals, 'edit')) return;
  const record = (id: string, lineId: string, action: string) =>
    tx.insert(auditLog).values({
      actorUserId: actor.userId,
      actorKind: principal.via === 'token' ? 'bot' : 'user',
      actorLabel: actor.name,
      module: 'proposals',
      action: 'engineering.route.' + action,
      entity: 'bench',
      entityId: id,
      after: { quoteId, quoteRevision, lineId, automatic: true },
    });
  const ctx = quoteContext(content, quoteId);
  for (const { endpoint, room, cableIds, fixed } of runs) {
    const findingId = auto + endpoint.id;
    const current = prior.find((t) => t.equipment[0]?.id === endpoint.id);
    // A deliberately assigned critical measurement still controls presentation.
    const critical = current && current.findingId !== findingId ? current.critical : fixed;
    const equipment = routeEquipment(ctx, endpoint.id, cableIds);
    const title = routeTitle(room, endpoint.name);
    if (!current) {
      const task = await addTest(
        tx,
        { quoteId, quoteRevision },
        actor.userId,
        fixed,
        title,
        equipment,
        routeSteps,
        findingId,
      );
      if (task) await record(task.id, endpoint.id, 'create');
      continue;
    }
    const [{ snapshot }] = (
      await tx.execute<{ snapshot: string }>(sql`select ${basis(quoteId, equipment)} snapshot`)
    ).rows;
    if (snapshot === current.basis && current.critical === critical && current.assignee) continue;
    // Changing a run reopens that same item. Keep the installer and the old
    // observations for the audit trail. A price-only change preserves proof.
    const changed = snapshot !== current.basis;
    await tx
      .update(tests)
      .set({
        quoteRev: quoteRevision,
        basis: snapshot,
        critical,
        title,
        equipment,
        testKey: sha256(JSON.stringify([snapshot, title, routeSteps, equipment, critical])),
        assignee: current.assignee ?? actor.userId,
        revision: randomUUID(),
        updatedAt: new Date(),
        ...(changed ? { outcome: null, resolutionBasis: null } : {}),
        history: [
          ...current.history,
          {
            actor: actor.userId,
            at: new Date().toISOString(),
            action: changed ? 'Route changed' : 'Measurement updated',
          },
        ],
      })
      .where(eq(tests.id, current.id));
    await record(current.id, endpoint.id, 'update');
  }
  // Withdraw only untouched generated tasks when the run is removed. Never
  // delete a person's evidence, an assigned manual test or a sourcing record.
  for (const task of prior) {
    if (
      task.findingId !== auto + task.equipment[0]?.id ||
      task.history.length ||
      task.outcome ||
      task.orders.length ||
      task.units.length
    )
      continue;
    const lineId = task.findingId.slice(auto.length);
    if (runs.some((r) => r.endpoint.id === lineId)) continue;
    await tx.delete(tests).where(eq(tests.id, task.id));
    await record(task.id, lineId, 'withdraw');
  }
}
