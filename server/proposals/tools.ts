// Fieldline's agent tools on the one ProTech OS MCP endpoint (plan §5). Each fieldline_<name> tool becomes
// proposals_<name>; read tools need proposals:read, write tools proposals:write, and the token's user needs
// Proposals view or edit. The tools themselves are Fieldline's, unchanged, with their own boundaries
// (no presenting, approving, sending, charging or price changes).
import type { ZodObject, ZodRawShape } from 'zod';
import { registerTool } from '../platform/mcp';
import { AGENT_TOOLS, callAgentTool } from './services/agentTools';
import { proposalsContext } from './index';
import { ensureTenant } from './services/tenants';
import type { Principal } from './context';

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
      return callAgentTool(ctx, principal, tool.name, args);
    },
  });
}
