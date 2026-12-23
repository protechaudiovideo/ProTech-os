import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { apiTokens, auditLog, customers, leads } from '@shared/schema';
import { sha256 } from '../../server/lib/crypto';
import { app, createUser, db, resetDb } from './helpers';

beforeEach(resetDb);

it('audits CRM writes through both transports without copying message contents into the tool log', async () => {
  const actor = await createUser({ email: 'operator@example.com', role: 'admin' });
  const secret = 'ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
  await db.insert(apiTokens).values({
    name: 'Operations', tokenHash: sha256(secret), tokenPrefix: secret.slice(0, 12),
    userId: actor.id, scopes: ['crm:write'],
  });
  const [customer] = await db.insert(customers).values({ displayName: 'Example' }).returning();
  const input = { customerId: customer!.id, title: 'Private project', notes: 'Sensitive field notes', source: 'Specific referral' };
  const name = 'crm_create_lead';
  const auth = 'Bearer ' + secret;
  const one = await request(app).post('/api/agent/tools/' + name).set('Authorization', auth).send(input).expect(200);
  const two = await request(app).post('/mcp').set('Authorization', auth).set('Accept', 'application/json, text/event-stream')
    .send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: { ...input, title: 'Other private project' } } }).expect(200);
  const created = [one.body.result.id, JSON.parse(two.body.result.content[0].text).id];
  const entries = await db.select().from(auditLog).where(eq(auditLog.action, 'tool.' + name));
  expect(entries).toHaveLength(2);
  expect((await db.select().from(leads)).map(row => row.notes)).toEqual([input.notes, input.notes]);
  for (const row of entries) {
    expect(row).toMatchObject({ actorKind: 'bot', actorUserId: actor.id, after: { customerId: customer!.id } });
    expect(created).toContain((row.after as Record<string,unknown>).resultId);
    for (const value of [input.notes, input.title, input.source]) expect(JSON.stringify(row.after)).not.toContain(value);
  }
});

it('keeps only recognized internal references even inside new tools', async () => {
  const { toolWriteReceipt } = await import('../../server/platform/tool-audit');
  const jobId = randomUUID();
  expect(toolWriteReceipt('daily_report_note', {
    jobId, requestId: 'email@example.org', passthrough: { notes: 'private' },
    assigneeUserId: '5555550100', unknownId: randomUUID(), notes: 'arbitrary',
  }, { id: 'external-identity', title: 'do not copy' })).toEqual({ jobId });
  expect(toolWriteReceipt('consultations_draft', {
    id: jobId, transcript: 'local', notes: 'sensitive',
  }, {})).toEqual({ id: jobId, suppliedTranscript: true, withNotes: true, revise: false });
});

it('retains an action and job without copying message recipients, sources or change details', async () => {
  const { toolWriteReceipt } = await import('../../server/platform/tool-audit');
  const jobId = randomUUID(), requestId = randomUUID();
  const input = { jobId, requestId, subject:'sensitive', body:'private', contactId:randomUUID(), review:{}, sourceRef:'tel:private' };
  expect(toolWriteReceipt('job_communication_draft', {...input, kind:'progress'}, {id:randomUUID()}))
    .toEqual({ jobId, requestId, kind:'progress' });
  expect(toolWriteReceipt('change_order_add_item', input, {})).toEqual({jobId, kind:'scope', hasReview:true});
  expect(toolWriteReceipt('change_order_add_item', {...input, kind:'unrecognized'}, {})).toEqual({jobId, hasReview:true});
});

it('filters financial timeline details before rendering CRM history, activity dates and tool pages', async () => {
  const {timelineEvents}=await import('@shared/schema');
  const [client]=await db.insert(customers).values({displayName:'Sample Customer'}).returning();
  const customerId=client!.id;
  await db.insert(timelineEvents).values([
    { customerId, module:'crm', kind:'note', title:'Walkthrough complete', occurredAt:new Date('2026-12-01T12:00:00Z') },
    { customerId, module:'money', kind:'email', title:'Private invoice $315', body:'private receipt', occurredAt:new Date('2026-12-02T12:00:00Z') },
  ]);
  for(const [role, granted, allowed] of [['admin',false,false],['technician',true,false],['admin',true,true]] as const) {
    const user=await createUser({email:randomUUID()+'@example.org',role});
    const secret='ptos_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    await db.insert(apiTokens).values({name:'Review',tokenHash:sha256(secret),tokenPrefix:secret.slice(0,12),
      userId:user.id,scopes:granted?['crm:read','balances:read']:['crm:read']});
    const auth = 'Bearer '+secret;
    const get=(path:string)=>request(app).get('/api/crm'+path).set('Authorization',auth);
    const history=await get('/customers/'+customerId+'/timeline');
    if(history.status===403 && role==='technician') {
      await request(app).post('/api/agent/tools/crm_get_customer').set('Authorization',auth).send({customerId}).expect(403);
      continue;
    }
    expect(history.status).toBe(200);
    const directory=await get('/customers').expect(200);
    expect(JSON.stringify(directory.body)).toContain(allowed?'2026-12-02':'2026-12-01');
    for(const payload of [history.body,...await Promise.all(['crm_timeline','crm_get_customer'].map(async name=>
      (await request(app).post('/api/agent/tools/'+name).set('Authorization',auth).send({customerId}).expect(200)).body.result))]) {
      const data=JSON.stringify(payload);
      expect(data.includes('Private invoice')).toBe(allowed);
      expect(data).toContain('Walkthrough complete');
    }
  }
});
