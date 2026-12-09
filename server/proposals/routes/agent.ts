// Owned by the transcripts/AI/agent slice.
// GET/POST /api/agent (REST adapter). In ProTech OS the agent tools are also on the one ProTech OS MCP
// endpoint (/mcp) as proposals_* tools (see ../tools.ts); Fieldline's own /mcp route is not carried over.
import type { Hono } from 'hono';
import { z } from 'zod';
import { readJson, requireAgent, type AppEnv, type C } from '../http/hono';
import { AGENT_BOUNDARIES, callAgentTool, toolCatalog, WORKFLOW_GUIDANCE } from '../services/agentTools';

export const MCP_SERVER_INFO = { name: 'protech-os', title: 'ProTech OS', version: '1.0.0' } as const;
export const MCP_MAX_BODY = 250 * 1024;

function describeTransport(c: C) {
  const ctx = c.get('ctx');
  return {
    server: MCP_SERVER_INFO,
    endpoint: `${ctx.config.baseUrl}/mcp`,
    transport: 'Streamable HTTP (POST JSON-RPC)',
    authentication: 'Authorization: Bearer <ProTech OS bot token> (Admin → Bot tokens) with the proposals:read or proposals:write scope.',
    restEquivalent: `${ctx.config.baseUrl}/api/agent/tools`,
    toolPrefix: 'proposals_',
  };
}

export function registerAgentRoutes(app: Hono<AppEnv>): void {
  // -------------------------------------------------------------------------
  // REST adapter
  // -------------------------------------------------------------------------
  app.get('/api/agent', async (c) => {
    const p = requireAgent(c);
    const ctx = c.get('ctx');
    return c.json({
      name: 'Fieldline agent API',
      version: MCP_SERVER_INFO.version,
      authenticatedAs: { via: p.via, workspace: (await ctx.db.prepare('SELECT name FROM tenants WHERE id = ?').get(p.tenantId) as { name: string }).name },
      rest: { call: 'POST /api/agent', body: '{"name":"<tool>","arguments":{...}}', response: '{"result":...} or {"error":{...}} with an HTTP status' },
      mcp: describeTransport(c),
      tools: toolCatalog(),
      boundaries: AGENT_BOUNDARIES,
      guidance: WORKFLOW_GUIDANCE,
    });
  });

  app.post('/api/agent', async (c) => {
    const p = requireAgent(c);
    const body = await readJson(c, z.object({ name: z.string().min(1).max(100), arguments: z.unknown().optional() }).strict(), MCP_MAX_BODY);
    const result = await callAgentTool(c.get('ctx'), p, body.name, body.arguments ?? {});
    return c.json({ result });
  });
}
