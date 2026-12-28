import { test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';

interface Sites { confirmed: string; pending: string }
export const confirmedAddress = '24 Birch Lane, Unit 2, Wayne, PA 19087';
export const confirmedMap = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(confirmedAddress) + '&travelmode=driving&dir_action=navigate';

// Keep the imported Theater fixture ambiguous for other workflows. These two
// stops share a customer, an old equipment-list address and a billing address.
// Only the first stop has a selected installation site.
export const siteTest = test.extend<{ sites: Sites }>({
  sites: async ({}, use) => {
    const db = new pg.Client({ connectionString: E2E_DB });
    await db.connect();
    const { rows: [customer] } = await db.query<{ id: string }>(
      "insert into core.customers(display_name) values ('Park Residence') returning id");
    try {
      const { rows: [site] } = await db.query<{ id: string }>(`
        insert into core.properties(customer_id, address1, address2, city, state, postal_code, is_billing)
        values ($1, '24 Birch Lane', 'Unit 2', 'Wayne', 'PA', '19087', false),
               ($1, '18 Oak Road', null, 'Wayne', 'PA', '19087', true) returning id`, [customer!.id]);
      const { rows: [confirmed, pending] } = await db.query<{ id: string }>(`
        insert into core.projects(customer_id, name, property_id, status)
        values ($1, 'Theater installation', $2, 'active'), ($1, 'Loft installation', null, 'active') returning id`,
      [customer!.id, site!.id]);
      await db.query(`insert into projects.projects(name, core_project_id, site_address)
        select name, id, '96 Former Place' from core.projects where customer_id=$1`, [customer!.id]);
      await use({ confirmed: confirmed!.id, pending: pending!.id });
    } finally {
      try {
        await db.query(`delete from projects.projects where core_project_id in
          (select id from core.projects where customer_id=$1)`, [customer!.id]);
        await db.query('delete from core.projects where customer_id=$1', [customer!.id]);
        await db.query('delete from core.customers where id=$1', [customer!.id]);
      } finally { await db.end(); }
    }
  },
});
