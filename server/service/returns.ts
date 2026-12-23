import type { Request } from 'express';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { serviceTickets, siteEquipment, type ServiceTicket } from '@shared/schema';
import { runsService, worksTickets } from '@shared/service';
import type { ServiceReturn } from '@shared/service-guide';
import { currentPrincipal, hasScope } from '../access/middleware';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../lib/http';
import { localDate } from '../lifecycle/store';
import { checkNotes } from './operations';

const fields = { equipmentId: z.uuid(), expectedUpdatedAt: z.string().min(1).max(60) };
export const returnDelivery = z.object({ ...fields, action: z.literal('delivered'), on: z.iso.date() }).strict();
export const returnAction = z.discriminatedUnion('action', [
  z.object({ equipmentId: z.uuid(), action: z.literal('start') }).strict(),
  returnDelivery,
  z
    .object({
      ...fields,
      action: z.literal('installed'),
      on: z.iso.date(),
      name: z.string().trim().min(1).max(200),
      model: z.string().trim().min(1).max(200),
      serial: z.string().trim().min(1).max(200),
      location: z.string().trim().min(1).max(200),
      warrantyUntil: z.iso.date().optional(),
    })
    .strict(),
  z
    .object({ ...fields, action: z.literal('retested'), on: z.iso.date(), evidence: z.string().trim().min(6).max(300) })
    .strict(),
  z
    .object({ ...fields, action: z.literal('credit'), credit: z.enum(['pending', 'not_required', 'received']) })
    .strict(),
]);

export async function returnsFor(db: Db, ticketId: string) {
  const result = await db.execute(sql`select r.equipment_id "equipmentId",e.name as original,e.serial,
    r.replacement_id "replacementId",n.name replacement,n.serial "replacementSerial",
    r.delivered_on::text "deliveredOn",r.installed_on::text "installedOn",r.retested_on::text "retestedOn",
    r.credit,r.updated_at::text "updatedAt"
    from core.service_returns r join core.site_equipment e on e.id=r.equipment_id
    left join core.site_equipment n on n.id=r.replacement_id
    where r.ticket_id=${ticketId} order by e.name,r.equipment_id`);
  return result.rows as ServiceReturn[];
}

export async function checkTicketContinuity(db: Db, t: ServiceTicket, changes: Partial<ServiceTicket>) {
  const next = { ...t, ...changes };
  const cases = await returnsFor(db, t.id);
  if (cases.length && (next.siteId !== t.siteId || next.customerId !== t.customerId || next.jobId !== t.jobId))
    throw conflict('A replacement is linked to this site and ticket. Keep them together.');
  if (cases.length && !next.assignedUserId)
    throw conflict('Keep the return assigned through installation, retest and credit review.');
  if (
    ['resolved', 'closed'].includes(next.status) &&
    (changes.status !== undefined ||
      changes.resolution !== undefined ||
      changes.rmaUrl !== undefined ||
      changes.rmaNote !== undefined)
  ) {
    const outcome = next.resolution?.trim();
    if (
      !outcome ||
      /\b(no answer|could not reach|left (a )?(voicemail|message)|pending (installation|retest))\b/i.test(outcome) ||
      /^(?:call(?:ed)?(?: the)?(?: client| customer)?|voicemail|left (?:a )?(?:message|voicemail)|no answer|delivered|logged)[.! ]*$/i.test(
        outcome,
      )
    )
      throw conflict('Record what fixed the issue before closing this ticket. A call alone is still open.');
    if (
      (!cases.length && (next.rmaUrl || next.rmaNote)) ||
      cases.some((r) => !r.installedOn || !r.retestedOn || ['review', 'pending'].includes(r.credit))
    )
      throw conflict('Confirm installation, retest and the credit status for each return before closing.');
  }
}

export async function recordReturn(db: Db, req: Request, ticketId: string, input: z.infer<typeof returnAction>) {
  const p = currentPrincipal(req);
  if (
    !worksTickets(p) ||
    !hasScope(p, 'service', 'edit') ||
    p.via === 'device' ||
    (p.via === 'token' && !['start', 'delivered'].includes(input.action)) ||
    (input.action === 'credit' && !runsService(p))
  )
    throw forbidden();
  if ('on' in input && input.on > localDate()) throw badRequest('Record completed work, using its actual date.');
  checkNotes(...Object.values(input));
  return db.transaction(async (tx) => {
    const [t] = await tx.select().from(serviceTickets).where(eq(serviceTickets.id, ticketId)).for('update');
    if (!t) throw notFound('Ticket not found.');
    if (!t.siteId || !t.assignedUserId || ['resolved', 'closed'].includes(t.status))
      throw conflict('Choose the property and assign this open ticket first.');
    const [old] = await tx
      .select()
      .from(siteEquipment)
      .where(and(eq(siteEquipment.id, input.equipmentId), eq(siteEquipment.siteId, t.siteId)))
      .for('update');
    if (!old || (old.jobId && t.jobId && old.jobId !== t.jobId))
      throw badRequest('Select a device from this ticket’s site and project.');
    const current = (await returnsFor(tx, ticketId)).find((r) => r.equipmentId === old.id);
    const where = sql`where ticket_id=${ticketId} and equipment_id=${old.id}`;
    let summary = '';
    if (input.action === 'start') {
      if (current) return current;
      if (old.removedAt || !old.sourceCurrent || old.quantity !== 1)
        throw conflict('Select one installed unit. Sync the register first.');
      const out = await tx.execute(sql`insert into core.service_returns(ticket_id,equipment_id)
        values(${ticketId},${old.id}) on conflict do nothing returning equipment_id`);
      if (!out.rowCount) throw conflict('This unit already has a return on another ticket.');
      summary = 'Return opened';
    } else {
      if (!current) throw notFound('No such return on this ticket.');
      if (current.updatedAt !== input.expectedUpdatedAt)
        throw conflict('This return changed. Check the latest status before continuing.');
      const update = sql`update core.service_returns set updated_at=clock_timestamp(),`;
      if (input.action === 'delivered') {
        if (current.deliveredOn) throw conflict('Delivery is already recorded.');
        await tx.execute(sql`${update} delivered_on=${input.on} ${where}`);
        summary = 'Replacement delivered · installation still open';
      } else if (input.action === 'installed') {
        if (
          old.removedAt ||
          !old.sourceCurrent ||
          !current.deliveredOn ||
          current.deliveredOn > input.on ||
          current.installedOn
        )
          throw conflict('Record delivery before installation. Check the existing replacement.');
        if (input.warrantyUntil && input.warrantyUntil < input.on)
          throw badRequest('Check the replacement warranty date.');
        if (
          (
            await tx.execute(sql`select 1 from core.site_equipment where site_id=${t.siteId}
          and removed_at is null and lower(serial)=lower(${input.serial})`)
          ).rowCount
        )
          throw conflict('Check the replacement serial. It is already installed.');
        await tx
          .update(siteEquipment)
          .set({ removedAt: new Date(), updatedAt: new Date() })
          .where(eq(siteEquipment.id, old.id));
        const [next] = await tx
          .insert(siteEquipment)
          .values({
            replacesId: old.id,
            siteId: t.siteId,
            jobId: old.jobId,
            name: input.name,
            model: input.model,
            serial: input.serial,
            location: input.location,
            installedOn: input.on,
            warrantyUntil: input.warrantyUntil,
            fieldReviewed: true,
          })
          .returning();
        await tx.execute(sql`${update} installed_on=${input.on},replacement_id=${next!.id} ${where}`);
        summary = 'Replacement installed · retest required';
      } else if (input.action === 'retested') {
        if (!current.installedOn || current.installedOn > input.on || current.retestedOn)
          throw conflict('Confirm installation and verify the test date.');
        await tx.execute(sql`${update} retested_on=${input.on} ${where}`);
        summary = 'Retest passed · ' + input.evidence;
      } else {
        await tx.execute(sql`${update} credit=${input.credit} ${where}`);
        summary = 'Credit review · ' + input.credit.replace('_', ' ');
      }
    }
    await tx.execute(sql`insert into core.service_interactions(ticket_id,channel,body,visible,actor)
      values(${ticketId},'other',${old.name + ' · ' + summary},false,${p.name})`);
    await tx.execute(sql`update core.service_tickets set updated_at=clock_timestamp() where id=${ticketId}`);
    await audit(tx, req, {
      module: 'service',
      action: 'return.' + input.action,
      entity: 'service_ticket',
      entityId: ticketId,
      after: { equipmentId: old.id },
    });
    return (await returnsFor(tx, ticketId)).find((r) => r.equipmentId === old.id)!;
  });
}
