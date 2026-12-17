// Account Balances: what the API sends the pages, and the fixed list of reasons a site can show (D-33).

export const SITE_IDS = ['snapav', 'snapone', 'origin'] as const;
export type SiteId = (typeof SITE_IDS)[number];
export interface VendorCredentialStatus {
  id: SiteId;
  configured: boolean;
  source: 'saved' | 'environment' | 'missing' | 'unreadable' | 'gmail';
  hasEnvironment: boolean;
  updatedAt: string | null;
}
export interface VendorCredentialsView {
  encryptionReady: boolean;
  sites: VendorCredentialStatus[];
}
export const PAYABLE_SITES: readonly SiteId[] = ['snapav', 'origin'];

export const SITE_NAMES: Record<SiteId, string> = {
  snapav: 'Snap AV',
  snapone: 'Snap One Partner Store',
  origin: 'Origin Acoustics',
};

/** Where Ben checks or pays by hand (shown in payment messages). */
export const SITE_HOSTS: Record<SiteId, string> = {
  snapav: 'snapav.com',
  snapone: 'snaponepartnerstore.com',
  origin: 'originacoustics.net',
};

export function isSiteId(v: unknown): v is SiteId {
  return typeof v === 'string' && (SITE_IDS as readonly string[]).includes(v);
}

/**
 * Why a site shows what it shows (D-33). Every failed run has exactly one of these.
 * login_limit is the lock-out protection: automatic runs pause once the day's login allowance is used.
 */
export const SITE_REASONS = [
  'ok',
  'not_configured',
  'login_refused',
  'verification_needed',
  'page_changed',
  'site_unavailable',
  'login_limit',
] as const;
export type SiteReason = (typeof SITE_REASONS)[number];

export const REASON_LABELS: Record<SiteReason, string> = {
  ok: 'OK',
  not_configured: 'Not configured (login settings missing)',
  login_refused: 'Login refused',
  verification_needed: 'Verification code needed',
  page_changed: 'Page changed',
  site_unavailable: 'Site unavailable or timed out',
  login_limit: 'Paused: daily login limit reached',
};

/** What Ben should do about each reason (shown under the label). */
export const REASON_HELP: Record<SiteReason, string> = {
  ok: '',
  not_configured: 'Ask an admin to set the login in Settings → Finance → Vendor Credentials.',
  login_refused: 'The site refused the username or password. Check Vendor Credentials in Finance settings. Automatic runs pause until the login changes or someone presses Run now.',
  verification_needed: 'The site asked for a verification code or showed an "are you human" / bot check. Automatic runs are paused so the account isn\'t flagged. Log in to the site yourself once, then press Run now to try again.',
  page_changed: 'The site\'s page no longer looks the way the reader expects. It will retry; if this keeps happening the reader needs an update.',
  site_unavailable: 'The site did not answer in time. It will retry automatically.',
  login_limit: 'To keep the account from being locked, no more logins are tried today. Runs start again tomorrow.',
};

export interface SiteInvoice {
  invoiceNumber: string;
  /** yyyy-mm-dd, or null when the site doesn't show it */
  issueDate: string | null;
  dueDate: string | null;
  amountCents: number | null;
  balanceCents: number | null;
  /** P.O. name / SO reference */
  reference: string | null;
}

export interface SitePaymentMethod {
  brand: string;
  last4: string;
  /** The site's own id for the card (Snap AV option value, Origin wallet id). */
  rawValue: string;
  label: string;
  isDefault?: boolean;
}

export interface SiteCreditMemo {
  memoNumber: string;
  originalCents: number | null;
  remainingCents: number | null;
}

/** The numbers read from one site in one good run. */
export interface SiteData {
  balanceDueCents: number | null;
  creditLimitCents: number | null;
  availableCreditCents: number | null;
  invoices: SiteInvoice[];
  paymentMethods: SitePaymentMethod[];
  creditMemos: SiteCreditMemo[];
}

export interface RunDiagnostic {
  step: string | null;
  /** Path of the page (no query string: it can hold session tokens). */
  urlPath: string | null;
  /** The element that was expected and missing. */
  selector: string | null;
  /** Short, redacted detail. Never page text with account or card details. */
  detail: string | null;
  /** Private screenshot (manage only), when one was saved. */
  screenshotKey?: string | null;
}

export interface RunView {
  id: string;
  siteId: SiteId;
  trigger: string;
  startedAt: string;
  finishedAt: string | null;
  outcome: 'running' | 'ok' | 'error' | 'skipped';
  reason: SiteReason | null;
  message: string | null;
  step: string | null;
  durationMs: number | null;
  usedSavedSession: boolean;
  loggedIn: boolean;
  diagnostic: RunDiagnostic | null;
}

export interface PartnerOrder {
  orderNumber: string;
  date: string;
  totalCents: number | null;
  invoiceNumbers: string[];
  needsReview: boolean;
}

export interface PortalCheck {
  statementDate: string;
  cycle: string;
  invoiceNumbers: string[];
  settledCents: number;
  netCents: number;
}

export interface PartnerLedgerView {
  portalCheck?: { date: string; count: number; settledCents: number };
  lastSyncAt: string | null;
  statementDate: string | null;
  latestDocumentDate: string | null;
  lastPaymentDate: string | null;
  warnings: string[];
  syncError: string | null;
  invoiceCount: number;
  paymentCount: number;
  orders?: PartnerOrder[];
}

export interface SiteView {
  partnerLedger?: PartnerLedgerView;
  id: SiteId;
  name: string;
  /** ok: the latest run worked; error: it failed (the last good numbers, if any, are still in `data`);
   *  pending: no run has finished yet. */
  status: 'ok' | 'error' | 'pending';
  reason: SiteReason | null;
  reasonLabel: string | null;
  reasonHelp: string | null;
  message: string | null;
  /** The last good numbers, kept when a run fails (A-BAL-09). */
  data: SiteData | null;
  /** When `data` was read. */
  fetchedAt: string | null;
  lastAttemptAt: string | null;
  running: boolean;
  /** running a payment (not a refresh) */
  paying: boolean;
  queued: boolean;
  /** Automatic runs are paused (login refused, verification needed, login limit). */
  hold: SiteReason | null;
  configured: boolean;
  /** Invoices that can't be paid again while the prior payment is unresolved or confirmed. */
  payBlocked: string[];
  /** Manage only: the latest run with its diagnostic. */
  lastRun?: RunView | null;
}

export interface BalancesView {
  lastUpdated: string | null;
  sites: SiteView[];
  /** Saved logins are kept only when DATA_ENCRYPTION_KEY is set. */
  sessionsSaved: boolean;
  /** Real payment submission needs OUTBOUND_ENABLED=true and BALANCES_PAYMENTS_ENABLED=true. */
  paymentsLive: boolean;
  /** SOP: stop for Ben's confirmation over this total (cents). */
  confirmOverCents: number;
}

export type PayStatus = 'ok' | 'error' | 'already_paid';

export interface PayResult {
  status: PayStatus;
  dryRun: boolean;
  totalChargedCents: number | null;
  confirmationNumber: string | null;
  /** Origin: credit memos applied first. */
  creditAppliedCents: number | null;
  /** Origin: whether a card was (or would be) charged. */
  cardCharged: boolean | null;
  error: string | null;
  /** A live submit happened but the outcome is unknown: those invoices are blocked pending reconciliation. */
  ambiguous?: boolean;
}

export interface PayRequest {
  /** Assisted checkout ties both the review and final submission to the approved proposal. */
  paymentRunId?: string;
  externalPaymentChecked?: boolean;
  expectedTotalCents?: number;
  expectedChargeCents?: number;
  invoiceNumbers: string[];
  walletRawValue: string;
  cardLabel: string;
  cvv: string;
  dryRun: boolean;
  /** Ben's second confirmation when the selected total is over $25,000 (SOP, D-33). */
  confirmOverLimit?: boolean;
}
