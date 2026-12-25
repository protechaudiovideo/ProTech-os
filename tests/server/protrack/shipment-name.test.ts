import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { resetEnvCache } from '../../../server/env';
import { eq } from 'drizzle-orm';
import { auditLogs, packages, users } from '@shared/schema/protrack';
import { gmailTestHelpers, sealToken, setGoogleFetch } from '../../../server/protrack/gmail';
import { lookupNames, messageDocuments } from '../../../server/protrack/name-mail';
import { applyName, enrichScanNames } from '../../../server/protrack/name-repair';
import { invoiceLabel, matchName, needsItemName, productLabel } from '../../../server/protrack/shipment-name';
import { app, db, resetDb } from '../helpers';
import request from 'supertest';
import { botTokens, listTools } from '../projects/bot-tools';

const trackingNumber = '123456789012';
const number2 = '987654321098';
const parcel = { trackingNumber };
const keys = new Set([trackingNumber]);
const message = (text: string, domain = 'shop.test', subject = 'Your order shipped') => ({
  labelIds: ['TRASH'],
  payload: {
    headers: [
      { name: 'From', value: 'Shop <billing@' + domain + '>' },
      { name: 'Subject', value: subject },
      { name: 'Authentication-Results', value: 'mx.google.com; dmarc=pass header.from=' + domain },
    ],
    parts: [{ mimeType: 'text/plain', body: { data: Buffer.from(text).toString('base64url') } }],
  },
});
const noAttachment = async () => { throw new Error('Unexpected PDF'); };
const shipping = 'Tracking number: ' + trackingNumber;
const product = shipping + '\nItem: Studio Monitor\nQty: 2';
const tool = 'protrack_reconcile_names';
async function callTool(token: string, name: string, args: object) {
  const { body } = await request(app).post('/mcp').set('Authorization','Bearer ' + token)
    .set('Accept','application/json, text/event-stream')
    .send({ jsonrpc:'2.0', id:1, method:'tools/call', params:{ name, arguments:args } }).expect(200);
  const isError = !!(body.error || body.result?.isError);
  return { isError, json: isError ? body : JSON.parse(body.result.content[0].text) };
}
beforeEach(() => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', Buffer.alloc(32,7).toString('base64'));
  resetEnvCache();
});
afterEach(() => { setGoogleFetch(null); vi.unstubAllEnvs(); resetEnvCache(); });

it('rejects department codes but keeps readable department names and hardware specs', () => {
  for (const code of ['0/TS-SA1-200','1/PCNA-AN-KIT']) {
    const [pkg] = gmailTestHelpers.extractTrackingNumbers('FedEx shipment from Snap One\n' + shipping + '\nDepartment number: ' + code + '\nPurchase order number: Test',
      'Your FedEx shipment is on its way', 'TrackingUpdates@fedex.com', new Date());
    expect(pkg.itemName).toBeUndefined();
    expect(needsItemName(code)).toBe(true);
  }
  expect(productLabel('APPLE STUDIO/M5 MAX/18C/40G/64GB/1TB')).toBe('Apple Mac Studio M5 Max (64 GB, 1 TB)');
  expect(invoiceLabel([{ name: 'Triad Ryff-Enabled 200W X 2 Streaming Amplifier SA1', quantity: 2 },
    { name: 'Professional Certified Network Administrator Network Kit, Araknis', quantity: 1 }]))
    .toBe('(2) Triad SA1 Streaming Amplifier + Araknis PCNA Network Kit');
});

it('matches a PDF on its own tracking number and rejects ambiguous shipments and conflicting invoices', async () => {
  const mail = message('Tracking number: ' + number2, 'shop.test', 'Your invoice');
  const payload = { ...mail.payload, parts: [...mail.payload.parts, { mimeType: 'application/pdf', body: { attachmentId: 'pdf' } }] };
  const lookup = (text:string) => messageDocuments({ payload }, keys, async () => Buffer.from('%PDF-1.5'), async () => ({ text }));
  const docs = await lookup(product);
  expect(matchName(parcel, docs)).toEqual({ source: 'invoice', name: '(2) Studio Monitor' });
  expect(matchName({ trackingNumber: number2 }, docs)).toBeUndefined();
  expect(matchName(parcel, await lookup(product + '\nTracking: ' + number2))).toBeUndefined();
  expect(matchName(parcel, [...docs, ...await lookup(product.replace('Monitor','Amplifier'))])).toBeUndefined();
  expect(matchName({ ...parcel, isReturn:true }, docs)).toBeUndefined();
});

it('uses a separate confirmation only for a unique order from the same sender domain', async () => {
  const order = 'Order #A1234567';
  const mail = async (s:string, domain?:string) => messageDocuments(message(s, domain), keys, noAttachment);
  const track = await mail(shipping + '\n' + order);
  const item = order + '\nProduct: Desktop Stand';
  expect(matchName(parcel, [...track,...await mail(item)])?.name).toBe('Desktop Stand');
  expect(matchName(parcel, [...track,...await mail(item,'other.test')])).toBeUndefined();
  expect(matchName(parcel, [...track,...await mail(item + '\nQty: 3')])).toBeUndefined();
  expect(matchName(parcel, [...track,...await mail(item),...await mail(order + '\nTracking: ' + number2)])).toBeUndefined();
  expect(matchName(parcel, [...track,...await mail('Purchase ' + item)])).toBeUndefined();
});

it('rejects unauthenticated, forwarded, spam and return messages, but includes filed receipts', async () => {
  for (const subject of ['Fwd: Shipment', 'Return for speakers', 'Order canceled']) {
    expect(await messageDocuments(message(product, 'shop.test', subject), keys, noAttachment)).toEqual([]);
  }
  const mail = message(product);
  expect(matchName(parcel, await messageDocuments(mail,keys,noAttachment))?.name).toBe('(2) Studio Monitor');
  expect(await messageDocuments({ ...mail, labelIds:['SPAM'] }, keys, noAttachment)).toEqual([]);
  mail.payload.headers[2].value = 'mx.google.com; dmarc=pass header.from=another.test';
  expect(await messageDocuments(mail,keys,noAttachment)).toEqual([]);
});

it('avoids mailbox searches from arbitrary text or truncated result sets', async () => {
  const list = vi.fn().mockResolvedValue({ data: { nextPageToken:'more' } });
  const gmail = { users:{ messages:{ list } } } as any;
  expect(await lookupNames(gmail,[{trackingNumber:'" OR from:other'}],AbortSignal.timeout(5000))).toEqual([undefined]);
  expect(list).not.toHaveBeenCalled();
  await expect(lookupNames(gmail,[parcel],AbortSignal.timeout(5000))).rejects.toThrow('Narrow');
});

it('requires manage and write, previews and rechecks before a name-only repair with audit', async () => {
  await resetDb();
  const { bot, mint } = await botTokens('Owner','admin');
  const writer = await mint(['protrack:write']);
  expect(await listTools(await mint(['protrack:read']))).not.toContainEqual(expect.objectContaining({ name:tool }));
  const other = await botTokens('Staff','technician');
  const [user] = await db.insert(users).values({ coreUserId:bot.id, email:bot.email, gmailAccessToken:sealToken('test') }).returning();
  const [row] = await db.insert(packages).values({ userId:user.id, trackingNumber, carrier:'fedex', status:'processed', name:'0/TS-SA1-200', isArchived:true }).returning();
  const { id } = row;
  const previewArgs = { items:[{ id }] };
  expect((await callTool(await other.mint(['protrack:write']),tool,previewArgs)).isError).toBe(true);
  expect((await callTool(writer,tool,{ ...previewArgs, userId:'other' })).isError).toBe(true);
  setGoogleFetch(async url => Response.json(url.includes('/messages/') ? message(product) : { messages:[{ id:'test' }] }));
  const preview = await callTool(writer,tool,previewArgs);
  expect(preview.json).toMatchObject({ items:[{ state:'preview', proposedName:'(2) Studio Monitor', source:'email' }] });
  const read = async () => (await db.select().from(packages).where(eq(packages.id,id)))[0];
  expect(await read()).toEqual(row);
  const apply = (proposedName:string) => callTool(writer,tool,{ items:[{ id, expectedName:row.name, proposedName }] });
  expect((await apply('Unverified')).json.items[0].state).toBe('changed');
  expect((await apply('(2) Studio Monitor')).json.items[0].state).toBe('updated');
  expect(await read()).toMatchObject({ ...row, name:'(2) Studio Monitor', lastUpdated:expect.any(Date) });
  expect(await db.select().from(auditLogs).where(eq(auditLogs.entityId,id))).toHaveLength(1);
  expect(await applyName(user.id,row,{name:'Outdated',source:'invoice'})).toBe(false);
  await db.update(packages).set({nameManuallyEdited:true}).where(eq(packages.id,id));
  expect((await callTool(writer,tool,previewArgs)).json.items[0].state).toBe('manual');
  expect(await applyName(user.id,await read(),{name:'Overwrite',source:'email'})).toBe(false);
});

it('names a new card before creation and fills a weak delivered card on a later scan', async () => {
  await resetDb();
  const [user] = await db.insert(users).values({ email:'test@example.test', gmailAccessToken:sealToken('test') }).returning();
  setGoogleFetch(async url => Response.json(url.includes('/messages/') ? message(product) : { messages:[{ id:'test' }] }));
  const incoming = { trackingNumber, carrier:'fedex' as const, emailDate:new Date(), emailSubject:'Shipped', itemName:'1/PCNA-AN-KIT' };
  await enrichScanNames(user,[incoming],5000);
  expect(incoming.itemName).toBe('(2) Studio Monitor');
  const [row] = await db.insert(packages).values({userId:user.id,trackingNumber,carrier:'fedex',status:'delivered',name:'Unknown parcel'}).returning();
  await enrichScanNames(user,[],5000);
  expect((await db.select().from(packages).where(eq(packages.id,row.id)))[0]).toMatchObject({ name:'(2) Studio Monitor', status:'delivered' });
});

it('retains size and quantity and never applies one Amazon subject to two orders', async () => {
  const { bestAmazonItemName } = await import('../../../server/protrack/gmail');
  const a = '112-1234567-1234567', b = '112-1234567-7654321';
  const subject = 'Ordered: "Box USA Storage Bins..."';
  const body = 'Order #' + a + '\n* Box USA Storage Bins Medium 8"L x 12"W x 8"H 25-Pack - Corrugated Cardboard Box for Packing\nQuantity: 1';
  expect(bestAmazonItemName(subject, body)).toBe('Box USA Storage Bins (8 × 12 × 8 in, 25-pack)');
  expect(bestAmazonItemName(subject, body + '\nOrder #' + b)).toBeNull();
  expect(bestAmazonItemName('Shipped: "HiLIFE Steamer for Clothes..."', 'Order #' + a +
    '\n* HiLIFE Steamer for Clothes, Portable Handheld Clothing Steamer, 240ml Big Capacity, 700W\nQuantity: 1')).toBe('HiLIFE Handheld Clothes Steamer (240 mL)');
});

it('recognizes pdf.js column order and keeps billing numbers out of shipment matching', async () => {
  const mail = message('See attachment', 'billing.test', 'Invoice');
  const payload = { ...mail.payload, parts:[{ mimeType:'application/pdf', body:{attachmentId:'pdf'} }] };
  const rows = [
    ['ITEM # DESCRIPTION QTY UNITS SHIPPED BACK\nORDER\nUNIT\nPRICE\nEXTENSION\n' +
      'TS-SA1-200 Triad Ryff-Enabled 200W X 2 Streaming Amplifier SA1 2.000000\tEach 2.000000 0.000000 $100.00 $200.00',
    '(2) Triad SA1 Streaming Amplifier'],
    ['ITEM # DESCRIPTION QTY UNITS SHIPPED BACK ORDER UNIT PRICE EXTENSION\nPCNA-AN-\nKIT\n' +
      'Professional Certified Network Administrator Network\nKit, Araknis\n1.000000 Each 1.000000 0.000000 $20.00 $20.00',
    'Araknis PCNA Network Kit'],
    ['Qty Model # U/M Unit Price Amount\n1 OS60B\nSeasons On-Wall Series - Outdoor On-Wall Loudspeaker\n' +
      'with Aluminum Dome Tweeter\npr $30.00 $30.00\n1 Non-Inventory Parts for Sale\n2x hats\n$0.00 $0.00',
    'OS60B Outdoor On-Wall Speakers (pair) + (2) hats'],
  ];
  for (const [table, name] of rows) {
    const text = 'Ground ' + trackingNumber + '\n' + table + '\nSubtotal\nAccount Number: ' + number2;
    const docs = await messageDocuments({payload},new Set([trackingNumber,number2]), async () => Buffer.from('%PDF-1.5'), async () => ({ text }));
    expect(matchName(parcel,docs)).toEqual({ name, source:'invoice' });
    expect(matchName({ trackingNumber:number2 },docs)).toBeUndefined();
  }
});

it('formats the count per item without duplicating it or changing dimensions', () => {
  expect(invoiceLabel([{name:'Binary B3 RCA Cables (1 m)',quantity:10}, {name:'2 x 4 Stud',quantity:1}]))
    .toBe('(10) Binary B3 RCA Cables (1 m) + 2 x 4 Stud');
  expect(invoiceLabel([{name:'(2) Speakers',quantity:2},{name:'Cable ×3',quantity:3}]))
    .toBe('(2) Speakers + (3) Cable');
});
