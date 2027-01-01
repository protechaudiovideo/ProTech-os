import { afterEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { products } from '@shared/schema';
import { parseSpecs } from '../../server/catalog-specs/parse';
import { reviewPorts, withPortReview } from '../../server/catalog-specs/ports';
import { findSpecs } from '../../server/catalog-specs/pages';
import { readDataSheet } from '../../server/catalog-specs/datasheet';
import { readPage } from '../../server/catalog-specs/normalize';
import { collectProductSpecs } from '../../server/catalog-specs/worker';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

vi.mock('../../server/catalog-specs/datasheet', () => ({readDataSheet:vi.fn()}));
afterEach(() => { vi.unstubAllGlobals(); vi.resetAllMocks(); });

const unit = { brand:'Crestron', model:'AV-7220', sku:'', url:'https://www.crestron.com/Products/AV-7220' };
const fields = { 'Power consumption':'38 W', 'HDMI Inputs':'4 (rear)', 'Video outputs':'2 × HDMI', 'RS-232 ports':'1' };
const html = (body:string) => new Response(body, {headers:{'content-type':'text/html'}});

it('keeps source facts and counts separate from confirmed physical ports', () => {
  const page = readPage({url:unit.url,fields});
  expect(page.status).toBe('ready');
  expect(page.portReview).toEqual({status:'review', conflicts:[], groups:[
    {kind:'hdmi',label:'HDMI',direction:'in',count:4,face:'rear',source:'page',field:'HDMI Inputs',value:'4 (rear)'},
    {kind:'hdmi',label:'HDMI',direction:'out',count:2,source:'page',field:'Video outputs',value:'2 × HDMI'},
    {kind:'serial',label:'Serial',direction:'unknown',count:1,source:'page',field:'RS-232 ports',value:'1'},
  ]});
  expect(reviewPorts({'HDMI input':'4 (eARC)'})?.groups[0]).not.toHaveProperty('arc');
  expect(reviewPorts({'Inputs':'2 × HDMI [Type A, 19-pin female]'})?.groups[0]).toMatchObject({count:2,kind:'hdmi',direction:'in'});
  expect(reviewPorts({'RJ45 ports':'2'})?.groups[0].kind).toBe('other');
  expect(reviewPorts({'HDBaseT outputs':'2'})?.groups[0].kind).toBe('hdmiCat');
  expect(reviewPorts({'Speaker outputs':'8'})?.groups[0]).toMatchObject({count:8,kind:'speaker',direction:'out'});
});

it('keeps display quantities and receiver column pairs without duplicating totals or guessing the eARC jack',()=>{
  const tv=reviewPorts({'HDMI Input':'4ea (supports 4K 120Hz, eARC, VRR, ALLM, QMS (4 port))',
    'USB Input':'3ea (v 2.0)','Ethernet Input':'1ea','RF Input (Antenna/Cable)':'1ea','HDMI Audio Return Channel':'eARC (HDMI 2)'});
  expect(tv?.groups.map(g=>[g.kind,g.count])).toEqual([['hdmi',4],['usb',3],['network',1],['antenna',1]]);
  const receiver={'HDMI In, Out':'6, 2','HDMI Inputs: Back, Front':'6, No','Analog In, Out':'4, No',
    'Digital In: Optical, Coaxial':'2, 1'};
  expect(reviewPorts(receiver)?.groups.map(g=>[g.kind,g.count,g.direction,g.face])).toEqual([
    ['hdmi',2,'out',undefined],['hdmi',6,'in','rear'],['analog',4,'in',undefined],['optical',2,'in',undefined],['coax',1,'in',undefined]]);
  expect(reviewPorts({...receiver,'HDMI In, Out':'5, 2'})?.conflicts).toEqual(['HDMI in']);
  expect(reviewPorts({'HDMI In, Out':'6, 2, 4','Digital In: Optical, Coaxial':'3'})).toBeUndefined();
});

it('never infers counts from specifications or a count for several connector types',()=>{
  expect(reviewPorts({
    'HDMI input':'Up to 4','USB-C':'3.2', 'Speaker outputs':'100 W','AC outlets':'0',
    'HDMI 2':'1','Video inputs':'4 × HDMI and 2 × VGA', 'HDMI inputs (front)':'4 (rear)',
    'Power supply':'12', 'RJ45 ports':'24 x 1GbE + 2 x 10GbE', 'Optical out':'Yes',
    'Number of channels':'8', 'Audio outputs':'7.1', 'IR outputs':'256',
  })).toBeUndefined();
  expect(reviewPorts({'HDMI inputs':'2','HDMI in':'4'},{'HDMI inputs':'4'}))
    .toEqual({status:'review',conflicts:['HDMI in'],groups:[]});
  expect(reviewPorts({'HDMI inputs':'2'}, {'HDMI Inputs':'0'})?.groups).toEqual([]);
});

it('keeps matching title and store SKU from overriding an explicitly different model',async()=>{
  const ld = { '@type':'Product', sku:unit.model, model:'AV-7220S', additionalProperty:[{name:'HDMI input',value:3}] };
  const content = '<h1>Video matrix</h1><script type="application/ld+json">'+JSON.stringify(ld)+'</script>';
  expect(parseSpecs(content,[unit.model])).toEqual({matched:false,fields:{}});
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(html('<h1>Video matrix</h1><dl><dt>HDMI inputs</dt><dd>4</dd></dl>')));
  expect(await findSpecs({...unit,model:'Video matrix',sku:unit.model},AbortSignal.timeout(3000))).toBeNull();
});

it('checks a linked sheet for ports even with known draw and keeps the correct citation',async()=>{
  const source='<h1>'+unit.model+'</h1><dl><dt>Power consumption</dt><dd>38 W</dd></dl><a href="/product.pdf">Spec sheet</a>';
  const fetchPage=vi.fn().mockResolvedValueOnce(html(source))
    .mockResolvedValueOnce(new Response('%PDF-1.7',{headers:{'content-type':'application/pdf'}}));
  vi.stubGlobal('fetch',fetchPage);
  vi.mocked(readDataSheet).mockResolvedValue({'HDMI Inputs':'4 (rear)','Maximum power consumption':'200 W',Depth:'5 in'});
  const found=await findSpecs(unit,AbortSignal.timeout(3000));
  expect(fetchPage).toHaveBeenCalledTimes(2);
  const result=readPage(found!);
  expect(result.fields).toEqual({'Power consumption':'38 W','HDMI Inputs':'4 (rear)'});
  expect(result.power).toMatchObject({watts:38,url:unit.url});
  expect(result.dataSheetUrl).toBe('https://www.crestron.com/product.pdf');
  expect(result.portReview?.groups[0]).toMatchObject({count:4,source:'sheet',face:'rear'});
  expect(result).not.toHaveProperty('sheetFields');
});

it('withholds contradictory group counts even when the product page has operating wattage',async()=>{
  const source='<h1>'+unit.model+'</h1><dl><dt>Power consumption</dt><dd>38 W</dd><dt>HDMI inputs</dt><dd>4</dd></dl><a href="/specs.pdf">Spec sheet</a>';
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(html(source))
    .mockResolvedValueOnce(new Response('%PDF-1.7',{headers:{'content-type':'application/pdf'}})));
  vi.mocked(readDataSheet).mockResolvedValue({'HDMI inputs':'3','IR outputs':'1'});
  const result=readPage((await findSpecs(unit,AbortSignal.timeout(3000)))!);
  expect(result.portReview?.conflicts).toEqual(['HDMI in']);
  expect(result.portReview?.groups.map(g=>g.kind)).toEqual(['ir']);
  expect(result.power?.url).toBe(unit.url);
});

it('shows older evidence without changing stored data or claiming a specific document',()=>{
  const old={url:unit.url,dataSheetUrl:'https://www.crestron.com/product.pdf',status:'ready' as const,checkedAt:null,fields};
  expect(withPortReview(old)?.portReview?.groups[0].source).toBe('unresolved');
  expect(old).not.toHaveProperty('portReview');
  expect(withPortReview({...old,status:'pending'})?.portReview).toBeUndefined();
});

it('queues new models, surfaces port groups to authorized MCP readers and clears stale evidence on a model change',async()=>{
  await resetDb();
  setProposalsContext(undefined);
  const user=await createUser({role:'admin',email:'ports@example.com'});
  const session=await loggedIn(user.email);
  const mint=async(scope:string)=>(await session.post('/api/admin/tokens')
    .send({userId:user.id,name:'Spec review',scopes:[scope]}).expect(201)).body.token;
  const call=(token:string, tool:string, productId:string) => request(app).post('/api/agent/tools/'+tool)
    .set('Authorization','Bearer '+token).send({productId});
  const [crm]=await db.insert(products).values({name:'Test matrix',brand:unit.brand,model:unit.model,productUrl:unit.url}).returning();
  const proposal=await session.post('/api/proposals/catalog').send({products:[{
    name:'Test matrix',manufacturer:unit.brand,model:unit.model,sku:unit.model,sourceUrl:unit.url,
  }]}).expect(200);
  const id=proposal.body.products[0].id;
  await collectProductSpecs(db,async()=>({fields,url:unit.url}));
  const crmReader=await mint('crm:read'), proposalReader=await mint('proposals:read');
  await call(proposalReader,'crm_catalog_product',crm.id).expect(403);
  await call(crmReader,'proposals_catalog_product',id).expect(403);
  for(const result of [await call(crmReader,'crm_catalog_product',crm.id).expect(200),
    await call(proposalReader,'proposals_catalog_product',id).expect(200)]){
    expect(result.body.result.manufacturerSpecs.portReview.groups).toHaveLength(3);
  }
  await db.update(products).set({model:'AV-7220S'}).where(eq(products.id,crm.id));
  const changed=await call(crmReader,'crm_catalog_product',crm.id).expect(200);
  expect(changed.body.result.manufacturerSpecs.status).toBe('pending');
  expect(changed.body.result.manufacturerSpecs).not.toHaveProperty('portReview');
});
