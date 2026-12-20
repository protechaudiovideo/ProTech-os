// Fieldline's agent tools on the one ProTech OS MCP endpoint (plan §5). Each fieldline_<name> tool becomes
// proposals_<name>; read tools need proposals:read, write tools proposals:write, and the token's user needs
// Proposals view or edit. The tools themselves are Fieldline's, unchanged, with their own boundaries
// (no presenting, approving, sending, charging or price changes).
import { z, type ZodObject, type ZodRawShape } from 'zod';
import { AppError } from './http/errors';
import { conflict } from '../lib/http';
import { registerTool } from '../platform/mcp';
import { AGENT_TOOLS, callAgentTool } from './services/agentTools';
import { proposalsContext } from './index';
import { ensureTenant } from './services/tenants';
import type { Principal } from './context';
import { getAcceptedPaymentSchedule } from './os/accepted';
import { rulesFor } from './os/actions';

export const toolName = (fieldlineName: string) => fieldlineName.replace(/^fieldline_/, 'proposals_');

for (const tool of AGENT_TOOLS) {
  registerTool({
    name: toolName(tool.name),
    module: 'proposals',
    access: tool.annotations.readOnlyHint ? 'read' : 'write',
    description: tool.description,
    input: (tool.input as unknown as ZodObject<ZodRawShape>).shape,
    async handler(args, { principal: p }) {
      const ctx = proposalsContext();
      const tenantId = await ensureTenant(ctx, { companyName: 'ProTech Audio & Video' });
      const principal: Principal = { userId: p.userId, tenantId, displayName: p.name, email: p.email, via: p.via === 'token' ? 'token' : 'session', scopes: ['agent'], tokenId: p.tokenName };
      try {
        return await callAgentTool(ctx, principal, tool.name, args);
      } catch (error) {
        if (error instanceof AppError && error.code === 'quote_protected') throw conflict(error.message, error.code);
        throw error;
      }
    },
  });
}

// ProTech OS additions (plan 5.9): what GrokBot and the invoicing work read about ProTech OS proposals.
registerTool({
  name: 'proposals_payment_schedule',
  module: 'proposals',
  access: 'read',
  description: 'The accepted ProTech OS proposal of a job (CRM project id): total and payment milestones (deposit on acceptance, 40% on the first install day = equipment delivery day, completion), each with label, percent, amount in cents, due text and dueEvent. Null when the job has no accepted ProTech OS proposal (e.g. a D-Tools job). Read-only; nothing is invoiced or sent.',
  input: { jobId: z.string().uuid().describe('The CRM project (job) id') },
  async handler({ jobId }, { db }) {
    return { schedule: await getAcceptedPaymentSchedule(db, jobId) };
  },
});

registerTool({
  name: 'proposals_pricing_check',
  module: 'proposals',
  access: 'read',
  description: 'Checks one proposal against ProTech’s pricing rules (crew labor rate, PM 4%, mobilization 13%, UniFi cost plus configured markup, discount only as a line, at least 30 days valid, one recommended service plan, one extra-parts line, payment terms). Returns the issues; blocking ones stop sharing with the client. Read-only.',
  input: { quoteId: z.string().min(1).max(100).describe('The proposal id (proposals_workspace lists them)') },
  async handler({ quoteId }, { db }) {
    const r = await rulesFor(db, quoteId);
    return { issues: r.issues, minimumExpiry: r.minimumExpiry };
  },
});
