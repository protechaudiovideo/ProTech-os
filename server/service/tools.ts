// GrokBot tools for the service desk (SVC-050..053). GrokBot triages calls, texts and email, and the AI voice line
// opens tickets through `service_ticket_create`: the same call or message id (sourceRef) makes one ticket, and the
// client is matched by phone or email when no customer id is given. Bots read tickets and a site's equipment
// register; they never see billing amounts, approve billing or change plans.
import { z } from 'zod';
import { TICKET_CHANNELS, TICKET_PRIORITIES } from '@shared/service';
import { registerTool } from '../platform/mcp';
import { activeAssignees, logTicketWork, ticketPatch, updateTicket, workBody } from './ticket-actions';
import { listSites, loadSite, siteEquipmentList } from './sites';
import { createTicket, listTickets, loadTicket, ticketView } from './tickets';

registerTool({
  name: 'service_ticket_create', module: 'service', access: 'write',
  description: 'Open a service ticket from a call, text, email or the AI voice line. Give a short title and what the client said. The client is matched by customerId, or by phone/email. The same sourceRef (call or message id) opens one ticket only. Returns the ticket number and whether the client has a service plan (covered) or not (billable).',
  input: {
    title: z.string().min(3).max(200).describe('Short summary, e.g. "Sonos in the kitchen keeps dropping"'),
    description: z.string().max(5000).optional().describe('What the client said'),
    channel: z.enum(TICKET_CHANNELS).optional().describe('phone (default), text, email, voice_line, in_person or other'),
    priority: z.enum(TICKET_PRIORITIES).optional().describe('low, normal (default), high or urgent (no internet, security system down)'),
    customerId: z.string().uuid().optional(),
    contactName: z.string().max(200).optional(),
    contactPhone: z.string().max(40).optional(),
    contactEmail: z.string().max(200).optional(),
    sourceRef: z.string().max(200).optional().describe('The call, text or email id: the same id opens one ticket'),
  },
  async handler(args, { db, principal }) {
    const out = await createTicket(db, {
      ...args, channel: args.channel ?? 'phone', priority: args.priority ?? 'normal',
      by: { userId: principal.userId, name: principal.tokenName ? `${principal.name} (${principal.tokenName})` : principal.name, via: 'bot' },
    });
    return { ticketId: out.ticket.id, number: out.ticket.number, alreadyOpen: out.deduped, customerMatched: !!out.ticket.customerId, coverage: out.ticket.coverage, status: out.ticket.status };
  },
});

registerTool({
  name: 'service_ticket_list', module: 'service', access: 'read',
  description: 'Service tickets: open ones by default (status "open", "closed" or "all"), newest and most urgent first. Optionally for one customer.',
  input: { status: z.enum(['open', 'closed', 'all']).optional(), customerId: z.string().uuid().optional(), q: z.string().max(100).optional() },
  async handler(args, { db }) {
    return (await listTickets(db, { status: args.status ?? 'open', customerId: args.customerId, q: args.q })).slice(0, 100);
  },
});

registerTool({
  name: 'service_ticket_get', module: 'service', access: 'read',
  description: 'One service ticket: status, client, plan (covered or billable), work logged, Timeclock time. No billing amounts.',
  input: { ticketId: z.string().uuid() },
  async handler({ ticketId }, { db }) {
    const t = await ticketView(db, await loadTicket(db, ticketId), false);
    const { sourceRef: _s, invoiceNumber: _n, invoiceUrl: _u, ...rest } = t;
    return rest;
  },
});

registerTool({
  name: 'service_site_equipment', module: 'service', access: 'read',
  description: 'A client site’s equipment register (from the job’s installed lines): name, model, location, serial, MAC, IP, warranty. Find the site by siteId or by searching the client’s name.',
  input: { siteId: z.string().uuid().optional(), q: z.string().max(100).optional() },
  async handler({ siteId, q }, { db }) {
    if (!siteId) return { sites: (await listSites(db, q)).slice(0, 20) };
    const site = await loadSite(db, siteId);
    const equipment = await siteEquipmentList(db, site.id);
    return { site: { id: site.id, name: site.name, address: site.address, ovrcUrl: site.ovrcUrl }, equipment: equipment.map((e) => ({ name: e.name, brand: e.brand, model: e.model, location: e.location, quantity: e.quantity, serial: e.serial, mac: e.mac, ip: e.ip, warrantyUntil: e.warrantyUntil })) };
  },
});

registerTool({
  name: 'service_ticket_assignees', module: 'service', access: 'read', strictInput: true,
  description: 'Find active assignees by name and ID for service_ticket_update. Requires a user with Service edit access. Resolve duplicate names before assigning.',
  input: {},
  async handler(_, { db, principal }) {
    return activeAssignees(db, principal);
  },
});

registerTool({
  name: 'service_ticket_update', module: 'service', access: 'write', strictInput: true,
  description: 'Edit a service ticket using updatedAt from service_ticket_get. To schedule, set scheduledFor (YYYY-MM-DD) and status scheduled. Use service_ticket_assignees for assignedUserId. Null clears an optional value. Re-read after a conflict. No coverage, billing, plan or timeclock changes.',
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
