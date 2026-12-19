import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { companycamConnection, googleCalendarConnection, integrationEvents, integrationSettings, qboConnection } from '@shared/schema';
import { consultationSecrets } from '@shared/schema/consultations';
import { users as mailboxes } from '@shared/schema/protrack';
import { db, resetDb } from './helpers';
import { getConnectionHealth, checkConnection } from '../../server/integrations/health';
import { resetEnvCache } from '../../server/env';
import { seal } from '../../server/lib/seal';

const marker = 'private-fixture-secret';
const grant = { accessToken: marker, refreshToken: marker };
const time = new Date('2026-12-12T13:00:00Z');

describe('Integration Health local diagnostics', () => {
  beforeEach(async () => {
    await resetDb();
    vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
    vi.stubEnv('APP_URL', 'https://example.invalid');
    vi.stubEnv('GOOGLE_CLIENT_ID', marker);
    vi.stubEnv('GOOGLE_CLIENT_SECRET', marker);
    vi.stubEnv('GOOGLE_CALENDAR_CREDENTIALS', undefined);
    vi.stubEnv('GOOGLE_CALENDAR_IDS', undefined);
    vi.stubEnv('INVITE_EMAIL_ENABLED', 'true');
    vi.stubEnv('INVITE_FROM_EMAIL', 'sender@example.invalid');
    vi.stubEnv('RESEND_API_KEY', marker);
    vi.stubEnv('OUTBOUND_ENABLED', 'false');
    vi.stubEnv('COMPANYCAM_ACCESS_TOKEN', undefined);
    vi.stubEnv('ANTHROPIC_API_KEY', undefined);
    vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Provider calls are forbidden'); }));
    resetEnvCache();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    resetEnvCache();
  });

  it('separates signup, grants, invitation delivery and general sending without making external requests', async () => {
    const rows = await db.transaction(tx => getConnectionHealth(tx), { accessMode: 'read only' });
    expect(new Set(rows.map(r => r.id)).size).toBe(rows.length);
    expect(Object.fromEntries(rows.map(r => [r.id, r.status]))).toMatchObject({
      database: 'connected', encryption: 'configured', google: 'configured', google_calendar: 'missing',
      gmail: 'missing', invites: 'configured', resend: 'paused',
    });
    expect(JSON.stringify(rows)).not.toContain(marker);
    expect((await checkConnection(db, 'invites')).ok).toBe(true);
    expect((await checkConnection(db, 'resend')).ok).toBe(false);
    await expect(checkConnection(db, 'unknown')).rejects.toMatchObject({ status: 404 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reports event success and sanitized failure without leaking input, errors or credentials', async () => {
    vi.stubEnv('JUSTCALL_WEBHOOK_SECRET', marker);
    resetEnvCache();
    await db.insert(integrationSettings).values({ key: 'justcall', enabled: true });
    await db.insert(integrationEvents).values([
      { integration: 'justcall', kind: 'call', status: 'filed', createdAt: time, summary: marker },
      { integration: 'justcall', kind: 'call', status: 'error', createdAt: new Date(time.getTime() + 5000), summary: marker, data: { token: marker } },
    ]);
    const rows = await getConnectionHealth(db);
    expect(rows.find(r => r.id === 'justcall')).toMatchObject({ status: 'error', lastSuccess: time.toISOString() });
    const check = await checkConnection(db, 'justcall');
    expect(check.ok).toBe(false);
    expect(JSON.stringify({ rows, check })).not.toContain(marker);
  });

  it('reports only the selected read-only connection and requires fresh activity after setup', async () => {
    const status = async () => (await getConnectionHealth(db)).find(c => c.id === 'google_calendar')!;
    await db.insert(googleCalendarConnection).values({
      id: 'default', googleEmail: marker, sealedTokens: seal(grant), scopes: 'openid', calendarIds: [],
    });
    expect((await status()).issue).toContain('Reconnect');
    await db.update(googleCalendarConnection).set({ scopes: 'https://www.googleapis.com/auth/calendar.readonly' });
    expect((await status()).issue).toContain('Choose');
    await db.update(googleCalendarConnection).set({ calendarIds: [marker] });
    expect(await status()).toMatchObject({ status: 'configured', href: '/admin/integrations?section=google_calendar' });
    await db.update(googleCalendarConnection).set({ lastErrorAt: new Date() });
    expect((await status()).status).toBe('error');
    expect(JSON.stringify(await status())).not.toContain(marker);
  });

  it('distinguishes readable grants, corrupt keys and failed syncs without refreshing them', async () => {
    vi.stubEnv('QBO_CLIENT_ID', marker);
    vi.stubEnv('QBO_CLIENT_SECRET', marker);
    resetEnvCache();
    await db.insert(qboConnection).values({ id: 'default', sealedTokens: seal(grant), lastSyncStatus: 'error', lastSyncAt: time, lastSyncDetail: marker });
    await db.insert(googleCalendarConnection).values({
      id: 'default', googleEmail: marker, scopes: 'https://www.googleapis.com/auth/calendar.readonly', sealedTokens: seal(grant), lastSyncAt: time, calendarIds: [marker],
    });
    await db.insert(mailboxes).values({ coreUserId: randomUUID(), gmailAccessToken: seal(marker), gmailRefreshToken: seal(marker), lastEmailScan: time });
    await db.insert(companycamConnection).values({ id: 'companycam', sealedToken: seal(marker), checkedAt: time, companyName: marker });
    await db.insert(consultationSecrets).values([{ key: 'anthropic_api_key', sealed: marker }, { key: 'plaud_webhook_secret', hash: marker }]);
    const rows = await db.transaction(tx => getConnectionHealth(tx), { accessMode: 'read only' });
    expect(Object.fromEntries(rows.map(r => [r.id, r.status]))).toMatchObject({
      google_calendar: 'connected', gmail: 'connected', companycam: 'connected', qbo: 'error', claude: 'paused', plaud: 'paused',
    });
    expect(rows.find(r => r.id === 'qbo')?.lastSuccess).toBeNull();
    expect(JSON.stringify(rows)).not.toContain(marker);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('allows the preview sign-in callback fallback without claiming invitation email is ready', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    vi.stubEnv('APP_URL', undefined);
    resetEnvCache();
    const rows = await getConnectionHealth(db);
    expect(rows.find(r=>r.id==='google')?.status).toBe('configured');
    expect(rows.find(r=>r.id==='invites')?.status).toBe('missing');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('validates both push keys locally without sending a notification', async () => {
    const pair = createECDH('prime256v1');
    vi.stubEnv('VAPID_PUBLIC_KEY', pair.generateKeys().toString('base64url'));
    vi.stubEnv('VAPID_PRIVATE_KEY', pair.getPrivateKey().toString('base64url'));
    resetEnvCache();
    expect((await checkConnection(db, 'push')).ok).toBe(true);
    vi.stubEnv('VAPID_PRIVATE_KEY', marker);
    resetEnvCache();
    expect((await checkConnection(db, 'push')).ok).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});
