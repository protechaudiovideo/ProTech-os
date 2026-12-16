import { getDb } from '../db';
import { mayDeliver } from '../platform/delivery-controls';
// Grok's webhook (MC-025, MC-026, MC-031): the app's `lib/webhook.ts`, unchanged in what it sends and how it
// retries. ProTech OS change: nothing leaves unless OUTBOUND_ENABLED=true (plan §1); the callers hold answers and
// sync requests meanwhile.
import { env, outboundEnabled } from '../env';
import { HttpError } from '../lib/http';

/** MC-011: missing or unsafe settings answer 503 {"error":"not configured"}; only the variable name is logged. */
export function assertWebhookConfigured(): void {
  const e = env();
  for (const name of ['GROK_WEBHOOK_URL', 'GROK_WEBHOOK_KEY'] as const) {
    if (!e[name]) {
      console.error(`Mission Control: missing setting ${name}`);
      throw new HttpError(503, 'not configured');
    }
  }
  try {
    const url = new URL(e.GROK_WEBHOOK_URL!);
    const localTest = e.NODE_ENV === 'test' && url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname);
    if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !localTest)) throw new Error();
  } catch {
    console.error('Mission Control: invalid setting GROK_WEBHOOK_URL');
    throw new HttpError(503, 'not configured');
  }
}

export { outboundEnabled };

export interface AttemptResult {
  httpStatus: number | null;
  error: string | null;
}

/**
 * Up to three attempts, 10 seconds each, 500 ms then 1,000 ms apart; retries only network errors, timeouts, 429 and
 * 5xx; refuses redirects. Response bodies and exception text are never kept (MC-027). The automations' order push
 * (AUT-021) makes a single attempt inline and leaves retries to its outbox (`attempts: 1`).
 */
export async function postToWebhook(
  payload: object,
  hooks: {
    beforeAttempt?: (attempt: number) => Promise<void> | void;
    afterAttempt?: (result: AttemptResult) => Promise<void>;
  } = {},
  opts: { attempts?: number } = {},
): Promise<boolean> {
  const { GROK_WEBHOOK_URL: url, GROK_WEBHOOK_KEY: key } = env();
  const attempts = Math.max(1, Math.min(3, opts.attempts ?? 3));
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (env().VERCEL_ENV && !(await mayDeliver(getDb(), 'bot', url ?? ''))) return false;
    await hooks.beforeAttempt?.(attempt);
    let httpStatus: number | null = null;
    let error: string | null = null;
    try {
      const response = await fetch(url!, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(10_000),
      });
      httpStatus = response.status;
      await response.body?.cancel();
      if (!response.ok) error = `Webhook returned HTTP ${httpStatus}`;
    } catch {
      error = 'Webhook network error or timeout';
    }
    await hooks.afterAttempt?.({ httpStatus, error });
    if (!error) return true;
    if (attempt === attempts || (httpStatus !== null && httpStatus !== 429 && httpStatus < 500)) break;
    await new Promise((resolve) => setTimeout(resolve, attempt * 500));
  }
  return false;
}
