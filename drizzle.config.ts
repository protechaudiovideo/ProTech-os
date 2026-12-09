import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  // Projects keeps its Replit table names (projects, items, ...), so it is not re-exported from the index.
  schema: ['./shared/schema/index.ts', './shared/schema/projects.ts', './shared/schema/inventory.ts', './shared/schema/timeclock.ts'],
  out: './migrations',
  schemaFilter: ['core', 'intake', 'sign', 'projects', 'inventory', 'kgear', 'origin', 'timeclock'],
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://localhost/protech_os' },
});
