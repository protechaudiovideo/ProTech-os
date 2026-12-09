import { z } from 'zod';

/**
 * Environment validation. Missing provider credentials never prevent startup:
 * each provider reports a "setup required" state instead. Secrets are kept on
 * the server and are never sent to the browser or written to logs.
 */
const boolish = z
  .enum(['true', 'false', '1', '0', 'yes', 'no', ''])
  .optional()
  .transform((v) => v === 'true' || v === '1' || v === 'yes');

const optionalSecret = z
  .string()
  .optional()
  .transform((v) => (v && v.trim() !== '' ? v.trim() : undefined));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  APP_BASE_URL: z.string().optional(),
  DATABASE_URL: z.string().optional(),
  POSTGRES_URL: z.string().optional(),
  DATABASE_PATH: z.string().default('./data/pglite'),
  ASSET_STORAGE_DIR: z.string().default('./data/assets'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  ALLOW_SIGNUP: boolish,
  TRUST_PROXY: boolish,
  BUSINESS_TIMEZONE: z.string().default('America/New_York'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  STRIPE_TEST_SECRET_KEY: optionalSecret,
  STRIPE_TEST_PUBLISHABLE_KEY: optionalSecret,
  AI_PROVIDER: z.enum(['openai', 'anthropic', 'none', '']).optional().transform((v) => (v ? v : undefined)),
  OPENAI_API_KEY: optionalSecret,
  OPENAI_PROPOSAL_MODEL: optionalSecret,
  ANTHROPIC_API_KEY: optionalSecret,
  ANTHROPIC_PROPOSAL_MODEL: optionalSecret,
  AI_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(300_000).default(90_000),
  QBO_CLIENT_ID: optionalSecret,
  QBO_CLIENT_SECRET: optionalSecret,
  QBO_REDIRECT_URI: optionalSecret,
  QBO_TOKEN_ENCRYPTION_KEY: optionalSecret,
});

export interface AppConfig {
  env: 'development' | 'production' | 'test';
  host: string;
  port: number;
  baseUrl: string;
  /** Origin derived from baseUrl, used for same-origin checks. */
  origin: string;
  /** On Vercel, also accept the request's own https://<Host> as same-origin (Vercel routes only this project's domains here). */
  sameHostOrigin: boolean;
  secureCookies: boolean;
  /** Postgres connection string (production). When absent, embedded PGlite at databasePath is used. */
  databaseUrl?: string;
  /** PGlite data directory (local development) or ':memory:' (tests). */
  databasePath: string;
  assetDir: string;
  sessionTtlDays: number;
  allowSignup: boolean;
  trustProxy: boolean;
  timeZone: string;
  logLevel: 'debug' | 'info' | 'warn' | 'error';
  stripe: { secretKey?: string; publishableKey?: string };
  ai: {
    provider?: 'openai' | 'anthropic' | 'none';
    openaiKey?: string;
    openaiModel?: string;
    anthropicKey?: string;
    anthropicModel?: string;
    timeoutMs: number;
  };
  qbo: { clientId?: string; clientSecret?: string; redirectUri?: string; encryptionKey?: string };
}

export class ConfigError extends Error {}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new ConfigError(`Invalid environment: ${msg}`);
  }
  const e = parsed.data;
  if (e.APP_BASE_URL !== undefined && e.APP_BASE_URL.trim() === '') e.APP_BASE_URL = undefined;
  // Hosting platforms provide the public HTTPS URL; use it when APP_BASE_URL is not set.
  if (!e.APP_BASE_URL && env.VERCEL) {
    const host = env.VERCEL_ENV === 'production' ? env.VERCEL_PROJECT_PRODUCTION_URL : env.VERCEL_URL;
    if (host) e.APP_BASE_URL = `https://${host}`;
  }
  if (env.VERCEL && !(e.DATABASE_URL || e.POSTGRES_URL)) {
    throw new ConfigError(
      'No database is connected. In the Vercel project open Storage → Create Database → Neon (Postgres), connect it to this project, then redeploy.',
    );
  }
  if (!e.APP_BASE_URL && env.RENDER_EXTERNAL_URL?.startsWith('https://')) e.APP_BASE_URL = env.RENDER_EXTERNAL_URL;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: e.BUSINESS_TIMEZONE });
  } catch {
    throw new ConfigError(`BUSINESS_TIMEZONE "${e.BUSINESS_TIMEZONE}" is not a valid IANA time zone`);
  }
  const baseUrl = (e.APP_BASE_URL ?? `http://localhost:${e.PORT}`).replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new ConfigError('APP_BASE_URL must be an absolute URL such as https://fieldline.example.com');
  }
  const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (e.NODE_ENV === 'production') {
    if (!e.APP_BASE_URL) throw new ConfigError('APP_BASE_URL is required in production');
    if (url.protocol !== 'https:' && !isLoopback) throw new ConfigError('APP_BASE_URL must use https in production');
  }
  return {
    env: e.NODE_ENV,
    host: e.HOST,
    port: e.PORT,
    baseUrl,
    origin: url.origin,
    sameHostOrigin: !!env.VERCEL,
    secureCookies: url.protocol === 'https:',
    databaseUrl: (e.DATABASE_URL || e.POSTGRES_URL || '').trim() || undefined,
    databasePath: e.DATABASE_PATH,
    assetDir: e.ASSET_STORAGE_DIR,
    sessionTtlDays: e.SESSION_TTL_DAYS,
    allowSignup: e.ALLOW_SIGNUP,
    trustProxy: e.TRUST_PROXY || !!env.VERCEL,
    timeZone: e.BUSINESS_TIMEZONE,
    logLevel: e.LOG_LEVEL,
    stripe: { secretKey: e.STRIPE_TEST_SECRET_KEY, publishableKey: e.STRIPE_TEST_PUBLISHABLE_KEY },
    ai: {
      provider: e.AI_PROVIDER,
      openaiKey: e.OPENAI_API_KEY,
      openaiModel: e.OPENAI_PROPOSAL_MODEL,
      anthropicKey: e.ANTHROPIC_API_KEY,
      anthropicModel: e.ANTHROPIC_PROPOSAL_MODEL,
      timeoutMs: e.AI_TIMEOUT_MS,
    },
    qbo: {
      clientId: e.QBO_CLIENT_ID,
      clientSecret: e.QBO_CLIENT_SECRET,
      redirectUri: e.QBO_REDIRECT_URI,
      encryptionKey: e.QBO_TOKEN_ENCRYPTION_KEY,
    },
  };
}
