// GrokBot tools for the service desk (SVC-050..053). GrokBot triages calls, texts and email, and the AI voice line
// opens tickets through `service_ticket_create`: the same call or message id (sourceRef) makes one ticket, and the
// client is matched by phone or email when no customer id is given. Bots read tickets and a site's equipment
// register; they never see billing amounts, approve billing or change plans.
import { z } from 'zod';
import { worksTickets, runsService, TICKET_CHANNELS, TICKET_PRIORITIES } from '@shared/service';
import { registerTool } from '../platform/mcp';
import { activeAssignees, logTicketWork, ticketPatch, updateTicket, workBody } from './ticket-actions';
import {
  addEquipment, createSite, editEquipment, editSite, equipmentAdd, equipmentPatch, serviceSummary, siteBody, siteDetails, sitePatch,
} from './site-actions';
import { listSites, loadSite, siteEquipmentList } from './sites';
import { createTicket, listTickets, loadTicket, ticketView } from './tickets';

registerTool({
  name: 'service_ticket_create', module: 'service', access: 'write',
  description: 'Open a service ticket from a call, text, email or the AI voice line. Give a short title and what the client said. The client is matched by customerId, or by phone/email. The same sourceRef (call or message id) opens one ticket only. Returns the ticket number and site coverage review state. Select a verified siteId. Monitoring alerts require a manager and sourceRef. Never submit credentials.',
  input: {
    title: z.string().min(3).max(200).describe('Short summary, e.g. "Sonos in the kitchen keeps dropping"'),
    description: z.string().max(5000).optional().describe('What the client said'),
    channel: z.enum(TICKET_CHANNELS).optional().describe('phone (default), text, email, voice_line, in_person or other'),
    priority: z.enum(TICKET_PRIORITIES).optional().describe('low, normal (default), high or urgent (no internet, security system down)'),
    customerId: z.string().uuid().optional(), siteId:z.uuid().optional(), jobId:z.uuid().optional(),
    contactName: z.string().max(200).optional(),
    contactPhone: z.string().max(40).optional(),
    contactEmail: z.string().max(200).optional(),
    sourceRef: z.string().max(200).optional().describe('The call, text or email id: the same id opens one ticket'),
  },
  async handler(args, { db, principal }) {
    if(!worksTickets(principal)||args.channel==='monitoring' && (!runsService(principal)||!args.sourceRef))throw new Error('Authorized intake required.');
    const out = await createTicket(db, {
      ...args, channel: args.channel ?? 'phone', priority: args.priority ?? 'normal',
      by: { userId: principal.userId, name: principal.tokenName ? `${principal.name} (${principal.tokenName})` : principal.name, via: 'bot' },
    });
    return { ticketId: out.ticket.id, number: out.ticket.number, alreadyOpen: out.deduped, customerMatched: !!out.ticket.customerId, coverage: out.ticket.coverage, status: out.ticket.status };
  },
});

registerTool({
  name: 'service_ticket_list', module: 'service', access: 'read',
  description: 'Service tickets: open ones by default (status "open", "closed" or "all"), newest and most urgent first. Optionally filter by customerId or siteId.',
  input: { status: z.enum(['open', 'closed', 'all']).optional(), siteId: z.string().uuid().optional(), customerId: z.string().uuid().optional(), q: z.string().max(100).optional() },
  async handler(args, { db }) {
    return (await listTickets(db, { status: args.status ?? 'open', siteId: args.siteId, customerId: args.customerId, q: args.q })).slice(0, 100);
  },
});

registerTool({
  name: 'service_ticket_get', module: 'service', access: 'read',
  description: 'One service ticket: status, client, site plan and coverage review, work dispositions, possible duplicate Time Clock pairs, linked replacement units, retests and credit state. Unresolved duplicates and timeclock entries marked allocation held need a signed-in service manager to pick one ticket. No billing amounts.',
  input: { ticketId: z.string().uuid() },
  async handler({ ticketId }, { db }) {
    const t = await ticketView(db, await loadTicket(db, ticketId), false);
    const { sourceRef: _s, invoiceNumber: _n, invoiceUrl: _u, ...rest } = t;
    return rest;
  },
});

registerTool({
  name: 'service_site_equipment', module: 'service', access: 'read',
  description: 'Current service records with IDs, source unit number, replacement link, configuration references, guide topic, public manual link, updatedAt, warranty, serial, MAC and IP. When productCheckOpen is true the unit remains available for support while the PM checks it in Receiving and staging. Do not present it as confirmed to the client. Supply siteId from service_site_list. Without siteId returns up to 20 matching sites.',
  input: { siteId: z.string().uuid().optional(), q: z.string().max(100).optional() },
  async handler({ siteId, q }, { db }) {
    if (!siteId) return { sites: (await listSites(db, q)).slice(0, 20) };
    const site = await loadSite(db, siteId);
    const equipment = await siteEquipmentList(db, site.id);
    return { site: { id: site.id, name: site.name, address: site.address, ovrcUrl: site.ovrcUrl }, equipment: equipment.map((e) => ({ id: e.id, updatedAt: e.updatedAt, sourceUnit:e.sourceUnit, sourceItemId:e.sourceItemId, productCheckOpen:e.productCheckOpen, custodyId:e.custodyId, custodyUnit:e.custodyUnit, replacesId:e.replacesId, configurationRef:e.configurationRef, guideTopic:e.guideTopic, manualUrl:e.manualUrl, installedOn: e.installedOn, jobId: e.jobId, notes: e.notes, name: e.name, brand: e.brand, model: e.model, location: e.location, quantity: e.quantity, serial: e.serial, mac: e.mac, ip: e.ip, warrantyUntil: e.warrantyUntil })) };
  },
});

registerTool({
  name: 'service_ticket_assignees', module: 'service', access: 'read', strictInput: true, permitted: worksTickets,
  description: 'Find active assignees by name and ID for service_ticket_update. Requires a user with Service edit access. Resolve duplicate names before assigning.',
  input: {},
  async handler(_, { db, principal }) {
    return activeAssignees(db, principal);
  },
});

registerTool({
  name: 'service_ticket_update', module: 'service', access: 'write', strictInput: true,
  description: 'Edit a service ticket using updatedAt from service_ticket_get. To schedule, set scheduledFor (YYYY-MM-DD) and status scheduled. Use service_ticket_assignees for assignedUserId. Null clears an optional value. Re-read after a conflict. Resolving requires an actual resolution and all returns installed, retested and credit reviewed. A call or delivery alone cannot resolve the ticket. No coverage, billing, plan or timeclock changes.',
  input: {
    ticketId: z.string().uuid(),
    expectedUpdatedAt: z.iso.datetime(),
    ...ticketPatch.pick({ title: true, description: true, priority: true, status: true, assignedUserId: true,
      scheduledFor: true, resolution: true, rmaNote: true, rmaUrl: true }).shape,
  },
  async handler({ ticketId, expectedUpdatedAt, ...patch }, { db, req }) {
    const ticket = await updateTicket(db, req, ticketId, patch, expectedUpdatedAt);
    return { ticketId: ticket.id, updatedAt: ticket.updatedAt, status: ticket.status, priority: ticket.priority,
      assignedUserId: ticket.assignedUserId, scheduledFor: ticket.scheduledFor };
  },
});

registerTool({
  name: 'service_ticket_log_work', module: 'service', access: 'write', strictInput: true,
  description: 'Record work by the token owner on one service ticket. Choose a new UUID for each entry and reuse it with identical arguments on retries. Explicitly specify whether free, the kind, minutes and local work date. Verify logId in service_ticket_get logs. Does not create a Timeclock entry or invoice.',
  input: {
    ticketId: z.string().uuid(), requestId: z.string().uuid(),
    kind: workBody.shape.kind.removeDefault(), minutes: workBody.shape.minutes, free: workBody.shape.free.removeDefault(),
    workedOn: workBody.shape.workedOn.unwrap(), note: workBody.shape.note,
  },
  async handler({ ticketId, requestId, ...body }, { db, req }) {
    return logTicketWork(db, req, ticketId, body, requestId);
  },
});

registerTool({
  name: 'service_summary', module: 'service', access: 'read', strictInput: true,
  description: 'Service dashboard counts for open and urgent tickets, active manual plans, sites and free work logged in the last 30 days. Use service_contract_list for agreements and service_billing_status for automatic billing controls when authorized. No prices or billing information.',
  input: {},
  async handler(_, { db }) { return serviceSummary(db); },
});

registerTool({
  name: 'service_site_list', module: 'service', access: 'read', strictInput: true,
  description: 'Find active service sites by client name, site name or address. Compare addresses and IDs before selecting a site. Pass nextOffset as offset for subsequent pages.',
  input: { q: z.string().trim().max(100).optional(), offset: z.number().int().min(0).max(2147483647).optional(), limit: z.number().int().min(1).max(100).optional() },
  async handler({ q, limit = 30, offset = 0 }, { db }) {
    const sites = await listSites(db, q, limit + 1, offset);
    return { sites: sites.slice(0, limit), nextOffset: sites.length > limit ? offset + limit : null };
  },
});

registerTool({
  name: 'service_site_get', module: 'service', access: 'read', strictInput: true,
  description: 'Inspect one site, updatedAt, linked handovers, training dates, named service owner, verified first support contact, jobs, plan, up to 20 tickets and optional read-only UniFi health for its configured host. Use service_site_equipment for equipment and service_ticket_list for tickets. No passwords or billing amounts.',
  input: { siteId: z.string().uuid(), includeHealth: z.boolean().optional() },
  async handler({ siteId, includeHealth }, { db }) {
    const details = await siteDetails(db, siteId, includeHealth === true);
    if (details.unifi?.state === 'error') return { ...details, unifi: { state: 'error', label: 'UniFi health unavailable.' } };
    return details;
  },
});

registerTool({
  name: 'service_site_create', module: 'service', access: 'write', strictInput: true, permitted: runsService,
  description: 'Create a client service site. Requires Service manage. Check service_site_list first. Use one new UUID as requestId and reuse on retry. If already used, check service_site_get with that ID. Only enter non-secret site information.',
  input: { requestId: z.string().uuid(), ...siteBody.shape },
  async handler({ requestId, ...body }, { db, req }) {
    return createSite(db, req, body, requestId);
  },
});

registerTool({
  name: 'service_site_update', module: 'service', access: 'write', strictInput: true, permitted: runsService,
  description: 'Edit a site, including its OvrC HTTPS link or UniFi host ID. Requires Service manage. Use site.updatedAt from service_site_get. Null clears optional fields. Never include secrets or credentials.',
  input: { siteId: z.string().uuid(), expectedUpdatedAt: z.iso.datetime(), ...sitePatch.shape },
  async handler({ siteId, expectedUpdatedAt, ...body }, { db, req }) {
    return editSite(db, req, siteId, body, expectedUpdatedAt);
  },
});

registerTool({
  name: 'service_equipment_add', module: 'service', access: 'write', strictInput: true,
  description: 'Add an installed device to one service site register. A quantity creates distinct units. Enter identifiers individually. Optional jobId requires a matching registered site and installation date. Keep configurationRef to a non-secret document reference and manualUrl to the exact public equipment guide. Use a new UUID as requestId and reuse on retries. Verify this ID in service_site_equipment. No changes to inventory or project lines.',
  input: { siteId: z.string().uuid(), requestId: z.string().uuid(), ...equipmentAdd.shape },
  async handler({ siteId, requestId, ...body }, { db, req }) {
    return addEquipment(db, req, siteId, body, requestId);
  },
});

registerTool({
  name: 'service_equipment_update', module: 'service', access: 'write', strictInput: true,
  description: 'Edit an item including warranty or device identifiers. For a warranty change send only warrantyUntil with the record keys. Supplying serial, mac or ip confirms the device identifiers and stops automatic identifier updates. Supply siteId, equipmentId and expectedUpdatedAt from service_site_equipment. Only set removed=true for an explicit removal. It hides the item without deleting it. Use removed=false with the removal response timestamp to restore.',
  input: { siteId: z.string().uuid(), equipmentId: z.string().uuid(), expectedUpdatedAt: z.iso.datetime(), ...equipmentPatch.shape },
  async handler({ siteId, equipmentId, expectedUpdatedAt, ...body }, { db, req }) {
    return editEquipment(db, req, siteId, equipmentId, body, expectedUpdatedAt);
  },
});
