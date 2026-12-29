import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { isSafeHttpsUrl } from '@shared/proposals/schemas';
import { setProposalsContext } from '../../server/proposals';
import { os } from '../../server/proposals/os/context';
import { db, resetDb } from './helpers';

it('applies reviewed sources to exact products only and preserves client equipment and pricing', async () => {
  await resetDb();
  setProposalsContext(undefined);
  await os();
  const migration = readFileSync('migrations/0125_catalog_sources.sql', 'utf8').split('--> statement-breakpoint');
  await db.transaction(async tx => {
    for (const part of migration.slice(0, -2)) await tx.execute(sql.raw(part));
    const rows = (await tx.execute<{ page: string; supplier: string }>(
      sql`select page, supplier from catalog_source_matches where page <> ''`,
    )).rows;
    expect(rows.length).toBeGreaterThan(800);
    for (const row of rows) expect(isSafeHttpsUrl(row.page), row.page).toBe(true);
    await tx.execute(sql`insert into core.products(name, brand, model, part_number, supplier, is_client_supplied, unit_cost_cents)
      select 'local', brand, model, nullif(part, ''), nullif(previous, ''), false, 4300
      from catalog_source_matches where brand <> ''`);
    await tx.execute(sql`insert into core.products(name, brand, model, part_number, supplier, is_client_supplied)
      select 'client', brand, model, part, previous, true from catalog_source_matches where part = 'YALE-YRD614-CB1-619'`);
    await tx.execute(sql`insert into proposals.products(id, tenant_id, name, manufacturer, model, sku, manufacturer_norm,
      sku_norm, supplier, search_text, price_cents, pricing_status, created_at, updated_at)
      select 'p' || row_number() over(), 'protech', quote_model, quote_brand, quote_model, quote_sku, lower(quote_brand),
        lower(quote_sku), previous, 'a' || repeat(chr(1), 5) || lower(previous) || chr(1) || 'b', 9700, 'verified', 'test', 'test'
      from catalog_source_matches where quote_brand <> ''`);
    await tx.execute(sql`update proposals.products set supplier = 'Client supplied' where sku = 'YALE-YRD614-CB1-619'`);
    for (const part of migration.slice(-2)) await tx.execute(sql.raw(part));
    expect((await tx.execute(sql`select name from core.products where name='client' and product_url is null and supplier='Snap One'`)).rowCount).toBe(1);
    expect((await tx.execute(sql`select name from proposals.products where supplier='Client supplied' and source_url=''`)).rowCount).toBe(1);
    expect((await tx.execute(sql`select * from core.products where name='local' and (unit_cost_cents<>4300 or edited_at is not null)`)).rowCount).toBe(0);
    expect((await tx.execute(sql`select * from proposals.products where price_cents<>9700`)).rowCount).toBe(0);
    expect((await tx.execute(sql`select supplier, product_url from core.products where part_number='YALE-YRD614-CB1-619' and name='local'`)).rows)
      .toEqual([{ supplier: 'SnapAV', product_url: 'https://www.snapav.com/shop/en/snapav/yale-yrd614-cb1-619' }]);
    expect((await tx.execute(sql`select sku from proposals.products where supplier='UniFi Store' and search_text like '%unifi store%' and source_url like 'https://store.ui.com/%'`)).rowCount).toBeGreaterThan(90);
    for (const part of migration.slice(-2)) expect((await tx.execute(sql.raw(part))).rowCount).toBe(0);
  });
});

it('moves D-Tools image references out of page links without changing photos or prior links', async () => {
  await resetDb();
  setProposalsContext(undefined);
  await os();
  await db.execute(sql`insert into core.products(name,brand,model,part_number,product_url)
    values ('Camera','Maker','Cam','SKU','https://example.org/cam')`);
  const first = 'https://files.d-tools.com/Visualizations/photo.png';
  const second = 'https://dtcloudprodstorage.blob.core.windows.net/tenants/example/ItemImages/1';
  for (const [id, manufacturer, model, sku, url] of [
    ['match', 'Maker', 'Cam', 'SKU', first],
    ['different', 'Maker', 'Cam', 'OTHER', second],
    ['client', 'Provider', 'Box', 'BOX', second],
    ['manual', 'Maker', 'Hand', 'HAND', 'https://example.org/hand'],
    ['variant', 'UniFi', 'UP-Siren-PoE', 'UP-Siren-PoE', second],
  ]) {
    await db.execute(sql`insert into proposals.products(id, tenant_id, name, manufacturer, model, sku, manufacturer_norm,
      sku_norm, supplier, source_url, image_url, pricing_status, created_at, updated_at)
      values (${id}, 'protech', ${model}, ${manufacturer}, ${model}, ${sku}, lower(${manufacturer}), lower(${sku}),
        'Dealer',${url},'/api/assets/photo','verified','test','test')`);
  }
  await db.execute(sql`update proposals.products set supplier='Client supplied' where id='client'`);
  const update = readFileSync('migrations/0126_catalog_photo_origins.sql', 'utf8').split('--> statement-breakpoint').at(-1)!;
  expect((await db.execute(sql.raw(update))).rowCount).toBe(4);
  expect((await db.execute(sql.raw(update))).rowCount).toBe(0);
  expect((await db.execute(sql`select id from proposals.products where id='client' and supplier='Client supplied'
    and image_origin_url=${second} and source_url='' and image_url='/api/assets/photo'`)).rowCount).toBe(1);
  const rows = (await db.execute(sql`select id, image_origin_url as origin, source_url as page from proposals.products
    where tenant_id='protech' and supplier='Dealer' and image_url='/api/assets/photo' order by id`)).rows;
  expect(rows).toEqual([
    { id: 'different', origin: second, page: '' },
    { id: 'manual', origin: '', page: 'https://example.org/hand' },
    { id: 'match', origin: first, page: 'https://example.org/cam' },
    { id: 'variant', origin: second, page: 'https://store.ui.com/us/en/products/up-siren-poe' },
  ]);
});

it('removes the wrong length code from the 3 ft cable and preserves other sizes and prices', async () => {
  await resetDb();
  setProposalsContext(undefined);
  await os();
  await db.execute(sql`insert into proposals.products
    (tenant_id, id, manufacturer, manufacturer_norm, name, sku, sku_norm, supplier_sku, model, pricing_status, price_cents, created_at, updated_at, search_text)
    values ('protech', 'short', 'Binary', 'binary', 'Binary 3-Pin XLR Cable (3 ft)', 'B6-XLR-3FM-10FT',
      'b6-xlr-3fm-10ft', 'B6-XLR-3FM-10FT', '3P XLR Female to Male Cable (3ft)', 'verified', 2300, 'a', 'b', 'binary b6-xlr-3fm-10ft'),
    ('protech', 'long', 'Binary', 'binary', 'Binary 3-Pin XLR Cable (25 ft)', 'B6-XLR-3FM-25FT',
      'b6-xlr-3fm-25ft', '', '3P XLR Female to Male Cable (25ft)', 'verified', 4500, 'a', 'b', 'binary b6-xlr-3fm-25ft')`);
  await db.execute(sql`insert into core.products (name, brand, model, supplier) values ('Xfinity X1 TV Box','Xfinity','X1 TV Box','Client supplied')`);
  const migration = readFileSync('migrations/0127_catalog_availability.sql', 'utf8').split('--> statement-breakpoint');
  for (const statement of migration.slice(1)) {
    expect((await db.execute(sql.raw(statement))).rowCount).toBe(1);
    expect((await db.execute(sql.raw(statement))).rowCount).toBe(0);
  }
  const result = await db.execute(sql`select sku, supplier_sku, price_cents::integer, search_text from proposals.products where id='short'`);
  expect(result.rows[0]).toEqual({ sku: '3P XLR Female to Male Cable (3ft)', supplier_sku: '', price_cents: 2300,
    search_text: 'binary 3p xlr female to male cable (3ft)' });
  expect((await db.execute(sql`select * from proposals.products where id='long' and updated_at='b'`)).rowCount).toBe(1);
  expect((await db.execute(sql`select * from core.products where brand='Xfinity' and is_client_supplied`)).rowCount).toBe(1);
});
