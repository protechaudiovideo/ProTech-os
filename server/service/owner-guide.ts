import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { atLeast } from '@shared/modules';
import { productCheckHold } from '@shared/product-checks';
import { runsJobs } from '@shared/lifecycle';
import { planTier, runsService } from '@shared/service';
import { guideTopic, guideTopicKeys, guideTopics, type GuideStatus, type OwnerGuide } from '@shared/service-guide';
import type { ClientPortal } from '@shared/schema';
import { currentPrincipal, hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { audit } from '../core/audit';
import type { Db } from '../db';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/http';
import { localDate } from '../lifecycle/store';
import { guideLabel, guideUrl, publicGuideLink, reference } from './guide-safety';
import { currentSiteProof } from '../money/handover-proof';
import {
  ensureSiteForJob,
  handoverAtProperty,
  supportAtProperty,
  installationSource,
  installedLines,
  installedQuantity,
  registeredSiteMatch,
  syncRegisterFromJob,
} from './sites';

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null || v === '' ? null : String(v));

/** Invoked in the handover transaction. A missing/ambiguous property is an explicit
 * service hold, independent of training, payment and the service plan decision. */
export async function prepareServiceHandover(db: Db, jobId: string, userId: string | null) {
  try {
    return await db.transaction(async (tx) => {
      const site = await ensureSiteForJob(tx, jobId, userId);
      const { added } = await syncRegisterFromJob(tx, jobId, site.id);
      const by = (await tx.execute(sql`select name from core.users where id=${userId}`)).rows[0];
      const register = {
        siteId: site.id,
        byId: userId,
        byName: by?.name ?? 'Handover',
        at: new Date().toISOString(),
        added,
      };
      await tx.execute(sql`insert into core.job_closeout(job_id,register_synced) values(${jobId},${JSON.stringify(register)}::jsonb)
        on conflict(job_id) do update set register_synced=excluded.register_synced,updated_at=now()`);
      await audit(tx, null, {
        module: 'service',
        action: 'site.handover_synced',
        entity: 'service_site',
        entityId: site.id,
        after: { jobId, userId, added },
      });
      return { siteId: site.id, hold: null };
    });
  } catch (e) {
    if (e instanceof HttpError && [404, 409].includes(e.status)) return { siteId: null, hold: e.message };
    throw e;
  }
}

export const mayReadGuide = (p: Principal) =>
  runsJobs(p) &&
  runsService(p) &&
  p.via !== 'device' &&
  atLeast(p.access.crm ?? 'none', 'view') &&
  ['projects', 'service', 'crm'].every((key) => hasScope(p, key, 'view'));

const phone = z
  .string()
  .trim()
  .regex(/^\+?[\d. ()-]+$/)
  .transform((s) => s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''))
  .pipe(z.string().regex(/^[2-9]\d{2}[2-9]\d{6}$/, 'Check the full 10-digit support number.'));
export const providerVerification = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('verify'),
      phone,
      requestUrl: guideUrl.nullable(),
      sourceRef: reference,
      verifiedOn: z.iso.date(),
      validThrough: z.iso.date(),
      confirmed24Hours: z.literal(true),
      expectedId: z.uuid().nullable(),
    })
    .strict(),
  z.object({ action: z.literal('withdraw'), expectedId: z.uuid() }).strict(),
]);

export async function verifyProvider(db: Db, req: Request, data: z.infer<typeof providerVerification>) {
  const p = currentPrincipal(req);
  if (!runsService(p) || p.via !== 'session') throw forbidden();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('core.service_support_contacts'))`);
    const [current] = (
      await tx.execute(sql`select id from core.service_support_contacts where revoked_at is null for update`)
    ).rows;
    if ((current?.id ?? null) !== data.expectedId)
      throw conflict('Support details changed. Review them before saving.');
    if (current)
      await tx.execute(sql`update core.service_support_contacts set revoked_at=now() where id=${data.expectedId}`);
    let id: string | null = null;
    if (data.action === 'verify') {
      if (data.verifiedOn > localDate() || data.validThrough < localDate())
        throw badRequest('Verify the current contact and review date.');
      const [row] = (
        await tx.execute(sql`insert into core.service_support_contacts(phone,request_url,source_ref,verified_on,valid_through,verified_by)
        values(${data.phone},${data.requestUrl},${data.sourceRef},${data.verifiedOn},${data.validThrough},${p.userId}) returning id`)
      ).rows;
      id = String(row!.id);
    }
    await audit(tx, req, {
      module: 'service',
      action: 'support_contact.' + data.action,
      entity: 'support_contact',
      entityId: id ?? data.expectedId!,
      after: { previous: data.expectedId },
    });
    return { id };
  });
}

// Fetch only attributes eligible for customer output. Keep notes, serials, costs,
// credentials, links to private systems, configuration and raw plan terms out.
async function guideEquipment(db: Db, jobId: string, siteId: string | null) {
  const installed = await installedLines(db, jobId);
  // Filter the original source before resolving successor units. A service
  // replacement has no direct materials ID and must inherit the same hold.
  const productCheckOpen = installed.some((line) => line.product_check_open);
  if (!siteId) return { equipment: [], ids: [], mismatch: false, productCheckOpen };
  const counts = new Map(
    installed.filter((line) => !line.product_check_open)
      .map((line) => [installationSource(line.id, line.custody_id), installedQuantity(line)]),
  );
  const rows = (
    await db.execute(sql`with recursive units as (
      select id,source_item_id,custody_id,coalesce(custody_unit,source_unit) source_unit from core.site_equipment
        where job_id=${jobId} and site_id=${siteId} and (source_item_id is not null or (replaces_id is null and installed_on<=${localDate()}))
      union all
      select n.id,u.source_item_id,u.custody_id,u.source_unit from units u join core.site_equipment n on n.replaces_id=u.id
        where n.site_id=${siteId} and n.job_id=${jobId} and n.source_item_id is null
    ) select e.id,e.name,e.brand,e.model,e.location,e.warranty_until::text,e.manual_url,e.guide_topic,e.quantity,
      u.source_item_id,u.custody_id,u.source_unit
      from units u join core.site_equipment e on e.id=u.id where e.source_current and e.removed_at is null
      order by e.location nulls last,e.name,u.source_item_id,u.source_unit,e.id`)
  ).rows;
  const devices = rows.filter(
    (e) =>
      (!e.source_item_id ||
        Number(e.source_unit) <= (counts.get(installationSource(e.source_item_id, e.custody_id)) ?? 0)) &&
      e.quantity === 1,
  );
  const equipment: OwnerGuide['equipment'] = devices.map((e) => ({
    name: guideLabel(e.name) ?? 'Installed equipment',
    model: [guideLabel(e.brand), guideLabel(e.model)].filter(Boolean).join(' ') || null,
    location: guideLabel(e.location) ?? 'Other equipment',
    warrantyUntil: str(e.warranty_until),
    manualUrl: publicGuideLink(e.manual_url),
    topic: guideTopic(str(e.guide_topic)),
  }));
  return {
    equipment,
    productCheckOpen,
    ids: devices.map((e) => e.id),
    mismatch: devices.filter((e) => e.source_item_id).length !== Array.from(counts.values()).reduce((a, b) => a + b, 0),
  };
}

async function guideData(db: Db, jobId: string) {
  const today = localDate();
  const [r] = (
    await db.execute(sql`select j.customer_id,j.property_id,c.display_name,s.id site_id,
    case when ${currentSiteProof('training')} then h.trained_on::text end trained_on,
    case when ${handoverAtProperty} then h.handover_on::text end handover_on,
    case when ${supportAtProperty} then h.support_owner end support_owner,
    case when ${supportAtProperty} then h.support_on::text end support_on,jc.plan_decision->>'decision' decision,
    sc.id contact_id,sc.phone,sc.request_url,sc.source_ref,sc.verified_on::text,sc.valid_through::text,verifier.name verified_by,
    g.demonstrated_on::text,g.topics,g.received_on::text,g.received_version,g.approved_version,g.approved_portal_id,g.updated_at::text revision,
    cp.id portal_id,
    exists(select 1 from purchasing.product_checks pc
      join projects.items i on i.id=pc.item_id
      join projects.projects p on p.id=i.project_id and p.core_project_id=j.id
      where pc.resolved_at is null) has_equipment_hold,
    (exists(select 1 from core.service_plans p where p.site_id=s.id and p.customer_id=j.customer_id and p.status='active')
      or exists(select 1 from core.service_contracts x where x.site_id=s.id and x.customer_id=j.customer_id and x.family='support'
        and x.acceptance='accepted' and x.cancellation not in ('cancelled','withdrawn'))) enrolled,
    a.tier,a.through,a.id agreement_id
    from core.projects j left join core.customers c on c.id=j.customer_id and c.removed_at is null and c.merged_into_id is null
    left join core.job_handovers h on h.job_id=j.id
    left join core.job_closeout jc on jc.job_id=j.id
    left join core.service_sites s on s.id::text=jc.register_synced->>'siteId' and s.customer_id=c.id and ${registeredSiteMatch}
    left join core.service_support_contacts sc on sc.revoked_at is null
    left join core.users verifier on verifier.id=sc.verified_by
    left join core.service_guide_reviews g on g.job_id=j.id and g.site_id=s.id
    left join core.client_portals cp on cp.job_id=j.id and cp.customer_id=c.id and cp.revoked_at is null
    left join lateral (select a.id,a.tier,least(a.ends,a.cancel_on-1)::text through from core.service_contracts a
      where a.site_id=s.id and a.customer_id=c.id and a.family='support' and a.acceptance='accepted'
      and a.coverage='active' and a.starts<=${today} and a.ends>=${today}
      and a.cancellation not in ('cancelled','withdrawn') and (a.cancel_on is null or a.cancel_on>${today})
      limit 1) a on true where j.id=${jobId}`)
  ).rows as Row[];
  if (!r) throw notFound('Project not found.');
  const siteId = str(r.site_id),
    portalId = str(r.portal_id);
  const { equipment, ids, mismatch, productCheckOpen: installedHold } = await guideEquipment(db, jobId, siteId);
  // Undoing an incorrect installation changes the count, not the unresolved check.
  const productCheckOpen = r.has_equipment_hold === true || installedHold;
  const declined = r.decision === 'declined';
  const contact =
    r.contact_id &&
    String(r.verified_on) <= today &&
    String(r.valid_through) >= today &&
    phone.safeParse(r.phone).success
      ? { phone: String(r.phone), requestUrl: publicGuideLink(r.request_url), validThrough: String(r.valid_through) }
      : null;
  const demonstrated = (
    r.trained_on && r.demonstrated_on && String(r.demonstrated_on) >= String(r.trained_on) && Array.isArray(r.topics)
      ? r.topics
      : []
  ).filter((t) => guideTopicKeys.includes(t) && equipment.some((e) => e.topic === t));
  const guide: OwnerGuide = {
    customer: guideLabel(r.display_name) ?? 'Your home',
    madeOn: today,
    trainedOn: str(r.trained_on),
    demonstratedOn: demonstrated.length ? str(r.demonstrated_on) : null,
    demonstrated,
    equipment,
    contact,
    coverage:
      !declined && r.agreement_id
        ? { tier: planTier(String(r.tier))?.name ?? 'Support', through: String(r.through) }
        : null,
  };
  const remaining: string[] = [];
  if (!siteId) remaining.push('Confirm the installation property and update the service register.');
  else if (mismatch || (!equipment.length && !productCheckOpen))
    remaining.push('Check installed units against the service register and update it.');
  if (productCheckOpen) remaining.push(productCheckHold);
  if (!contact) remaining.push('Verify ProVision’s 24/7 phone number.');
  if (!r.handover_on) remaining.push('Record client training and usable handover.');
  if (!r.support_on) remaining.push('Assign a support owner and record the handoff.');
  if (equipment.some((e) => !demonstrated.includes(e.topic))) remaining.push('Record what the client demonstrated.');
  const version = createHash('sha256')
    .update(
      JSON.stringify({
        ...guide,
        madeOn: undefined,
        topics: equipment.map((e) => guideTopics[e.topic]),
        jobId,
        siteId,
        portalId,
        ids,
        customerId: r.customer_id,
        propertyId: r.property_id,
        contactId: r.contact_id,
        contractId: r.agreement_id,
        handoverOn: r.handover_on,
      }),
    )
    .digest('hex');
  const visible =
    !!portalId && portalId === r.approved_portal_id && version === r.approved_version && !remaining.length;
  const status: GuideStatus = {
    guide,
    version,
    siteId,
    supportOwner: str(r.support_owner),
    supportOn: str(r.support_on),
    handoverOn: str(r.handover_on),
    enrolled: !!r.enrolled,
    declined,
    remaining,
    ...(productCheckOpen ? { productCheckOpen: true } : {}),
    receivedOn: r.received_version === version ? str(r.received_on) : null,
    portal: !portalId ? 'missing' : visible ? 'visible' : r.approved_version ? 'stale' : 'private',
    revision: str(r.revision),
    contactRevision: str(r.contact_id),
    verification: r.contact_id
      ? { sourceRef: String(r.source_ref), verifiedBy: String(r.verified_by), verifiedOn: String(r.verified_on) }
      : null,
    canVerify: false,
    canEdit: false,
  };
  return { status, portalId, customerId: str(r.customer_id), productCheckOpen };
}

export async function guideStatus(db: Db, p: Principal, jobId: string) {
  if (!mayReadGuide(p)) throw forbidden();
  const { status } = await guideData(db, jobId);
  return { ...status, canVerify: p.via === 'session', canEdit: p.via === 'session' };
}

export async function clientGuide(db: Db, jobId: string) {
  const { status, productCheckOpen } = await guideData(db, jobId);
  if (productCheckOpen) throw conflict(productCheckHold);
  return status.guide;
}

/** Pin approval to the reviewed customer, portal ID, property and content. Replacing
 * the link, expiring coverage or changing equipment hides the old guide immediately. */
export async function portalGuide(db: Db, portal: ClientPortal) {
  if (
    !portal.customerId ||
    portal.revokedAt ||
    !(
      await db.execute(sql`select 1 from core.service_guide_reviews
    where job_id=${portal.jobId} and approved_portal_id=${portal.id} and approved_version is not null`)
    ).rowCount
  )
    return null;
  const { status, portalId, customerId } = await guideData(db, portal.jobId);
  return status.portal === 'visible' && portalId === portal.id && customerId === portal.customerId
    ? status.guide
    : null;
}

const reviewFields = { version: z.string().regex(/^[0-9a-f]{64}$/), revision: z.string().max(60).nullable() };
export const guideReview = z.discriminatedUnion('action', [
  z
    .object({
      ...reviewFields,
      action: z.literal('demonstrated'),
      on: z.iso.date(),
      topics: z.array(z.enum(guideTopicKeys)).min(1).max(guideTopicKeys.length),
    })
    .strict(),
  z.object({ ...reviewFields, action: z.literal('received'), on: z.iso.date() }).strict(),
  z.object({ ...reviewFields, action: z.literal('show'), reviewed: z.literal(true) }).strict(),
  z.object({ ...reviewFields, action: z.literal('hide') }).strict(),
]);

export async function reviewGuide(db: Db, req: Request, jobId: string, input: z.infer<typeof guideReview>) {
  const p = currentPrincipal(req);
  if (!mayReadGuide(p) || p.via !== 'session') throw forbidden();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select id from core.projects where id=${jobId} for update`);
    const { status, portalId, productCheckOpen } = await guideData(tx, jobId);
    if (status.version !== input.version || status.revision !== input.revision)
      throw conflict('The guide changed. Review the latest version before saving.');
    if (!status.siteId) throw conflict('Confirm the service site first.');
    const base = sql`update core.service_guide_reviews set updated_at=clock_timestamp(),updated_by=${p.userId}`;
    let changes;
    if (input.action === 'show') {
      if (!portalId || status.remaining.length)
        throw conflict('Complete the guide and confirm the existing client portal first.');
      changes = sql`approved_version=${status.version},approved_portal_id=${portalId}`;
    } else if (input.action === 'hide') changes = sql`approved_version=null,approved_portal_id=null`;
    else {
      if (!status.guide.trainedOn || input.on < status.guide.trainedOn || input.on > localDate())
        throw badRequest('Use a date between training and today.');
      if (input.action === 'received') {
        if (productCheckOpen) throw conflict(productCheckHold);
        if (!status.guide.equipment.length) throw conflict('Review the installed equipment before recording receipt.');
        changes = sql`received_on=${input.on},received_version=${status.version}`;
      } else {
        const topics = Array.from(new Set(input.topics));
        if (topics.some((t) => !status.guide.equipment.some((e) => e.topic === t)))
          throw badRequest('Choose a task from this guide.');
        changes = sql`demonstrated_on=${input.on},topics=${sql.param(topics)}::text[],approved_version=null,approved_portal_id=null`;
      }
    }
    await tx.execute(sql`insert into core.service_guide_reviews(job_id,site_id,updated_by)
      values(${jobId},${status.siteId},${p.userId}) on conflict(job_id) do update set site_id=excluded.site_id,
      demonstrated_on=null,topics='{}',received_version=null,received_on=null,approved_version=null,approved_portal_id=null
      where core.service_guide_reviews.site_id<>excluded.site_id`);
    await tx.execute(sql`${base},${changes} where job_id=${jobId}`);
    if (input.action === 'show' || input.action === 'received') {
      const evidence = { at: new Date().toISOString(), byId: p.userId, byName: p.name };
      await tx.execute(sql`update core.job_closeout set guide_made=${JSON.stringify(evidence)}::jsonb,updated_at=now()
        where job_id=${jobId}`);
    }
    await audit(tx, req, {
      module: 'service',
      action: 'guide.' + input.action,
      entity: 'job',
      entityId: jobId,
      after: { version: input.version, siteId: status.siteId },
    });
    return guideStatus(tx, p, jobId);
  });
}
