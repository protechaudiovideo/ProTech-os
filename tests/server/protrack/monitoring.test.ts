import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { packages, users } from '@shared/schema/protrack';
import { createUser, db, loggedIn, resetDb } from '../helpers';
import { nextMinutes, recordCheck, trackingAlerts, trackingHealth } from '../../../server/protrack/monitoring';
import { refreshActivePackages } from '../../../server/protrack/scan';
import { resetCarrierTokens } from '../../../server/protrack/tracking';
import { storage } from '../../../server/protrack/storage';

const number='1Z999AA10123456784';
const email='owner@example.com';
const path='/api/admin/health/parcel-check/';
beforeEach(async()=>{
  await resetDb();
  resetCarrierTokens();
  await createUser({role:'admin',email});
  vi.stubEnv('UPS_CLIENT_ID','test-client');
  vi.stubEnv('UPS_CLIENT_SECRET','test-secret');
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});

async function setup() {
  const [user]=await db.insert(users).values({email}).returning();
  const [pkg]=await db.insert(packages).values({userId:user.id,trackingNumber:number,carrier:'ups',status:'in_transit'}).returning();
  const mock=vi.fn(async(input:string|URL|Request)=>{
    const url=String(input);
    if (url.endsWith('/oauth/token')) return Response.json({access_token:'token',expires_in:3600});
    return Response.json({trackResponse:{shipment:[{package:[{trackingNumber:number,currentStatus:{type:'I',description:'In transit'},
      activity:[{status:{type:'I',description:'In transit'},date:'20261216',time:'143200'}]}]}]}});
  });
  vi.stubGlobal('fetch',mock);
  return {user,pkg,mock};
}
it('tests an existing matching package without sending, editing, or disclosing its number',async()=>{
  vi.stubEnv('USPS_CLIENT_ID','');
  const admin=await loggedIn(email);
  await createUser({role:'technician',email:'tech@example.com'});
  const tech=await loggedIn('tech@example.com');
  const {mock,pkg}=await setup();
  await tech.post(path+'ups').send({}).expect(403);
  await admin.post(path+'other').send({}).expect(404);
  expect((await admin.post(path+'usps').send({})).body.ok).toBe(false);
  expect(mock).not.toHaveBeenCalled();
  const res=await admin.post(path+'ups').send({}).expect(200);
  expect(res.body.ok).toBe(true);
  expect(res.text).not.toContain(number);
  expect(await storage.getPackage(pkg.id)).toEqual(pkg);
  expect(mock).toHaveBeenCalledTimes(2);
  vi.stubEnv('USPS_CLIENT_ID','id');
  vi.stubEnv('USPS_CLIENT_SECRET','secret');
  mock.mockResolvedValueOnce(Response.json({access_token:'access-token-private',expires_in:3600}));
  const postal=await admin.post(path+'usps').send({}).expect(200);
  expect(postal.body.detail).toContain('No recent parcel');
  expect(postal.text).not.toContain('access-token-private');
});
it('paces carrier retries, keeps the last success and flags failures on active shipments only',async()=>{
  const {user,pkg,mock}=await setup();
  expect(await refreshActivePackages(user.id)).toBe(1);
  expect(await refreshActivePackages(user.id)).toBe(0);
  expect(mock).toHaveBeenCalledTimes(2);
  const last=(await trackingHealth(db)).get('ups')?.last;
  expect(last).toBeInstanceOf(Date);
  for(let n=0;n<3;n++) await recordCheck(db,pkg.id,'ups','unavailable',30);
  expect((await trackingHealth(db)).get('ups')).toMatchObject({last,problem:'unavailable'});
  expect(await trackingAlerts(db)).toMatchObject([{id:pkg.id,reason:'Repeated carrier lookup failures'}]);
  await storage.updatePackage(pkg.id,{status:'processed'});
  expect(await trackingAlerts(db)).toEqual([]);
  expect(nextMinutes('out_for_delivery',null,0)).toBe(5);
  expect(nextMinutes('in_transit',null,0)).toBe(30);
  expect(nextMinutes('pending','unavailable',2)).toBe(10);
  expect(nextMinutes('pending','authentication',1)).toBe(60);
});
