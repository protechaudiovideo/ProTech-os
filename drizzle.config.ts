import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './shared/schema/index.ts',
  out: './migrations',
  schemaFilter: ['core', 'intake', 'sign'],
  dbCredentials: { url: process.env.DATABASE_URL ?? 'postgres://localhost/protech_os' },
});
