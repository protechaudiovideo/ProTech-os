// Fresh e2e database with one user per built-in role. Run by the Playwright web server command
// (Playwright starts the server before its globalSetup, so this cannot be a globalSetup).
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { eq } from 'drizzle-orm';
import { contacts, customers, matchReviews, mfaFactors, products, projects, properties, roles, users } from '../../shared/schema';
import { ensureBuiltInRoles } from '../../server/core/seed';
import { hashPassword } from '../../server/auth/password';
import { newSecret } from '../../server/auth/totp';
import { seal } from '../../server/lib/seal';
import { E2E_USERS, PASSWORD } from './users';

async function prepare() {
  const url = process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL ?? 'postgres://postgres@127.0.0.1:54329/protech_os_e2e';
  const admin = new pg.Client({ connectionString: url.replace(/\/[^/]+$/, '/postgres') });
  await admin.connect();
  const name = new URL(url).pathname.slice(1);
  const exists = await admin.query('select 1 from pg_database where datname = $1', [name]);
  if (!exists.rowCount) await admin.query(`create database "${name}"`);
  await admin.end();

  const pool = new pg.Pool({ connectionString: url });
  await pool.query('drop schema if exists core cascade; drop schema if exists intake cascade; drop schema if exists sign cascade; drop schema if exists proposals cascade; drop schema if exists projects cascade; drop schema if exists inventory cascade; drop schema if exists kgear cascade; drop schema if exists origin cascade; drop schema if exists rackbuilder cascade; drop schema if exists timeclock cascade; drop schema if exists autosms cascade; drop schema if exists missioncontrol cascade; drop schema if exists protrack cascade; drop schema if exists datamove cascade; drop schema if exists balances cascade; drop schema if exists purchasing cascade; drop schema if exists layout cascade; drop schema if exists onboarding cascade; drop schema if exists drizzle cascade;');
  const db = drizzle(pool);
  await migrate(db, { migrationsFolder: 'migrations', migrationsSchema: 'drizzle' });
  await ensureBuiltInRoles(db as never);
  const hash = await hashPassword(PASSWORD);
  for (const u of E2E_USERS) {
    const [role] = await db.select().from(roles).where(eq(roles.key, u.role));
    const [user] = await db.insert(users).values({
      email: u.email, name: u.name, roleId: role!.id, passwordHash: hash, passwordChangedAt: new Date(),
    }).returning({ id: users.id });
    await db.insert(mfaFactors).values({
      userId: user.id, secret: seal(newSecret(), user.id), lastStep: 0, recoveryHashes: [],
    });
  }
  // One customer as the D-Tools import would leave it (the e2e server has no D-Tools keys).
  const [smith] = await db.insert(customers).values({
    displayName: 'Smith Residence', kind: 'residential', email: 'jane@smith.example', phone: '(610) 555-0101', number: 'C-1001', source: 'dtools', dtoolsId: 'e2e-c1',
  }).returning();
  await db.insert(properties).values([
    { customerId: smith!.id, label: 'Billing', address1: '12 Oak Street', city: 'Bryn Mawr', state: 'PA', postalCode: '19010', isBilling: true, dtoolsKey: 'e2e-a1' },
    { customerId: smith!.id, label: 'Shore house', address1: '4 Beach Ave', city: 'Ocean City', state: 'NJ', postalCode: '08226', dtoolsKey: 'e2e-a2' },
  ]);
  await db.insert(contacts).values({ customerId: smith!.id, name: 'Jane Smith', email: 'jane@smith.example', isPrimary: true, dtoolsId: 'e2e-p1' });
  await db.insert(projects).values({ customerId: smith!.id, name: 'Theater', number: 'P-2001', status: 'active', dtoolsId: 'e2e-j1', dtoolsStage: 'Install', priceCents: 2549999, projectManager: 'Mike' });
  await db.insert(products).values({ dtoolsId: 'e2e-x1', name: 'Sonos Amp', brand: 'Sonos', model: 'AMP', partNumber: 'AMPG1US1BLK', category: 'Audio', unitCostCents: 45000, unitPriceCents: 69900, isActive: true });
  // The same person entered twice in D-Tools, flagged for review as the import would leave it.
  const [day1] = await db.insert(customers).values({ displayName: 'John Day', email: 'jday@example.com', number: 'C-397', source: 'dtools', dtoolsId: 'e2e-c397' }).returning();
  const [day2] = await db.insert(customers).values({ displayName: 'John Day', email: 'jday@example.com', number: 'C-185', source: 'dtools', dtoolsId: 'e2e-c185' }).returning();
  await db.insert(projects).values({ customerId: day1!.id, name: 'John Day', number: 'P-52', status: 'completed', dtoolsId: 'e2e-j52' });
  const pair = [day1!.id, day2!.id].sort();
  await db.insert(matchReviews).values({
    source: 'possible-duplicate', sourceRef: pair.join(','), reason: 'possible_duplicate', label: 'John Day / John Day share the same email',
    details: { key: 'jday@example.com', kind: 'email', customerIds: pair },
  });
  await pool.end();
}

await prepare();
console.log('E2E database ready.');
