import { ESTIMATING_READ_SCOPE, isGrokBridge, MESSAGE_SCOPES } from '../access/dedicated-scopes';
// GrokBot access (plan §5): one MCP endpoint at /mcp plus a REST mirror at /api/agent/tools.
// Tools register here with their module and read/write scope. The old apps' tools keep their
// names under a module prefix (e.g. `projects_list_projects`), so GrokBot routines move over by
// changing the URL and token.
import { Router, type Request } from 'express';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z, type ZodRawShape } from 'zod';
import { MODULES, atLeast } from '@shared/modules';
import type { Db } from '../db';
import { badRequest, forbidden, notFound, unauthorized } from '../lib/http';
import { hasScope } from '../access/middleware';
import type { Principal } from '../access/permissions';
import { newStreamId, revision, toolEvents } from './mcp-refresh';
import { audit } from '../core/audit';
import { toolWriteReceipt } from './tool-audit';

export const BOT_SCOPES: string[] = ['core:read', 'feedback:read', 'feedback:write', 'bridge:read', 'operations:read', 'dispatch:write', ESTIMATING_READ_SCOPE, ...MODULES.flatMap((m) => [`${m.key}:read`, `${m.key}:write`]), ...MESSAGE_SCOPES];

export interface ToolContext {
  db: Db;
  principal: Principal;
  req: Request;
}

export interface ToolDef<S extends ZodRawShape = ZodRawShape> {
  name: string;
  module: string;
  /** Name prefix when it is not the module key (e.g. `business_rules_get` is a core tool; `calendar_` tools sit under the Customers permission). */
  prefix?: string;
  access: 'read' | 'write';
  description: string;
  input: S;
  /** Reject extra fields before a sensitive action, including through the SDK. */
  strictInput?: boolean;
  tokenOnly?: boolean;
  /** Additional module policy. May only narrow ordinary role and token access. */
  permitted?: (principal: Principal) => boolean;
  handler: (args: z.infer<z.ZodObject<S>>, ctx: ToolContext) => Promise<unknown>;
}

const tools = new Map<string, ToolDef>();

// Build-time route review. Runtime discovery must always use visibleTools(principal).
export function isRegisteredTool(name: string) {
  return tools.has(name);
}

export function registerTool<S extends ZodRawShape>(def: ToolDef<S>) {
  const prefix = def.prefix ?? def.module;
  if (!/^[a-z0-9]+_[a-z0-9_]+$/.test(def.name) || !def.name.startsWith(`${prefix}_`)) {
    throw new Error(`Tool name ${def.name} must start with "${prefix}_"`);
  }
  tools.set(def.name, def as unknown as ToolDef);
}

/** Tools this principal may call: module level (view for read, edit for write) and token scope. */
export function visibleTools(p: Principal): ToolDef[] {
  return [...tools.values()].filter((t) => allowed(p, t));
}

const dispatchTools = new Set(['timeclock_dispatch_options', 'timeclock_list_dispatch', 'timeclock_update_dispatch']);
const operationsTools = new Set(['protrack_delivery_status', 'inventory_stock_status', 'projects_readiness_status']);
const estimatingTools = new Set(['proposals_feedback_summary', 'proposals_estimate_performance_summary']);

function allowed(p: Principal, t: ToolDef): boolean {
  if (t.permitted && !t.permitted(p)) return false;
  if (t.tokenOnly && p.via !== 'token') return false;
  // Explicit opt-in for public channel text. Never inherit a session, broad token or other scope.
  if (p.via === 'token' && p.scopes?.some(scope => MESSAGE_SCOPES.includes(scope))) {
    return p.isAdmin && p.scopes.length === 1 && t.module === 'messages'
      && (t.access === 'read' || p.scopes[0] === 'messages:write');
  }
  if (t.module === 'messages') return false;
  // Separate from ordinary proposal access, even for wildcard and admin tokens.
  if (p.via === 'token' && p.scopes?.includes(ESTIMATING_READ_SCOPE)) {
    return p.scopes.length === 1 && estimatingTools.has(t.name) && t.access === 'read'
      && t.module === 'proposals' && p.access.proposals === 'manage';
  }
  if (estimatingTools.has(t.name)) return false;
  // Exact lookups only. Existing module read scopes may include costs, contacts or WiFi details.
  if (p.via === 'token' && p.scopes?.includes('operations:read')) {
    return p.scopes.length === 1 && operationsTools.has(t.name) && t.access === 'read'
      && atLeast(p.access[t.module] ?? 'none', 'view');
  }
  if (operationsTools.has(t.name)) return false;
  if (p.via === 'token' && p.scopes?.includes('bridge:read')) {
    if (!isGrokBridge(p.scopes)) return false;
    if (t.name === 'core_connection_check' || t.name === 'core_release_notes') return true;
    if (!p.scopes.includes('dispatch:write')) return false;
  }
  if (p.via === 'token' && p.scopes?.includes('dispatch:write')) {
    return (p.scopes.length === 1 || isGrokBridge(p.scopes)) && p.access.timeclock === 'manage' && dispatchTools.has(t.name);
  }
  if(t.name==='core_connection_check') return false;
  // Staff feedback is private, with no ordinary sidebar module. A token must opt in explicitly.
  if (t.module === 'feedback') {
    if (p.via === 'session') return true;
    return p.via === 'token' && (p.scopes ?? []).some(scope =>
      scope === 'feedback:write' || (scope === 'feedback:read' && t.access === 'read'));
  }
  const need = t.access === 'read' ? 'view' : 'edit';
  if (t.module === 'core') return p.via !== 'token' || (p.scopes ?? []).includes('core:read');
  return atLeast(p.access[t.module] ?? 'none', need) && hasScope(p, t.module, need);
}

function inputSchema(tool: ToolDef) {
  return tool.strictInput ? z.strictObject(tool.input) : z.object(tool.input);
}

async function callTool(db: Db, req: Request, name: string, rawArgs: unknown) {
  const p = req.principal;
  if (!p) throw unauthorized();
  const tool = tools.get(name);
  if (!tool) throw notFound(`No tool named ${name}.`);
  if (!allowed(p, tool)) throw forbidden('This token cannot use that tool.');
  const parsed = inputSchema(tool).safeParse(rawArgs ?? {});
  if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? 'Invalid tool arguments.');
  const args = parsed.data;
  const result = await tool.handler(args, { db, principal: p, req });
  if (tool.access === 'write') {
    const after = toolWriteReceipt(name, args, result);
    await audit(db, req, { module: tool.module, action: `tool.${name}`, after });
  }
  return result;
}

export function mcpRoutes(db: Db) {
  const r = Router();

  r.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store').set('X-ProTech-Revision', revision);
    next();
  });

  // Stateless Streamable HTTP: a fresh server per request, filtered to the caller's tools.
  r.post('/', async (req, res) => {
    const p = req.principal;
    if (!p || p.via !== 'token') throw unauthorized('Use a ProTech OS bot token.');
    if (req.body?.method === 'initialize') res.set('Mcp-Session-Id', newStreamId());
    const server = new McpServer({ name: 'protech-os', version: '0.1.0' });
    const visible = visibleTools(p);
    // The SDK normally installs tools/list on first registration. A valid
    // restricted token with no visible tools must still get a usable catalog.
    if (visible.length === 0) {
      server.server.registerCapabilities({ tools: {} });
      server.server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [] }));
    }
    for (const t of visible) {
      server.registerTool(
        t.name,
        { description: t.description, inputSchema: inputSchema(t), annotations: { readOnlyHint: t.access === 'read' } },
        async (args: unknown) => {
          try {
            const result = await callTool(db, req, t.name, args);
            return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
          } catch (err) {
            return { isError: true, content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }] };
          }
        },
      );
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  });

  const notAllowed = (_req: Request, res: import('express').Response) => {
    res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
  };
  r.get('/', toolEvents());
  r.delete('/', notAllowed);
  return r;
}

export function agentRestRoutes(db: Db) {
  const r = Router();
  // @mcp skip Registry discovery is provided directly by the MCP tools list protocol.
  r.get('/tools', (req, res) => {
    const p = req.principal;
    if (!p) throw unauthorized();
    res.set('Cache-Control', 'private, no-store').set('X-ProTech-Revision', revision);
    res.json(visibleTools(p).map((t) => ({ name: t.name, module: t.module, access: t.access, description: t.description, input: z.toJSONSchema(inputSchema(t), { io: 'input' }) })));
  });
  r.post('/tools/:name', async (req, res) => {
    res.json({ result: await callTool(db, req, String(req.params.name), req.body) });
  });
  return r;
}

// ---------- Core tools ----------

registerTool({
  name: 'core_whoami',
  module: 'core',
  access: 'read',
  description: 'Who this token acts as, including its own stable account ID, scopes, ProTech OS modules and live tool names. Identity does not establish eligibility for owner-only actions.',
  input: {},
  async handler(_args, { principal }) {
    return {
      user: { id: principal.userId, name: principal.name, email: principal.email, role: principal.roleName },
      token: principal.tokenName ?? null,
      scopes: principal.scopes ?? [],
      revision,
      tools: visibleTools(principal).map((tool) => tool.name).sort(),
      modules: MODULES.filter((m) => principal.access[m.key] !== 'none').map((m) => ({ key: m.key, name: m.name, level: principal.access[m.key] })),
    };
  },
});

registerTool({
  name: 'core_list_modules',
  module: 'core',
  access: 'read',
  description: 'All ProTech OS modules with their build phase and the old app each replaces.',
  input: {},
  async handler() {
    return MODULES.map((m) => ({ key: m.key, name: m.name, description: m.description, phase: m.phase, replaces: m.source }));
  },
});
