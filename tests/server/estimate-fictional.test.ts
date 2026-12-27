import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { customers } from '@shared/schema';
import { consultations } from '@shared/schema/consultations';
import { app, createUser, db, loggedIn, resetDb } from './helpers';
import { resetEnvCache } from '../../server/env';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';
import { checkSalesKey, pasteKey } from '../../server/proposals/consultations/settings';
import { ESTIMATE_MODEL } from '../../server/proposals/consultations/estimate-ai';
import { ESTIMATE_VERSION } from '../../server/proposals/consultations/estimate-store';

const name = 'proposals_sandbox_fictional';
const transcript = 'This is an existing home. Install two indoor access points in the Loft.';
const recorderSummary = 'One access point was discussed. The loft ceiling is accessible.';
const input = () => ({ synthetic: true, requestId: randomUUID(), transcript, recorderSummary });
const reading = {
  title: 'Loft Wi-Fi', summary: 'Wireless coverage in the loft.', scope: 'Install, configure and test the access points.',
  assumptions: [], questions: [], items: [], options: [], searches: [], prewire: [],
  requirements: [{ role:'ap', state:'include', room:'Loft', quantity:2, cites:[2], anchor:'two indoor access points', model:'' }],
};
const provider = vi.fn(async (_url: string, _options?: RequestInit) => Response.json({
  status: 'completed', usage: { input_tokens: 500, output_tokens: 100 },
  output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(reading) }] }],
}));
let manager: string;
let mint: (id: string, scope: string) => Promise<string>;
let adminId: string;
const call = (args: object, token = manager, tool = name) =>
  request(app).post('/api/agent/tools/' + tool).set('Authorization', 'Bearer ' + token).send(args);

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
  vi.stubGlobal('fetch', provider);
  resetEnvCache();
  await resetDb();
  setProposalsContext(undefined);
  await os();
  const admin = await createUser({ email: 'fictional-admin@example.com', role: 'admin' });
  adminId = admin.id;
  const session = await loggedIn(admin.email);
  mint = async (userId, scope) => (await session.post('/api/admin/tokens')
    .send({ userId, scopes: [scope], name: 'Fictional tests' }).expect(201)).body.token;
  manager = await mint(admin.id, 'proposals:write');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  provider.mockClear();
  resetEnvCache();
  setProposalsContext(undefined);
});

async function setupProvider() {
  await pasteKey(db, 'openai', 'sk-fake-sandbox-fixture', null);
  await checkSalesKey(db, async () => ({ passed: true }));
  await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,cost_cents,price_cents,labor_hours,created_at,updated_at)
    values('testap','protech','Araknis Indoor Access Point','Araknis','AN-520-AP-I','an520api','verified','araknis access point indoor',12345,47500,0.5,'2026','2026')`);
}

it('requires an admin with proposals write scope and genuine opt-in, including on the MCP mirror', async () => {
  const editor = await createUser({ email: 'pm@example.com', role: 'project_manager' });
  const args = input();
  for (const token of [manager, await mint(editor.id, 'proposals:write'), await mint(adminId, 'proposals:read')]) {
    const { body } = await request(app).get('/api/agent/tools').set('Authorization', 'Bearer ' + token).expect(200);
    const tool = body.find((t: { name: string }) => t.name === name);
    if (token === manager) {
      expect(tool).toMatchObject({ access:'write', input:{ additionalProperties:false } });
      expect(tool.input.required).toEqual(expect.arrayContaining(['synthetic','requestId','transcript']));
      expect(tool.input.required).not.toContain('confirmPaid');
    } else {
      expect(tool).toBeUndefined();
      await call({ ...args, confirmPaid:true }, token).expect(403);
      await call({ sandboxId:'0'.repeat(64) }, token, 'proposals_sandbox_result').expect(403);
    }
  }
  expect((await call(args).expect(200)).body.result).toMatchObject({ status:'provider_disabled', paidRunStarted:false });
  await setupProvider();
  for (const invalid of [
    { keepReadings:'true' }, { keepReadings:1 }, { synthetic:undefined }, { synthetic:false }, { confirmPaid:'true' }, { confirmPaid:1 }, { requestId:'test' },
    { consultationId: randomUUID() }, { customerId: randomUUID() }, { readings:[] }, { history:true },
    { priceCents:1 }, { transcript:' '.repeat(32) }, { transcript:'X'.repeat(150_001) },
    { recorderSummary:'x'.repeat(60_001) }, { recorderSummary:'Email person@example.com' },
    { recorderSummary:randomUUID() }, { transcript:transcript + ' 888-555-0111' },
  ]) await call({ ...args, confirmPaid:true, ...invalid }).expect(400);
  const cancel = { ...args, transcript: transcript + ' Owner: Cancel the whole quote request.', confirmPaid:true };
  expect((await call(cancel).expect(200)).body.result).toMatchObject({ status:'withdrawn', paidRunStarted:false });
  const ready = (await call(args).expect(200)).body.result;
  expect(ready).toMatchObject({ status:'ready', hasSummary:true, synthetic:true, model:ESTIMATE_MODEL, paidRunStarted:false });
  expect((await call({ sandboxId:ready.sandboxId }, manager, 'proposals_sandbox_result').expect(200)).body.result.run).toBeNull();
  expect((await db.execute(sql`select id from proposals.estimate_runs`)).rows).toHaveLength(0);
  expect(provider).not.toHaveBeenCalled();
});

it('sends one explicitly confirmed fictional test through the estimator, tracks usage and keeps it outside sales', async () => {
  await setupProvider();
  const args = input();
  const { sandboxId } = (await call(args).expect(200)).body.result;
  const paid = { ...args, confirmPaid:true };
  const calls = await Promise.all([call(paid).expect(200), call(paid).expect(200)]);
  expect(calls.map(r => r.body.result.paidRunStarted).sort()).toEqual([false, true]);
  for (const r of calls) expect(r.body.result.sandboxId).toBe(sandboxId);
  const retry = await call({ ...paid, requestId: args.requestId.toUpperCase() }).expect(200);
  expect(retry.body.result).toMatchObject({ status:'completed', sandboxId, paidRunStarted:false });
  await call({ ...paid, recorderSummary:'A different visit.' }).expect(409);
  await call({ ...paid, transcript: transcript + ' Move one speaker.' }).expect(409);
  expect(provider).toHaveBeenCalledTimes(1);
  const [url, options] = provider.mock.calls[0]!;
  expect(url).toBe('https://api.openai.com/v1/responses');
  const requestBody = JSON.parse(String(options?.body));
  expect(requestBody).toMatchObject({ model:ESTIMATE_MODEL, store:false, prompt_cache_options:{ mode:'explicit' } });
  expect(requestBody.input).toBeTypeOf('string');
  const prompt = JSON.parse(requestBody.input);
  expect(prompt.transcript[1]).toContain('Install two indoor access points in the Loft.');
  expect(prompt.recorderSummary).toContain('The loft ceiling is accessible.');
  expect(requestBody.input).not.toMatch(/12345|costCents|priceCents|requestId/);
  const { run } = (await call({ sandboxId }, manager, 'proposals_sandbox_result').expect(200)).body.result;
  expect(run.report).not.toHaveProperty('fictionalReadings');
  expect(run).toMatchObject({ inputTokens:500, outputTokens:100, costCents:0.8, status:'completed',
    report:{ version:ESTIMATE_VERSION, customer:null, history:{ eligible:0 }, benchmark:null, rateCents:29500,
      engineering:{ searches:0 }, items:[{ sku:'AN-520-AP-I', quantity:2, hours:1.25, programmingMinutes:15, evidence:'' }] } });
  expect((await call({ digest:sandboxId }, manager, 'proposals_blind_result').expect(200)).body.result.run).toBeNull();
  expect((await call({}, manager, 'proposals_list_estimates').expect(200)).body.result.items).toEqual([]);
  expect((await db.execute(sql`select request_id from proposals.estimate_runs`)).rows).toEqual([{ request_id:args.requestId }]);
  const audit = await db.execute(sql`select action, "after" from core.audit_log where action in ('estimating.sandbox','tool.proposals_sandbox_fictional')`);
  expect(audit.rows.filter(r => r.action === 'estimating.sandbox')).toMatchObject([{ after:{ synthetic:true, model:ESTIMATE_MODEL } }]);
  expect(JSON.stringify(audit.rows)).not.toMatch(/ceiling|loft|sk-fake/);
  expect(await db.select().from(consultations)).toEqual([]);
  expect(await db.select().from(customers)).toEqual([]);
  expect((await db.execute(sql`select id::text from proposals.quotes union all select id::text from proposals.clients
    union all select id::text from proposals.opportunities union all select id::text from proposals.transcripts
    union all select id::text from core.inbox_items`)).rows).toEqual([]);
  expect((await db.execute(sql`select id from proposals.products`)).rows).toEqual([{ id:'testap' }]);
});

it('prevents two payloads spending on one ID, even if the provider fails after metering', async () => {
  await setupProvider();
  const args = { ...input(), confirmPaid:true };
  provider.mockImplementationOnce(async () => Response.json({ usage: { input_tokens: 100, output_tokens: 8 }, output:[] }));
  const changed = { ...args, recorderSummary: 'An amended summary.' };
  const results = await Promise.all([call(args), call(changed)]);
  expect(results.map(r => r.status).sort()).toEqual([200,409]);
  const winner = results[0]!.status === 200 ? args : changed;
  const retry = (await call(winner).expect(200)).body.result;
  expect(retry).toMatchObject({ status:'failed', paidRunStarted:false });
  const { run } = (await call({ sandboxId:retry.sandboxId }, manager, 'proposals_sandbox_result').expect(200)).body.result;
  expect(run).toMatchObject({ inputTokens:100, outputTokens:8, status:'failed', report:null });
  expect(provider).toHaveBeenCalledTimes(1);
});

it('reuses only explicitly saved fictional answers without a second paid call or a new record', async () => {
  await setupProvider();
  const args = { ...input(), keepReadings:true };
  const exercise = { ...reading, clientInstallations:[], laborEvidence:[] };
  provider.mockImplementationOnce(async () => Response.json({
    status:'completed', usage:{ input_tokens:500, output_tokens:100 }, id:'provider-only',
    output:[{ type:'message', content:[{ type:'output_text', text:JSON.stringify(exercise) }] }],
  }));
  const ready = (await call(args).expect(200)).body.result;
  expect(provider).not.toHaveBeenCalled();
  const paid = (await call({ ...args, confirmPaid:true }).expect(200)).body.result;
  expect(paid).toMatchObject({ sandboxId:ready.sandboxId, paidRunStarted:true });
  const { run } = (await call({ sandboxId:paid.sandboxId }, manager, 'proposals_sandbox_result').expect(200)).body.result;
  expect(run.report.fictionalReadings.map((s:string) => JSON.parse(s))).toEqual([exercise]);
  expect(JSON.stringify(run)).not.toMatch(/provider-only|sk-fake|loft ceiling is accessible/i);
  const again = (await call({
    synthetic:true, transcript, recorderSummary, readings:run.report.fictionalReadings,
  }, manager, 'proposals_rehearse_estimate').expect(200)).body.result;
  expect(again).toMatchObject({ saved:false, paidRunStarted:false, passes:1, status:'review' });
  expect(again.report.fictionalReadings).toBeUndefined();
  expect(again.report.totalCents).toBe(run.report.totalCents);
  expect(again.report.selection).toEqual(run.report.selection);
  const retry = (await call({ ...args, keepReadings:undefined, confirmPaid:true }).expect(200)).body.result;
  expect(retry.paidRunStarted).toBe(false);
  expect(provider).toHaveBeenCalledTimes(1);
  expect((await db.execute(sql`select id from proposals.estimate_runs`)).rows).toHaveLength(1);
  await call({ ...args, confirmPaid:true, consultationId:randomUUID() }, manager, 'proposals_sandbox_estimate').expect(400);
});

it.each(['contact@example.net', 'sk-fake-prohibited-key', 'https://example.invalid/path'])(
  'omits the entire fictional replay if a reading contains restricted content (%s)', async text => {
    await setupProvider();
    provider.mockImplementationOnce(async () => Response.json({
      status:'completed', usage:{ input_tokens:400, output_tokens:100 },
      output:[{ type:'message', content:[{ type:'output_text',
        text:JSON.stringify({ ...reading, clientInstallations:[], laborEvidence:[], options:[text] }) }] }],
    }));
    const { sandboxId } = (await call({ ...input(), keepReadings:true, confirmPaid:true }).expect(200)).body.result;
    const { run } = (await call({ sandboxId }, manager, 'proposals_sandbox_result').expect(200)).body.result;
    expect(run.status).toBe('completed');
    expect(run.report).not.toHaveProperty('fictionalReadings');
    expect(provider).toHaveBeenCalledTimes(1);
  });

it('records cache writes once even when a response fails after usage, without resubmitting', async () => {
  await setupProvider();
  const args = { ...input(), confirmPaid:true };
  provider.mockImplementationOnce(async () => Response.json({
    status:'incomplete', output:[], usage:{
      input_tokens:5000, output_tokens:100, input_tokens_details:{
        cached_tokens:1000, cache_write_tokens:3000,
        cache_write_tokens_details:{ ttl_30m_tokens:1000, ttl_12h_tokens:2000 },
      },
    },
  }));
  const { sandboxId } = (await call(args).expect(200)).body.result;
  const { run } = (await call({ sandboxId }, manager, 'proposals_sandbox_result').expect(200)).body.result;
  expect(run).toMatchObject({ inputTokens:5000, outputTokens:100, status:'failed', report:null });
  expect(run.costCents).toBeCloseTo((1000*8 + 1000*0.4 + 1000*10 + 2000*20 + 100*40) / 10000, 6);
  const check = (await call(args).expect(200)).body.result;
  expect(check.paidRunStarted).toBe(false);
  expect(provider).toHaveBeenCalledTimes(1);
});
