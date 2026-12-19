import { credentialStatus } from '../balances/credentials';
import { SITE_NAMES } from '@shared/balances/types';
import { amazonCredentials, canAuthorizeAmazon } from '../protrack/amazon-connection';
import { trackingHealth } from '../protrack/monitoring';
import { registeredHere } from '../platform/push-registration';
// Read-only admin diagnostics. Inspect local configuration and stored evidence, never
// refresh a token, scan a mailbox, send a message or start a transfer from this view.
import { createECDH } from 'node:crypto';
import { and, eq, inArray, isNotNull, max, sql } from 'drizzle-orm';
import {
  balanceSites, companycamConnection, googleCalendarConnection, integrationEvents, integrationSettings,
  pushSubscriptions, qboConnection, smsMessages, users, INTEGRATION_KEYS,
} from '@shared/schema';
import { consultationSecrets } from '@shared/schema/consultations';
import { users as mailboxes } from '@shared/schema/protrack';
import type { Db } from '../db';
import { env, outboundEnabled } from '../env';
import { notFound } from '../lib/http';
import { unseal } from '../lib/seal';
import { canRead } from './calendar/connection';
import { CALENDAR_SETTINGS_PATH } from './calendar/service';
import { INTEGRATIONS, missingCredentials } from './settings';

export interface ConnectionHealth {
  id: string;
  name: string;
  app: string;
  status: 'connected' | 'configured' | 'missing' | 'paused' | 'error';
  detail: string;
  lastSuccess: string | null;
  issue: string | null;
  href: string | null;
  canAuthorize?: boolean;
}

const settings = '/admin/integrations';
const has = (...values: (string | undefined)[]) => values.every(v => !!v?.trim());

function secureUrl(value?: string) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; }
}

function pushKeysMatch(publicKey: string, privateKey: string) {
  try {
    const key = createECDH('prime256v1');
    key.setPrivateKey(Buffer.from(privateKey, 'base64url'));
    return key.getPublicKey().equals(Buffer.from(publicKey, 'base64url'));
  } catch { return false; }
}

// Test whether a stored grant is usable after a database copy. Nothing decrypted
// here can be passed through to the client, including parse errors or key hints.
function readable(ciphertext: string | null, oauth = false) {
  try {
    const data = unseal<unknown>(ciphertext, null);
    if (!oauth) return typeof data === 'string' && !!data.trim();
    if (!data || typeof data !== 'object') return false;
    const { accessToken, refreshToken } = data as Record<string, unknown>;
    return typeof accessToken === 'string' && !!accessToken && typeof refreshToken === 'string' && !!refreshToken;
  } catch { return false; }
}

async function evidence(db: Db) {
  const e = integrationEvents;
  // Never select event bodies, external IDs, addresses, or raw provider errors.
  const [switches, history, [calendar], [books], [camera], keys, grants, [push], [login], [sms], balances] = await Promise.all([
    db.select({ key: integrationSettings.key, enabled: integrationSettings.enabled })
      .from(integrationSettings).where(inArray(integrationSettings.key, [...INTEGRATION_KEYS])),
    db.select({
      key: e.integration,
      success: sql`max(${e.createdAt}) filter (where ${e.status} in ('filed','review','sent') and ${e.kind} not in ('connected','disconnected'))`.mapWith(e.createdAt),
      failure: sql`max(${e.createdAt}) filter (where ${e.status} = 'error')`.mapWith(e.createdAt),
    }).from(e).where(inArray(e.integration, [...INTEGRATION_KEYS])).groupBy(e.integration),
    db.select({
      token: googleCalendarConnection.sealedTokens, scopes: googleCalendarConnection.scopes, count: sql<number>`cardinality(${googleCalendarConnection.calendarIds})`,
      last: googleCalendarConnection.lastSyncAt, error: googleCalendarConnection.lastErrorAt,
    }).from(googleCalendarConnection).where(eq(googleCalendarConnection.id, 'default')),
    db.select({
      token: qboConnection.sealedTokens, disconnected: qboConnection.disconnectedAt, last: qboConnection.lastSyncAt,
      status: qboConnection.lastSyncStatus, connected: qboConnection.connectedAt,
    }).from(qboConnection).where(eq(qboConnection.id, 'default')),
    db.select({ token: companycamConnection.sealedToken, checked: companycamConnection.checkedAt })
      .from(companycamConnection).where(eq(companycamConnection.id, 'companycam')),
    db.select({ key: consultationSecrets.key, sealed: consultationSecrets.sealed, hashed: isNotNull(consultationSecrets.hash) })
      .from(consultationSecrets).where(inArray(consultationSecrets.key, ['plaud_webhook_secret', 'anthropic_api_key', 'deepgram_api_key'])),
    db.select({ token: mailboxes.gmailAccessToken, refresh: mailboxes.gmailRefreshToken, last: mailboxes.lastEmailScan })
      .from(mailboxes).where(and(isNotNull(mailboxes.gmailAccessToken), isNotNull(mailboxes.coreUserId))),
    db.select({ last: max(pushSubscriptions.lastSuccessAt), count: sql<number>`count(*)::int` }).from(pushSubscriptions)
      .innerJoin(users, eq(users.id, pushSubscriptions.userId)).where(and(eq(users.isActive, true), registeredHere(pushSubscriptions.createdAt))),
    // Legacy logins may be either password or Google. Only count Google-only accounts.
    db.select({ last: max(users.lastLoginAt) }).from(users).where(and(eq(users.authMethod, 'google'), isNotNull(users.googleSub))),
    db.select({
      last: sql`max(${smsMessages.sentAt}) filter (where ${smsMessages.status} in ('sent', 'delivered'))`.mapWith(smsMessages.sentAt),
      failure: sql`max(${smsMessages.sentAt}) filter (where ${smsMessages.status} = 'failed')`.mapWith(smsMessages.sentAt),
    }).from(smsMessages).where(eq(smsMessages.direction, 'outbound')),
    db.select({ id: balanceSites.id, last: balanceSites.fetchedAt, status: balanceSites.lastStatus }).from(balanceSites),
  ]);
  return { switches, history, calendar, books, camera, keys, grants, push, login, sms, balances };
}

interface Setup {
  canAuthorize?: boolean;
  ready: boolean;
  need: string;
  detail: string;
  link?: string;
  enabled?: boolean;
  last?: Date | null;
  error?: string | null;
}

export async function getConnectionHealth(db: Db): Promise<ConnectionHealth[]> {
  const { switches, history, calendar, books, camera, keys, grants, push, login, sms, balances } = await evidence(db);
  const config = env();
  const rows: ConnectionHealth[] = [];
  function add(id: string, name: string, app: string, s: Setup) {
    const status = !s.ready ? 'missing' : s.error ? 'error' : s.enabled === false ? 'paused' : s.last ? 'connected' : 'configured';
    rows.push({
      id, name, app, status, ...(s.canAuthorize !== undefined ? {canAuthorize:s.canAuthorize} : {}), href: s.link ?? null,
      detail: !s.ready ? s.need : s.detail, lastSuccess: s.last?.toISOString() ?? null,
      issue: s.ready ? s.error ?? null : null,
    });
  }

  const google = has(config.GOOGLE_CLIENT_ID, config.GOOGLE_CLIENT_SECRET);
  const origin = secureUrl(config.APP_URL);
  const held = !outboundEnabled();
  const validKey = Buffer.from(config.DATA_ENCRYPTION_KEY ?? '', 'base64').length === 32;
  const invalid = 'The saved credential could not be opened. Check the encryption key before reconnecting.';
  add('database', 'PostgreSQL', 'Platform', {
    ready: true, last: new Date(), detail: 'Read access to the application database passed.', need: '',
  });
  add('storage', 'Private file storage', 'Files', {
    ready: has(config.BLOB_READ_WRITE_TOKEN), need: 'Set up the private file store for this environment.',
    detail: 'Storage credentials are present. Verify a private download separately.',
  });
  add('encryption', 'Stored credential encryption', 'Platform', {
    ready: has(config.DATA_ENCRYPTION_KEY), need: 'Configure encryption for saved connections.',
    detail: validKey ? 'The encryption key has the expected length.' : 'Check the deployment encryption settings.',
    error: validKey ? null : 'Invalid encryption key length.',
  });
  add('google', 'Google sign-in', 'Staff access', {
    // Preview sign-in derives its callback from the current request when APP_URL is unset.
    ready: google && (origin || (config.VERCEL_ENV === 'preview' && !config.APP_URL)), link: '/admin/users', last: login.last, need: 'Check the Google client and HTTPS app address.',
    detail: 'Google sign-in is configured. History covers Google-only accounts.',
  });
  add('invites', 'Resend invitations', 'Staff access', {
    ready: origin && has(config.RESEND_API_KEY, config.INVITE_FROM_EMAIL), link: '/admin/users', enabled: config.INVITE_EMAIL_ENABLED === 'true',
    need: 'Check the HTTPS address, sender and Resend key.', detail: 'Invitation email has its own switch. Verify receipt with a controlled address.',
  });
  const pushOk = pushKeysMatch(config.VAPID_PUBLIC_KEY ?? '', config.VAPID_PRIVATE_KEY ?? '');
  add('push', 'Web push', 'Notifications', {
    ready: has(config.VAPID_PRIVATE_KEY, config.VAPID_PUBLIC_KEY), need: 'Add both web push keys.', last: push.last,
    error: pushOk ? null : 'The web push key pair is invalid or mismatched.',
    detail: !pushOk ? 'Check the web push settings.' : push.count ? 'The keys match and devices are registered.' : 'The keys match. No active device is registered yet.',
  });

  const keyPresent = (source: string | undefined, id: string) => {
    const stored = keys.find(k => k.key === id)?.sealed;
    return { ready: has(source) || !!stored, error: !has(source) && stored && !readable(stored) ? invalid : null };
  };
  const claude = keyPresent(config.ANTHROPIC_API_KEY, 'anthropic_api_key');
  const deepgram = keyPresent(config.DEEPGRAM_API_KEY, 'deepgram_api_key');
  for (const { key, name } of INTEGRATIONS) {
    const enabled = switches.some(s => s.key === key && s.enabled);
    const log = history.find(h => h.key === key);
    const error = log?.failure && (!log.success || log.failure > log.success) ? 'The latest recorded attempt failed. Review the integration log.' : null;
    if (key === 'google_calendar') {
      const last = calendar?.last;
      const count = calendar?.count ?? 0;
      add(key, name, 'Scheduling', {
        ready: google && validKey && !!calendar, link: CALENDAR_SETTINGS_PATH, last,
        need: !google || !validKey ? 'Check the Google client and encryption settings.' : 'Connect the shared work calendar separately from sign-in.',
        error: !calendar ? null : !readable(calendar.token, true) ? invalid
          : !canRead(calendar) ? 'Reconnect to grant read access.' : !count ? 'Choose a work calendar to read.'
          : calendar.error && (!last || calendar.error >= last) ? 'Calendar read failed. Test access in settings.' : null,
        detail: count ? `${count} shared work ${count === 1 ? 'calendar' : 'calendars'}. Read-only. ${last ? 'Bookings stay in ProTech OS.' : 'Test access in settings.'}` : 'No calendars selected.',
      });
      continue;
    }
    const plaud = keys.find(k => k.key === 'plaud_webhook_secret');
    const entries = {
      justcall: ['Clients', 'Add the JustCall webhook secret.', 'Incoming calls and voicemails.'],
      fireflies: ['Clients', 'Add the Fireflies key and webhook secret.', 'Incoming meeting notes.'],
      slack: ['Notifications', 'Add the Slack bot token.', held ? 'External delivery is held.' : 'Verify each destination channel.'],
      plaud: ['Consultations', 'Configure the Plaud webhook.', claude.ready && !claude.error ? 'Check the consultation worker before drafting.' : 'Webhook setup only. Claude is still needed for drafts.'],
    };
    const [app, need, detail] = entries[key];
    add(key, name, app, {
      ready: key === 'plaud' ? !!plaud?.hashed : (key === 'slack' && !enabled) || !(await missingCredentials(db, key)).length,
      link: settings, enabled: enabled && !(key === 'slack' && held), last: log?.success,
      error: key === 'slack' && !enabled ? null : key === 'plaud' && plaud?.sealed && !readable(plaud.sealed) ? invalid : error, need, detail: enabled ? detail : 'The integration switch is off.',
    });
  }
  add('claude', 'Claude', 'Consultations', { ...claude, link: settings, need: 'Set up the drafting key.', detail: 'Drafting credentials are stored. Model access needs a separate check.' });
  add('deepgram', 'Deepgram', 'Consultations', { ...deepgram, link: settings, need: 'Optional for audio without a transcript.', detail: 'Transcription credentials are stored.' });
  add('companycam', 'CompanyCam', 'Photos', {
    link: settings,
    ready: has(config.COMPANYCAM_ACCESS_TOKEN) || !!camera?.token,
    error: !has(config.COMPANYCAM_ACCESS_TOKEN) && camera?.token && !readable(camera.token) ? invalid : null,
    last: has(config.COMPANYCAM_ACCESS_TOKEN) ? null : camera?.checked,
    need: 'Optional for historical photo transfers.', detail: 'Maintenance access only. This check never starts a transfer.',
  });
  const latest = grants.reduce<Date | null>((d, g) => g.last && (!d || g.last > d) ? g.last : d, null);
  add('gmail', 'Gmail', 'Package Track', {
    ready: google && grants.length > 0, link: '/protrack/settings', last: latest,
    error: grants.some(g => !readable(g.token) || (g.refresh && !readable(g.refresh))) ? invalid
      : grants.some(g => !g.refresh) ? 'A mailbox has no refresh grant. Check long-term access.' : null,
    need: google ? 'Connect a mailbox with Gmail read access.' : 'Set up the Google client first.',
    detail: 'Mailbox grant saved. Check the email scan schedule separately.',
  });
  const checks = await trackingHealth(db);
  const report = checks.get('amazon-business');
  const canAuthorize = canAuthorizeAmazon();
  const amazon = await amazonCredentials(db).then(keys => keys ? 'ready' : 'missing').catch(() => 'invalid');
  add('amazon-business','Amazon Business reports','Package Track',{
    ready: amazon !== 'missing', canAuthorize,
    need: canAuthorize ? 'Connect your company account to verify both shipment reports.'
      : 'Waiting for Amazon Business Analytics access and app credentials. Email tracking continues.',
    detail: report?.last ? 'Shipment reports supplement the company mailbox.' : 'Verify access to both shipment reports.',
    last: amazon === 'ready' ? report?.last : null,
    error: amazon === 'invalid' ? 'Check the saved Amazon connection and reconnect.'
      : report?.problem ? 'Last report failed. Check reporting access and retry.' : null,
  });
  for (const name of ['UPS', 'FedEx', 'USPS']) {
    const check = checks.get(name.toLowerCase());
    const prefix = name.toUpperCase();
    add(name.toLowerCase(), name, 'Package Track', {
      ready: has(process.env[prefix + '_CLIENT_ID'], process.env[prefix + '_CLIENT_SECRET']),
      need: 'Add carrier credentials for tracking.',
      detail: check?.last ? 'Last successful parcel lookup shown.' : 'Credentials saved. Waiting for a verified parcel lookup.',
      last:check?.last,
      error:check?.problem && check.problem!=='not_found' && check.problem!=='unconfigured'
        ? 'Last lookup failed (' + check.problem.replaceAll('_', ' ') + '). Automatic retries are on.' : null,
    });
  }
  add('purchasing', 'Inbound order email', 'Purchasing', {
    ready: has(config.PURCHASING_INBOUND_EMAIL_SECRET), need: 'Set up the email forwarding secret.', detail: 'The forwarding secret is configured.',
  });
  add('easypost', 'EasyPost', 'Purchasing', {
    ready: has(config.EASYPOST_API_KEY, config.EASYPOST_WEBHOOK_SECRET), enabled: !held,
    need: 'Add the tracking key and webhook secret.', detail: held ? 'Tracker creation is held.' : 'Tracking credentials are configured.',
  });
  add('unifi', 'UniFi Site Manager', 'Service Tickets', {
    ready: has(config.UNIFI_SITE_MANAGER_API_KEY), need: 'Optional for site status.', detail: 'Site credentials are configured. Check client mapping separately.',
  });
  add('clicksend', 'ClickSend', 'Auto SMS', {
    ready: has(config.CLICKSEND_USERNAME, config.CLICKSEND_API_KEY, config.CLICKSEND_FROM, config.AUTOSMS_WEBHOOK_SECRET), enabled: !held,
    last: sms.last, error: sms.failure && (!sms.last || sms.failure > sms.last) ? 'The latest recorded outbound text failed.' : null,
    need: 'Check SMS credentials, sender and reply secret.', detail: held ? 'SMS delivery is held.' : 'Verify calendar exclusions and opt-outs before sending.',
  });
  add('resend', 'Resend transactional email', 'Sign & Proposals', {
    ready: has(config.RESEND_API_KEY), enabled: !held, need: 'Check your Resend key.',
    detail: held ? 'General email is held separately from invitations.' : 'Confirm sender authorization for each app.',
  });
  const recent = books?.last && (!books.connected || books.last >= books.connected) && !books.disconnected;
  add('qbo', 'QuickBooks Online', 'Accounting', {
    ready: has(config.QBO_CLIENT_ID, config.QBO_CLIENT_SECRET, books?.token ?? undefined) && secureUrl(config.QBO_REDIRECT_URI ?? config.APP_URL) && !books?.disconnected,
    need: 'Check the Intuit app and company grant.', detail: 'Company grant stored. Reconcile invoice updates separately.',
    error: !readable(books?.token, true) ? invalid : recent && books?.status === 'error' ? 'Latest QuickBooks sync failed.' : null,
    last: recent && books?.status === 'ok' ? books.last : null,
  });
  add('grokbot', 'Grokbot webhook', 'Operations', {
    ready: secureUrl(config.GROK_WEBHOOK_URL) && has(config.GROK_WEBHOOK_KEY), enabled: !held,
    need: 'Check the private HTTPS endpoint and key.', detail: held ? 'Outbound messages are held.' : 'Verify private routing before sending any payroll information.',
  });
  add('wise', 'Wise', 'Time Clock', {
    ready: has(process.env.WISE_API_TOKEN), need: 'Optional for quote previews.', detail: 'Quote previews only. This check cannot send funds.',
  });
  for (const credential of (await credentialStatus(db)).sites) {
    const site = balances.find(b => b.id === credential.id);
    if (credential.source === 'gmail') {
      add(credential.id, SITE_NAMES[credential.id], 'Account Balances', {
        ready: credential.configured, link: '/balances', last: site?.last,
        need: 'Connect the company Gmail account in Package Track.',
        detail: 'Daily Partner Store ledger from order confirmations, invoices, credits, receipts and statements.',
        error: site?.status === 'error' ? 'Review the Partner Store ledger in Account Balances.' : null,
      });
      continue;
    }
    add(credential.id, SITE_NAMES[credential.id], 'Account Balances', {
      last: site?.last, error: site?.status === 'error' ? 'The latest balance check failed. Review portal access.' : null,
      ready: credential.configured, link: '/admin/vendor-credentials?section=' + credential.id,
      need: credential.source === 'unreadable' ? invalid : 'Add a login under Vendor Credentials.',
      detail: 'Portal credentials are present. Sign-in needs separate verification.',
    });
  }
  add('stripe', 'Stripe', 'Payments', {
    ready: has(config.STRIPE_SECRET_KEY ?? config.STRIPE_TEST_SECRET_KEY, config.STRIPE_PUBLISHABLE_KEY ?? config.STRIPE_TEST_PUBLISHABLE_KEY, config.STRIPE_WEBHOOK_SECRET),
    need: 'Deferred. Leave payments off.', detail: 'Keys are present. Payment mode and authorizations need separate review.',
  });
  return rows;
}

export async function checkConnection(db: Db, id: string): Promise<{ ok: boolean; detail: string }> {
  const row = (await getConnectionHealth(db)).find(r => r.id === id);
  if (!row) throw notFound('Unknown connection.');
  if (id === 'amazon-business' && row.status === 'configured') return {ok:false,detail:row.detail};
  const ok = row.status === 'connected' || row.status === 'configured';
  return { ok, detail: row.issue ?? (ok ? 'Local check passed. ' : row.status === 'paused' ? 'Paused. ' : '') + row.detail };
}
