import { beforeEach, expect, it, vi } from 'vitest';
import { sql, eq } from 'drizzle-orm';
import { products } from '@shared/schema';
import { resetDb, db, createUser, loggedIn } from './helpers';
import { setProposalsContext } from '../../server/proposals';
import { catalogProducts } from '../../server/rackbuilder/lib/products';
import { collectProductSpecs } from '../../server/catalog-specs/worker';
import { readPage } from '../../server/catalog-specs/normalize';
import { powerFields } from '@shared/rack-power';

const product = { name: 'Switch', brand: 'Araknis', model: 'AN-210-SW-R-24-POE' };
const page = { url: 'https://www.snapav.com/shop/en/snapav/an-210-sw-r-24-poe',
  fields: { 'Power Consumption': 'Max: 235.65W Device: 27.13W BTU/h (max): 24.26', 'Rack Spacing': '1U', Depth: '254 mm', 'RJ45 ports': '24' } };
const read = async (id: string) => (await db.select().from(products).where(eq(products.id,id)))[0];
beforeEach(async () => { await resetDb(); setProposalsContext(undefined); });
it('collects new models without a registry entry, never overwrites manual data and handles later corrections', async () => {
  const [p] = await db.insert(products).values({ ...product, watts: 123, depthIn: 9 }).returning();
  expect(p.manufacturerSpecs?.status).toBe('pending');
  const check = vi.fn(async () => page);
  await Promise.all([collectProductSpecs(db,check),collectProductSpecs(db,check)]);
  expect(check).toHaveBeenCalledTimes(1);
  expect((await read(p.id)).manufacturerSpecs).toMatchObject({status:'ready', fields:page.fields, power:{basis:'maximum',watts:235.65}});
  expect((await catalogProducts([p.id]))[0]).toMatchObject({ru:1,depthIn:9,watts:123,networkPorts:24});
  await db.update(products).set({ name:'Rack switch', watts:null }).where(eq(products.id,p.id));
  expect((await catalogProducts([p.id]))[0].watts).toBe(235.65);
  await db.update(products).set({ model:'AN-300-TEST' }).where(eq(products.id,p.id));
  expect(powerFields(await read(p.id)).watts).toBeNull();
  await collectProductSpecs(db,async()=>{
    await db.update(products).set({productUrl:page.url}).where(eq(products.id,p.id));
    return page;
  });
  expect((await read(p.id)).manufacturerSpecs?.status).toBe('pending');
});
it('retries transient failures and isolates archived or unsupported products', async () => {
  const [p,archived,other] = await db.insert(products).values([product,{...product,isActive:false},{...product,brand:'Unknown'}]).returning();
  const check = vi.fn(async()=>{throw Error('Private response details');});
  for(let n=0;n<3;n++){
    await db.execute(sql`update core.products set manufacturer_specs=manufacturer_specs || '{"due":"2025-01-01"}'::jsonb where id=${p.id}`);
    await collectProductSpecs(db,check);
  }
  expect(check).toHaveBeenCalledTimes(3);
  expect((await read(p.id)).manufacturerSpecs?.status).toBe('review');
  expect(JSON.stringify((await read(p.id)).manufacturerSpecs)).not.toContain('Private');
  expect((await read(other.id)).manufacturerSpecs?.status).toBe('review');
  expect((await read(archived.id)).manufacturerSpecs).toBeNull();
});
it('queues proposal imports and rack additions and exposes their results on readback', async()=>{
  const user = await createUser({role:'admin',email:'specs@example.com'});
  const session = await loggedIn(user.email);
  const input = { name:product.name, manufacturer:product.brand, sku:product.model, model:product.model };
  const added = await session.post('/api/proposals/catalog').send({products:[input]}).expect(200);
  const id = added.body.products[0].id;
  expect(added.body.products[0].manufacturerSpecs.status).toBe('pending');
  const d = await session.post('/api/rackbuilder/devices').send({manufacturer:product.brand,model:product.model,category:'networking',ru:1}).expect(201);
  // This fresh database also got the entire factory library at first visit.
  await db.execute(sql`update rackbuilder.devices set manufacturer_specs = null where id <> ${d.body.id}`);
  await collectProductSpecs(db,async()=>page);
  const response = await session.get('/api/proposals/catalog/products/'+id).expect(200);
  expect(response.body).toMatchObject({manufacturerSpecs:{status:'ready',url:page.url},power:{watts:235.65}});
  const rack = await session.get('/api/rackbuilder/devices/'+d.body.id).expect(200);
  expect(rack.body).toMatchObject({watts:235.65,manufacturerSpecs:{status:'ready'}});
});
it('isolates operating power from DC supplies, output ratings, standby, conflicting variants and PoE budgets',()=>{
  const load=(fields:Record<string,string>)=>readPage({...page,fields}).power;
  expect(load({'Power Consumption in W':'750'})?.watts).toBe(750);
  expect(load({'Max. Power Consumption':'50W (Excluding PoE Output) 450W (Including PoE Output)'})?.watts).toBe(450);
  expect(load({'Power Consumption':'10W','Input power':'16 W'})).toBeUndefined();
  expect(load({'Power consumption (without PoE)':'70 W'})?.basis).toBe('base');
  expect(load({'Standby power consumption':'0.5W','Rated power output':'150W','PoE budget':'720W'})).toMatchObject({basis:'standby',needsReview:true});
  expect(load({'Power consumption':'3W / 40W','Output power':'250W','Power supply':'120W','Power input':'12 V DC'})).toBeUndefined();
});

it('keeps partial evidence visible for review if the page omits operating draw', () => {
  for (const fields of [{ Weight: '9 kg' }, { Weight: '9 kg', 'Standby power consumption': '0.25 W' }] as Record<string, string>[]) {
    expect(readPage({ ...page, fields })).toMatchObject({
      status: 'review', reason: expect.stringContaining('operating wattage'), fields, rack: { weightLb: 19.84 },
    });
  }
});
