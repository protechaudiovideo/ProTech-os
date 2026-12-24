import type { AppConfig } from './config';
import type { DB } from './db';
import type { Logger } from './log';

/** Injectable outbound HTTP for provider adapters (Stripe, OpenAI/Anthropic, Intuit). Tests pass fakes. */
export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface Clock {
  now(): Date;
}
export const systemClock: Clock = { now: () => new Date() };

export interface AppContext {
  config: AppConfig;
  db: DB;
  log: Logger;
  clock: Clock;
  /** Outbound fetch used by provider adapters. Defaults to global fetch. */
  fetch: FetchFn;
  /** Optional per-provider overrides (tests). */
  providers?: {
    stripeFetch?: FetchFn;
    aiFetch?: FetchFn;
    qboFetch?: FetchFn;
  };
}

/** The authenticated principal for a request. tenantId is the ownership key for every query. */
export interface Principal {
  userId: string;
  tenantId: string;
  displayName: string;
  email: string;
  /** 'session' for browser cookie auth, 'token' for agent API tokens. */
  via: 'session' | 'token';
  scopes: string[];
  tokenId?: string;
  canReadHistory?: boolean;
  canReadInbox?: boolean;
}

export function nowIso(ctx: Pick<AppContext, 'clock'>): string {
  return ctx.clock.now().toISOString();
}
