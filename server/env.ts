// All configuration comes from environment variables (Vercel settings in production).
// Secrets are never hardcoded or given defaults (audit A-PRJ-02, A-RCK-01, A-TCK-03, ...).
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  /** Preview-only: the Phase 6 rehearsal branch. Used instead of DATABASE_URL on previews (server/platform/rehearsal-db.ts). */
  REHEARSAL_DATABASE_URL: z.string().optional(),
  /** Public origin, e.g. https://os.protechaudiovideo.com. Used for links and the same-origin check. */
  APP_URL: z.string().url().optional(),
  /** One-time token that unlocks /setup to create the first admin when no users exist. */
  SETUP_TOKEN: z.string().min(24).optional(),
  /** Bearer secret Vercel Cron sends to /api/jobs/*. */
  CRON_SECRET: z.string().min(16).optional(),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  /** Local file storage folder when Blob is not configured (development and tests only). */
  LOCAL_FILES_DIR: z.string().default('.tmp/files'),
  /** ProTech's own Google OAuth client for "Sign in with Google" (decision D-21). */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  /** D-Tools Cloud API (read-only during the build): API key and the published Basic value. */
  DTOOLS_API_KEY: z.string().optional(),
  DTOOLS_BASIC_AUTH: z.string().optional(),
  VAPID_PUBLIC_KEY: z.string().optional(),
  // 32 random bytes, base64. Encrypts secret answers (alarm codes, passwords) at rest.
  DATA_ENCRYPTION_KEY: z.string().optional(),
  MFA_ENCRYPTION_KEY: z.string().optional(), // defaults to DATA_ENCRYPTION_KEY
  // Transactional invitations have a dedicated opt-in. General mail still requires OUTBOUND_ENABLED.
  INVITE_EMAIL_ENABLED: z.enum(['true', 'false']).default('false'),
  INVITE_FROM_EMAIL: z.string().email().optional(),
  RESEND_API_KEY: z.string().optional(),
  // Gets copies of Sign's completed / voided / declined emails (Sign's ADMIN_EMAIL).
  SIGN_NOTIFY_EMAIL: z.string().email().optional(),
  VAPID_PRIVATE_KEY: z.string().optional(),
  // Auto SMS texts go through ClickSend (audit A-SMS-04: keys are settings, not database rows). Nothing is sent
  // unless general delivery or the isolated calendar appointment release permits it.
  AUTOSMS_APPOINTMENTS_FROM: z.string().optional(),
  AUTOSMS_APPROVED_CONFIG: z.string().optional(),
  CLICKSEND_USERNAME: z.string().optional(),
  CLICKSEND_API_KEY: z.string().optional(),
  CLICKSEND_FROM: z.string().optional(),
  /** Shared secret in the ClickSend inbound-reply URL (/api/webhooks/autosms/clicksend/<secret>), A-SMS-02. */
  AUTOSMS_WEBHOOK_SECRET: z.string().min(16).optional(),
  /** Mission Control posts Ben's answers and sync requests here (Grok's webhook; HTTPS only). Sent only when
   *  OUTBOUND_ENABLED=true and delivery is permitted. Re-enabling cannot replay an old answer. */
  GROK_WEBHOOK_URL: z.string().optional(),
  GROK_WEBHOOK_KEY: z.string().optional(),
  // Only enable once this receiver is verified for private, draft-only payroll commands.
  GROK_OVERTIME_ENABLED: z.enum(['true','false']).default('false'),
  // Communications integrations (plan 5.12, docs/features/integrations.md). Each also needs its switch on
  // the Integrations admin page (default off); anything that reaches the outside world also needs OUTBOUND_ENABLED.
  /** Shared secret in the JustCall webhook URL (/api/webhooks/justcall/<secret>). */
  JUSTCALL_WEBHOOK_SECRET: z.string().min(16).optional(),
  /** Fireflies webhook secret: in the URL (/api/webhooks/fireflies/<secret>) or as the x-hub-signature HMAC key. */
  FIREFLIES_WEBHOOK_SECRET: z.string().min(16).optional(),
  /** Meeting reads and explicitly authorized Connect recorder requests. */
  FIREFLIES_API_KEY: z.string().optional(),
  // Working sessions are opt-in. Keep the allowlist in place during a shutdown for history.
  CONNECT_ENABLED: z.string().optional(),
  CONNECT_ALLOWED_EMAILS: z.string().optional(),
  CONNECT_HOST_EMAILS: z.string().optional(),
  CONNECT_PRIVATE_ROUTING: z.string().optional(),
  CONNECT_AUDIO_VERIFIED: z.string().optional(),
  CONNECT_RETENTION_DAYS: z.string().optional(),
  CONNECT_TEST_PROVIDERS: z.string().optional(),
  ZOOM_ACCOUNT_ID: z.string().optional(),
  ZOOM_CLIENT_ID: z.string().optional(),
  ZOOM_CLIENT_SECRET: z.string().optional(),
  /** Google service-account key file contents (JSON). The listed calendars must be shared with its client_email. */
  GOOGLE_CALENDAR_CREDENTIALS: z.string().optional(),
  /** Comma-separated Google calendar ids: the first gets new events; all are checked for conflicts. */
  GOOGLE_CALENDAR_IDS: z.string().optional(),
  /** Slack bot token (xoxb-…) for team notifications; channels are chosen on the Integrations page. */
  SLACK_BOT_TOKEN: z.string().optional(),
  // Consultations (wave 4B, docs/features/consultations.md). Each key may instead be pasted by an admin on the
  // Integrations page (stored sealed with DATA_ENCRYPTION_KEY); the environment value wins when both are set.
  /** Deepgram key for transcribing recordings that arrive without a transcript. */
  DEEPGRAM_API_KEY: z.string().optional(),
  /** Claude key: Proposals' transcript analysis (server/proposals/config.ts) and the consultation drafter. */
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Claude model for proposals; the consultation drafter uses claude-opus-5-5 when unset. */
  ANTHROPIC_PROPOSAL_MODEL: z.string().optional(),
  /** How hard the consultation drafter thinks (low, medium, high, xhigh, max); medium when unset. */
  CONSULTATION_DRAFT_EFFORT: z.string().optional(),
  // Purchasing (plan 5.4, docs/features/purchasing.md). Each is off until set.
  /** Shared secret for the vendor email inbox (POST /api/purchasing/inbound-email, Authorization: Bearer <secret>). */
  PURCHASING_INBOUND_EMAIL_SECRET: z.string().min(16).optional(),
  /** EasyPost key for package tracking. Trackers are created only with OUTBOUND_ENABLED=true as well. */
  EASYPOST_API_KEY: z.string().optional(),
  /** EasyPost webhook secret: in the URL (/api/purchasing/tracking-webhook/<secret>) or as the X-Hmac-Signature key. */
  EASYPOST_WEBHOOK_SECRET: z.string().min(16).optional(),
  // Money and service (plan 5.7, 5.8; docs/features/money-service.md). Each is off without its keys.
  /** QuickBooks Online app (read-only: invoices and payments). An admin connects the company on the Invoices page. */
  // Payroll scopes and time exports are independently opt-in. No employee IDs in browser configuration.
  QBO_PAYROLL_SCOPE: z.enum(['true','false']).default('false'),
  QBO_OVERTIME_ENABLED: z.enum(['true','false']).default('false'),
  QBO_OVERTIME_MAP: z.string().optional(),
  QBO_CLIENT_ID: z.string().optional(),
  QBO_CLIENT_SECRET: z.string().optional(),
  /** Where Intuit sends the admin back after connecting; defaults to APP_URL + /api/money/qbo/callback. */
  QBO_REDIRECT_URI: z.string().url().optional(),
  QBO_ENVIRONMENT: z.enum(['production', 'sandbox']).default('production'),
  /** Production-only Stripe permission. Leaves general outbound delivery and jobs unchanged. */
  STRIPE_PAYMENTS_ENABLED: z.enum(['true', 'false']).default('false'),
  /** Production may individually arm the recurring billing worker while other jobs are held. */
  SERVICE_MEMBERSHIP_UPGRADE_NOTICES: z.enum(['true', 'false']).default('false'),
  SERVICE_MEMBERSHIP_CONFIRMATIONS_ENABLED: z.enum(['true', 'false']).default('false'),
  SERVICE_RECONCILE_ENABLED: z.enum(['true', 'false']).default('false'),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  /** Signing secret of the Stripe webhook endpoint /api/webhooks/stripe (whsec_…). Events without a valid signature are refused. */
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  /** Fieldline's older test-only key names; used when the STRIPE_* keys above are not set. */
  STRIPE_TEST_SECRET_KEY: z.string().optional(),
  STRIPE_TEST_PUBLISHABLE_KEY: z.string().optional(),
  /** Tests and local runs only (ignored in production): a fake Stripe inside the server, so pay pages work with no network. */
  PAYMENTS_FAKE_STRIPE: z.enum(['1', '0', '']).optional(),
  /** UniFi Site Manager API key (read-only device health on client sites). */
  UNIFI_SITE_MANAGER_API_KEY: z.string().optional(),
  // CompanyCam move (docs/features/companycam-move.md). The token is normally pasted on Admin → Integrations (sealed);
  // this setting wins when both are set. Read-only use: CompanyCam is never written to.
  COMPANYCAM_ACCESS_TOKEN: z.string().optional(),
  /** Another CompanyCam API address (tests); defaults to https://api.companycam.com/v2. */
  COMPANYCAM_API_BASE: z.string().optional(),
  /** Tests and local runs only (ignored in production): an in-process fake CompanyCam. */
  COMPANYCAM_FAKE: z.enum(['1', '0', '']).optional(),
  /** Tests and local runs only (ignored in production): parking tickets are read by a fixed fake, never Claude. */
  PARKING_TICKETS_FAKE_READER: z.enum(['1', '0', '']).optional(),
  VAPID_SUBJECT: z.string().default('mailto:admin@protechaudiovideo.com'),
  /** Turns on sends to outside services (push). Off unless Ben switches it on (plan §1). */
  OUTBOUND_ENABLED: z.enum(['true', 'false']).default('false'),
  /** Account Balances: real invoice payments also need this (D-33); without it only the dry run ("Validate") runs. */
  BALANCES_PAYMENTS_ENABLED: z.enum(['true', 'false']).default('false'),
  VERCEL_ENV: z.string().optional(),
  VERCEL_URL: z.string().optional(),
  VERCEL_BRANCH_URL: z.string().optional(),
  VERCEL_PROJECT_PRODUCTION_URL: z.string().optional(),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

export function env(): Env {
  if (!cached) {
    const live = process.env.VERCEL_ENV === 'production';
    const parsed = schema.safeParse(live ? {
      ...process.env,
      DATABASE_URL: process.env.LIVE_DATABASE_URL,
      BLOB_READ_WRITE_TOKEN: process.env.LIVE_BLOB_READ_WRITE_TOKEN,
    } : process.env);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
      throw new Error(`Invalid configuration: ${issues}`);
    }
    cached = parsed.data;
  }
  return cached;
}

/** For tests that change process.env between cases. */
export function resetEnvCache() {
  cached = undefined;
}

export const isProduction = () => env().NODE_ENV === 'production';
export const outboundEnabled = () => env().OUTBOUND_ENABLED === 'true';
