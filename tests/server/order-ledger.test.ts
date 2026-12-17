import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { purchaseOrderLines, purchaseOrders } from '@shared/schema';
import { users } from '@shared/schema/protrack';
import { getLedgerItem, searchLedger } from '../../server/purchasing/ledger';
import { parseOrderLedger } from '../../server/purchasing/ledger-import';
import { BUSINESS_MAILBOX, mailEvidence, recordMailEvidence } from '../../server/purchasing/ledger-mail';
import { createUser, db, loggedIn, resetDb } from './helpers';

const base = '/api/purchasing/ledger';
const header = 'date,vendor,order_number,item,sku,qty,unit_price,total,currency,ship_to,tracking,email_link,return_by,status';
const row = '2026-06-20,Origin,123456,"Speaker, white",D85,2,120,240,USD,Warehouse,TRACK123,private,07/20/2026,delivered';
const csv = [header,row,row].join('\r\n');

describe('Order ledger', () => {
  beforeEach(async () => {
    await resetDb();
    await createUser({role:'admin', email:'admin@example.com'});
  });
  it('previews without writing, suppresses replays, rejects conflicting updates and never places an order', async () => {
    const a = await loggedIn('admin@example.com');
    const {body} = await a.post(base+'/preview').send({csv}).expect(200);
    expect(body).toMatchObject({count:2, insert:1, duplicates:1, invalid:0, review:0});
    expect((await a.get(base).expect(200)).body.total).toBe(0);
    const changed = csv.replaceAll('D85,2','D85,3');
    await a.post(base+'/import').send({csv:changed,digest:body.digest}).expect(409);
    const apply = () => a.post(base+'/import').send({csv,digest:body.digest}).expect(200);
    expect((await apply()).body.imported).toBe(1);
    expect((await apply()).body.imported).toBe(0);
    const conflict = (await a.post(base+'/preview').send({csv:changed}).expect(200)).body;
    expect(conflict.invalid).toBe(1);
    await a.post(base+'/import').send({csv:changed,digest:conflict.digest}).expect(400);
    await a.post(base+'/preview').send({csv:'a,b,c'}).expect(400);
    const result = (await a.get(base+'?q=d85&kind=purchase&limit=1').expect(200)).body;
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({item:'Speaker, white', qty:2, total:240, returnBy:'2026-07-20'});
    expect(JSON.stringify(result)).not.toContain('private');
    expect(await db.select().from(purchaseOrders)).toHaveLength(0);
    const [o] = await db.insert(purchaseOrders).values({vendor:'Origin Acoustics',poName:'A',shipToLabel:'HQ',status:'placed',vendorOrderNumber:'123456',placedAt:new Date()}).returning();
    const [l] = await db.insert(purchaseOrderLines).values({orderId:o!.id,itemName:'Speaker',partNumber:'d85',quantity:2,unitCostCents:12000}).returning();
    expect(await searchLedger(db,'D85')).toHaveLength(1);
    expect(await getLedgerItem(db,l!.id)).toMatchObject({source:'purchasing',orderLineId:l!.id,tracking:'TRACK123',total:null,qty:2,needsReview:false});
  });
  it('limits purchasing access and redacts costs', async () => {
    await createUser({role:'project_manager',email:'pm@example.com'});
    await createUser({role:'technician',email:'tech@example.com'});
    const a = await loggedIn('admin@example.com');
    await a.post(base+'/import').send({csv,digest:parseOrderLedger(csv).digest}).expect(200);
    const pm = await loggedIn('pm@example.com');
    expect((await pm.get(base).expect(200)).body).toMatchObject({canImport:false,items:[{unitPrice:null,total:null,currency:null}]});
    await pm.post(base+'/preview').send({csv}).expect(403);
    await pm.post(base+'/gmail').send({enabled:true}).expect(403);
    await (await loggedIn('tech@example.com')).get(base).expect(403);
  });
  it('previews verified names and only corrects identical, unedited imports', async () => {
    const a = await loggedIn('admin@example.com');
    const legacy = [header,row.replace('Speaker, white','Order item').replace('D85','')].join('\n');
    await a.post(base+'/import').send({csv:legacy,digest:parseOrderLedger(legacy).digest}).expect(200);
    const {rows:[record]} = await db.execute(sql`select identity,encode(sha256(convert_to(payload::text,'UTF8')),'hex') as digest from purchasing.ledger_entries`);
    const csv = 'identity,payload_hash,item\r\n'+record.identity+','+record.digest+',Ceiling speaker\r\n';
    const preview = (await a.post(base+'/preview').send({csv}).expect(200)).body;
    expect(preview).toMatchObject({names:true,insert:1,duplicates:0});
    await a.post(base+'/import').send({csv:csv.replace('Ceiling','Wall'),digest:preview.digest}).expect(409);
    await a.post(base+'/import').send({csv,digest:preview.digest}).expect(200);
    expect((await a.post(base+'/preview').send({csv}).expect(200)).body.insert).toBe(0);
    expect(await searchLedger(db,'Ceiling speaker')).toMatchObject([{item:'Ceiling speaker',needsReview:true}]);
  });
  it('explains legacy placeholders, filters every review flag and preserves corrected names on replay', async () => {
    const a = await loggedIn('admin@example.com');
    const legacy = [header, row, row.replace('Speaker, white','Order item (line 37)').replace('D85',''),
      row.replace('Speaker, white','Order item').replace('D85','').replace('delivered','refund')].join('\n');
    const payload = { csv:legacy, digest:parseOrderLedger(legacy).digest };
    const preview = (await a.post(base+'/preview').send(payload).expect(200)).body;
    expect(preview.review).toBe(2);
    expect(JSON.stringify(preview)).not.toContain('Order item');
    await a.post(base+'/import').send(payload).expect(200);
    const review = (await a.get(base+'?kind=review').expect(200)).body;
    expect(review.total).toBe(2);
    expect(review.items).toContainEqual(expect.objectContaining({kind:'refund',missingItemName:true,needsReview:true}));
    const line = review.items.find((i:{kind:string}) => i.kind==='purchase');
    expect(line).toMatchObject({item:'Origin Acoustics purchase',sourceLine:'37',missingItemName:true,needsReview:true});
    const fix = {id:line.id,name:'Ceiling Speaker'};
    await createUser({role:'project_manager',email:'pm@example.com'});
    await (await loggedIn('pm@example.com')).post(base+'/item-name').send(fix).expect(403);
    await a.post(base+'/item-name').send({...fix,name:'Speaker | client details'}).expect(400);
    await a.post(base+'/item-name').send({...fix,name:'Order item (line 4)'}).expect(400);
    await a.post(base+'/item-name').send(fix).expect(200);
    await a.post(base+'/item-name').send(fix).expect(409);
    expect(await searchLedger(db,'ceiling speaker')).toMatchObject([{item:fix.name,needsReview:true,total:null}]);
    expect((await a.post(base+'/import').send(payload).expect(200)).body.imported).toBe(0);
    expect((await a.get(base).expect(200)).body.total).toBe(3);
  });
  it('keeps credits, postage, cancellations and unknown entries separate from purchases', () => {
    const ledger = parseOrderLedger([header,row.replace('delivered','refunded'),row.replace('Origin','Pirate Ship'),row.replace('delivered','cancelled'),row.replace('delivered','unknown'),row.replace('delivered','returned'),row.replace('2026-06-20','2026-02-31')].join('\n'));
    expect([...ledger.entries.values()].map(v=>v.row.kind)).toEqual(['refund','postage','cancelled','review','return']);
    expect(ledger.issues).toHaveLength(1);
  });
  it('keeps private notes, payment text and free-form return terms out of imported records', () => {
    const sensitive = row.replace('Warehouse','40 Main Street').replace('delivered', 'delivered private password'+'x'.repeat(5500))
      .replace('120,240','unknown,unknown').replace('07/20/2026','see vendor policy').replace('Speaker, white','Speaker, white; private');
    const parsed = parseOrderLedger([header,sensitive].join('\n'));
    expect(parsed.issues).toHaveLength(0);
    const [entry] = [...parsed.entries.values()];
    expect(entry!.row).toMatchObject({needsReview:true, status:'delivered', total:null, returnBy:null, shipTo:null, emailLink:null});
    expect(JSON.stringify(entry)).not.toMatch(/private|password|Main Street|policy/);
  });
  it('gates Gmail ingestion by company mailbox, explicit opt-in, known vendor and message replay', async () => {
    const msg = {id:'message1',from:'orders@originacoustics.com',subject:'Order #123456',date:new Date(),body:'Item: Speaker SKU: D85 Qty: 2'};
    const evidence = mailEvidence(msg);
    expect(evidence).toMatchObject([{sku:'D85',qty:2,needsReview:true}]);
    expect(mailEvidence({...msg,from:'orders@example.com'})).toEqual([]);
    expect(mailEvidence({...msg,from:'orders@ui.com'})).toMatchObject([{vendor:'UniFi Store',needsReview:true}]);
    expect(mailEvidence({...msg,from:'orders@ui.com.example.com'})).toEqual([]);
    const a = await loggedIn('admin@example.com');
    await a.post(base+'/gmail').send({enabled:true}).expect(400);
    await db.insert(users).values({email:'pt@example.com',firstName:'P',role:'admin',gmailEmail:BUSINESS_MAILBOX,gmailAccessToken:'fake'});
    expect(await recordMailEvidence(db,BUSINESS_MAILBOX,evidence)).toBe(0);
    await a.post(base+'/gmail').send({enabled:true}).expect(200);
    expect(await recordMailEvidence(db,'other@example.com',evidence)).toBe(0);
    expect(await recordMailEvidence(db,BUSINESS_MAILBOX,evidence)).toBe(1);
    expect(await recordMailEvidence(db,BUSINESS_MAILBOX,evidence)).toBe(0);
    await a.post(base+'/gmail').send({enabled:false}).expect(200);
    expect(await recordMailEvidence(db,BUSINESS_MAILBOX,mailEvidence({...msg,id:'other'}))).toBe(0);
  });
});
