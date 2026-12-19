import { anthropicEnabled } from '../anthropic-policy';
// Consultation keys and settings (CNS-001..CNS-006). Ben does not want to touch Vercel, so an admin can generate the
// Plaud webhook secret and paste the Deepgram key on Admin → Integrations → Plaud recorder:
//  - the webhook secret is stored as a SHA-256 hash (for the secret in the address) and, when DATA_ENCRYPTION_KEY is
//    set, also sealed (Plaud's developer webhooks sign the body with it, so the server needs the secret itself);
//  - pasted keys are sealed with DATA_ENCRYPTION_KEY (pasting is refused without it) and never returned;
//  - an environment value (DEEPGRAM_API_KEY) wins over a pasted one.
import { eq } from 'drizzle-orm';
import { consultationSecrets } from '@shared/schema/consultations';
import type { Db } from '../../db';
import { env } from '../../env';
import { randomToken, safeEqual, sha256 } from '../../lib/crypto';
import { badRequest } from '../../lib/http';
import { seal, sealingConfigured, unseal } from '../../lib/seal';

export const DEFAULT_DRAFT_MODEL = 'claude-opus-5-5';
export const DRAFT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type DraftEffort = (typeof DRAFT_EFFORTS)[number];

export type SecretKey = 'plaud_webhook_secret' | 'deepgram_api_key' | 'anthropic_api_key';
export type PastedKey = 'deepgram' | 'claude';
const PASTED: Record<PastedKey, SecretKey> = { deepgram: 'deepgram_api_key', claude: 'anthropic_api_key' };

async function row(db: Db, key: SecretKey) {
  const [r] = await db.select().from(consultationSecrets).where(eq(consultationSecrets.key, key));
  return r ?? null;
}

async function put(db: Db, key: SecretKey, values: { hash: string | null; sealed: string | null; hint: string | null }, userId: string | null) {
  await db
    .insert(consultationSecrets)
    .values({ key, ...values, updatedById: userId, updatedAt: new Date() })
    .onConflictDoUpdate({ target: consultationSecrets.key, set: { ...values, updatedById: userId, updatedAt: new Date() } });
}

// ---------- Plaud webhook secret ----------

/**
 * Makes a new webhook secret (the old one stops working at once) and returns it: the only time it is shown.
 * 32 random bytes, URL-safe.
 */
export async function generateWebhookSecret(db: Db, userId: string | null): Promise<string> {
  const secret = randomToken(32);
  await put(db, 'plaud_webhook_secret', { hash: sha256(secret), sealed: sealingConfigured() ? seal(secret) : null, hint: secret.slice(-4) }, userId);
  return secret;
}

export async function webhookSecretState(db: Db) {
  const r = await row(db, 'plaud_webhook_secret');
  return { set: Boolean(r?.hash), hint: r?.hint ?? null, signatureReady: Boolean(r?.sealed && sealingConfigured()), updatedAt: r?.updatedAt ?? null };
}

/** The secret in the address matches (constant-time on the hashes). */
export async function webhookSecretMatches(db: Db, given: string): Promise<boolean | null> {
  const r = await row(db, 'plaud_webhook_secret');
  if (!r?.hash) return null;
  return Boolean(given) && safeEqual(sha256(given), r.hash);
}

/** The secret itself, for checking Plaud's body signature; null when it was not sealed (no DATA_ENCRYPTION_KEY). */
export async function webhookSecretForSignature(db: Db): Promise<string | null> {
  const r = await row(db, 'plaud_webhook_secret');
  if (!r?.sealed) return null;
  try {
    return unseal<string | null>(r.sealed, null);
  } catch {
    return null;
  }
}

// ---------- Deepgram and Claude keys ----------

export async function pasteKey(db: Db, which: PastedKey, value: string, userId: string | null) {
  if (which === 'claude' && !anthropicEnabled()) throw badRequest('This provider is disabled.', 'provider_disabled');
  if (!sealingConfigured()) throw badRequest('Pasting keys needs DATA_ENCRYPTION_KEY to be set up first. Until then the key can only come from the settings.', 'not_configured');
  const v = value.trim();
  if (v.length < 16 || v.length > 400 || /\s/.test(v)) throw badRequest('That does not look like a key. Paste the whole key without spaces.', 'invalid_key');
  await put(db, PASTED[which], { hash: null, sealed: seal(v), hint: v.slice(-4) }, userId);
}

export async function removePastedKey(db: Db, which: PastedKey, userId: string | null) {
  await put(db, PASTED[which], { hash: null, sealed: null, hint: null }, userId);
}

const envKey = (which: PastedKey) => {
  const v = which === 'deepgram' ? env().DEEPGRAM_API_KEY : env().ANTHROPIC_API_KEY;
  return v && v.trim() ? v.trim() : null;
};

/** The key to use: the environment's, else the pasted one. Never logged or returned by an API. */
export async function resolveKey(db: Db, which: PastedKey): Promise<string | null> {
  if (which === 'claude' && !anthropicEnabled()) return null;
  const fromEnv = envKey(which);
  if (fromEnv) return fromEnv;
  const r = await row(db, PASTED[which]);
  if (!r?.sealed) return null;
  try {
    return unseal<string | null>(r.sealed, null);
  } catch {
    return null;
  }
}

export async function keyState(db: Db, which: PastedKey) {
  if (which === 'claude' && !anthropicEnabled()) return { source: null, hint: null };
  if (envKey(which)) return { source: 'settings' as const, hint: null as string | null };
  const r = await row(db, PASTED[which]);
  if (r?.sealed && sealingConfigured()) return { source: 'pasted' as const, hint: r.hint };
  return { source: null, hint: null };
}

export function draftModel(): string {
  const m = env().ANTHROPIC_PROPOSAL_MODEL?.trim();
  return m || DEFAULT_DRAFT_MODEL;
}

export function draftEffort(): DraftEffort {
  const e = env().CONSULTATION_DRAFT_EFFORT?.trim().toLowerCase();
  return (DRAFT_EFFORTS as readonly string[]).includes(e ?? '') ? (e as DraftEffort) : 'medium';
}

/** Everything the Plaud card shows (no secret or key values). */
export async function plaudCardDetails(db: Db) {
  const [secret, deepgram, claude] = await Promise.all([webhookSecretState(db), keyState(db, 'deepgram'), keyState(db, 'claude')]);
  return {
    webhookSecret: secret,
    zapierPath: '/api/webhooks/plaud/<secret>',
    signedPath: '/api/webhooks/plaud',
    deepgram,
    claude,
    model: draftModel(),
    effort: draftEffort(),
    pastingEnabled: sealingConfigured(),
  };
}

/** The card's status line: the webhook address must be made first; then the switch decides. */
export function plaudStatus(d: Awaited<ReturnType<typeof plaudCardDetails>>, enabled: boolean) {
  const state: 'needs_keys' | 'off' | 'connected' = !d.webhookSecret.set ? 'needs_keys' : enabled ? 'connected' : 'off';
  const label = state === 'needs_keys' ? 'Off — make the webhook address below to turn on'
    : state === 'off' ? 'Off — switch it on to start'
      : 'Connected — recordings are saved as notes';
  return { state, label, missing: state === 'needs_keys' ? ['webhook address'] : [], sendingHeld: false, outboundEnabled: false };
}
