// Fieldline's test helpers, on ProTech OS's test database. Each test owner gets its own tenant, so the
// Fieldline isolation tests keep their meaning; sign-in is ProTech OS's, so a "session" here is the
// principal the /api/proposals bridge would pass in, and an "agent token" is an agent-only principal.
import { createApp } from '../../../server/proposals/app';
import { loadConfig, type AppConfig } from '../../../server/proposals/config';
import type { AppContext, Clock, FetchFn, Principal } from '../../../server/proposals/context';
import { createDb } from '../../../server/proposals/db';
import { silentLogger } from '../../../server/proposals/log';
import { ensureTenant } from '../../../server/proposals/services/tenants';
import { executeCommand, loadWorkspace } from '../../../server/proposals/services/workspace';
import { getPool } from '../../../server/db';
import type { WorkspaceCommandInput } from '@shared/proposals/commands';
import { workspaceCommandSchema } from '@shared/proposals/commands';

export const TEST_ORIGIN = 'http://localhost:8787';

export class FixedClock implements Clock {
  constructor(public t: Date = new Date('2026-11-18T15:00:00.000Z')) {}
  now() {
    return new Date(this.t.getTime());
  }
  advance(ms: number) {
    this.t = new Date(this.t.getTime() + ms);
  }
}

export interface TestEnv {
  ctx: AppContext;
  app: ReturnType<typeof createApp>;
  clock: FixedClock;
}

export async function makeEnv(overrides: { env?: Record<string, string>; fetch?: FetchFn; providers?: AppContext['providers'] } = {}): Promise<TestEnv> {
  const config: AppConfig = loadConfig({
    NODE_ENV: 'test',
    APP_BASE_URL: TEST_ORIGIN,
    BUSINESS_TIMEZONE: 'America/New_York',
    ...overrides.env,
  });
  const clock = new FixedClock();
  const ctx: AppContext = {
    config,
    db: createDb(getPool()),
    log: silentLogger,
    clock,
    fetch: overrides.fetch ?? (async () => {
      throw new Error('Unexpected outbound network call in test');
    }),
    providers: overrides.providers,
  };
  return { ctx, app: createApp(ctx), clock };
}

export interface TestOwner {
  principal: Principal;
  /** Stands in for Fieldline's session cookie: the bridge principal for browser requests. */
  cookie: string;
  tenantId: string;
  userId: string;
  /** Agent-only credential (Fieldline's agent token; a ProTech OS bot token in production). */
  agentToken: string;
}

const principals = new Map<string, Principal>();
let counter = 0;
export async function makeOwner(env: TestEnv, name = 'Test Owner'): Promise<TestOwner> {
  counter++;
  const email = `owner${counter}-${Date.now()}@fieldline.test`;
  const tenantId = await ensureTenant(env.ctx, {
    id: `tn_test_${counter}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    companyName: `TEST Integrations ${counter}`,
    sampleData: true,
    company: { email: 'office@example.test', phone: '555-0100', address: '1 Test Way, Testville' },
  });
  const userId = crypto.randomUUID();
  const principal: Principal = { userId, tenantId, displayName: name, email, via: 'session', scopes: ['owner', 'agent'] };
  const cookie = `session-${counter}-${crypto.randomUUID()}`;
  const agentToken = `agent-${counter}-${crypto.randomUUID()}`;
  principals.set(cookie, principal);
  principals.set(agentToken, { ...principal, via: 'token', scopes: ['agent'], tokenId: agentToken });
  return { principal, cookie, tenantId, userId, agentToken };
}

async function send(env: TestEnv, principal: Principal | null, method: string, path: string, body: unknown, headers: Record<string, string>) {
  const res = await env.app.request(path, { method, headers, body: body === undefined ? undefined : typeof body === 'string' || body instanceof FormData ? (body as BodyInit) : JSON.stringify(body) }, { principal });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, body: json, headers: res.headers };
}

/** JSON request as the browser app would send it (signed in). */
export async function api(env: TestEnv, owner: TestOwner | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { origin: TEST_ORIGIN, ...headers };
  if (body !== undefined && !h['content-type'] && !(body instanceof FormData)) h['content-type'] = 'application/json';
  return send(env, owner ? principals.get(owner.cookie)! : null, method, path, body, h);
}

/** Agent request (agent-only credential, no browser session). */
export async function agentApi(env: TestEnv, token: string, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { ...headers };
  if (body !== undefined && !h['content-type']) h['content-type'] = 'application/json';
  return send(env, principals.get(token) ?? null, method, path, body, h);
}

/** Run a workspace command directly through the shared service (latest revision). */
export async function run(env: TestEnv, owner: TestOwner, command: WorkspaceCommandInput, opts: { revision?: number; requestId?: string } = {}) {
  const revision = opts.revision ?? (await loadWorkspace(env.ctx, owner.tenantId)).revision;
  return executeCommand(env.ctx, owner.principal, { command: workspaceCommandSchema.parse(command), revision, requestId: opts.requestId });
}

export function ws(env: TestEnv, owner: TestOwner) {
  return loadWorkspace(env.ctx, owner.tenantId);
}

/** Inserts a priced product directly through the catalog service. */
export async function addProduct(env: TestEnv, owner: TestOwner, p: Partial<{ name: string; sku: string; manufacturer: string; priceCents: number; costCents: number; laborHours: number; taxable: boolean; pricingStatus: 'verified' | 'needs_price' | 'sample'; imageUrl: string; category: string }> = {}) {
  const r = await run(env, owner, {
    type: 'product.save',
    product: {
      name: p.name ?? 'TEST Amplifier',
      sku: p.sku ?? `SKU-${Math.random().toString(36).slice(2, 8)}`,
      manufacturer: p.manufacturer ?? 'TestCo',
      priceCents: p.priceCents ?? 69_900,
      costCents: p.costCents ?? 45_000,
      laborHours: p.laborHours ?? 1.5,
      taxable: p.taxable ?? true,
      pricingStatus: p.pricingStatus ?? 'verified',
      imageUrl: p.imageUrl ?? '',
      category: p.category ?? 'Audio',
    },
  });
  return r.selectedId!;
}

/** Creates client + opportunity + open quote; returns IDs. */
export async function scaffoldQuote(env: TestEnv, owner: TestOwner, name = 'TEST Residence AV') {
  const clientId = (await run(env, owner, { type: 'client.save', client: { name: 'TEST Client Family', contact: 'Pat Example', email: 'pat@example.test' } })).selectedId!;
  const opportunityId = (await run(env, owner, { type: 'opportunity.create', clientId, name })).selectedId!;
  const quoteId = (await run(env, owner, { type: 'quote.create', opportunityId })).selectedId!;
  return { clientId, opportunityId, quoteId };
}

/**
 * A raw request like Fieldline's tests made with env.app.request: the principal comes from the test
 * "session cookie" or "Bearer token" in the headers, as Fieldline's own sign-in resolved it.
 */
export function appRequest(env: TestEnv, path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  let principal: Principal | null = null;
  const bearer = /^Bearer\s+(\S+)$/i.exec(headers.get('authorization') ?? '')?.[1];
  if (bearer) principal = principals.get(bearer) ?? null;
  else for (const part of (headers.get('cookie') ?? '').split(/;\s*/)) principal ??= principals.get(part) ?? null;
  return env.app.request(path, init, { principal });
}
