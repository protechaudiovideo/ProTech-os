import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  // Projects, Rack Builder and Timeclock keep their Replit table names (projects, items, ...), so they are not re-exported from the index.
  schema: ['./shared/schema/index.ts', './shared/schema/projects.ts', './shared/schema/inventory.ts', './shared/schema/rackbuilder.ts', './shared/schema/timeclock.ts'],
  out: './migrations',
  schemaFilter: ['core', 'intake', 'sign', 'projects', 'inventory', 'kgear', 'origin', 'rackbuilder', 'timeclock', 'autosms', 'missioncontrol'],
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://localhost/protech_os' },
});
