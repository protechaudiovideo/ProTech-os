import { expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { readFileSync } from 'node:fs';
import { catalogAllowances } from '@shared/proposals/catalog-allowances';
import { reviewedMinutes } from '@shared/proposals/reviewed-minutes';
import { deviceDefaults, defaultCatalogHours } from '@shared/proposals/device-labor';
import { catalogLabor } from '@shared/proposals/crew-plan';
import { os } from '../../server/proposals/os/context';
import { setProposalsContext } from '../../server/proposals';
import { db, resetDb } from './helpers';

it('uses the same per-unit split on new manual and consultation lines before and after catalog fill', () => {
  const entries = Object.entries(reviewedMinutes);
  expect(entries).toHaveLength(92);
  expect(entries.filter(([, pair]) => !pair[0] && !pair[1])).toHaveLength(19);
  for (const [key, original] of entries) {
    const revised = catalogAllowances[key];
    const [installMinutes, programmingMinutes] = revised ? [revised[1], revised[2]] : original;
    if (revised) expect(revised[0], key).toBe(original[0] + original[1]);
    const [manufacturer, sku] = key.split('|');
    const p = { manufacturer, sku, name: sku };
    const hours = defaultCatalogHours(p, 0);
    expect(hours).toBe(Math.round(((installMinutes + programmingMinutes) * 100) / 60) / 100);
    expect(deviceDefaults(p, hours, true), key).toEqual({ installMinutes, programmingMinutes });
    expect(catalogLabor(p, 0), key).toMatchObject({
      laborHours: hours,
      deviceLabor: { installMinutes, programmingMinutes },
    });
  }
  const p = { manufacturer: 'Control4', sku: 'Bond Bridge Driver' };
  expect(deviceDefaults(p, 0, true)).toEqual({ installMinutes: 0, programmingMinutes: 0 });
  expect(deviceDefaults(p, 1.5)).toEqual({ installMinutes: 90, programmingMinutes: 0 });
  expect(defaultCatalogHours({ ...p, manufacturer: 'Other' }, 0)).toBe(0);
});

it('fills only reviewed, exact, untimed ProTech catalog products and can safely be replayed', async () => {
  await resetDb();
  setProposalsContext(undefined);
  await os();
  const migration = readFileSync('migrations/0112_device_allowances.sql', 'utf8');
  const tuples = migration.slice(migration.indexOf('FROM (VALUES'), migration.lastIndexOf('WHERE p.tenant_id'));
  const rows = (
    await db.execute<{ maker: string; sku: string; product: string; minutes: number }>(sql.raw('SELECT * ' + tuples))
  ).rows;
  expect(rows).toHaveLength(73);
  for (const r of rows) {
    // The historical migration is immutable. Both empty and migrated stock
    // must now select the same updated allowance for new proposals.
    const product = { manufacturer: r.maker, sku: r.sku };
    const key = [r.maker, r.sku].map((v) => v.normalize('NFKC').trim().toLowerCase()).join('|');
    const [install, program] = reviewedMinutes[key];
    expect(install + program, key).toBe(r.minutes);
    expect(defaultCatalogHours(product, 0), key).toBe(defaultCatalogHours(product, Math.round((r.minutes * 100) / 60) / 100));
  }
  await db.execute(
    sql.raw(
      "INSERT INTO proposals.products(id,tenant_id,manufacturer,sku,name,manufacturer_norm,sku_norm,pricing_status,created_at,updated_at) SELECT 'test_'||row_number() over(),'protech',maker,sku,product,lower(maker),lower(sku),'verified','test','test' " +
        tuples,
    ),
  );
  await db.execute(sql.raw("UPDATE proposals.products SET labor_hours=2.25 WHERE id='test_1'"));
  await db.execute(sql.raw("UPDATE proposals.products SET name='Changed' WHERE id='test_2'"));
  await db.execute(sql.raw("UPDATE proposals.products SET pricing_status='needs_price' WHERE id='test_3'"));
  expect((await db.execute(sql.raw(migration))).rowCount).toBe(70);
  expect((await db.execute(sql.raw(migration))).rowCount).toBe(0);
  const result = await db.execute<{ labor_hours: number }>(
    sql.raw("SELECT labor_hours FROM proposals.products WHERE id IN ('test_1','test_2','test_3') ORDER BY id"),
  );
  expect(result.rows.map((r) => r.labor_hours)).toEqual([2.25, 0, 0]);
  setProposalsContext(undefined);
});
