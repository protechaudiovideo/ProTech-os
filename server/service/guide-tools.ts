import { z } from 'zod';
import { worksTickets } from '@shared/service';
import { registerTool } from '../platform/mcp';
import { guideStatus, mayReadGuide } from './owner-guide';
import { mayReadCalls, personalCalls } from './personal-calls';
import { recordReturn, returnAction } from './returns';

registerTool({
  name: 'service_guide_preview',
  module: 'service',
  access: 'read',
  strictInput: true,
  permitted: mayReadGuide,
  description:
    'Read the exact customer-safe equipment, training, coverage, verified support details and manual links in guide. Other fields are private status for the PM. When productCheckOpen is true the job needs an equipment check even after correcting installation counts. Read remaining for the next steps. Disputed units and their replacements stay out of the guide until review. Printing, receipt and portal publication pause for this job. Requires Service and Projects management and CRM, Projects and Service read scopes. Only a signed-in manager verifies contact information, records receipt and authorizes a version for the existing client portal. Never send a preview.',
  input: { jobId: z.uuid() },
  async handler({ jobId }, { db, principal }) {
    return guideStatus(db, principal, jobId);
  },
});
registerTool({
  name: 'service_personal_calls',
  module: 'service',
  access: 'read',
  strictInput: true,
  permitted: mayReadCalls,
  description:
    'Review due six-month calls for the operations owner with CRM and Service read scopes. Check recentOn and all issues first. otherSite identifies a case at a different property. Any open case routes to service follow-up. A recent conversation suppresses routine outreach. No automatic dialing, sends or outcomes.',
  input: { jobId: z.uuid().optional() },
  async handler({ jobId }, { db, principal }) {
    return { calls: await personalCalls(db, principal, undefined, jobId) };
  },
});
registerTool({
  name: 'service_return_record',
  module: 'service',
  access: 'write',
  strictInput: true,
  permitted: worksTickets,
  description:
    'Track a replacement on an assigned, open service ticket. Select one installed equipmentId from service_site_equipment. Use start first. For delivered give delivery date on and expectedUpdatedAt from service_ticket_get returns. Human installation, retest and credit review stay separate. Never closes a ticket, requests a return, or changes billing.',
  input: {
    ticketId: z.uuid(),
    equipmentId: z.uuid(),
    action: z.enum(['start', 'delivered']),
    on: z.iso.date().optional(),
    expectedUpdatedAt: z.string().max(60).optional(),
  },
  async handler({ ticketId, ...args }, { req, db }) {
    return recordReturn(db, req, ticketId, returnAction.parse(args));
  },
});
