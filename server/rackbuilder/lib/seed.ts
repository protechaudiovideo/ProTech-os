import { sql } from 'drizzle-orm';
import { db, devices } from '../db';
import { starters } from '@shared/rack-models';
import { rackModels } from '@shared/rack-art';

// Artwork can exist for a portable product without assigning it to every
// project rack. Only verified rack allowances join automatic matching.
const seedModels = rackModels.filter(d => d.ru || starters.includes(d));

// Match the original untouched references exactly, including their spacing.
const originalNote = 'Rack planning reference.  Confirm fit, cooling, cable clearance and unspecified ratings before installation.';
const previousUrl = sql`(${devices.productUrl} = 'https://www.crestron.com/Products/Control-Hardware-Software/Hardware/Control-Systems/CP4'
  or ${devices.productUrl} = 'https://www.legrandav.com/products/racks')`;

export async function seedStarterDevices() {
  // Update only legacy seed rows that nobody has touched. A user can deliberately
  // clear a spec, archive a product, upload artwork or enter a different alias.
  await db.insert(devices).values(seedModels).onConflictDoUpdate({
    target: [devices.manufacturer, devices.model],
    setWhere: sql`not ${devices.verified} and not ${devices.archived} and ${devices.updatedAt} = ${devices.createdAt}
      and (${devices.notes} like 'Unverified starter reference;%'
        or (${devices.notes} = ${originalNote} and (
          (${devices.manufacturer} = 'Control4' and ${devices.model} = 'CORE 3' and ${devices.width} = 'half')
          or (${devices.manufacturer} = 'Crestron' and ${devices.model} = 'CP4' and ${devices.ru} is null)
          or (${devices.manufacturer} = 'Middle Atlantic' and ${devices.model} = 'U1' and ${previousUrl})
          or (${devices.manufacturer} = 'Lutron' and ${devices.model} = 'Caséta Smart Hub' and cardinality(${devices.aliases}) = 0)
        )))`,
    set: {
      ru: sql`coalesce(${devices.ru}, excluded.ru)`,
      width: sql`case when excluded.manufacturer = 'Control4' and excluded.model = 'CORE 3' then excluded.width else coalesce(${devices.width}, excluded.width) end`,
      weightLb: sql`coalesce(${devices.weightLb}, excluded.weight_lb)`,
      watts: sql`coalesce(${devices.watts}, excluded.watts)`,
      depthIn: sql`coalesce(${devices.depthIn}, excluded.depth_in)`,
      networkPorts: sql`coalesce(${devices.networkPorts}, excluded.network_ports)`,
      poeBudgetW: sql`coalesce(${devices.poeBudgetW}, excluded.poe_budget_w)`,
      outletCount: sql`coalesce(${devices.outletCount}, excluded.outlet_count)`,
      powerCapacityW: sql`coalesce(${devices.powerCapacityW}, excluded.power_capacity_w)`,
      rackMountable: sql`coalesce(${devices.rackMountable}, excluded.rack_mountable)`,
      productUrl: sql`case when ${previousUrl} then excluded.product_url else ${devices.productUrl} end`,
      aliases: sql`case when cardinality(${devices.aliases}) = 0 then excluded.aliases else ${devices.aliases} end`,
      notes: sql`excluded.notes`,
    },
  });
}
