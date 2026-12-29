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
