import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { engineeringRuns, engineeringSettings, auditLog } from '@shared/schema';
import {
  checkSalesKey,
  currentSalesRules,
  pasteKey,
  removePastedKey,
  saveRulesSource,
} from '../../server/proposals/consultations/settings';
import { addReferences } from '../../server/engineering/notion';
import { configure, publicSettings, reserve } from '../../server/engineering/settings';
import { MODEL } from '../../server/engineering/research';
import { resetEnvCache } from '../../server/env';
import { createUser, db, loggedIn, resetDb } from './helpers';
import type { EngineeringSource } from '@shared/engineering';

const sales = 'sk-synthetic-sales-0000000';
const dedicated = 'sk-synthetic-engineering-0000';
const pageId = 'a'.repeat(32);
const token = 'ntn_synthetic_shared';
const pilot = { enabled: true, auto: false, monthlyLimit: 3 };
const connected = () => checkSalesKey(db, async () => ({ passed: true }));
const check = '/api/proposals/os/engineering/connections/check';
const ctx = () => ({ sources: [] as EngineeringSource[], warnings: [] as string[] });
beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32, 3).toString('base64'));
  for (const k of [
    'ENGINEERING_NOTION_TOKEN',
    'ENGINEERING_NOTION_PAGE_IDS',
    'PROPOSAL_RULES_NOTION_PAGE_ID',
    'PROPOSAL_RULES_NOTION_TOKEN',
  ])
    vi.stubEnv(k, '');
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw Error('External access disabled');
    }),
  );
  resetEnvCache();
  await resetDb();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvCache();
});
it('requires a tested Sales key and an independent opt-in, follows rotation and stops when removed', async () => {
  await pasteKey(db, 'openai', sales, null);
  expect(await publicSettings(db)).toMatchObject({ keyConfigured: false, enabled: false });
  await expect(configure(db, pilot)).rejects.toThrow();
  await connected();
  expect(await publicSettings(db)).toMatchObject({ keyConfigured: true, keySource: 'sales', enabled: false, monthlyLimit: 0 });
  expect(await reserve(db, randomUUID())).toBeNull();
  await configure(db, pilot);
  expect(await reserve(db, randomUUID())).toBe(sales);
  expect((await db.select().from(engineeringSettings))[0].sealedKey).toBeNull();
  await pasteKey(db, 'openai', sales + '-new', null);
  expect(await reserve(db, randomUUID())).toBeNull();
  await connected();
  expect(await reserve(db, randomUUID())).toBe(sales + '-new');
  await removePastedKey(db, 'openai', null);
  expect(await reserve(db, randomUUID())).toBeNull();
  expect((await publicSettings(db)).used).toBe(2);
  expect(fetch).not.toHaveBeenCalled();
});
it('honors a dedicated key and never falls back to shared billing on decryption failure', async () => {
  await pasteKey(db, 'openai', sales, null);
  await connected();
  await configure(db, { ...pilot, apiKey: dedicated });
  expect(await reserve(db, randomUUID())).toBe(dedicated);
  await db.update(engineeringSettings).set({ sealedKey: 'invalid' });
  expect(await reserve(db, randomUUID())).toBeNull();
  expect(await publicSettings(db)).toMatchObject({ keyConfigured: false, keySource: 'dedicated', used: 1 });
});

const pref = 'Preferred product: ceiling speaker = Origin Acoustics | D85';
function block(type: string, content: string) {
  return {
    object: 'block',
    type,
    parent: { type: 'page_id', page_id: pageId },
    last_edited_time: '2026-12-01',
    in_trash: false,
    archived: false,
    has_children: false,
    [type]: { rich_text: [{ type: 'text', plain_text: content, href: null, text: { content, link: null } }] },
  };
}
function notion(extra: unknown[] = []) {
  return Response.json({
    object: 'list',
    has_more: false,
    next_cursor: null,
    results: [
      block('heading_2', 'ProTech OS approved proposal rules'),
      block('paragraph', pref),
      block('heading_2', 'Instructions'),
      block('paragraph', 'Leave this out.'),
      ...extra,
    ],
  });
}
const rules = [
  block('heading_2', 'ProTech OS approved engineering rules'),
  block('bulleted_list_item', 'Check source selection and sync.'),
  block('heading_2', 'Archive'),
  block('paragraph', 'Obsolete guidance.'),
];
it('reads one shared page once and keeps Engineering and Sales rules separate', async () => {
  const fake = vi.fn(async () => notion(rules));
  vi.stubGlobal('fetch', fake);
  await saveRulesSource(db, { pageId, token }, null);
  expect((await currentSalesRules(db, '')).trim()).toBe(pref);
  fake.mockClear();
  const state = ctx();
  await addReferences(db, state);
  expect(fake).toHaveBeenCalledTimes(1);
  expect(state.sources.map((s) => s.text.trim())).toEqual([pref, 'Check source selection and sync.']);
  expect(state.warnings).toEqual([]);
  fake.mockImplementation(async () => notion());
  const optional = ctx();
  await addReferences(db, optional);
  expect(optional.sources.map((s) => s.text.trim())).toEqual([pref]);
  expect(optional.warnings).toEqual([]);
  fake.mockImplementation(async () => notion([...rules, ...rules]));
  const duplicate = ctx();
  await addReferences(db, duplicate);
  expect(duplicate.sources.map((s) => s.text.trim())).toEqual([pref]);
  expect(duplicate.warnings).toHaveLength(1);
});
it('only admins can check saved access, without inference, usage or secrets in status', async () => {
  await createUser({ email: 'engineer@example.test', role: 'project_manager' });
  await createUser({ email: 'boss@example.test', role: 'admin' });
  const pm = await loggedIn('engineer@example.test');
  const admin = await loggedIn('boss@example.test');
  await pm.post(check).send({}).expect(403);
  expect(fetch).not.toHaveBeenCalled();
  await pasteKey(db, 'openai', sales, null);
  await connected();
  vi.stubEnv('PROPOSAL_RULES_NOTION_TOKEN', token);
  vi.stubEnv('PROPOSAL_RULES_NOTION_PAGE_ID', pageId);
  const fake = vi.fn(async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    if (url === 'https://api.openai.com/v1/models/' + MODEL && h.get('Authorization') === 'Bearer ' + sales)
      return Response.json({ id: MODEL });
    if (url.includes('api.notion.com/v1/blocks/' + pageId + '/') && h.get('Authorization') === 'Bearer ' + token)
      return notion(rules);
    return new Response(null, { status: 401 });
  });
  vi.stubGlobal('fetch', fake);
  const state = await admin.post(check).send({}).expect(200);
  expect(state.body).toEqual({ openai: 'available', preferences: true, technical: true, notionWarning: false });
  expect(fake).toHaveBeenCalledTimes(2);
  for (const [, init] of fake.mock.calls) {
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
  }
  expect(await db.select().from(engineeringRuns)).toHaveLength(0);
  const settings = await publicSettings(db);
  expect(settings).toMatchObject({ enabled: false, keySource: 'sales', notionSource: 'proposals' });
  fake.mockImplementation(async () => new Response(sales + token, { status: 403 }));
  const failed = await admin.post(check).send({}).expect(200);
  expect(failed.body).toEqual({ openai: 'restricted', preferences: false, technical: false, notionWarning: true });
  const data = JSON.stringify([settings, state.body, failed.body, await db.select().from(auditLog)]);
  for (const secret of [sales, token, pageId, pref]) expect(data).not.toContain(secret);
});

const samplePath = '/api/proposals/os/engineering/connections/sample';
const approval = { confirm: 'paid-web-test' };
async function sampleAdmin() {
  await createUser({ email: 'sample-admin@example.test', role: 'admin' });
  await pasteKey(db, 'openai', sales, null);
  await connected();
  return loggedIn('sample-admin@example.test');
}
it('runs the fixed public web test once, even across simultaneous admin requests, without enrolling any proposal', async () => {
  const admin = await sampleAdmin();
  await createUser({ email: 'sample-manager@example.test', role: 'project_manager' });
  const pm = await loggedIn('sample-manager@example.test');
  await pm.post(samplePath).send(approval).expect(403);
  await admin.post(samplePath).send({}).expect(400);
  await admin
    .post(samplePath)
    .send({ ...approval, query: 'different data' })
    .expect(400);
  expect(fetch).not.toHaveBeenCalled();
  const url = 'https://example.com/lynk';
  const answer = {
    findings: [
      {
        part: 0,
        title: 'Confirm input',
        url,
        excerpt: 'EA-300-LYNK supports local casting.',
        detail: 'Check Control4 input.',
        result: 'needs_test',
        nextStep: 'Test wireless grouping.',
        alternatives: [],
      },
    ],
  };
  const fake = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({
      status: 'completed',
      usage: { input_tokens: 123, output_tokens: 45 },
      output: [
        { type: 'web_search_call', status: 'completed', action: { sources: [{ url }, { url }] } },
        { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(answer) }] },
      ],
    }),
  );
  vi.stubGlobal('fetch', fake);
  const responses = await Promise.all([admin.post(samplePath).send(approval), admin.post(samplePath).send(approval)]);
  expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
  expect(fake).toHaveBeenCalledTimes(1);
  const payload = JSON.parse(String(fake.mock.calls[0][1].body));
  expect(payload).toMatchObject({ model: MODEL, tools: [{ type: 'web_search' }], tool_choice: 'required', store: false });
  const input = JSON.parse(payload.input);
  expect(input).toEqual({
    parts: [{ brand: 'Episode', model: 'EA-300-LYNK', question: expect.stringMatching(/Control4.*wirelessly.*synchronized/) }],
  });
  const report = responses.find((r) => r.status === 200)?.body;
  expect(report).toMatchObject({
    http: 200,
    status: 'cited',
    searches: 1,
    sources: 1,
    inputCount: 123,
    outputCount: 45,
    citations: [{ url }],
  });
  expect((await admin.get('/api/proposals/os/engineering/reviews')).body).toMatchObject({ sample: report, reviews: [] });
  expect((await pm.get('/api/proposals/os/engineering/reviews')).body.sample).toBeUndefined();
  expect(await publicSettings(db)).toMatchObject({ used: 0, enabled: false, monthlyLimit: 0, auto: false });
  expect(JSON.stringify(await db.select().from(auditLog))).not.toContain(sales);
});
it('keeps failed tests consumed, shows the provider status and discards the error body', async () => {
  const admin = await sampleAdmin();
  const fake = vi.fn(async () => new Response('private vendor error ' + sales, { status: 403 }));
  vi.stubGlobal('fetch', fake);
  const response = await admin.post(samplePath).send(approval).expect(200);
  expect(response.body).toMatchObject({ http: 403, status: 'failed', searches: 0, citations: [] });
  expect(JSON.stringify(response.body)).not.toContain(sales);
  await admin.post(samplePath).send(approval).expect(409);
  expect(fake).toHaveBeenCalledTimes(1);
});

it('authorizes each retest separately and stops after a successful cited answer', async () => {
  const admin = await sampleAdmin();
  const url = 'https://docs.control4.com/guide';
  const fake = vi.fn(async () =>
    Response.json({
      status: 'completed',
      usage: { input_tokens: 22, output_tokens: 42 },
      output: [
        {
          type: 'web_search_call',
          status: 'completed',
          action: { sources: [{ url }, { url: 'https://docs.control4.com.example.org/bad' }] },
        },
        { type: 'message', phase: 'commentary', content: [{ type: 'output_text', text: 'Looking at product documentation.' }] },
        {
          type: 'message',
          phase: 'final_answer',
          content: [
            {
              type: 'output_text',
              text: JSON.stringify({
                findings: [
                  {
                    part: 0,
                    title: 'Test audio',
                    url,
                    excerpt: 'EA-300-LYNK supports local casting.',
                    detail: 'Check Control4 input.',
                    result: 'needs_test',
                    nextStep: 'Test wireless grouping.',
                    alternatives: [],
                  },
                ],
              }),
            },
          ],
        },
      ],
    }),
  );
  fake.mockImplementationOnce(async () =>
    Response.json({ status: 'completed', usage: { input_tokens: 24, output_tokens: 5 }, output: [] }),
  );
  vi.stubGlobal('fetch', fake);
  await admin
    .post(samplePath)
    .send({ ...approval, retryOf: randomUUID() })
    .expect(409);
  const { body: failed } = await admin.post(samplePath).send(approval).expect(200);
  expect(failed.status).toBe('failed');
  expect(failed.diagnostic).toContain('search activity');
  expect(failed.retryOf).toBeTruthy();
  const retry = { ...approval, retryOf: failed.retryOf };
  const results = await Promise.all([admin.post(samplePath).send(retry), admin.post(samplePath).send(retry)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
  const report = results.find((r) => r.status === 200)?.body;
  expect(report).toMatchObject({ status: 'cited', sources: 2, primarySources: [url] });
  expect(report.retryOf).toBeUndefined();
  await admin.post(samplePath).send(retry).expect(409);
  await admin.post(samplePath).send(approval).expect(409);
  expect(fake).toHaveBeenCalledTimes(2);
  expect((await admin.get('/api/proposals/os/engineering/reviews')).body.sample).toEqual(report);
});

it('checks only newly added unknown network models once per day inside the automatic allowance', async () => {
  const { catalogResearch } = await import('../../server/engineering/catalog-research');
  const { sql } = await import('drizzle-orm');
  await db.execute(sql`insert into proposals.tenants (id,name,company,created_at,updated_at) values ('protech','ProTech','{}','now','now') on conflict do nothing`);
  await db.execute(sql`truncate core.engineering_evidence_cache`);
  for(const [sku,date] of [['UVC-X99','2026-12-22'], ['UVC-G6-Turret','2026-12-22'],['UVC-X88','2026-12-19']]) {
    await db.execute(sql`insert into proposals.products(id,tenant_id,name,manufacturer,sku,sku_norm,pricing_status,search_text,price_cents,created_at,updated_at)
      values (${sku},'protech','Private kitchen camera','UniFi',${sku},${sku},'verified','camera',5000,${date},${date})`);
  }
  const url='https://techspecs.ui.com/unifi/physical-security/uvc-x99';
  const answer={findings:[{part:0,url,title:'Model reference',excerpt:'UVC-X99 requires alignment',result:'needs_test',detail:'Review the hardware.',nextStep:'Verify on site.',alternatives:[]}]};
  const handler=vi.fn(async (_url:unknown, init?:RequestInit)=>Response.json({status:'completed',usage:{input_tokens:100,output_tokens:20},output:[
    {type:'web_search_call',status:'completed',action:{sources:[{url}]}},
    {type:'message',content:[{type:'output_text',text:JSON.stringify(answer)}]},
  ]}));
  const run=()=>catalogResearch(db,new Date('2026-12-23T00:05Z'),handler);
  await configure(db,{...pilot,apiKey:dedicated});
  await run();
  expect(handler).not.toHaveBeenCalled();
  await configure(db,{...pilot,auto:true,monthlyLimit:1});
  await Promise.all([run(),run()]);
  await run();
  expect(handler).toHaveBeenCalledOnce();
  const request = String(handler.mock.calls[0][1]?.body);
  expect(request).toContain('UVC-X99');
  expect(request).not.toMatch(/private kitchen|UVC-X88|G6-Turret/i);
  expect((await db.select().from(engineeringRuns))).toMatchObject([{outcome:'completed',searches:1}]);
  expect((await db.execute(sql`select 1 from core.engineering_evidence_cache`)).rows).toHaveLength(1);
});
