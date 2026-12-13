// The CompanyCam connection (CCM-001..CCM-004): Ben pastes an access token on Admin → Integrations → CompanyCam. It is
// tested with one read call (the company and the token's user), sealed with DATA_ENCRYPTION_KEY and never returned,
// logged or audited. COMPANYCAM_ACCESS_TOKEN in the settings wins over a pasted token (like the Plaud card's keys).
import { eq } from 'drizzle-orm';
import { companycamConnection } from '@shared/schema';
import type { Db } from '../../db';
import { env } from '../../env';
import { badRequest } from '../../lib/http';
import { seal, sealingConfigured, unseal } from '../../lib/seal';
import { CompanyCamAuthError, CompanyCamClient, CompanyCamError } from './client';

const ROW = 'companycam';

const envToken = () => env().COMPANYCAM_ACCESS_TOKEN?.trim() || null;

async function row(db: Db) {
  const [r] = await db.select().from(companycamConnection).where(eq(companycamConnection.id, ROW));
  return r ?? null;
}

/** The token to use: the setting's, else the pasted one. Never logged or returned by an API. */
export async function companyCamToken(db: Db): Promise<string | null> {
  const fromEnv = envToken();
  if (fromEnv) return fromEnv;
  const r = await row(db);
  if (!r?.sealedToken || !sealingConfigured()) return null;
  try {
    return unseal<string | null>(r.sealedToken, null);
  } catch {
    return null;
  }
}

/** Reads who the token belongs to (one call each to /company and /users/current). */
export async function testToken(token: string): Promise<{ companyId: string | null; companyName: string; userName: string | null }> {
  const client = new CompanyCamClient(token, { deadline: Date.now() + 25_000 });
  const company = await client.company();
  let userName: string | null = null;
  try {
    const u = await client.currentUser();
    userName = [u.first_name, u.last_name].filter(Boolean).join(' ').trim() || null;
  } catch (err) {
    if (err instanceof CompanyCamAuthError) throw err;
  }
  return { companyId: company?.id != null ? String(company.id) : null, companyName: (company?.name ?? '').trim() || 'your CompanyCam company', userName };
}

/** Saves a pasted token after a test call. Refused without DATA_ENCRYPTION_KEY or when CompanyCam says no. */
export async function connect(db: Db, rawToken: string, by: { id: string | null; name: string }) {
  if (!sealingConfigured()) throw badRequest('Saving the CompanyCam token needs DATA_ENCRYPTION_KEY to be set up first.', 'not_configured');
  const token = rawToken.trim().replace(/^Bearer\s+/i, '');
  if (token.length < 16 || token.length > 500 || /\s/.test(token)) throw badRequest('That does not look like a CompanyCam access token. Paste the whole token without spaces.', 'invalid_token');
  let who: Awaited<ReturnType<typeof testToken>>;
  try {
    who = await testToken(token);
  } catch (err) {
    if (err instanceof CompanyCamAuthError) throw badRequest('CompanyCam did not accept that token. Check it was copied whole and has not been revoked.', 'token_refused');
    if (err instanceof CompanyCamError) throw badRequest(`CompanyCam could not be checked: ${err.message}`, 'companycam_error');
    throw err;
  }
  const values = {
    sealedToken: seal(token), hint: token.slice(-4), companyId: who.companyId, companyName: who.companyName, userName: who.userName,
    checkedAt: new Date(), connectedById: by.id, connectedByName: by.name, updatedAt: new Date(),
  };
  await db.insert(companycamConnection).values({ id: ROW, ...values }).onConflictDoUpdate({ target: companycamConnection.id, set: values });
  return connectionState(db);
}

export async function disconnect(db: Db, by: { id: string | null; name: string }) {
  const values = { sealedToken: null, hint: null, companyId: null, companyName: null, userName: null, checkedAt: null, connectedById: by.id, connectedByName: by.name, updatedAt: new Date() };
  await db.insert(companycamConnection).values({ id: ROW, ...values }).onConflictDoUpdate({ target: companycamConnection.id, set: values });
}

/** Saves the company name a run read (the dry run checks the token again). */
export async function noteCompany(db: Db, who: { companyId: string | null; companyName: string }) {
  await db.update(companycamConnection).set({ companyId: who.companyId, companyName: who.companyName, checkedAt: new Date(), updatedAt: new Date() }).where(eq(companycamConnection.id, ROW));
}

/** What the card shows: never the token. */
export async function connectionState(db: Db) {
  const r = await row(db);
  const pasted = Boolean(r?.sealedToken && sealingConfigured());
  const source: 'settings' | 'pasted' | null = envToken() ? 'settings' : pasted ? 'pasted' : null;
  return {
    connected: source !== null,
    source,
    companyName: source ? r?.companyName ?? null : null,
    userName: source === 'pasted' ? r?.userName ?? null : null,
    hint: source === 'pasted' ? r?.hint ?? null : null,
    checkedAt: source ? r?.checkedAt ?? null : null,
    connectedByName: source === 'pasted' ? r?.connectedByName ?? null : null,
    pastingEnabled: sealingConfigured(),
  };
}
