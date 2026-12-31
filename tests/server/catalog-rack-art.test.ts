import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeEach, expect, it } from 'vitest';
import { products } from '@shared/schema';
import { resetInventoryApp } from '../../server/inventory';
import { setProposalsContext } from '../../server/proposals';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

const unknown = 'Acme 24-port rackmount switch';
const pending = { status: 'pending', artKey: null };
const call = (token: string, tool: string, args: object) =>
  request(app).post('/api/agent/tools/' + tool).set('Authorization', 'Bearer ' + token).send(args);

beforeEach(async () => {
  await resetDb();
  resetInventoryApp();
  setProposalsContext(undefined);
});

async function setup() {
  const user = await createUser({ role: 'admin', email: 'rack-art@example.com' });
  const session = await loggedIn(user.email);
  const mint = async (scope: string) => (await session.post('/api/admin/tokens')
    .send({ userId: user.id, name: 'Catalog check', scopes: [scope] }).expect(201)).body.token as string;
  return { session, mint };
}

it('checks imported products and rack field edits, keeps dealer costs private and pages only active pending models', async () => {
  const { session, mint } = await setup();
  const reader = await mint('crm:read');
  const writer = await mint('crm:write');
  const query = { artworkPendingOnly: true };
  await call(await mint('inventory:read'), 'crm_search_catalog', query).expect(403);
  const product = { name: 'Acme PX100', brand: 'Acme', productUrl: 'https://example.org/px100' };
  const create = { product, requestId: randomUUID() };
  await call(reader, 'crm_create_catalog_product', create).expect(403);
  await call(writer, 'crm_create_catalog_product', { ...create, product: { ...product, rackArtwork: { status: 'ready' } } }).expect(400);
  const created = (await call(writer, 'crm_create_catalog_product', create).expect(200)).body.result;
  expect(created.rackArtwork.status).toBe('not_required');
  const update = { productId: created.id, expectedVersion: created.version, changes: { rackUnits: 1 } };
  const changed = (await call(writer, 'crm_update_catalog_rack', update).expect(200)).body.result;
  expect(changed.rackArtwork).toMatchObject(pending);
  expect(changed.productUrl).toBe(product.productUrl);

  // Direct sync and historical rows need the same check as the create form.
  await db.insert(products).values([
    { name: 'AA cable', brand: 'AA' }, { name: unknown, isActive: false },
    { name: 'Sonos Amp', brand: 'Sonos', model: 'Amp', partNumber: 'AMPG1US1BLK' },
    ...Array.from({ length: 25 }, (_, n) => ({ name: unknown, dtoolsId: 'import-' + n, unitCostCents: 3300,
      imageUrl: 'https://example.org/stock.png' })),
  ]);
  const first = (await call(reader, 'crm_search_catalog', query).expect(200)).body.result;
  const last = (await call(reader, 'crm_search_catalog', { ...query, page: 2 }).expect(200)).body.result;
  expect(first.total).toBe(26);
  expect(last.items).toHaveLength(1);
  const rows = first.items.concat(last.items);
  expect(new Set(rows.map((r: { id: string }) => r.id)).size).toBe(26);
  for (const row of rows) {
    expect(row.rackArtwork).toMatchObject(pending);
    expect(row).not.toHaveProperty('unitCostCents');
  }
  const search = await session.get('/api/catalog/products?artworkPendingOnly=1&q=PX100').expect(200);
  expect(search.body).toMatchObject({ total: 1, items: [{ id: created.id, rackArtwork: pending }] });
});

it('checks new imports independently of verified pricing and incorporates unpriced products and library art', async () => {
  const { session, mint } = await setup();
  const reader = await mint('proposals:read');
  const workspace = (await session.get('/api/proposals/workspace').expect(200)).body;
  const manual = await session.post('/api/proposals/workspace').send({
    revision: workspace.revision,
    command: { type: 'product.save', product: { name: '24-port rackmount switch', sku: 'R-1', rackArtwork: { status: 'ready' } } },
  }).expect(200);
  expect(manual.body.rackArtwork).toMatchObject(pending);
  const row = { name: unknown, manufacturer: 'Acme', sku: 'SW-123', sourceUrl: 'https://example.org/sw-123',
    imageUrl: 'https://example.org/stock.png', priceCents: 40000, costCents: 20000 };
  const preview = await call(reader, 'proposals_catalog_import_preview', { rows: [{ sku: row.sku, name: row.name }] }).expect(200);
  expect(preview.body.result.results).toMatchObject([{ status: 'new', rackArtwork: pending }]);
  await session.post('/api/proposals/catalog').send({ products: [{ ...row, rackArtwork: { status: 'ready' } }] }).expect(422);
  const added = await session.post('/api/proposals/catalog').send({ products: [
    { name: 'AA cable', manufacturer: 'Acme', sku: 'AX0' }, row,
    { name: unknown + ' v2', manufacturer: 'Acme', sku: 'SW-124' },
  ] }).expect(200);
  expect(added.body.products[1]).toMatchObject({ sourceUrl: row.sourceUrl, imageUrl: row.imageUrl, pricingStatus: 'verified', rackArtwork: pending });
  const query = { query: 'Acme', artworkPendingOnly: true, limit: 1 };
  await call(await mint('crm:read'), 'proposals_catalog', query).expect(403);
  const first = (await call(reader, 'proposals_catalog', query).expect(200)).body.result;
  const last = (await call(reader, 'proposals_catalog', { ...query, offset: 1 }).expect(200)).body.result;
  expect(first).toMatchObject({ total: 2, nextOffset: 1, products: [{ sku: row.sku, rackArtwork: pending }] });
  expect(first.products[0]).not.toHaveProperty('costCents');
  expect(last).toMatchObject({ total: 2, nextOffset: null, products: [{ sku: 'SW-124', pricingStatus: 'needs_price', rackArtwork: pending }] });
  await call(reader, 'proposals_catalog_library_add', { ids: ['sonos-amp'] }).expect(403);
  const library = (await call(await mint('proposals:write'), 'proposals_catalog_library_add', { ids: ['sonos-amp'] }).expect(200)).body.result;
  expect(library.added[0]).toMatchObject({ power: { basis: 'standby', watts: 7.3 }, pricingStatus: 'needs_price', rackArtwork: { status: 'ready' } });
});

it('checks inventory artwork on creation, renaming and lookup without accepting a stock photo as an illustration', async () => {
  const { session, mint } = await setup();
  const reader = await mint('inventory:read');
  const writer = await mint('inventory:write');
  const locations = await session.get('/api/inventory/locations').expect(200);
  const folders = await session.get('/api/inventory/folders?locationId=' + locations.body[0].id).expect(200);
  const data = { name: 'Sonos Amp', category: 'device', quantity: 2, folderId: folders.body[0].id };
  await call(reader, 'inventory_create_item', { data }).expect(403);
  const amp = (await call(writer, 'inventory_create_item', { data }).expect(200)).body.result;
  expect(amp.rackArtwork.status).toBe('ready');
  expect(amp.power).toMatchObject({ basis: 'standby', watts: 7.3, needsReview: true });
  const other = (await call(writer, 'inventory_create_item', { data: { ...data, name: unknown } }).expect(200)).body.result;
  expect(other.rackArtwork).toMatchObject(pending);
  const query = { artworkPendingOnly: true, limit: 1, offset: 0 };
  await call(await mint('crm:read'), 'inventory_search_items', { query }).expect(403);
  const found = (await call(reader, 'inventory_search_items', { query }).expect(200)).body.result;
  expect(found).toMatchObject([{ id: other.id, rackArtwork: pending }]);
  const rename = { id: amp.id, data: { name: unknown + ' v2', imageUrl: 'https://example.org/photo.png' } };
  const updated = (await call(writer, 'inventory_update_item', rename).expect(200)).body.result;
  expect(updated.rackArtwork).toMatchObject(pending);
  const next = (await call(reader, 'inventory_search_items', { query: { ...query, offset: 1 } }).expect(200)).body.result;
  expect(next).toMatchObject([{ id: amp.id, rackArtwork: pending }]);
});

it('keeps an unknown device pending through an edit and exposes the queue only with Rack Builder read access', async () => {
  const { session, mint } = await setup();
  const reader = await mint('rackbuilder:read');
  const url = '/api/rackbuilder/devices';
  const result = (await session.post(url).send({ manufacturer: 'Test Co', model: 'Test appliance',
    category: 'control', ru: 1, productUrl: 'https://example.org/model' }).expect(201)).body;
  expect(result).toMatchObject({ verified: false, rackArtwork: pending });
  const args = { deviceId: result.id, artworkPendingOnly: true };
  await call(await mint('inventory:read'), 'rackbuilder_list_devices', args).expect(403);
  const queue = async () => (await call(reader, 'rackbuilder_list_devices', args).expect(200)).body.result;
  expect(await queue()).toMatchObject([{ rackArtwork: { ...pending, referenceUrl: 'https://example.org/model' } }]);
  const known = (await session.patch(url + '/' + result.id)
    .send({ manufacturer: 'Sonos', model: '4S-AMPLTIUS1BLK' }).expect(200)).body;
  expect(known.rackArtwork).toMatchObject({ artKey: 'sonos-amp-multi', status: 'ready' });
  expect(await queue()).toEqual([]);
  await session.patch(url + '/' + result.id).send({ model: 'Unannounced' }).expect(200);
  expect(await queue()).toMatchObject([{ rackArtwork: pending }]);
});

it('shares power defaults across catalog and rack reads without saving an inferred rating as a manual entry', async () => {
  const { session, mint } = await setup();
  const writer = await mint('crm:write');
  const reader = await mint('rackbuilder:read');
  const product = { name: 'Router', brand: 'Araknis', model: 'AN-220-RT' };
  const created = (await call(writer, 'crm_create_catalog_product', { product, requestId: randomUUID() }).expect(200)).body.result;
  expect(created).toMatchObject({ rack: { watts: 10.82 }, power: { basis: 'maximum', derived: true } });
  const id = created.id;
  const patch = (watts: number | null) => session.patch('/api/catalog/products/' + id + '/rack').send({ watts, rackUnits: 1 }).expect(200);
  expect((await patch(10.82)).body.power.derived).toBe(true);
  expect((await patch(12)).body.power).toMatchObject({ basis: 'stored', watts: 12, derived: false });
  expect((await patch(null)).body.rack.watts).toBe(10.82);

  const api = '/api/rackbuilder/devices';
  const unit = (await session.post(api).send({ manufacturer: 'Control4', model: 'C4-CORE3', category: 'control', ru: 1 }).expect(201)).body;
  expect(unit).toMatchObject({ watts: 18, power: { basis: 'maximum', derived: true } });
  expect(unit.btu).toBeCloseTo(61.42, 1);
  const list = (args: object) => call(reader, 'rackbuilder_list_devices', { deviceId: unit.id, ...args }).expect(200);
  expect((await list({})).body.result[0]).toMatchObject({ watts: 18, power: { needsReview: false } });
  expect((await list({ powerPendingOnly: true })).body.result).toHaveLength(0);
  await session.patch(api + '/' + unit.id).send({ model: 'Unknown' }).expect(200);
  expect((await list({ powerPendingOnly: true })).body.result[0]).toMatchObject({ watts: null, power: { needsReview: true } });
  await call(await mint('inventory:read'), 'rackbuilder_list_devices', { powerPendingOnly: true }).expect(403);
});

it('limits the manufacturer preview to admin CRM reads and filters lookup status before paging', async () => {
  const {session,mint}=await setup();
  const reader=await mint('crm:read');
  const input={brand:'Acme',model:'NONE-1'};
  const preview='crm_preview_product_specs';
  await call(await mint('inventory:read'),preview,input).expect(403);
  await call(reader,preview,{...input,url:'https://example.org'}).expect(400);
  expect((await call(reader,preview,input).expect(200)).body.result.status).toBe('review');
  expect((await call(reader,'crm_search_catalog',{specStatus:'pending'})).body.result.total).toBe(0);
  await db.insert(products).values([{...input,name:'Standalone'}]);
  expect((await call(reader,'crm_search_catalog',{specStatus:'pending'})).body.result.total).toBe(1);
  await session.post('/api/proposals/catalog').send({products:[{manufacturer:'Acme',sku:'ZZZ-12',name:'Catalog test'}]}).expect(200);
  const listed=(await call(await mint('proposals:read'),'proposals_catalog',{query:'ZZZ-12',specStatus:'pending'}).expect(200)).body.result;
  expect(listed.products[0].manufacturerSpecs.status).toBe('pending');
});
