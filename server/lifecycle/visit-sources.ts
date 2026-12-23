import { sql } from 'drizzle-orm';
import { fieldPrivate, type FieldRoom, type MaterialProof } from '@shared/field-visits';
import type { FieldVisitRow } from '@shared/schema/field-visits';
import { atLeast } from '@shared/modules';
import { productCheckHold } from '@shared/product-checks';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import type { Db } from '../db';
import { sha256 } from '../lib/crypto';
import { fulfillmentDeposit, fulfillmentEvidence } from '../purchasing/fulfillment';
import { kickoffProof } from './kickoff';
import { jobLines } from './readiness';

export const keyFor = (...parts: unknown[]) => sha256(JSON.stringify(parts));
export const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
const safe = (value: string) =>
  fieldPrivate.test(value) ? 'Private details withheld. Ask the project manager.' : value;
const unique = (values: string[]) => [...new Set(values.map((v) => v.trim()).filter(Boolean))];

// Do not infer an address from another property belonging to the same customer.
async function site(db: Db, jobId: string) {
  const [row] = (
    await db.execute<{
      name: string;
      propertyId: string | null;
      customerId: string | null;
      address: string | null;
    }>(sql`
    select p.name,p.property_id as "propertyId",p.customer_id as "customerId",a.address
    from core.projects p left join intake.job_sites a on a.job_id=p.id and a.property_id=p.property_id
    where p.id=${jobId}`)
  ).rows;
  return row!;
}

async function people(db: Db) {
  const { rows } = await db.execute<{ id: string; name: string; manager: boolean }>(sql`
    select u.id,u.name,r.is_admin or coalesce(o.level,p.level)='manage' as manager
    from core.users u join core.roles r on r.id=u.role_id
    left join core.role_permissions p on p.role_id=u.role_id and p.module='projects'
    left join core.user_permission_overrides o on o.user_id=u.id and o.module='projects'
    left join core.role_permissions c on c.role_id=u.role_id and c.module='crm'
    left join core.user_permission_overrides a on a.user_id=u.id and a.module='crm'
    where u.is_active and (u.auth_method is null or u.invite_accepted_at is not null)
      and (r.is_admin or (coalesce(o.level,p.level) in ('edit','manage') and coalesce(a.level,c.level)<>'none'))
    order by u.name,u.id`);
  return rows;
}

// Keep tests scoped to the equipment involved. Unmapped equipment without
// a location is ambiguous; it cannot be dismissed as unrelated.
async function pendingTests(db: Db, jobId: string) {
  const { rows } = await db.execute<{ title: string; itemId: string | null; room: string | null }>(sql`
    select distinct t.title,l.item_id as "itemId",equipment.item->>'location' as room
    from core.engineering_pending_tests t
    join core.engineering_job_tests j on j.id=t.id
    left join lateral jsonb_array_elements(t.equipment) equipment(item) on true
    left join core.engineering_material_links l on l.quote_id=t.quote_id and l.line_id=equipment.item->>'id'
    where j.job_id=${jobId}`);
  return rows;
}

// Only return paths the caller could open in the original module. Keep
// private query credentials and absolute URLs out of briefings and MCP.
function allowedDrawing(href: string, p?: Principal) {
  if (!p || !/^\/(?![\/\\])/.test(href) || /[\\\r\n]|(?:token|key|sig|secret|auth|password)=/i.test(href)) return false;
  const path = new URL(href, 'https://local.invalid').pathname;
  const module = path.startsWith('/rack-builder/')
    ? 'rackbuilder'
    : /^\/(?:layout|floor-plans)(?:\/|$)/.test(path)
      ? 'layout'
      : /^\/(?:jobs|api\/projects|projects)(?:\/|$)/.test(path)
        ? 'projects'
        : undefined;
  return !!module && atLeast(p.access[module] ?? 'none', 'view') && hasScope(p, module, 'view');
}

export async function visitSources(db: Db, jobId: string, p?: Principal) {
  // Writes use a single transaction connection. Never issue overlapping
  // queries on the same pg client while a release is being checked.
  const job = await site(db, jobId);
  const crew = await people(db);
  const kickoff = await kickoffProof(db, jobId);
  const { rows } = await jobLines(db, jobId);
  const deposit = await fulfillmentDeposit(db, jobId);
  const tests = await pendingTests(db, jobId);
  const items = rows
    .filter((line) => Number(line.qty_required) > 0)
    .map((line) => ({
      id: String(line.id),
      name: safe(String(line.item_name || line.model_part_sku || 'Equipment')),
      quantity: Number(line.qty_required),
      room: String(line.location || 'Project work'),
      model: String(line.model_part_sku || ''),
      eta: line.estimated_arrival_date ? String(line.estimated_arrival_date) : null,
    }));
  const evidence = await fulfillmentEvidence(
    db,
    items.map((i) => i.id),
  );
  const rooms: FieldRoom[] = [];
  const signedRooms = kickoff?.rooms ?? [];
  // Evidence requirements belong to the accepted scope. A caller without
  // Rack Builder access must meet the same checks, without seeing its links.
  const rackRooms = new Set(
    signedRooms.filter((r) => r.drawings.some((d) => d.href.startsWith('/rack-builder/racks/'))).map((r) => r.key),
  );
  // Legacy lists can support a tentative plan. A stale checklist, a project
  // stage and an empty engineering response are never an accepted package.
  const candidates = signedRooms.length
    ? signedRooms
    : unique(items.length ? items.map((i) => i.room) : ['Project work']).map((room) => ({
        room,
        key: 'list-' + keyFor(normalize(room)),
        fingerprint: 'unreviewed',
        accepted: false,
        blockers: ['Review and accept the signed room package at kickoff.'],
        pmUserId: null,
        itemIds: items.filter((line) => normalize(line.room) === normalize(room)).map((line) => line.id),
        promises: [],
        tests: [],
        instructions: [],
        drawings: [],
      }));
  for (const source of candidates) {
    const included = items.filter((i) => source.itemIds.includes(i.id));
    const blockers = source.blockers.map(safe);
    if (!source.accepted && !blockers.length) blockers.push('The project manager must accept this room at kickoff.');
    const pmUserId = source.pmUserId ?? kickoff?.pmUserId ?? null;
    if (source.accepted && !crew.some((p) => p.manager && p.id === pmUserId))
      blockers.push('Assign an active quality lead at kickoff.');
    if (source.itemIds.some((id) => !included.some((line) => line.id === id)))
      blockers.push('Reconcile the signed room with the current equipment list.');
    if (job.propertyId && !job.address) blockers.push('Verify the property belongs to this client.');
    rooms.push({
      key: source.key,
      room: safe(source.room),
      accepted: source.accepted,
      pmUserId,
      blockers,
      fingerprint: keyFor(
        source.key,
        job.propertyId,
        job.customerId,
        source.fingerprint,
        pmUserId,
        included
          .map((i) => [i.id, i.model, i.name, i.quantity, i.room])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ),
      items: included.map(({ id, name, quantity }) => ({ id, name, quantity })),
      instructions: source.instructions.map(safe),
      promises: unique(source.promises.map(safe)),
      drawings: source.drawings
        .filter((d) => allowedDrawing(d.href, p))
        .map((d) => ({ name: safe(d.name), href: d.href })),
      tests: unique((source.tests.length ? source.tests : source.promises).filter((text) => !fieldPrivate.test(text))),
    });
  }
  // A room brief on My Day must not restore a route withheld by Kickoff.
  if (kickoff?.siteHeld) job.address = null;
  return { job, crew, rooms, deposit, evidence, items, tests, rackRooms };
}

export type Sources = Awaited<ReturnType<typeof visitSources>>;
export const commissioning = (row: FieldVisitRow) => row.phase === 'commissioning' || row.plan.commission;

export function visitMaterials(row: FieldVisitRow, room: FieldRoom | undefined, s: Sources) {
  const needs = new Map(row.plan.materials.map((line) => [line.itemId, line.quantity]));
  // A test of the whole room needs every installed dependency, including
  // equipment brought on an earlier day. An ordinary pull uses only its lines.
  if (commissioning(row)) for (const item of room?.items ?? []) needs.set(item.id, item.quantity);
  const lines: MaterialProof[] = [];
  const installations: string[] = [];
  const units: string[] = [];
  for (const [id, needed] of needs) {
    const item = s.items.find((i) => i.id === id);
    const inventory = s.evidence.get(id);
    const sameRoom = inventory?.rooms.filter((allocation) => normalize(allocation.room) === normalize(row.room)) ?? [];
    const matching = sameRoom.filter(
      (allocation) => allocation.phase === row.phase && (!allocation.visitId || allocation.visitId === row.id),
    );
    const allocation = matching.find((a) => a.visitId === row.id) ?? (matching.length === 1 ? matching[0] : undefined);
    // A legacy whole-line count does not identify a physical unit in this
    // room. Preserve it in the job summary, never as a commissioning record.
    const installed = Math.min(
      inventory?.installed ?? 0,
      sameRoom.reduce((sum, a) => sum + a.installed, 0),
    );
    installations.push(
      keyFor(
        id,
        needed,
        installed,
        sameRoom
          .filter((a) => a.installed > 0)
          .map((a) => keyFor(a.installVersion, a.installed))
          .sort(),
      ),
    );
    const assigned = allocation ? [allocation] : sameRoom.filter((a) => a.installed > 0);
    const versions = assigned
      .map((a) => a.unitVersion)
      .filter(Boolean)
      .sort();
    if (versions.length && versions.length === assigned.length) units.push(keyFor(id, needed, versions));
    // Job totals can include another room’s receiver and stock. Keep a
    // courier attached to its own allocation only until that delivery arrives.
    const counts = allocation ?? (!inventory?.rooms.length ? inventory : undefined);
    const received = Math.max(installed, counts?.received ?? 0);
    const pendingTest = assigned.reduce((sum, a) => sum + a.pendingTest, 0);
    const priorHold = assigned.find((a) => a.hold)?.hold ?? counts?.hold;
    const eta = received < needed ? (counts?.eta ?? item?.eta ?? null) : null;
    const courier = received < needed ? (allocation?.courier ?? null) : null;
    let hold: string | null = null;
    if (!item || !room?.items.some((i) => i.id === id) || item.quantity < needed)
      hold = 'Review the changed equipment list.';
    else if (priorHold) hold = safe(priorHold);
    else if (pendingTest > 0) hold = 'Finish the physical bench test.';
    else if (installed < needed) {
      if (!allocation || allocation.required < needed) hold = 'Allocate units to this room and visit.';
      else if (allocation.usable < needed) hold = 'Verify receipt and condition.';
      else if (allocation.staged < needed) hold = 'Finish staging for this room.';
    }
    if (row.phase === 'commissioning' && installed < needed) hold = 'Verify installation in this room before testing.';
    // This check follows a required line even before allocation or in a later phase.
    if (inventory?.hold === productCheckHold) hold = productCheckHold;
    lines.push({
      id,
      name: item?.name ?? 'Missing equipment',
      needed,
      installed,
      reserved: counts?.reserved ?? 0,
      received,
      usable: Math.max(installed, counts?.usable ?? 0),
      staged: allocation?.staged ?? 0,
      loaded: allocation?.loaded ?? 0,
      damaged: counts?.damaged ?? 0,
      pendingTest,
      benchPassed:
        allocation?.benchPassed ?? assigned.reduce((sum, a) => sum + Math.min(a.installed, a.benchPassed), 0),
      status: safe(counts?.supplierStatus ?? inventory?.supplierStatus ?? '') || null,
      eta,
      courier: courier
        ? { receiver: safe(courier.receiver), fallback: safe(courier.fallback), eta: courier.eta }
        : null,
      hold,
      onSite: installed >= needed || (allocation?.loaded ?? 0) >= needed,
    });
  }
  const unresolved = s.tests.filter((t) =>
    t.itemId && s.items.some((i) => i.id === t.itemId)
      ? needs.has(t.itemId)
      : !t.room || normalize(t.room) === normalize(row.room),
  );
  const engineering = unique(unresolved.map((t) => 'Engineering · ' + safe(t.title) + ' · finish the test.'));
  const unitBasis = units.length === lines.length && lines.length ? keyFor(...units.sort()) : null;
  return { lines, engineering, installationBasis: keyFor(...installations.sort()), unitBasis };
}

// Evidence stays in Photos. Check the private original, filing, media type
// and capture day when recording a link, and again when evaluating it.
export async function photoProof(db: Db, jobId: string, ids: string[]) {
  const result = new Map<string, { day: string; video: boolean }>();
  if (!ids.length) return result;
  const { rows } = await db.execute<{ id: string; day: string; video: boolean }>(sql`
    select p.id,(p.taken_at at time zone 'America/New_York')::date::text as "day",f.content_type like 'video/%' video
    from core.photos p join core.files f on f.id=p.original_file_id
    join core.projects j on j.id=p.job_id and j.customer_id is not distinct from p.customer_id
    where p.job_id=${jobId} and p.deleted_at is null and f.module='photos' and f.size>0
      and (f.content_type like 'image/%' or f.content_type in ('video/mp4','video/webm'))
      and p.id in (${sql.join(
        [...new Set(ids)].map((id) => sql`${id}::uuid`),
        sql`,`,
      )})`);
  for (const r of rows) result.set(r.id, r);
  return result;
}
