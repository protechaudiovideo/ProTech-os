import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetEnvCache } from '../../server/env';
import { quoteReturn } from '../../server/purchasing/return-rates';
import { createUser, loggedIn, resetDb } from './helpers';

const path='/api/admin/releases';
const host='os.protechaudiovideo.com';
const email='release@example.test';
const sha='c'.repeat(40);
const page='a'.repeat(32);
const url='https://app.notion.com/p/'+page;
const bot='https://bot.invalid/receiver';
const net=vi.fn();
beforeEach(async()=>{
  await resetDb();
  await createUser({role:'admin',email});
  vi.stubEnv('VERCEL_ENV','preview');
  vi.stubEnv('VERCEL_GIT_COMMIT_SHA',sha);
  vi.stubEnv('APP_URL','https://'+host);
  vi.stubEnv('LIVE_DATABASE_URL',process.env.TEST_DATABASE_URL);
  vi.stubEnv('OUTBOUND_ENABLED','false');
  net.mockReset();
  vi.stubGlobal('fetch',net);
  resetEnvCache();
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();resetEnvCache();});
async function admin(){
  const a=await loggedIn(email);
  const step=(step:string,evidence?:string,build=sha)=>a.post(path).set('Host',host).set('Origin','https://'+host)
    .send({key:'orders-returns-01',sha:build,action:{step,evidence}});
  return {a,step};
}
it('blocks preview, unauthorized users, skipped steps, stale builds and accidental replays',async()=>{
  const {a,step}=await admin();
  await createUser({role:'technician',email:'denied@example.test'});
  await (await loggedIn('denied@example.test')).get(path).expect(403);
  expect((await a.get(path).expect(200)).body.live).toBe(false);
  await step('verified','Smoke passed').expect(403);
  vi.stubEnv('VERCEL_ENV','production');resetEnvCache();
  await step('verified','Smoke passed','wrong').expect(409);
  await step('documented',url).expect(409);
  await step('verified','Smoke passed').expect(200);
  await step('documented','https://wrong.invalid/'+page).expect(400);
  await step('documented',url).expect(200);
  await step('dispatching').expect(409);
  await step('acknowledged','Manual reply').expect(409);
  await step('delivered','Direct handoff recorded').expect(200);
  await step('delivered','Repeated handoff').expect(409);
  await step('acknowledged','Manual reply').expect(200);
  expect(net).not.toHaveBeenCalled();
});
it('publishes reviewed text once before scoped webhook delivery and waits for separate acknowledgement',async()=>{
  const {a,step}=await admin();
  for(const [k,v] of Object.entries({VERCEL_ENV:'production',NOTION_RELEASE_PAGE_ID:page,NOTION_RELEASE_TOKEN:'private-token',
    OUTBOUND_ENABLED:'true',GROK_RELEASE_NOTICES_ENABLED:'true',GROK_WEBHOOK_URL:bot,GROK_WEBHOOK_KEY:'private-key',DELIVERY_BOT_PILOT:bot})) vi.stubEnv(k,v);
  resetEnvCache();
  await a.post('/api/admin/health/delivery/bot').send({enabled:true}).expect(200);
  await step('publishing').expect(409);
  await step('verified','Ledger and draft checks').expect(200);
  net.mockImplementationOnce(async(_,opts)=>{
    const content=JSON.parse(opts.body).children[0].paragraph.rich_text[0].text.content;
    return Response.json({results:[{paragraph:{rich_text:[{plain_text:content}]}}]});
  });
  await step('publishing').expect(200);
  await step('publishing').expect(409);
  net.mockResolvedValueOnce(Response.json({ok:true}));
  const result=await Promise.all([step('dispatching'),step('dispatching')]);
  expect(result.map(x=>x.status).sort()).toEqual([200,409]);
  expect(net.mock.calls.map(c=>c[0])).toEqual(['https://api.notion.com/v1/blocks/'+page+'/children',bot]);
  expect(net.mock.calls[1]![1].body).toContain(url);
  const {body}=await a.get(path).expect(200);
  expect(JSON.stringify(body)).not.toContain('private-');
  expect(body.records.map((r:{step:string})=>r.step)).toEqual(['verified','publishing','documented','dispatching','delivered']);
});
it('only fetches optional rates, never buys labels or accepts invalid quotes',async()=>{
  const pkg={weightOz:9,lengthIn:7,widthIn:4,heightIn:3,to:{name:'Test',street1:'1 Main',city:'Test',state:'PA',zip:'19103'}};
  await expect(quoteReturn(pkg)).rejects.toThrow();
  vi.stubEnv('EASYPOST_API_KEY','fake');vi.stubEnv('EASYPOST_RETURN_QUOTES_ENABLED','true');resetEnvCache();
  await expect(quoteReturn({...pkg,lengthIn:0})).rejects.toThrow();
  expect(net).not.toHaveBeenCalled();
  const sample={carrier:'USPS',service:'GroundAdvantage',currency:'USD',rate:'8.20'};
  net.mockResolvedValueOnce(Response.json({rates:[sample,{...sample,currency:'EUR'},{...sample,rate:'-1'}]}));
  expect(await quoteReturn(pkg)).toEqual([{carrier:'USPS',service:'GroundAdvantage',amountCents:820}]);
  expect(net.mock.calls.map(c=>c[0])).toEqual(['https://api.easypost.com/beta/rates']);
});
it('lets an authorized tool client check for open drafts without revealing contents, prices or addresses',async()=>{
  const {a}=await admin();
  const csv='date,vendor,order_number,item,sku,qty,unit_price,total,currency,ship_to,tracking,email_link,return_by,status\n2026-10-03,Origin,123456,Speaker,D85,2,120,240,USD,Private address,TRACK123,,,delivered';
  const ledger='/api/purchasing/ledger';
  const {body}=await a.post(ledger+'/preview').send({csv}).expect(200);
  await a.post(ledger+'/import').send({csv,digest:body.digest}).expect(200);
  const lookup=()=>a.post('/api/agent/tools/purchasing_order_lookup').send({query:'D85'}).expect(200);
  const line=(await lookup()).body.result[0];
  expect(line).toMatchObject({sku:'D85',openNativeReturn:false});
  expect(line).not.toHaveProperty('total');
  expect(line).not.toHaveProperty('shipTo');
  await a.post('/api/purchasing/native-returns').send({item:'Speaker',ledgerId:line.id,qty:1,purpose:'repair'}).expect(201);
  expect((await lookup()).body.result[0].openNativeReturn).toBe(true);
});
