import { and, eq, gte, isNull, not, sql } from 'drizzle-orm';
import type { Request } from 'express';
import {
  customers,
  leads,
  projects,
  properties,
  salesInquiries as messages,
  serviceSites,
  type InquiryRow,
} from '@shared/schema';
import { channelLabel, inquiryInput, type InquiryFacts, type InquiryInput, type ReviewInput } from '@shared/inquiries';
import { currentPrincipal } from '../../access/middleware';
import { audit } from '../../core/audit';
import type { Db } from '../../db';
import { badRequest, conflict, forbidden, notFound } from '../../lib/http';
import { checkNotes } from '../../service/operations';
import { createTicket } from '../../service/tickets';
import { normAddress, normEmail, normName, normPhone } from '../matching';
import { addTimeline } from '../timeline';
import { directoryClient } from '../visible';
import { noMatch, propose, sameSite, type Candidate } from './match';
import { matchingTickets } from './service-match';
import { appointmentReview, inquiryAppointment } from './bookings';
import { canRouteService, currentChoices, rowSummary } from './views';

type Origin = InquiryRow['origin'];
type Plan = Awaited<ReturnType<typeof propose>>;
type Decision =
  | Plan
  | { state: 'project'; customerId: string; projectId: string }
  | { state: 'dismissed'; reason: string };

// Different delivery channels can arrive together. Serialize the local matching
// transaction, including review decisions, after all provider I/O has finished.
const serialize = (db: Db) => db.execute(sql`select pg_advisory_xact_lock(hashtext('crm:sales_inquiries'))`);
// Use the same order and keys as manual CRM lead creation. Avoid a second
// contact if an operator enters a lead as its provider delivery arrives.
async function lockContact(db: Db, f: InquiryFacts) {
  const keys = [normEmail(f.email), normPhone(f.phone)].filter((v): v is string => !!v).sort();
  for (const key of keys)
    await db.execute(sql`select pg_advisory_xact_lock(hashtextextended('crm.contact:' || ${key}, 0))`);
}
const sourceKey = (origin: Origin, input: InquiryInput) =>
  origin === 'gmail'
    ? 'gmail:' + input.sourceId
    : origin === 'justcall'
      ? 'justcall:' + (input.channel === 'text' ? 'sms' : 'call') + ':' + input.sourceId
      : 'staff:' + input.channel + ':' + input.sourceId;
// An operator can log a message while its connector is delayed. Reconcile
// only the exact channel and ID with a corroborating contact, time and facts.
// A guessed ID must never swallow a conflicting provider delivery.
function sameOriginal(staff: InquiryFacts, provider: InquiryFacts) {
  if (!staff.phone && !staff.email) return false;
  if (staff.phone && (!normPhone(staff.phone) || normPhone(staff.phone) !== normPhone(provider.phone))) return false;
  if (staff.email && staff.email !== provider.email) return false;
  if (staff.name && normName(staff.name) !== normName(provider.name)) return false;
  if (staff.address1 && normAddress(staff.address1) !== normAddress(provider.address1)) return false;
  if (staff.message !== provider.message && !(staff.message && provider.message?.endsWith('\n\n' + staff.message)))
    return false;
  return (Object.keys(staff) as (keyof InquiryFacts)[]).every(
    (field) =>
      ['phone', 'email', 'name', 'address1', 'message', 'intent'].includes(field) || staff[field] === provider[field],
  );
}
const userId = (req: Request | null) => req?.principal?.userId ?? null;

// Mentioned topics are searchable context for the callback card. Keep the
// original message, quoted history and private links out of the public notes.
function topics(f: InquiryFacts) {
  const text = f.message ?? '';
  const terms = [
    'lighting',
    'network',
    'Wi-Fi',
    'internet',
    'cameras',
    'security',
    'shades',
    'audio',
    'speakers',
    'theater',
    'automation',
    'simulator',
    'renovation',
    'new build',
    'new construction',
    'new home',
    'new house',
    'whole-home',
    'builder',
    'architect',
    'drawings',
    'blueprints',
    'drywall',
    'framing',
    'deadline',
    'move-in',
    'next week',
    'next month',
  ];
  return terms.filter((topic) =>
    new RegExp('\\b' + topic.replace('-', '[ -]?').replace(/s$/, '') + 's?\\b', 'i').test(text),
  );
}
function leadNotes(f: InquiryFacts) {
  const scope = topics(f);
  return (
    [
      scope.length && 'Mentioned: ' + scope.join(', '),
      f.referral && 'Heard via: ' + f.referral,
      f.timing && 'Timing: ' + f.timing,
      f.plansAttached && 'Plans attached',
      [f.city, f.state, f.postalCode].filter(Boolean).join(' '),
    ]
      .filter(Boolean)
      .join('\n') || null
  );
}

async function apply(
  db: Db,
  req: Request | null,
  row: InquiryRow,
  plan: Decision,
  manual = false,
): Promise<InquiryRow> {
  const { facts: f, receivedAt, channel } = row;
  const actor = userId(req);
  let customerId = 'customerId' in plan ? plan.customerId : undefined;
  let leadId: string | undefined;
  let ticketId: string | undefined;
  const projectId = plan.state === 'project' ? plan.projectId : undefined;
  let reason: string;
  if (plan.state === 'new' || plan.state === 'attach') {
    let propertyId = plan.propertyId;
    if (!customerId) {
      if (!f.name && !f.email && !f.phone) throw badRequest('Select an existing contact first.');
      const [customer] = await db
        .insert(customers)
        .values({
          source: 'lead',
          displayName: f.name ?? f.email ?? f.phone!,
          phone: f.phone,
          email: f.email,
          createdById: actor,
          updatedById: actor,
        })
        .returning();
      customerId = customer.id;
    }
    if (plan.state === 'new') {
      if (!propertyId && f.address1) {
        const [property] = await db
          .insert(properties)
          .values({
            customerId,
            address1: f.address1,
            address2: f.address2,
            city: f.city,
            state: f.state,
            postalCode: f.postalCode,
          })
          .returning();
        propertyId = property.id;
      }
      const [lead] = await db
        .insert(leads)
        .values({
          customerId,
          propertyId,
          title: f.work ?? channelLabel[channel] + ' inquiry',
          source: channelLabel[channel],
          notes: leadNotes(f),
          estimatedValueCents: f.estimatedValueCents,
          createdById: actor,
          createdAt: receivedAt,
          stageChangedAt: receivedAt,
        })
        .returning();
      leadId = lead.id;
      reason = 'Created a new lead.';
    } else {
      const [lead] = await db
        .select()
        .from(leads)
        .where(and(eq(leads.id, plan.leadId), eq(leads.customerId, customerId), eq(leads.status, 'open')))
        .for('update');
      if (!lead || (lead.propertyId && propertyId && propertyId !== lead.propertyId))
        throw conflict('The lead or property changed. Review again.');
      leadId = lead.id;
      // A labelled email may arrive before the website submission. Fill only
      // blanks on a matching prospect, never replace an existing client field.
      if (f.phone && f.email && f.name && !manual) {
        const [person] = await db
          .select()
          .from(customers)
          .where(and(eq(customers.id, customerId), eq(customers.source, 'lead'), not(directoryClient())))
          .for('update');
        const placeholder = person && [person.email, person.phone, person.mobile].includes(person.displayName);
        if (person && (placeholder || normName(f.name) === normName(person.displayName))) {
          const phone =
            !person.phone && !person.mobile && person.email?.toLowerCase() === f.email ? f.phone : undefined;
          const email =
            !person.email && normPhone(person.phone ?? person.mobile) === normPhone(f.phone) ? f.email : undefined;
          if (phone || email) {
            await db
              .update(customers)
              .set({
                phone,
                email,
                displayName: placeholder ? f.name : undefined,
                updatedAt: new Date(),
                updatedById: actor,
              })
              .where(eq(customers.id, customerId));
            await audit(db, req, {
              module: 'crm',
              action: 'inquiry.prospect_contact',
              entity: 'customer',
              entityId: customerId,
              after: { inquiryId: row.id, phoneAdded: !!phone, emailAdded: !!email, nameAdded: !!placeholder },
            });
          }
        }
      }
      if (lead.stage === 'lead' && !manual) {
        const lines = leadNotes(f)
          ?.split('\n')
          .filter((line) => !lead.notes?.includes(line));
        const notes = lines?.length ? [lead.notes, ...lines].filter(Boolean).join('\n') : undefined;
        const value = lead.estimatedValueCents === null ? f.estimatedValueCents : undefined;
        if ((notes && notes.length <= 5000) || value !== undefined) {
          await db
            .update(leads)
            .set({
              notes: notes && notes.length <= 5000 ? notes : undefined,
              estimatedValueCents: value,
              updatedAt: new Date(),
            })
            .where(eq(leads.id, lead.id));
        }
      }
      reason = 'Added to the same project.';
    }
    // Existing call webhooks maintain their own timeline entry and recording.
    // Do not project the private email or text body to CRM viewers.
    if (!(row.origin === 'justcall' && row.channel === 'missed_call')) {
      await addTimeline(db, {
        customerId,
        kind: 'lead',
        title: channelLabel[channel] + ' · ' + (f.work ?? 'Inquiry received'),
        occurredAt: receivedAt,
        actorUserId: actor,
        module: 'crm',
        sourceRef: 'inquiry:' + row.id,
      });
    }
  } else if (plan.state === 'project') {
    const [job] = await db
      .select({ name: projects.name })
      .from(projects)
      .where(
        and(eq(projects.id, plan.projectId), eq(projects.customerId, plan.customerId), eq(projects.status, 'active')),
      )
      .for('share');
    if (!job) throw conflict('The project changed. Review again.');
    await addTimeline(db, {
      customerId: plan.customerId,
      projectId: plan.projectId,
      kind: 'note',
      title: channelLabel[channel] + ' · ' + job.name,
      occurredAt: receivedAt,
      actorUserId: actor,
      module: 'crm',
      sourceRef: 'inquiry:' + row.id,
    });
    reason = 'Linked to the active project.';
  } else if (plan.state === 'service') {
    if (req && !canRouteService(currentPrincipal(req))) throw forbidden('Service editing access required.');
    const sites = await db
      .select({ id: serviceSites.id })
      .from(serviceSites)
      .where(
        and(
          eq(serviceSites.customerId, plan.customerId),
          plan.propertyId ? eq(serviceSites.propertyId, plan.propertyId) : undefined,
          isNull(serviceSites.archivedAt),
        ),
      );
    if (sites.length > 1) throw conflict('Confirm the correct service site first.');
    const matches = await matchingTickets(db, row, plan.customerId, sites[0]?.id);
    if (matches.length > 1 && !manual)
      return apply(db, req, row, { state: 'review', reason: 'Check the matching open tickets in Service.' });
    if (matches.length === 1) {
      ticketId = matches[0];
      reason = 'Added to the same service ticket.';
    } else {
      const ticket = await createTicket(db, {
        customerId: plan.customerId,
        siteId: sites[0]?.id,
        sourceRef: 'inquiry:' + row.id,
        title: f.work ?? 'Service request by ' + channelLabel[channel].toLowerCase(),
        description: f.message?.slice(0, 5000),
        privateDescription: true,
        channel: channel === 'text' ? 'text' : channel === 'missed_call' ? 'phone' : 'email',
        priority: 'normal',
        contactEmail: f.email,
        contactPhone: f.phone,
        contactName: f.name,
        by: {
          userId: actor,
          name: req?.principal?.name ?? 'Inquiry intake',
          via: req?.principal?.via === 'session' ? 'person' : 'bot',
        },
      });
      if (ticket.ticket.customerId !== plan.customerId || ticket.ticket.siteId !== (sites[0]?.id ?? null))
        throw conflict('The service client or property changed. Refresh and check the original.');
      ticketId = ticket.ticket.id;
      reason = 'Sent to Service.';
    }
    await audit(db, req, {
      module: 'service',
      action: matches.length === 1 ? 'ticket.inquiry_linked' : 'ticket.from_inquiry',
      entity: 'service_ticket',
      entityId: ticketId,
      after: { inquiryId: row.id },
    });
  } else reason = plan.reason;
  const state = plan.state === 'new' || plan.state === 'attach' ? 'lead' : plan.state;
  const [result] = await db
    .update(messages)
    .set({
      state,
      reason,
      customerId: customerId ?? null,
      leadId: leadId ?? null,
      projectId,
      ticketId,
      resolvedBy: manual ? actor : null,
      resolvedAt: state === 'review' ? null : new Date(),
    })
    .where(eq(messages.id, row.id))
    .returning();
  await audit(db, req, {
    module: 'crm',
    action: manual ? 'inquiry.reviewed' : 'inquiry.captured',
    entity: 'sales_inquiry',
    entityId: row.id,
    after: { origin: row.origin, channel, decision: plan.state, customerId, leadId, projectId, ticketId },
  });
  return result;
}

// A missed call can precede the form. Only re-evaluate previously unmatched
// calls from this number. Never change a human decision or a different property.
async function reconcileCalls(db: Db, req: Request | null, result: InquiryRow) {
  const phone = normPhone(result.facts.phone);
  if (!phone || !result.leadId || result.channel === 'missed_call') return;
  const pending = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.state, 'review'),
        eq(messages.channel, 'missed_call'),
        eq(messages.reason, noMatch),
        gte(messages.receivedAt, new Date(+result.receivedAt - 72 * 3600_000)),
        sql`right(regexp_replace(${messages.facts}->>'phone','[^0-9]','','g'),10)=${phone}`,
      ),
    );
  for (const prior of pending) {
    if (Math.abs(+prior.receivedAt - +result.receivedAt) > 72 * 3600_000) continue;
    const plan = await propose(db, prior, false);
    if (plan.state === 'attach' && plan.leadId === result.leadId) await apply(db, req, prior, plan);
  }
}

// A linked visit is evidence of earlier contact. The job still needs a
// person to confirm. Never manufacture an opportunity or a booked outcome.
async function initialPlan(db: Db, req: Request | null, row: InquiryRow): Promise<Plan> {
  const principal = req ? currentPrincipal(req) : null;
  const plan = await propose(db, row, !principal || canRouteService(principal));
  if (plan.state === 'new' && (await inquiryAppointment(db, principal, row, plan.customerId, plan.propertyId))) {
    return { state: 'review', reason: appointmentReview };
  }
  return plan;
}

export async function capture(db: Db, req: Request | null, input: InquiryInput, origin: Origin, hold?: string) {
  const valid = inquiryInput.safeParse(input);
  if (!valid.success || Date.parse(input.receivedAt) > Date.now() + 300_000)
    throw badRequest('Check message fields and when it arrived.');
  input = valid.data;
  checkNotes(input.sourceId, ...Object.values(input.facts));
  if (origin === 'staff' && !input.facts.message && !input.facts.phone && !input.facts.email)
    throw badRequest('Include a message, email or phone number.');
  const key = sourceKey(origin, input);
  return db.transaction(async (tx) => {
    await serialize(tx);
    await lockContact(tx, input.facts);
    const [prior] = await tx.select().from(messages).where(eq(messages.sourceKey, key)).for('update');
    if (prior) {
      if (
        origin === 'staff' &&
        !(
          await tx.execute(
            sql`select 1 where ${JSON.stringify(prior.facts)}::jsonb=${JSON.stringify(input.facts)}::jsonb`,
          )
        ).rowCount
      ) {
        throw conflict('This source ID is already linked to different details. Read the original before retrying.');
      }
      if (origin === 'justcall' && normPhone(input.facts.phone) !== normPhone(prior.facts.phone))
        throw conflict('Call or text number changed.');
      // Voicemail may follow the first missed-call notification. Keep its
      // transcript once, without moving a reviewed record to another job.
      if (origin === 'justcall' && input.channel === 'missed_call' && input.facts.message && !prior.facts.message) {
        const [enriched] = await tx
          .update(messages)
          .set({ facts: { ...prior.facts, message: input.facts.message } })
          .where(eq(messages.id, prior.id))
          .returning();
        await audit(tx, req, {
          module: 'crm',
          action: 'inquiry.voicemail',
          entity: 'sales_inquiry',
          entityId: prior.id,
        });
        if (prior.state === 'review' && !hold)
          return { row: await apply(tx, req, enriched, await initialPlan(tx, req, enriched)), duplicate: false };
        // A bare call can attach to an existing client’s only recent lead
        // before their voicemail explains it is support. Keep that lead
        // intact and never override a person's decision about the call.
        if (!hold && prior.state === 'lead' && !prior.resolvedBy && !prior.facts.intent) {
          const plan = await initialPlan(tx, req, enriched);
          if (plan.state === 'review' || (plan.state === 'service' && plan.customerId === prior.customerId)) {
            return { row: await apply(tx, req, enriched, plan), duplicate: false };
          }
        }
        return { row: enriched, duplicate: true };
      }
      return { row: prior, duplicate: true };
    }
    const provider = input.channel === 'website' || input.channel === 'email' ? 'gmail' : 'justcall';
    const counterpart = sourceKey(origin === 'staff' ? provider : 'staff', input);
    const [other] = await tx.select().from(messages).where(eq(messages.sourceKey, counterpart)).for('update');
    if (other) {
      const compatible =
        !hold &&
        other.channel === input.channel &&
        Math.abs(+other.receivedAt - Date.parse(input.receivedAt)) <= 15 * 60_000 &&
        (origin === 'staff' ? sameOriginal(input.facts, other.facts) : sameOriginal(other.facts, input.facts));
      if (origin === 'staff') {
        if (!compatible) throw conflict('The provider has a different original for this ID. Open that message first.');
        return { row: other, duplicate: true };
      }
      if (compatible) {
        // Preserve any earlier human decision. Only the verified channel can
        // establish provenance or turn the source health indicator green.
        const [confirmed] = await tx
          .update(messages)
          .set({
            origin,
            sourceKey: key,
            receivedAt: new Date(input.receivedAt),
            facts: { ...input.facts, intent: other.facts.intent },
          })
          .where(eq(messages.id, other.id))
          .returning();
        await audit(tx, req, {
          module: 'crm',
          action: 'inquiry.source_verified',
          entity: 'sales_inquiry',
          entityId: other.id,
          after: { origin, channel: input.channel },
        });
        return { row: confirmed, duplicate: false };
      }
      hold ??= 'A staff entry with this message ID has different details. Compare both before linking.';
    }
    const [row] = await tx
      .insert(messages)
      .values({
        ...input,
        receivedAt: new Date(input.receivedAt),
        origin,
        sourceKey: key,
        state: 'review',
        reason: 'Checking the contact.',
      })
      .returning();
    const plan: Plan = hold ? { state: 'review', reason: hold } : await initialPlan(tx, req, row);
    const result = await apply(tx, req, row, plan);
    await reconcileCalls(tx, req, result);
    return { row: result, duplicate: false };
  });
}

export async function recordInquiry(db: Db, req: Request, input: InquiryInput) {
  const result = await capture(db, req, input, 'staff');
  return { ...rowSummary(result.row, currentPrincipal(req)), duplicate: result.duplicate };
}

function reviewedPlan(x: ReviewInput, row: InquiryRow, c?: Candidate): Decision {
  if (x.decision === 'not_inquiry') {
    if (!x.reason || x.customerId || x.leadId || x.propertyId || x.projectId)
      throw badRequest('Give a reason without linking a record.');
    checkNotes(x.reason);
    return { state: 'dismissed', reason: x.reason };
  }
  if (x.customerId && (!c?.active || x.customerId !== c.id)) throw conflict('Choose an active contact.');
  if (x.decision !== 'project' && x.projectId) throw badRequest('Only supply a project when filing to that job.');
  if (x.decision !== 'attach' && x.leadId) throw badRequest('Only supply a lead when attaching.');
  if (x.propertyId && !c?.sites.some((s) => s.id === x.propertyId))
    throw badRequest('Choose a property belonging to this contact.');
  const site = c?.sites.find((s) => s.id === x.propertyId);
  const postalConflict = (id?: string | null) => {
    const postal = c?.sites.find((s) => s.id === id)?.postalCode;
    return postal && row.facts.postalCode && normAddress(postal) !== normAddress(row.facts.postalCode);
  };
  if (site && ((row.facts.address1 && !sameSite(site, row.facts)) || postalConflict(site.id)))
    throw badRequest('The property differs from this inquiry.');
  if (x.decision === 'project') {
    const job = c?.projects.find((project) => project.id === x.projectId);
    if (!c || !job) throw badRequest('Choose an active project belonging to this contact.');
    if ((site && site.id !== job.propertyId) || postalConflict(job.propertyId))
      throw badRequest('Check the property for this project.');
    if (row.facts.address1 && !c.sites.some((s) => s.id === job.propertyId && sameSite(s, row.facts)))
      throw badRequest('Choose a project at this property.');
    return { state: 'project', customerId: c.id, projectId: job.id };
  }
  if (x.decision === 'attach') {
    const lead = c?.leads.find((l) => l.id === x.leadId);
    if (!c || !lead) throw badRequest('Choose an open lead belonging to this contact.');
    if (
      lead.propertyId &&
      (!c.sites.some((s) => s.id === lead.propertyId) ||
        (site && site.id !== lead.propertyId) ||
        postalConflict(lead.propertyId))
    )
      throw badRequest('Check the property for this lead.');
    if (row.facts.address1 && !c.sites.some((s) => s.id === lead.propertyId && sameSite(s, row.facts)))
      throw badRequest('Choose a lead at this property.');
    return { state: 'attach', customerId: c.id, leadId: lead.id, propertyId: lead.propertyId ?? undefined };
  }
  if (
    c &&
    !site &&
    c.sites.length &&
    (x.decision === 'service' || !row.facts.address1 || c.sites.some((s) => sameSite(s, row.facts)))
  ) {
    throw badRequest('Choose the right property for this inquiry.');
  }
  if (x.decision === 'service') {
    if (!c) throw badRequest('Choose the client for this service request.');
    return { state: 'service', customerId: c.id, propertyId: site?.id };
  }
  return { state: 'new', customerId: c?.id, propertyId: site?.id };
}

export function decideInquiry(db: Db, req: Request, x: ReviewInput) {
  return db.transaction(async (tx) => {
    await serialize(tx);
    const [row] = await tx.select().from(messages).where(eq(messages.id, x.inquiryId)).for('update');
    if (!row) throw notFound();
    if (row.state !== 'review') throw conflict('This inquiry has already been handled.');
    await lockContact(tx, row.facts);
    const { people, version, identifiers } = await currentChoices(tx, currentPrincipal(req), row, x.customerId);
    if (x.version !== version) throw conflict('The contact or project changed. Refresh and review again.');
    if (x.decision === 'service') {
      if (!canRouteService(currentPrincipal(req))) throw forbidden('Service editing access required.');
      if (x.customerId && identifiers.some((matches) => !matches.includes(x.customerId!)))
        throw badRequest('A phone or email belongs to another contact. Confirm those details first.');
    }
    const plan = reviewedPlan(
      x,
      row,
      people.find((c) => c.id === x.customerId),
    );
    const result = await apply(tx, req, row, plan, true);
    await reconcileCalls(tx, req, result);
    return rowSummary(result, currentPrincipal(req));
  });
}
