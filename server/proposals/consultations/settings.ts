import { salesRules, readRulesPage, type RulesSource } from './sales-rules';
import { anthropicEnabled } from '../anthropic-policy';
// Consultation keys and settings (CNS-001..CNS-006). Ben does not want to touch Vercel, so an admin can generate the
// Plaud webhook secret and paste the Deepgram key on Admin → Integrations → Plaud recorder:
//  - the webhook secret is stored as a SHA-256 hash (for the secret in the address) and, when DATA_ENCRYPTION_KEY is
//    set, also sealed (Plaud's developer webhooks sign the body with it, so the server needs the secret itself);
//  - pasted keys are sealed with DATA_ENCRYPTION_KEY (pasting is refused without it) and never returned;
//  - an environment value (DEEPGRAM_API_KEY) wins over a pasted one.
import { and, eq } from 'drizzle-orm';
import { consultationSecrets } from '@shared/schema/consultations';
import type { Db } from '../../db';
import { notionPageReader } from '../../platform/notion-reader';
import { env } from '../../env';
import { randomToken, safeEqual, sha256 } from '../../lib/crypto';
import { badRequest } from '../../lib/http';
import { seal, sealingConfigured, unseal } from '../../lib/seal';

export const DEFAULT_DRAFT_MODEL = 'claude-opus-5-5';
export const DRAFT_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type DraftEffort = (typeof DRAFT_EFFORTS)[number];

export type SecretKey = 'plaud_webhook_secret' | 'deepgram_api_key' | 'anthropic_api_key' | 'openai_sales_key' | 'sales_rules_notion';
export type PastedKey = 'deepgram' | 'claude' | 'openai';
const PASTED: Record<PastedKey, SecretKey> = { deepgram: 'deepgram_api_key', claude: 'anthropic_api_key', openai: 'openai_sales_key' };

async function row(db: Pick<Db, 'select'>, key: SecretKey) {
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
  if (which === 'openai' && !v.startsWith('sk-')) throw badRequest('Use an OpenAI project key.', 'invalid_key');
  if (v.length < 16 || v.length > 400 || /\s/.test(v)) throw badRequest('That does not look like a key. Paste the whole key without spaces.', 'invalid_key');
  await put(db, PASTED[which], { hash: null, sealed: seal(v), hint: v.slice(-4) }, userId);
}

export async function removePastedKey(db: Db, which: PastedKey, userId: string | null) {
  await put(db, PASTED[which], { hash: null, sealed: null, hint: null }, userId);
}

const envKey = (which: PastedKey) => {
  if (which === 'openai') return null; // dedicated sales key, no implicit enrollment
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

function managedRules() {
  return Boolean(process.env.PROPOSAL_RULES_NOTION_TOKEN?.trim() || process.env.PROPOSAL_RULES_NOTION_PAGE_ID?.trim());
}

export async function saveRulesSource(db: Db, source: RulesSource | null, userId: string | null) {
  if (managedRules()) throw badRequest('The server manages proposal preferences.');
  if (source) {
    if (!sealingConfigured()) throw badRequest('Secure storage is required.');
    if (!source.token.startsWith('ntn_')) throw badRequest('Use a dedicated Notion connection token.');
    try { await salesRules('', source); }
    catch { throw badRequest('Check the page ID, read access and approved product rules in Notion.'); }
  }
  await put(db, 'sales_rules_notion', { hash: null, sealed: source ? seal(source) : null, hint: null }, userId);
}

async function rulesSource(db: Db) {
  if (managedRules()) return undefined;
  const r = await row(db, 'sales_rules_notion');
  if (!r?.sealed) return undefined;
  const source = unseal<RulesSource | null>(r.sealed, null);
  if (!source?.pageId || !source.token) throw new Error('Proposal preferences unavailable.');
  return source;
}

/** Reuse the existing reader only when the fixed handbook reference is the
 * same configured page. Keep credentials in Consultations, including sealed ones. */
export async function matchingRulesPage(db: Db, pageId: string) {
  const source = await rulesSource(db);
  const key = (source ? source.pageId : process.env.PROPOSAL_RULES_NOTION_PAGE_ID)?.trim();
  if (!key || key.replaceAll('-', '').toLowerCase() !== pageId) return null;
  const token = (source ? source.token : process.env.PROPOSAL_RULES_NOTION_TOKEN)?.trim();
  if (!token || !/^(?:[a-f0-9]{32}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(key)) throw new Error('Unavailable');
  return notionPageReader(pageId, token);
}

// Engineering may inspect the approved sections of this same page only.
// Keep the integration secret and page selection inside Consultations.
export async function currentRulesPage(db: Db) {
  return readRulesPage(await rulesSource(db));
}

export async function currentSalesRules(db: Db, snapshot: string) {
  return salesRules(snapshot, await rulesSource(db));
}

export async function rulesState(db: Db) {
  if (managedRules()) return { source: 'settings' as const };
  try {
    const source = await rulesSource(db);
    return source ? { source: 'pasted' as const, pageId: source.pageId } : { source: null };
  } catch { return { source: 'unavailable' as const }; }
}

export function eligibleRecording(c: { title: string; source: string }) {
  return c.source === 'bot' || c.source === 'paste' || c.source === 'upload' ||
    ((c.source === 'plaud' || c.source === 'zapier') && /^\[sales\](?:\s|$)/i.test(c.title.trim()));
}

export async function salesKey(db: Pick<Db, 'select'>) {
  const r = await row(db, PASTED.openai);
  if (!r?.sealed || r.hash !== sha256(r.sealed)) return null;
  try { return unseal<string | null>(r.sealed, null); } catch { return null; }
}

// A successful test enables only the key it actually tested. A replacement starts disabled.
export async function checkSalesKey(db: Db, test: (key: string) => Promise<{passed: boolean}>) {
  const r = await row(db, PASTED.openai);
  if (!r?.sealed) throw badRequest('Save a dedicated API key before testing.');
  const result = await test(unseal<string>(r.sealed, ''));
  if (result.passed) {
    const [ok] = await db.update(consultationSecrets).set({ hash: sha256(r.sealed) })
      .where(and(eq(consultationSecrets.key, PASTED.openai), eq(consultationSecrets.sealed, r.sealed))).returning({ key: consultationSecrets.key });
    if (!ok) throw badRequest('Key changed. Test the current key.');
  }
  return result;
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
  const [secret, deepgram, claude, openai, enabled] = await Promise.all([webhookSecretState(db), keyState(db, 'deepgram'), keyState(db, 'claude'), keyState(db, 'openai'), salesKey(db)]);
  return {
    webhookSecret: secret,
    zapierPath: '/api/webhooks/plaud/<secret>',
    signedPath: '/api/webhooks/plaud',
    deepgram,
    openai,
    salesDrafts: Boolean(enabled),
    preferences: await rulesState(db),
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
      : d.salesDrafts ? 'Connected — sales drafts enabled' : 'Connected — recordings are saved as notes';
  return { state, label, missing: state === 'needs_keys' ? ['webhook address'] : [], sendingHeld: false, outboundEnabled: false };
}
