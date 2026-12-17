// Credentials saved by admins take precedence over the deployment's original login.
// A damaged or unreadable override must never silently switch the vendor account.
import type { Request } from 'express';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { balanceSites, balanceState } from '@shared/schema';
import { SITE_IDS, type SiteId, type VendorCredentialsView } from '@shared/balances/types';
import type { Db } from '../db';
import { audit } from '../core/audit';
import { env } from '../env';
import { badRequest, conflict } from '../lib/http';
import { seal, unseal } from '../lib/seal';
import { partnerMailboxConnected } from './partner-mail';
import { environmentCredentials, partnerUsesGmail, type Credentials } from './config';

export const credentialBody = z.object({
  username: z.string().trim().min(1).max(320),
  password: z.string().min(1).max(1024).refine(v => !!v.trim(), 'Enter a password.'),
}).strict();

const key = (site: SiteId) => 'credentials:' + site;
const encryptionReady = () => Buffer.from(env().DATA_ENCRYPTION_KEY ?? '', 'base64').length === 32;

function open(site: SiteId, value: unknown): Credentials | null {
  if (typeof value !== 'string') return null;
  try {
    const decoded = unseal<{ site: SiteId; login: unknown } | null>(value, null);
    if (decoded?.site !== site) return null;
    return credentialBody.parse(decoded.login);
  } catch {
    return null;
  }
}

export async function credentialsFor(db: Db, site: SiteId) {
  if (site === 'snapone' && partnerUsesGmail()) return null;
  const [row] = await db.select().from(balanceState).where(eq(balanceState.key, key(site)));
  return row ? open(site, row.value) : environmentCredentials(site);
}

export async function credentialStatus(db: Db): Promise<VendorCredentialsView> {
  const gmail = partnerUsesGmail() ? await partnerMailboxConnected(db).catch(() => false) : null;
  const rows = await db.select().from(balanceState).where(inArray(balanceState.key, SITE_IDS.map(key)));
  return {
    encryptionReady: encryptionReady(),
    sites: SITE_IDS.map(id => {
      if (id === 'snapone' && gmail !== null) {
        return { id, configured: gmail, source: 'gmail', hasEnvironment: false, updatedAt: null };
      }
      const row = rows.find(r => r.key === key(id));
      const hasEnvironment = !!environmentCredentials(id);
      const configured = row ? !!open(id, row.value) : hasEnvironment;
      return {
        id, configured, hasEnvironment,
        source: row ? configured ? 'saved' : 'unreadable' : hasEnvironment ? 'environment' : 'missing',
        updatedAt: row?.updatedAt.toISOString() ?? null,
      };
    }),
  };
}

export async function changeCredentials(db: Db, req: Request, site: SiteId, login: Credentials | null) {
  if (site === 'snapone' && partnerUsesGmail()) {
    if (login) throw badRequest('Partner Store uses Gmail. A portal login is no longer required.');
    // Removing an obsolete login must not discard any ledger data.
    await db.transaction(async tx => {
      await tx.delete(balanceState).where(eq(balanceState.key, key(site)));
      await tx.update(balanceSites).set({ sessionSealed: null, sessionSavedAt: null }).where(eq(balanceSites.id, site));
      await audit(tx, req, { module: 'balances', entity: 'site', entityId: site, action: 'credentials.removed' });
    });
    return;
  }
  if (login && !encryptionReady()) throw badRequest('Encryption is unavailable. Check the server encryption key before saving.', 'not_configured');
  const value = login && seal({ site, login });
  await db.transaction(async tx => {
    // Lock the same row as reads and payments until the new login and cache invalidation commit together.
    await tx.insert(balanceSites).values({ id: site }).onConflictDoNothing();
    const [row] = await tx.select({ id: balanceSites.id }).from(balanceSites)
      .where(and(eq(balanceSites.id, site), or(isNull(balanceSites.lockedUntil), lt(balanceSites.lockedUntil, new Date())))).for('update');
    if (!row) throw conflict('This account is in use. Try again after the current task finishes.', 'busy');
    if (value) {
      await tx.insert(balanceState).values({ key: key(site), value })
        .onConflictDoUpdate({ target: balanceState.key, set: { value, updatedAt: new Date() } });
    } else {
      const deleted = await tx.delete(balanceState).where(eq(balanceState.key, key(site))).returning({ key: balanceState.key });
      if (!deleted.length) return;
    }
    // A replacement may represent another account. Never reuse its predecessor's wallet, invoices or cookies.
    // Preserve login counters, verification holds and the payment ledger.
    await tx.update(balanceSites).set({
      sessionSealed: null, sessionSavedAt: null, sessionVersion: sql`${balanceSites.sessionVersion} + 1`,
      data: null, fetchedAt: null, lastStatus: null, lastReason: null, lastMessage: null,
      lastAttemptAt: null, lastRunId: null, updatedAt: new Date(),
    }).where(eq(balanceSites.id, site));
    await audit(tx, req, { module: 'balances', entity: 'site', entityId: site, action: login ? 'credentials.saved' : 'credentials.removed' });
  });
}
