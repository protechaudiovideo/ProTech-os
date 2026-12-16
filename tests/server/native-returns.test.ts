import { createHmac, randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { files, purchaseOrderLines, purchaseOrders, purchaseReturns } from '@shared/schema';
import { packages } from '@shared/schema/protrack';
import * as rates from '../../server/purchasing/return-rates';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const path = '/api/purchasing/native-returns';
const parcel = {
  vendor:'Shop', reference:'Service-10', weightOz:48, lengthIn:10, widthIn:8, heightIn:5,
  to:{name:'Service department',street1:'1 Main St',city:'Boston',state:'MA',zip:'02108'},
  carrier:'UPS Ground', pirateCents:1399,
};
async function session(role:string, prefix=role) {
  const user=await createUser({role,email:prefix+'@example.test'});
  return loggedIn(user.email);
}

describe('native return drafts',()=>{
  beforeEach(resetDb);
  afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();});
  it('keeps both quotes for the same parcel, rejects forged rates, and reuses the reviewed carrier',async()=>{
    const admin=await session('admin');
    const quote=vi.spyOn(rates,'quoteReturn').mockResolvedValue([{carrier:'USPS',service:'Ground',amountCents:1100}]);
    const {body:{draft}}=await admin.post(path).send({item:'Speaker'}).expect(201);
    const url=path+'/'+draft.id;
    const {body:{draft:packed}}=await admin.patch(url).send(parcel).expect(200);
    await admin.post(url+'/quote').send({updatedAt:draft.updatedAt}).expect(409);
    expect(quote).not.toHaveBeenCalled();
    await admin.post(url+'/quote').send({updatedAt:packed.updatedAt}).expect(200);
    const {body:{draft:priced}}=await admin.patch(url).send({carrier:'UPS Saver',pirateCents:1299}).expect(200);
    expect(priced.rates[0].amountCents).toBe(1100);
    expect(priced.pirateCents).toBe(1299);
    const select={rateIndex:0,updatedAt:priced.updatedAt};
    await admin.post(url+'/approve').send({...select,amountCents:1}).expect(400);
    const {body:{draft:approved}}=await admin.post(url+'/approve').send(select).expect(200);
    expect(approved.approvedRate.amountCents).toBe(1100);
    const label=await admin.post(url+'/label').field('updatedAt',approved.updatedAt)
      .attach('label',Buffer.from('%PDF-1.7\nTest\n%%EOF'),'label.pdf').expect(200);
    expect(label.body.draft.carrier).toBe('USPS');
    expect(quote).toHaveBeenCalledTimes(1);
  });
  it('limits ledger quantities, strips costs and serializes linked requests against legacy requests',async()=>{
    const tech=await session('technician');
    const admin=await session('admin');
    const [order]=await db.insert(purchaseOrders).values({
      vendor:'Shop',poName:'Test',shipToLabel:'Warehouse',status:'placed',vendorOrderNumber:'ORD11',placedAt:new Date(),
    }).returning();
    const [line]=await db.insert(purchaseOrderLines).values({
      orderId:order.id,itemName:'Speaker',quantity:2,placedQuantity:2,unitCostCents:4300,
    }).returning();
    const {body:{items}}=await tech.get(path+'/ledger?q=Speaker').expect(200);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({id:line.id,item:'Speaker',qty:2});
    expect(JSON.stringify(items)).not.toMatch(/cost|price|amount|total/i);
    const input={ledgerId:line.id,item:'Speaker',purpose:'replacement'};
    await tech.post(path).send({...input,qty:3}).expect(400);
    const legacy=()=>admin.post('/api/purchasing/returns/request').send({
      source:'order_line',sourceId:line.id,quantity:1,reasonKind:'damaged',
    });
    const native=()=>tech.post(path).send(input);
    const responses=await Promise.all([legacy(),native()]);
    expect(responses.map(r=>r.status).sort()).toEqual([201,409]);
    await native().expect(409);
    await legacy().expect(409);
  });
  it('limits technician intake, protects manager approvals, invalidates stale prices and never queues vendor work',async()=>{
    const tech=await session('technician');
    const manager=await session('project_manager');
    const admin=await session('admin');
    const other=await session('technician','other');
    await tech.post(path).send({item:'Speaker',pirateCents:1}).expect(400);
    const input={requestId:randomUUID(),item:'Speaker',purpose:'service',qty:2};
    const {body:{draft}}=await tech.post(path).send(input).expect(201);
    expect((await tech.post(path).send(input).expect(201)).body.draft.id).toBe(draft.id);
    await tech.post(path).send({...input,qty:1}).expect(409);
    const url=path+'/'+draft.id;
    expect((await other.get(path).expect(200)).body.items).toHaveLength(0);
    await tech.patch(url).send(parcel).expect(403);
    await admin.post(url+'/approve').send({updatedAt:draft.updatedAt,rateIndex:-1}).expect(400);
    const {body:{draft:review}}=await manager.patch(url).send(parcel).expect(200);
    expect(review).toMatchObject({qty:2,purpose:'service',pirateCents:1399});
    const approval={updatedAt:review.updatedAt,rateIndex:-1};
    await manager.post(url+'/approve').send(approval).expect(403);
    const responses=await Promise.all([1,2].map(()=>admin.post(url+'/approve').send(approval)));
    expect(responses.map(r=>r.status).sort()).toEqual([200,409]);
    const {body:{items:[own]}}=await tech.get(path).expect(200);
    expect(own.status).toBe('approved');
    for(const field of ['approvedRate','pirateCents','to']) expect(own).not.toHaveProperty(field);
    const {body:{draft:changed}}=await manager.patch(url).send({weightOz:110}).expect(200);
    expect(changed.status).toBe('draft');
    expect(changed.approvedRate).toBeUndefined();
    expect(changed.pirateCents).toBeUndefined();
    await admin.post(url+'/approve').send(approval).expect(409);
    expect(await db.select().from(purchaseReturns)).toHaveLength(0);
    expect(await db.select().from(packages)).toHaveLength(0);
  });

  it('stores an existing prepaid label once, reprints privately and registers a single outbound shipment',async()=>{
    const tech=await session('technician');
    const other=await session('technician','other');
    const admin=await session('admin');
    const make=async()=>path+'/'+(await tech.post(path).send({item:'Doorbell',purpose:'repair'}).expect(201)).body.draft.id;
    const url=await make(), second=await make();
    const bytes=Buffer.from('%PDF-1.7\nSynthetic test\n%%EOF');
    await tech.post(url+'/label').attach('label',bytes,'label.pdf').expect(403);
    await admin.post(url+'/label').attach('label',Buffer.from('bad'),'label.pdf').expect(400);
    await admin.post(url+'/label').attach('label',bytes,'label.pdf').expect(200);
    await admin.post(url+'/label').attach('label',bytes,'label.pdf').expect(200);
    await admin.post(second+'/label').attach('label',bytes,'label.pdf').expect(409);
    const stored=await db.select().from(files);
    expect(stored).toHaveLength(1);
    await admin.get('/api/files/'+stored[0].id).expect(404);
    await other.get(url+'/label').expect(404);
    expect((await tech.get(url+'/label').expect(200)).body).toEqual(bytes);
    await admin.post(url+'/status').send({status:'shipped'}).expect(400);
    await admin.patch(url).send({purpose:'refund'}).expect(409);
    await admin.patch(url).send({tracking:'1Z999AA10123456784'}).expect(200);
    await admin.post(url+'/status').send({status:'shipped'}).expect(200);
    await admin.post(url+'/status').send({status:'shipped'}).expect(409);
    await admin.post(url+'/status').send({status:'closed'}).expect(200);
    const outbound=await db.select().from(packages);
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({isReturn:true,trackingNumber:'1Z999AA10123456784',description:'repair shipment'});
    expect(await db.select().from(purchaseReturns)).toHaveLength(0);
  });

  it('accepts only authorized, recent Slack messages and groups retries, edits and replies as a single service draft',async()=>{
    const admin=await session('admin');
    const actor=await createUser({role:'technician',email:'slack@example.test'});
    vi.stubEnv('SLACK_SIGNING_SECRET','test-signing-secret');
    vi.stubEnv('SLACK_RETURNS_TEAM_ID','T10');
    vi.stubEnv('SLACK_RETURNS_USERS',JSON.stringify({U10:actor.id}));
    const root='1797440000.123456';
    const msg={type:'message',channel:'C0BGHTE1NNN',ts:root,user:'U10',text:'Need shipping label for paint'};
    function send(id:string,event:object,team='T10',secret='test-signing-secret',age=0){
      const time=Math.floor(Date.now()/1000)-age;
      const raw=JSON.stringify({team_id:team,type:'event_callback',event_id:id,event});
      const sig=createHmac('sha256',secret).update('v0:'+time+':'+raw).digest('hex');
      return request(app).post('/api/webhooks/return-intake').set('Content-Type','application/json')
        .set('X-Slack-Request-Timestamp',String(time)).set('X-Slack-Signature','v0='+sig).send(raw);
    }
    await send('bad',msg,'T10','wrong').expect(403);
    await send('old',msg,'T10',undefined,400).expect(403);
    await send('wrong-team',msg,'T20').expect(200);
    await send('wrong-room',{...msg,channel:'C99'}).expect(200);
    await send('wrong-user',{...msg,user:'U20'}).expect(200);
    await send('ignore',{...msg,text:'Here is your label'}).expect(200);
    await send('bot',{...msg,bot_id:'B01'}).expect(200);
    expect((await admin.get(path)).body.items).toHaveLength(0);
    await send('start',msg).expect(200);
    await send('start',msg).expect(200);
    await send('same',msg).expect(200);
    await send('reply',{...msg,ts:'1797441000.123456',thread_ts:root,text:'Use black'}).expect(200);
    await send('edit',{...msg,subtype:'message_changed',message:{...msg,text:'For painting two covers',edited:{ts:'1797441000.456780'}}}).expect(200);
    const {body:{items}}=await admin.get(path).expect(200);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({source:'slack',status:'draft',purpose:'service',slackContext:'For painting two covers\nUse black'});
    expect(await db.select().from(purchaseReturns)).toHaveLength(0);
  });
});
