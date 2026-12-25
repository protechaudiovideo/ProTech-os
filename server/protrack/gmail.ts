// ProTrack email scanning (Gmail, read-only). Ported from the app's server/gmail.ts: the vendor and carrier parsing
// rules are supplemented by native shipment evidence and a private review queue.
//  - Gmail is reached with ProTech's own Google OAuth client (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, plan §5),
//    over Google's REST API instead of the googleapis package, through the app's own request transport
//    (gmail-transport.ts: 30 s deadline, no retries, 50 MB cap). Gmail calls are read-only:
//    messages.list/get, attachments.get, profile and labels.list. Nothing here sends, deletes, labels or otherwise
//    changes mail; any non-GET request to the Gmail API is refused unless OUTBOUND_ENABLED=true (there is none).
//  - The stored access and refresh tokens are sealed (server/lib/seal.ts) and never logged.
//  - Tests never reach Google: `setGoogleFetch` swaps the transport for a fake.
//  - Logs carry no senders, subjects or body text (audit A-TRK-13); the Best Buy / Autonomic / Origin debug
//    blocks are gone.
import { codeOnly, productLabel } from './shipment-name';
import { amazonBoxTitle, amazonItemName } from './amazon-title';
import { cleanItemTitle } from '@shared/protrack-titles';
import { isReturnMail, isFreightQuote, uniFiItems } from './review-evidence';
import type { DeliveryLocation } from './delivery-location';
import type { User } from '@shared/schema/protrack';
import { env, outboundEnabled } from '../env';
import { seal, unseal } from '../lib/seal';
import { loadPdfParse } from '../platform/pdf-parse';
import { authenticated, shippingEvidence } from './shipping-evidence';
import { amazonParcelNumbers, amazonParcelLink } from './amazon-shipment';
import { mailBatch, queueMail, type MailResult } from './mail-intake';
import { validateTrackingNumber } from './tracking';
import type { OrderMessage } from '../purchasing/ledger-mail';
import { googleRequest, mergeAmazonCandidateMessages } from './gmail-transport';
import { privateConsole as console } from './log';
import {
  extractHomeDepotJobPO as parseHomeDepotJobPO,
  extractHomeDepotItemName as parseHomeDepotItemName,
  shouldUpgradeHomeDepotName,
  isDirtyHomeDepotPO,
} from './home-depot-email';

// PDF parsing for Origin Acoustics invoices
// pdf-parse v2 uses a class-based API: new PDFParse({ data }) then getText()
export const pdfParse = async (buffer: Buffer): Promise<{ text: string }> => {
  // Loaded on first use through ProTech OS's loader (pdf.js needs packages Vercel's bundler cannot see).
  const pdfParseModule = await loadPdfParse() as any;
  const PDFParseClass = pdfParseModule.PDFParse || pdfParseModule.default?.PDFParse;
  if (!PDFParseClass) throw new Error('pdf-parse module has no usable export');
  const parser = new PDFParseClass({ data: new Uint8Array(buffer), verbosity: 0 });
  try {
    const result = await parser.getText();
    return { text: result?.text || '' };
  } finally {
    try { await parser.destroy(); } catch { /* ignore */ }
  }
};

export const GMAIL_SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/userinfo.email',
];

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const USERINFO_URL = 'https://www.googleapis.com/oauth2/v2/userinfo';
const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** One Google request: method, headers and body in, a fetch Response out. */
export type GoogleFetch = (url: string, init: { method?: string; headers?: Record<string, string>; body?: string }, signal?: AbortSignal) => Promise<Response>;

let transport: GoogleFetch = (url, init, signal) => googleRequest(url, init, signal);

/** Tests replace Google with a fake (plan §7: never call an outside host in tests). */
export function setGoogleFetch(fn: GoogleFetch | null) {
  transport = fn ?? ((url, init, signal) => googleRequest(url, init, signal));
}

async function google(url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}, signal?: AbortSignal) {
  const method = (init.method ?? 'GET').toUpperCase();
  // Reading mail is read-only: a write to Gmail (labels, trash, send, ...) is a change to an outside system.
  if (url.startsWith('https://gmail.googleapis.com/') && method !== 'GET' && !outboundEnabled()) {
    throw new Error('Changing mail in Gmail is switched off (OUTBOUND_ENABLED is not true)');
  }
  return transport(url, { ...init, method }, signal);
}

/** The guarded Google call (exported for the read-only test). */
export const googleCall = google;

export function isGmailConfigured(): boolean {
  return !!(env().GOOGLE_CLIENT_ID && env().GOOGLE_CLIENT_SECRET);
}

function clientCredentials() {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = env();
  if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET) throw new Error('Google OAuth credentials not configured');
  return { client_id: GOOGLE_CLIENT_ID, client_secret: GOOGLE_CLIENT_SECRET };
}

export function getGmailAuthUrl(state: string, redirectUri: string): string {
  const params = new URLSearchParams({
    client_id: clientCredentials().client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: GMAIL_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return `${AUTH_URL}?${params}`;
}

export interface GoogleTokens {
  access_token?: string;
  refresh_token?: string;
  expiry_date?: number;
}

async function tokenRequest(body: Record<string, string>, signal?: AbortSignal): Promise<GoogleTokens> {
  const res = await google(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ ...clientCredentials(), ...body }).toString(),
  }, signal);
  const data = await res.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !data.access_token) throw new Error(`Google token request failed (${res.status}${data.error ? `: ${data.error}` : ''})`);
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expiry_date: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
}

export function exchangeCodeForTokens(code: string, redirectUri: string) {
  return tokenRequest({ code, redirect_uri: redirectUri, grant_type: 'authorization_code' });
}

export function refreshAccessToken(refreshToken: string, scanSignal?: AbortSignal) {
  return tokenRequest({ refresh_token: refreshToken, grant_type: 'refresh_token' }, scanSignal);
}

/** The user's stored tokens, unsealed (null when not connected or unreadable). */
export function storedGmailTokens(user: Pick<User, 'gmailAccessToken' | 'gmailRefreshToken'>) {
  const open = (v: string | null | undefined) => {
    if (!v) return null;
    try { return unseal<string | null>(v, null); } catch { return null; }
  };
  return { accessToken: open(user.gmailAccessToken), refreshToken: open(user.gmailRefreshToken) };
}

/** Seals tokens for storage. */
export function sealToken(token: string): string {
  return seal(token);
}

/** The three read-only Gmail calls the scanner makes, shaped like the googleapis client it was written for. */
function gmailApi(initialToken: string, refreshToken: string | null, scanSignal?: AbortSignal, onRefresh?: (t: GoogleTokens) => void) {
  let accessToken = initialToken;
  const get = async (path: string, params: Record<string, string | number | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined) qs.set(k, String(v));
    const url = `${GMAIL_API}${path}${qs.size ? `?${qs}` : ''}`;
    let res = await google(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } }, scanSignal);
    // As google-auth-library did: one refresh and retry when Google refuses the access token.
    if (res.status === 401 && refreshToken) {
      const fresh = await refreshAccessToken(refreshToken, scanSignal);
      accessToken = fresh.access_token!;
      onRefresh?.(fresh);
      res = await google(url, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } }, scanSignal);
    }
    if (!res.ok) throw new Error(`Gmail API returned ${res.status}`);
    return { data: await res.json() as any };
  };
  return {
    users: {
      getProfile: () => get('/profile'),
      labels: { list: () => get('/labels') },
      messages: {
        list: (p: { userId?: string; q?: string; maxResults?: number; includeSpamTrash?: boolean; pageToken?: string; labelIds?: string }) =>
          get('/messages', { q: p.q, maxResults: p.maxResults, includeSpamTrash: p.includeSpamTrash, pageToken: p.pageToken, labelIds: p.labelIds }),
        get: (p: { userId?: string; id: string; format?: string }) =>
          get(`/messages/${encodeURIComponent(p.id)}`, { format: p.format }),
        attachments: {
          get: (p: { userId?: string; messageId: string; id: string }) =>
            get(`/messages/${encodeURIComponent(p.messageId)}/attachments/${encodeURIComponent(p.id)}`),
        },
      },
    },
  };
}

export type GmailClient = ReturnType<typeof gmailApi>;

export async function getGmailClientForUser(user: User, scanSignal?: AbortSignal) {
  const { accessToken, refreshToken } = storedGmailTokens(user);
  if (!accessToken) {
    throw new Error('Gmail not connected');
  }
  let newTokens: { accessToken: string; expiry: Date } | null = null;
  const remember = (t: GoogleTokens) => { newTokens = { accessToken: t.access_token!, expiry: new Date(t.expiry_date!) }; };

  // Check if token is expired
  if (user.gmailTokenExpiry && new Date(user.gmailTokenExpiry) < new Date()) {
    if (refreshToken) {
      const fresh = await refreshAccessToken(refreshToken, scanSignal);
      remember(fresh);
      const gmail = gmailApi(fresh.access_token!, refreshToken, scanSignal, remember);
      return { gmail, get newTokens() { return newTokens; } };
    }
    throw new Error('Gmail token expired and no refresh token available');
  }

  const gmail = gmailApi(accessToken, refreshToken, scanSignal, remember);
  return { gmail, get newTokens() { return newTokens; } };
}

export async function getGmailUserEmail(accessToken: string): Promise<string | null> {
  try {
    const res = await google(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
    if (!res.ok) return null;
    const data = await res.json() as { email?: string };
    return data.email || null;
  } catch {
    return null;
  }
}

export function getGmailConnectionStatus(user: User) {
  return {
    connected: !!user.gmailAccessToken,
    email: user.gmailEmail || null,
  };
}

/** A scan stops at this deadline. The app allowed 10 minutes; a Vercel function stops at 5, so ProTech OS ends
 *  the scan first and the next run resumes queued messages after the last completed batch. */
export const SCAN_DEADLINE_MS = 270_000;

// Carrier tracking number patterns
interface ExtractedPackage {
  deliveryLocation?: DeliveryLocation;
  amazonOrderRef?: string;
  amazonShipmentHash?: string;
  amazonPackageRef?: string;
  amazonReceipt?: MailResult;
  amazonReport?: boolean;
  amazonMultipleBoxes?: boolean;
  trackingNumber: string;
  carrier: 'fedex' | 'ups' | 'usps' | 'dhl' | 'amazon' | 'other';
  emailSubject: string;
  emailDate: Date;
  itemName?: string;
  estimatedDelivery?: Date;
  status?: 'ordered' | 'shipped' | 'out_for_delivery' | 'delivered';
  isUniFi?: boolean;
  poNumber?: string;
  isHomeDepot?: boolean;
  isSnapOne?: boolean;
  isOriginAcoustics?: boolean;
  isBhPhoto?: boolean;
  isADI?: boolean;
}

// Amazon email senders - these 3 types
const AMAZON_ORDER_SENDERS = [
  'auto-confirm@amazon.com',           // Creates package
  'shipment-tracking@amazon.com',      // Updates to shipped with item name
  'order-update@amazon.com',           // Updates to delivered
];

// Check if email is from Home Depot
function isHomeDepotEmail(fromAddress: string): boolean {
  const from = fromAddress.toLowerCase();
  return from.includes('homedepot.com') || from.includes('home depot');
}

// Extract Amazon Business P.O. number from email content
// Works on both raw HTML (table-based layouts) and plain text
function extractAmazonPO(rawHtml: string, plainText: string, orderId: string): string | undefined {
  // Strategy 1: Extract from raw HTML - Amazon Business uses table cells
  // Look for PO-related labels in one cell, value in adjacent cell
  // Label must be a real PO label: bare "PO" needs a qualifier (Number/#/No/:),
  // "P.O." with dots is accepted on its own (but not "P.O. Box"), plus "Purchase Order".
  // Word-boundary guard prevents matching "Po" inside words like "Power".
  const poLabel = String.raw`(?<![A-Za-z0-9])(?:P\.?O\.?\s*(?:Number|#|No\.?(?![A-Za-z])|:)|P\.O\.(?!\s*Box\b)|Purchase\s*Order\s*(?:Number|#|No\.?(?![A-Za-z]))?)`;

  // Normalize a raw captured PO value: strip tags/entities, cut trailing
  // boilerplate ("View or edit order", URLs, totals), enforce sane length
  const cleanPoValue = (raw: string): string | undefined => {
    let po = raw
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&#\d+;|&[a-z]+;/gi, ' ')
      .replace(/[\u2066\u2069\u200e\u200f\u200b\u200c\u200d\u034f\u2007\u00ad\u202a-\u202e]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    // Cut at common boilerplate that follows the PO value in Amazon emails
    po = po.replace(/\s*(?:view or edit\b.*|view order\b.*|grand total\b.*|order total\b.*|https?:\/\/.*|www\..*|order\s*#.*)$/i, '').trim();
    po = po.replace(/[|,;:.\-]+$/, '').trim();
    if (po.length < 2 || po.length > 50) return undefined;
    if (/^(order|tracking|ship|deliver|view|cancel|return|item|qty|number|no\.?$|purchase|box|total)/i.test(po)) return undefined;
    return po;
  };

  const htmlPatterns = [
    // <td>P.O. Number</td> ... <td>VALUE</td> — tolerate closing/opening tags
    // (including </tr><tr>) between the label cell and the value cell
    new RegExp(poLabel + String.raw`\s*[:.]?\s*(?:<\/?(?:td|th|tr|tbody|table|span|div|b|strong|p|font)[^>]*>\s*){1,8}([^<]+)`, 'i'),
    // Value in same element after label: <td>P.O. Number: VALUE</td>
    new RegExp(poLabel + String.raw`\s*[:.]?\s*([A-Za-z0-9][\w\s\-\.\/&#;]{1,79})`, 'i'),
  ];

  for (const pattern of htmlPatterns) {
    const match = rawHtml.match(pattern);
    if (match && match[1]) {
      const po = cleanPoValue(match[1]);
      if (po) {
        console.log(`[email] Amazon ${orderId} PO from HTML: "${po}"`);
        return po;
      }
    }
  }

  // Strategy 2: Plain text extraction with multiple patterns
  const textPatterns = [
    // "P.O. Number: VALUE" or "PO#: VALUE" — capture until common boundary
    /(?:P\.?O\.?\s*(?:Number|#)\s*[:.]?\s*|Purchase\s*Order\s*(?:Number|#)?\s*[:.]?\s*)([^\s][\w\s\-\.\/&']{1,49}?)(?:\s+(?:Order|Ship|Track|Cancel|Item|Qty|Quantity|Deliver|View|Return|Total|Grand|Sub|$)|\s*$)/i,
    // "P.O.: VALUE" or "PO: VALUE"
    /(?:P\.?\s*O\.?\s*:\s*)([^\s][\w\s\-\.\/&']{1,49}?)(?:\s+(?:Order|Ship|Track|Cancel|Item|Qty|Quantity|Deliver|View|Return|Total|Grand|Sub|$)|\s*$)/i,
    // Broader: "Purchase Order" followed by value (even without colon)
    /Purchase\s+Order\s*[:.]?\s*#?\s*([A-Za-z0-9][\w\s\-\.\/&']{1,49}?)(?:\s+(?:Order|Ship|Track|Cancel|Item|Qty|Quantity|Deliver|View|Return|Total|Grand|Sub|$)|\s*$)/i,
  ];

  for (const pattern of textPatterns) {
    const match = plainText.match(pattern);
    if (match && match[1]) {
      const po = cleanPoValue(match[1]);
      if (po) {
        console.log(`[email] Amazon ${orderId} PO from text: "${po}"`);
        return po;
      }
    }
  }

  // Debug: Log what we see around PO-related keywords for troubleshooting
  const lowerText = plainText.toLowerCase();
  const lowerHtml = rawHtml.toLowerCase();
  const poKeywords = ['p.o.', 'po number', 'po#', 'po:', 'purchase order'];
  let foundKeyword = false;
  for (const keyword of poKeywords) {
    const idx = lowerText.indexOf(keyword);
    if (idx >= 0) {
      foundKeyword = true;
      const snippet = plainText.substring(Math.max(0, idx - 30), idx + 120).replace(/\s+/g, ' ').trim();
      console.log(`[email] Amazon ${orderId} PO keyword "${keyword}" found in text: "${snippet}"`);
    }
    const htmlIdx = lowerHtml.indexOf(keyword);
    if (htmlIdx >= 0) {
      const htmlSnippet = rawHtml.substring(Math.max(0, htmlIdx - 80), htmlIdx + 200).replace(/\s+/g, ' ').trim();
      console.log(`[email] Amazon ${orderId} PO keyword "${keyword}" found in HTML: "${htmlSnippet}"`);
    }
  }
  if (!foundKeyword) {
    console.log(`[email] Amazon ${orderId}: No PO-related keywords found in email at all`);
  }
  
  return undefined;
}

// Strip HTML tags and decode entities for plain text extraction
function stripHtml(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')  // Remove style tags and their content
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')  // Remove script tags and their content
    .replace(/<[^>]*>/g, ' ')  // Replace other tags with spaces
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/@media[^{]*\{[^}]*\}/gi, ' ')  // Remove any remaining @media CSS
    .replace(/\s+/g, ' ')  // Collapse multiple spaces
    .trim();
}

// Check if email content indicates Snap One shipment
// These come from FedEx tracking updates with "Snap One" in the personal message
function isSnapOneEmail(text: string): boolean {
  const plainText = stripHtml(text).toLowerCase();
  return plainText.includes('snap one') || plainText.includes('snapone');
}

// Extract Department number from Snap One/FedEx emails
// Format: "Department number : XXXXX" (used as package name)
function extractSnapOneDepartment(text: string): string | undefined {
  const plainText = stripHtml(text);
  
  // Match "Department number" followed by a colon and value
  const deptMatch = plainText.match(/Department\s*(?:number|#)?\s*:\s*([^\n\r]+?)(?:\s{2,}|\s*(?:Purchase|Reference|Shipment|Ship|Packaging|Origin|Destination|Standard|Number|Total|Service|Please))/i);
  if (deptMatch) {
    const dept = deptMatch[1].trim();
    if (dept.length > 0 && dept.length < 100) {
      console.log(`[email] Snap One Department: "${dept}"`);
      return dept;
    }
  }
  
  // Fallback: simpler pattern
  const simpleDeptMatch = plainText.match(/Department\s*(?:number|#)?\s*:\s*(\S+)/i);
  if (simpleDeptMatch) {
    const dept = simpleDeptMatch[1].trim();
    if (dept.length > 0 && dept.length < 100) {
      console.log(`[email] Snap One Department (simple): "${dept}"`);
      return dept;
    }
  }
  
  return undefined;
}

// Extract Purchase Order number from Snap One/FedEx emails
function extractSnapOnePO(text: string): string | undefined {
  const plainText = stripHtml(text);
  
  // Debug: Log section of text around "Purchase" for troubleshooting
  const purchaseIndex = plainText.toLowerCase().indexOf('purchase');
  if (purchaseIndex >= 0) {
    const debugSnippet = plainText.substring(Math.max(0, purchaseIndex - 20), purchaseIndex + 150);
    console.log(`[email] Snap One Purchase context: "${debugSnippet.replace(/\s+/g, ' ').trim()}"`);
  }
  
  // Match "Purchase order number" followed by a colon and value
  const poMatch = plainText.match(/Purchase\s*order\s*(?:number|#)?\s*:\s*([^\n\r]+?)(?:\s{2,}|\s*(?:Reference|Shipment|Ship|Packaging|Origin|Destination|Standard|Number|Total|Service|Please))/i);
  if (poMatch) {
    const po = poMatch[1].trim();
    if (po.length > 0 && po.length < 100) {
      console.log(`[email] Snap One PO (complex): "${po}"`);
      return po;
    }
  }
  
  // Simpler fallback: Just look for "Purchase Order Number :" or "P.O. :" or "PO :" pattern
  const simplePoMatch = plainText.match(/(?:Purchase\s*Order\s*(?:Number|#)?|P\.?O\.?\s*(?:Number|#)?)\s*:?\s*([A-Za-z0-9][\w\s\-\.\/]*?)(?:\s{2,}|$|\n|\r)/i);
  if (simplePoMatch) {
    const po = simplePoMatch[1].trim();
    if (po.length > 0 && po.length < 100) {
      console.log(`[email] Snap One PO (simple): "${po}"`);
      return po;
    }
  }
  
  return undefined;
}

// Extract Reference from Snap One/FedEx emails (fallback for PO)
// Format: "Reference : XXXXX" (often customer/job name)
function extractSnapOneReference(text: string): string | undefined {
  const plainText = stripHtml(text);
  
  // Match "Reference" followed by colon and value (before next field)
  const refMatch = plainText.match(/Reference\s*:\s*([^\n\r]+?)(?:\s{2,}|\s*(?:Department|Purchase|Shipment|Ship|Packaging|Origin|Destination|Standard|Number|Total|Service|Please))/i);
  if (refMatch) {
    const ref = refMatch[1].trim();
    if (ref.length > 0 && ref.length < 100) {
      console.log(`[email] Snap One Reference: "${ref}"`);
      return ref;
    }
  }
  
  // Fallback: simpler pattern for Reference field
  const simpleRefMatch = plainText.match(/Reference\s*:\s*(\S+(?:\s+\S+)?)/i);
  if (simpleRefMatch) {
    const ref = simpleRefMatch[1].trim();
    if (ref.length > 0 && ref.length < 100) {
      console.log(`[email] Snap One Reference (simple): "${ref}"`);
      return ref;
    }
  }
  
  return undefined;
}

// ===== ADI Global Email Parsing =====
// ADI sends shipping notifications from no-reply@adiglobal.com
// Subject format: "Your Package is on the Way | Order #: XXXXXXXX | PO #: XXXXXX"
// Body contains UPS tracking numbers and item descriptions

function isADIEmail(fromAddress: string, subject?: string): boolean {
  const from = fromAddress.toLowerCase();
  if (!from.includes('no-reply@adiglobal.com')) return false;
  if (subject) {
    const subj = subject.toLowerCase();
    return subj.includes('your package is on the way') || subj.includes('order #');
  }
  return true;
}

function extractADIPONumber(subject: string, bodyText: string): string | undefined {
  // PO number is in the subject: "... | PO #: Norristown Society"
  const subjectMatch = subject.match(/PO\s*#\s*:\s*(.+?)(?:\s*\||\s*$)/i);
  if (subjectMatch) {
    const po = subjectMatch[1].trim();
    if (po) {
      console.log(`[email] ADI PO Number (from subject): "${po}"`);
      return po;
    }
  }
  // Fallback: look for PO Number in body
  const bodyMatch = bodyText.match(/PO\s*Number\s*:\s*(.+?)(?:\n|<)/i);
  if (bodyMatch) {
    const po = bodyMatch[1].trim();
    if (po) {
      console.log(`[email] ADI PO Number (from body): "${po}"`);
      return po;
    }
  }
  return undefined;
}

function extractADIOrderNumber(subject: string): string | undefined {
  const match = subject.match(/Order\s*#\s*:\s*(\d+)/i);
  return match ? match[1] : undefined;
}

function extractADIItemNames(bodyText: string): string[] {
  const items: string[] = [];
  // ADI emails list items with full product descriptions
  // Pattern: product name appears as lines like "JBL Professional CBT 70J-1 Constant..."
  // They appear after "In This Package" or before "Quantity:" lines
  const quantityPattern = /([^\n<>]{10,120})\s*(?:<[^>]*>)*\s*(?:[A-Z0-9-]+\s*\|\s*[A-Z0-9-]+(?:-[A-Z0-9]+)*)\s*(?:<[^>]*>)*\s*Quantity:\s*\d+/gi;
  let match;
  while ((match = quantityPattern.exec(bodyText)) !== null) {
    const name = match[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    if (name && name.length > 5 && !name.includes('Want to see') && !name.includes('Log in')) {
      items.push(name);
    }
  }
  
  if (items.length === 0) {
    // Simpler fallback: look for lines before "Quantity:" 
    const lines = bodyText.replace(/<[^>]*>/g, '\n').split('\n').map(l => l.trim()).filter(Boolean);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].match(/^Quantity:\s*\d+/i) && i > 0) {
        // Walk back to find the product name (skip part number lines like "JF-CBT70J1WH | CBT 70J-1-WH")
        for (let j = i - 1; j >= Math.max(0, i - 3); j--) {
          const candidate = lines[j];
          if (candidate.length > 10 && !candidate.match(/^[A-Z0-9-]+\s*\|\s*[A-Z0-9-]/) && !candidate.includes('Want to see')) {
            items.push(candidate);
            break;
          }
        }
      }
    }
  }
  
  console.log(`[email] ADI item names found: ${items.length} - ${items.map(n => `"${n.substring(0, 40)}"`).join(', ')}`);
  return items;
}

function extractADITrackingNumbers(bodyText: string, subject: string): { trackingNumber: string; itemName?: string }[] {
  const results: { trackingNumber: string; itemName?: string }[] = [];
  const seen = new Set<string>();
  const text = bodyText.replace(/<[^>]*>/g, ' ');
  
  // Extract all UPS tracking numbers from the email
  // Pattern 1: "Tracking Number: 1z23x7550301522072" (main package)
  // Pattern 2: "UPS # 1z23x7550301522116" (remaining items)
  const trackingPatterns = [
    /Tracking\s*Number\s*:\s*(1[zZ][a-zA-Z0-9]{16,18})/gi,
    /UPS\s*#\s*(1[zZ][a-zA-Z0-9]{16,18})/gi,
    /\b(1[zZ][a-zA-Z0-9]{16,18})\b/gi,
  ];
  
  // Get item names for matching to tracking numbers
  const itemNames = extractADIItemNames(bodyText);
  
  // Extract tracking numbers with associated item names
  // The email structure associates items with tracking numbers in sections
  const sections = text.split(/(?=Tracking\s*Number\s*:|UPS\s*#)/i);
  
  for (const section of sections) {
    let trackingNumber: string | null = null;
    
    // Find tracking number in this section
    for (const pattern of trackingPatterns) {
      pattern.lastIndex = 0;
      const match = pattern.exec(section);
      if (match) {
        trackingNumber = match[1].toUpperCase();
        break;
      }
    }
    
    if (trackingNumber && !seen.has(trackingNumber)) {
      seen.add(trackingNumber);
      
      // Try to find the item name in this section
      let sectionItemName: string | undefined;
      const quantityMatch = section.match(/(.{10,120}?)(?:\s+[A-Z0-9-]+\s*\|\s*[A-Z0-9-]+)?\s*Quantity:\s*\d+/i);
      if (quantityMatch) {
        const candidate = quantityMatch[1].replace(/\s+/g, ' ').trim();
        if (candidate.length > 10 && !candidate.includes('Want to see')) {
          sectionItemName = candidate;
        }
      }
      
      results.push({
        trackingNumber,
        itemName: sectionItemName,
      });
    }
  }
  
  // If no tracking numbers found with sections, try flat extraction
  if (results.length === 0) {
    for (const pattern of trackingPatterns) {
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(text)) !== null) {
        const num = match[1].toUpperCase();
        if (!seen.has(num)) {
          seen.add(num);
          results.push({ trackingNumber: num });
        }
      }
    }
  }
  
  console.log(`[email] ADI tracking numbers found: ${results.length} - ${results.map(r => r.trackingNumber).join(', ')}`);
  return results;
}

// ===== Origin Acoustics Invoice PDF Parsing =====
// Origin Acoustics sends invoice PDFs from billing@originacoustics.com
// Subject format: "Origin Acoustics: Invoice #XXXXX" or variations
// PDF contains PO Number and FedEx tracking numbers (1-12 per invoice)

function isOriginAcousticsEmail(fromAddress: string, subject: string, bodyText?: string): boolean {
  const from = fromAddress.toLowerCase();
  const subj = subject.toLowerCase();
  
  // STRICT MATCHING - ONLY process these specific email formats:
  // 
  // From: billing@originacoustics.com ONLY (not sales@, not any other address)
  // 
  // Subject MUST match ONE of these patterns:
  //   1. "Origin Acoustics: CU79797 ProTech Audio & Video - Invoice #<number>"
  //   2. "Origin Acoustics :: Cash Sale #<number>"
  //
  // ALL other Origin Acoustics emails (order confirmations, fulfillment notices, etc.) are IGNORED
  
  // Check if EXACTLY from billing@originacoustics.com
  const isFromBilling = from.includes('billing@originacoustics.com');
  
  // Check subject patterns - must have "Invoice #" OR "Cash Sale #"
  const hasInvoiceNumber = subj.includes('invoice #');
  const hasCashSaleNumber = subj.includes('cash sale #');
  
  // ONLY match if from billing@ AND has one of the required subject patterns
  const result = isFromBilling && (hasInvoiceNumber || hasCashSaleNumber);
  
  // Debug logging only for Origin-related emails
  if (from.includes('originacoustics')) {
    console.log(`[email] Origin detection: from="${from.substring(0, 60)}" subj="${subj.substring(0, 60)}" isFromBilling=${isFromBilling} hasInvoice=${hasInvoiceNumber} hasCashSale=${hasCashSaleNumber} MATCH=${result}`);
  }
  
  return result;
}

function isOriginAcousticsFulfillmentEmail(fromAddress: string, subject: string, bodyText: string): boolean {
  const from = fromAddress.toLowerCase();
  const subj = subject.toLowerCase();
  const body = stripHtml(bodyText).toLowerCase();

  return from.includes('@originacoustics.com')
    && (subj.includes('fulfilled') || body.includes('tracking numbers:'));
}

function extractOriginFulfillmentTrackingNumbers(bodyText: string): string[] {
  const cleanText = stripHtml(bodyText);
  const trackingSection = cleanText.match(
    /tracking\s*numbers?\s*:\s*([\s\S]{0,300}?)(?:link\s+to\s+tracking|if\s+you\s+would\s+like|origin\s+acoustics|$)/i,
  )?.[1];

  if (!trackingSection) {
    return [];
  }

  return Array.from(new Set(trackingSection.match(/\b\d{12,22}\b/g) || []));
}

function extractOriginFulfillmentPO(bodyText: string): string | undefined {
  const cleanText = stripHtml(bodyText);
  const match = cleanText.match(
    /\bPO\s*#\s*(.{2,80}?)(?=\s+(?:order\s+summary|tracking\s+numbers?|$))/i,
  );
  return match?.[1]?.trim();
}

// Extract PO Number from Origin Acoustics invoice PDF text
function extractOriginPONumber(pdfText: string): string | undefined {
  // Origin Acoustics PDF structure has table headers followed by data:
  // Headers: "Acct. No. Date Due Date Terms PO # Sales Order Shipping Method Tracking"
  // Data:    "CU79797 1/2/2026 2/1/2026 Net 30 12.31.25 . Sales Order #35... FedEx Ground tracking#"
  //
  // The PO value comes AFTER "Net 30" (or "Net XX" terms) and BEFORE "Sales Order" or "FedEx"
  // Note: PDF parsing sometimes splits words: "John Zervanos" becomes "John Zervano s"
  // Note: There's often a dot "." between PO value and "Sales Order"
  
  // Pattern 1: For Cash Sale PDFs that have "PO # <value> Sales Order" format
  // Example: "PO # John Zervanos Sales Order Sales Order #352365"
  const poLabelPattern = /PO\s*#\s+([A-Za-z0-9][A-Za-z0-9\s\.\-]*?)\s+Sales\s*Order\s+Sales\s*Order/i;
  let match = pdfText.match(poLabelPattern);
  if (match && match[1]) {
    let po = match[1].trim();
    po = po.replace(/\s+([a-z])\s*$/i, '$1'); // Fix space-split
    if (po.length >= 2 && po.length <= 50 && !po.match(/^\d{12,}$/)) {
      console.log(`[email] Origin Acoustics PO Number (from PO # label): "${po}"`);
      return po;
    }
  }
  
  // Pattern 2: Look for "Net XX <PO value> Sales" - the PO is between payment terms and Sales Order
  // Use a more flexible pattern that handles various spacing and characters
  const netIdx = pdfText.search(/Net\s+\d+/i);
  
  if (netIdx >= 0) {
    // Extract text starting from "Net XX"
    const afterNetStart = pdfText.substring(netIdx);
    const netMatch = afterNetStart.match(/^Net\s+\d+\s+/i);
    
    if (netMatch) {
      // Get text after "Net XX "
      const afterNetTerms = afterNetStart.substring(netMatch[0].length);
      const salesIdx = afterNetTerms.indexOf('Sales O');
      
      console.log(`[email] Origin PO debug - afterNetTerms sample: "${afterNetTerms.substring(0, 50)}"`);
      
      if (salesIdx > 0) {
        let po = afterNetTerms.substring(0, salesIdx).trim();
        console.log(`[email] Origin PO debug - text between Net XX and Sales: "${po}"`);
        // Clean up: fix space-split words (e.g., "John Zervano s" -> "John Zervanos")
        po = po.replace(/\s+([a-z])\s*$/i, '$1'); // "Zervano s" -> "Zervanos"
        po = po.replace(/\s*\.\s*$/, '').replace(/\s+/g, ' ').trim();
        // Validate: not a header, reasonable length, not a tracking number
        if (po.length >= 2 && po.length <= 50 && 
            !po.match(/^\d{12,}$/) && 
            po.toLowerCase() !== 'sales' &&
            !po.toLowerCase().includes('sales order')) {
          console.log(`[email] Origin Acoustics PO Number (after Net terms): "${po}"`);
          return po;
        }
      }
    }
  }
  
  console.log(`[email] Origin Acoustics: Could not extract PO number`);
  return undefined;
}

// Extract FedEx tracking numbers from Origin Acoustics invoice PDF text
function extractOriginFedExTrackingNumbers(pdfText: string): string[] {
  const trackingNumbers: string[] = [];
  const seenNumbers = new Set<string>();
  
  console.log(`[email] Origin: Searching for FedEx tracking numbers in ${pdfText.length} chars`);
  
  // Search the ENTIRE PDF text - don't limit to a section
  // FedEx tracking number formats:
  // - 12 digits (Ground/Home Delivery) - most common
  // - 15 digits (Express)
  // - 20-22 digits (Door Tag/SmartPost)
  
  // Pattern 1: Direct numeric sequences with word boundaries
  const pattern1 = pdfText.match(/\b\d{12}\b/g) || [];
  const pattern2 = pdfText.match(/\b\d{15}\b/g) || [];
  const pattern3 = pdfText.match(/\b\d{20,22}\b/g) || [];
  
  // Pattern 2: Numbers that might have spaces or dashes (e.g., "397 668 764 265")
  const pattern4 = pdfText.match(/\b\d[\d\s\-]{10,25}\d\b/g) || [];
  
  // Pattern 3: Look for "tracking" keyword and extract nearby numbers
  const trackingContextPattern = /tracking[#:\s]*(\d{12,22})/gi;
  const pattern5: string[] = [];
  let trackMatch;
  while ((trackMatch = trackingContextPattern.exec(pdfText)) !== null) {
    pattern5.push(trackMatch[1]);
  }
  
  // Combine all patterns
  const allCandidates = [...pattern1, ...pattern2, ...pattern3, ...pattern4, ...pattern5];
  console.log(`[email] Origin: Found ${allCandidates.length} candidate numbers from patterns`);
  
  for (const num of allCandidates) {
    // Clean: remove spaces and dashes
    const cleaned = num.replace(/[\s-]/g, '');
    
    // FedEx validation: must be numeric
    if (!/^\d+$/.test(cleaned)) continue;
    
    const len = cleaned.length;
    
    // Accept 12, 15, 20, 21, or 22 digit numbers (FedEx uses these lengths)
    if (len < 12 || len > 22) continue;
    if (len !== 12 && len !== 15 && len < 20) continue;
    
    // Reject USPS formats (start with 94 or 92 typically and are 20+ digits)
    if ((cleaned.startsWith('94') || cleaned.startsWith('92')) && len >= 20) continue;
    
    // Reject numbers that look like dates (YYYYMMDD...) or invoice numbers
    if (cleaned.startsWith('202') || cleaned.startsWith('201')) continue;
    
    // Accept this FedEx tracking number
    if (!seenNumbers.has(cleaned)) {
      seenNumbers.add(cleaned);
      trackingNumbers.push(cleaned);
      console.log(`[email] Origin Acoustics FedEx tracking: ${cleaned}`);
    }
  }
  
  console.log(`[email] Origin: Extracted ${trackingNumbers.length} valid FedEx tracking numbers`);
  
  // Cap at 15 tracking numbers per invoice (increased from 12)
  return trackingNumbers.slice(0, 15);
}

// Result type for Origin Acoustics PDF parsing
interface OriginParseResult {
  poNumber: string | undefined;
  trackingNumbers: string[];
  success: boolean;
  error?: string;
}

// Parse Origin Acoustics invoice PDF
async function parseOriginAcousticsPDF(pdfBuffer: Buffer): Promise<OriginParseResult> {
  try {
    // Stage A: Real PDF text extraction
    const pdfData = await pdfParse(pdfBuffer);
    const pdfText = pdfData.text;
    
    if (!pdfText || pdfText.trim().length < 50) {
      return { poNumber: undefined, trackingNumbers: [], success: false, error: 'PDF text extraction failed' };
    }
    
    console.log(`[email] Origin PDF extracted ${pdfText.length} chars of text`);
    // Log first 500 chars for debugging
    console.log(`[email] Origin PDF text sample: ${pdfText.substring(0, 500).replace(/\n/g, ' ')}`);
    
    // Stage B: Extract PO Number (optional - we continue even without it)
    const poNumber = extractOriginPONumber(pdfText);
    if (!poNumber) {
      console.log(`[email] Origin PDF: No PO number found, continuing with tracking extraction`);
    }
    
    // Stage C: Extract FedEx tracking numbers
    const trackingNumbers = extractOriginFedExTrackingNumbers(pdfText);
    if (trackingNumbers.length === 0) {
      // Try to log any numeric sequences we see for debugging
      const numericSeqs = pdfText.match(/\b\d{10,25}\b/g) || [];
      console.log(`[email] Origin PDF: No FedEx tracking found. Numeric sequences seen: ${numericSeqs.slice(0, 10).join(', ')}`);
      return { poNumber, trackingNumbers: [], success: false, error: 'No FedEx tracking numbers found' };
    }
    
    return { poNumber, trackingNumbers, success: true };
  } catch (err: any) {
    console.error('[email] Origin PDF parsing error:', err.message);
    return { poNumber: undefined, trackingNumbers: [], success: false, error: `PDF parse error: ${err.message}` };
  }
}

// Download PDF attachment from Gmail message
async function downloadPDFAttachment(gmail: any, messageId: string, attachmentId: string): Promise<Buffer | null> {
  try {
    const attachment = await gmail.users.messages.attachments.get({
      userId: 'me',
      messageId: messageId,
      id: attachmentId,
    });
    
    if (!attachment.data?.data) {
      return null;
    }
    
    // Gmail returns base64url encoded data
    const base64Data = attachment.data.data.replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(base64Data, 'base64');
  } catch (err: any) {
    console.error('[email] Failed to download PDF attachment:', err.message);
    return null;
  }
}

// ===== End Origin Acoustics Functions =====

function extractAmazonItemName(subject: string): string | null {
  // Amazon wraps quantities in invisible Unicode isolate marks, e.g. Shipped: ⁦2⁩ "Item..."
  // QTY matches an optional quantity with those invisible characters around it
  const QTY = '(?:[\\s\\u2066\\u2069\\u200e\\u200f]*\\d+[\\s\\u2066\\u2069\\u200e\\u200f]*x?[\\s\\u2066\\u2069\\u200e\\u200f]*)?';
  const patterns = [
    new RegExp(`order of ${QTY}["\\u201c\\u201d]([^"\\u201c\\u201d]+)["\\u201c\\u201d]`, 'i'),
    new RegExp(`order of ${QTY}["\\u201c\\u201d]{2}([^"\\u201c\\u201d]+)["\\u201c\\u201d]`, 'i'),
    new RegExp(`delivered:${QTY}\\s*["\\u201c\\u201d]([^"\\u201c\\u201d]+)["\\u201c\\u201d]`, 'i'),
    new RegExp(`shipped:${QTY}\\s*["\\u201c\\u201d]([^"\\u201c\\u201d]+)["\\u201c\\u201d]`, 'i'),
    new RegExp(`ordered:${QTY}\\s*["\\u201c\\u201d]([^"\\u201c\\u201d]+)["\\u201c\\u201d]`, 'i'),
    new RegExp(`arriving[^:]*:${QTY}\\s*["\\u201c\\u201d]([^"\\u201c\\u201d]+)["\\u201c\\u201d]`, 'i'),
    /order of ["\u201c\u201d](\d+)["\u201c\u201d]\s*x\s+([^"\u201c\u201d]+?)(?:\.{2,}|["\u201c\u201d]|\s*$)/i,
  ];
  
  // Subject with invisible Unicode marks stripped (used for the fallbacks below)
  const cleanedSubject = subject.replace(/[\u2066\u2069\u200e\u200f\u200b\u200c\u200d\u034f\u2007\u00ad\u202a-\u202e]/g, '');
  // "and N more items" suffix, appended to the extracted name when present
  const moreMatch = cleanedSubject.match(/and\s+(\d+)\s+more\s+items?/i);
  const moreSuffix = moreMatch ? ` +${moreMatch[1]} more` : '';

  for (const pattern of patterns) {
    const match = subject.match(pattern);
    if (match) {
      let name: string;
      if (match[2]) {
        name = match[2].replace(/\.{3,}$/, '').trim();
      } else {
        name = match[1].replace(/\.{3,}$/, '').trim();
      }
      if (name.length >= 3) {
        return name + moreSuffix;
      }
    }
  }

  // Category-only subjects (no quoted product name), e.g.
  // "Ordered: 1 Essentials item" / "Delivered: 3 Electrical & Heating items"
  // Use the quantity + category as the name — it's all the info Amazon provides
  const cat = cleanedSubject.match(/(?:ordered|shipped|delivered|arriving|out for delivery)[^:]*:\s*(\d+)\s+([A-Za-z][A-Za-z\s&\-]{2,40}\bitems?)\s*$/i);
  if (cat) {
    return `${cat[1]} ${cat[2].trim()}`;
  }

  return null;
}

// Decode common HTML entities and collapse whitespace
function cleanEmailText(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#\d+;/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// Extract the full product title from the email BODY (HTML)
// Amazon emails contain product titles as link text (to /dp/ or /gp/product/ pages,
// often wrapped in /gp/r.html click-tracking links) and as image alt attributes
function extractAmazonItemNameFromBody(rawHtml: string): string | null {
  // Generic link/button texts that are NOT product titles
  const genericText = /^(view|manage|track|your orders?|order details|order confirmation|order placed|amazon|shop|see |learn|return|cancel|buy|write|leave|get |download|customer|contact|help|unsubscribe|privacy|conditions|account|sign|hello|thank|ship|deliver|estimated|arriv|total|subtotal|qty|quantity|invoice|payment|gift|prime|explore|discover|recommend|feedback|review|completed|processing|preparing|pending|placed|ordered|out for|on the way|on its way|info\b|icon\b|logo\b|image\b|photo\b|banner|badge|button|checkmark|check mark|arrow|divider|spacer|star|rating|essentials\b)/i;

  const candidates: string[] = [];

  // Strategy 1: anchor text of product links
  const anchorRe = /<a\b[^>]*href="[^"]*(?:\/dp\/|\/gp\/product\/|\/gp\/r\.html)[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = anchorRe.exec(rawHtml)) !== null) {
    const text = cleanEmailText(m[1]);
    if (text) candidates.push(text);
  }

  // Strategy 2: alt text of product images
  const altRe = /<img\b[^>]*\balt="([^"]{8,250})"/gi;
  while ((m = altRe.exec(rawHtml)) !== null) {
    candidates.push(cleanEmailText(m[1]));
  }

  for (const c of candidates) {
    if (
      c.length >= 8 && c.length <= 250 &&
      /[a-z]/i.test(c) &&
      /\s/.test(c.trim()) &&
      !genericText.test(c) &&
      !/^https?:/i.test(c) &&
      !/amazon(\.com|\s*business)?$/i.test(c) &&
      !/^\W*$/.test(c) &&
      !/^\d[\d\s\-.]*$/.test(c)
    ) {
      // Keep names short — trim at a word boundary
      let name = c.replace(/\.{3,}$/, '').trim();
      if (name.length > 60) {
        const cut = name.slice(0, 60);
        name = cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trim();
      }
      return name;
    }
  }
  return null;
}

// Amazon can cut the subject off before the product noun. Its plain-text
// alternative lists the purchased items as "* title ... Quantity: N".
export function bestAmazonItemName(subject: string, body: string): string | null {
  // A single subject can describe a different order in a combined confirmation.
  if (new Set(body.match(/\b\d{3}-\d{7}-\d{7}\b/g)).size > 1) return null;
  const short = cleanItemTitle(extractAmazonItemName(subject));
  const fallback = short && amazonItemName(short);
  if (short && !/(?:\.{3}|…)/.test(subject) && !/and \d+ more items?/i.test(subject)) return fallback ?? null;
  const lines = new Set<string>();
  for (const match of body.slice(0, 128_000).matchAll(/(?:^|\s)\*\s+([^*<>]{3,512}?)\s+Quantity:\s*\d+\b/gi)) {
    const title = cleanItemTitle(match[1]);
    if (title) lines.add(title);
    if (lines.size > 4) return fallback ?? null;
  }
  // Match the original subject before removing the seller or repeated model.
  const items = [...lines];
  if (items.length && (!short || items.some(item => item.toLowerCase().startsWith(short.toLowerCase())))) {
    const names = items.map(item => amazonItemName(item, short?.length));
    return amazonBoxTitle(names) ?? fallback ?? null;
  }
  if (fallback) return fallback;
  const bodyName = cleanItemTitle(extractAmazonItemNameFromBody(body));
  return bodyName ? amazonItemName(bodyName) : null;
}

// Rank a package name by quality so a better name always replaces a worse one:
// 0 = missing/placeholder/junk ("Amazon Package", "Completed", "info icon")
// 1 = category-only name from the subject ("1 Essentials item")
// 2 = real product title
export function amazonNameRank(name: string | null | undefined): number {
  if (!name) return 0;
  const n = name.trim().toLowerCase();
  const placeholders = ['amazon package', 'amazon order', 'amazon shipment'];
  const statusWords = ['completed', 'ordered', 'shipped', 'delivered', 'pending', 'processing', 'preparing', 'order placed', 'out for delivery', 'on the way', 'arriving'];
  const junkNames = ['info icon', 'icon', 'logo', 'image', 'essentials'];
  if (placeholders.includes(n) || statusWords.includes(n) || junkNames.includes(n)) return 0;
  if (/^amazon order \d/.test(n)) return 0;
  // Names with no letters (e.g. "1.5") are junk left over from bad parses
  if (!/[a-z]/i.test(n)) return 0;
  // Category names like "1 Essentials item" / "3 Electrical & Heating items":
  // real info, but should be upgraded if a later email has an actual product title
  if (/^\d+\s+[a-z\s&\-]{2,40}\bitems?$/i.test(n)) return 1;
  return 2;
}

// A name is "generic" if it isn't a real product title
export function isGenericAmazonName(name: string | null | undefined): boolean {
  return amazonNameRank(name) < 2;
}

// A stored PO value is "dirty" if it contains boilerplate that leaked in from the
// email (link text, URLs) — these should be replaced by a freshly parsed clean value
export function isDirtyPoNumber(po: string | null | undefined): boolean {
  if (!po) return false;
  return /view or edit|https?:|www\.|\n/i.test(po) || po.length > 50;
}

// Parse auto-confirm@amazon.com - Creates new package named "Amazon Package"
function parseAmazonOrderConfirmation(text: string, subject: string, emailDate: Date): ExtractedPackage | null {
  const orderMatch = text.match(/(\d{3}-\d{7}-\d{7})/);
  if (!orderMatch) return null;
  
  const orderId = orderMatch[1];
  
  // Strip HTML to get plain text
  const plainText = stripHtml(`${subject}\n${text}`);
  
  // Extract P.O. number using shared Amazon PO extractor
  const poNumber = extractAmazonPO(text, plainText, orderId);
  
  // Extract estimated delivery from "Your estimated delivery date is:" followed by date
  let estimatedDelivery: Date | undefined;
  
  // Look for "Your estimated delivery date is:" followed by date
  // Format: "December 12 - December 14" (range) or "December 12" (single)
  const deliveryMatch = plainText.match(/your\s+estimated\s+delivery\s+date\s+is:?\s*((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2})/i);
  
  if (deliveryMatch) {
    const dateStr = deliveryMatch[1];
    console.log(`[email] Order ${orderId} - matched estimated delivery: "${dateStr}"`);
    
    // Parse month and day from the matched string
    const monthDayMatch = dateStr.match(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})/i);
    if (monthDayMatch) {
      const monthNames = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
      const monthIndex = monthNames.indexOf(monthDayMatch[1].toLowerCase());
      const day = parseInt(monthDayMatch[2], 10);
      
      // Use the email's year, not the current server time
      let year = emailDate.getFullYear();
      
      // If the delivery month is before the email month, it's likely next year
      // e.g., email sent Dec 28, delivery Jan 3 = next year
      if (monthIndex < emailDate.getMonth()) {
        year += 1;
      }
      
      // Create date at noon UTC to avoid timezone shifting
      estimatedDelivery = new Date(Date.UTC(year, monthIndex, day, 12, 0, 0, 0));
      console.log(`[email] Order ${orderId} - Est. Delivery: ${estimatedDelivery.toISOString()}`);
    }
  }
  
  return {
    trackingNumber: orderId,
    carrier: 'amazon',
    emailSubject: subject,
    emailDate,
    itemName: bestAmazonItemName(subject, text) || 'Amazon Package',
    estimatedDelivery,
    status: 'ordered',
    poNumber,
  };
}

// Parse shipment-tracking@amazon.com - Updates to shipped, extracts expected delivery
function parseAmazonShippingEmail(text: string, subject: string, emailDate: Date): ExtractedPackage | null {
  const orderMatch = text.match(/(\d{3}-\d{7}-\d{7})/);
  if (!orderMatch) return null;
  
  const orderId = orderMatch[1];
  
  // Strip HTML to get plain text
  const plainText = stripHtml(`${subject}\n${text}`);
  
  let itemName = bestAmazonItemName(subject, text) || 'Amazon Package';
  if (itemName !== 'Amazon Package') {
    console.log(`[email] Shipping ${orderId} - Item name from subject: "${itemName}"`);
  }
  
  // Extract P.O. number using shared Amazon PO extractor
  const poNumber = extractAmazonPO(text, plainText, orderId);
  
  // Extract estimated delivery from "Expected Delivery" followed by date
  let estimatedDelivery: Date | undefined;
  
  // "Expected Delivery" followed by optional day name (e.g. "Thursday,") then month and day
  const deliveryMatch = plainText.match(/expected\s+delivery\s+(?:\w+day,?\s*)?((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2})/i);
  
  if (deliveryMatch) {
    const dateStr = deliveryMatch[1];
    console.log(`[email] Shipping ${orderId} - matched date: "${dateStr}"`);
    
    // Parse month and day from the matched string
    const monthDayMatch = dateStr.match(/(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})/i);
    if (monthDayMatch) {
      const monthNames = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
      const monthIndex = monthNames.indexOf(monthDayMatch[1].toLowerCase());
      const day = parseInt(monthDayMatch[2], 10);
      
      // Use the email's year, not the current server time
      let year = emailDate.getFullYear();
      
      // If the delivery month is before the email month, it's likely next year
      // e.g., email sent Dec 28, delivery Jan 3 = next year
      if (monthIndex < emailDate.getMonth()) {
        year += 1;
      }
      
      // Create date at noon UTC to avoid timezone shifting
      estimatedDelivery = new Date(Date.UTC(year, monthIndex, day, 12, 0, 0, 0));
      console.log(`[email] Shipping ${orderId} - Est. Delivery: ${estimatedDelivery.toISOString()}`);
    }
  } else {
    console.log(`[email] Shipping ${orderId} - No delivery date found`);
  }
  
  return {
    trackingNumber: orderId,
    carrier: 'amazon',
    emailSubject: subject,
    emailDate,
    itemName,
    estimatedDelivery,
    status: 'shipped',
    poNumber,
  };
}

// Parse order-update@amazon.com - Could be delivery update OR delay notification
function parseAmazonDeliveryEmail(text: string, subject: string, emailDate: Date): ExtractedPackage | null {
  const orderMatch = text.match(/(\d{3}-\d{7}-\d{7})/);
  if (!orderMatch) return null;
  
  const subjectLower = subject.toLowerCase();
  const textLower = text.toLowerCase();
  
  // Strip HTML to get plain text for PO extraction
  const plainText = stripHtml(`${subject}\n${text}`);
  
  // Extract P.O. number using shared Amazon PO extractor
  const poNumber = extractAmazonPO(text, plainText, orderMatch[1]);
  
  // Check if this is a DELAY notification, not a delivery
  const isDelayEmail = subjectLower.includes('delivery estimate update') || 
                       subjectLower.includes('delay') ||
                       textLower.includes('encountering a delay') ||
                       textLower.includes('new estimated delivery date') ||
                       textLower.includes('new delivery date');
  
  if (isDelayEmail) {
    // Extract new estimated delivery date from delay email
    // Format: "Sunday, January 4, 2026 - Monday, January 5, 2026" or just single date
    const dateRangeMatch = text.match(/(?:new\s+estimated\s+delivery\s+date:?\s*)?(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday),?\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})/i);
    
    let estimatedDelivery: Date | undefined;
    if (dateRangeMatch) {
      const months: { [key: string]: number } = {
        'january': 0, 'february': 1, 'march': 2, 'april': 3, 'may': 4, 'june': 5,
        'july': 6, 'august': 7, 'september': 8, 'october': 9, 'november': 10, 'december': 11
      };
      const monthIndex = months[dateRangeMatch[1].toLowerCase()];
      const day = parseInt(dateRangeMatch[2], 10);
      const year = parseInt(dateRangeMatch[3], 10);
      estimatedDelivery = new Date(Date.UTC(year, monthIndex, day, 12, 0, 0, 0));
      console.log(`[email] Delay notification for ${orderMatch[1]} - New Est. Delivery: ${estimatedDelivery.toISOString()}`);
    }
    
    // Return as in_transit (delayed) not delivered
    return {
      trackingNumber: orderMatch[1],
      carrier: 'amazon',
      emailSubject: subject,
      emailDate,
      itemName: bestAmazonItemName(subject, text) || 'Amazon Package',
      estimatedDelivery,
      status: 'shipped',
      poNumber,
    };
  }
  
  // Confirm from the subject. A footer or earlier order mentioned in the body
  // does not establish delivery of this package.
  const uncertain = /\b(?:not|couldn['’]t|attempted|unable|failed|will be|to be|may be|wasn['’]t|undeliverable|scheduled|expected)\b|\?/i.test(subject);
  const isDeliveryConfirmation = /^(?:delivered\b|delivery complete\b)|\b(?:order|package|shipment|item)\s+(?:was |has been )?delivered\b/i.test(subject.trim());

  const deliveryItemName = bestAmazonItemName(subject, text) || 'Amazon Package';

  if (isDeliveryConfirmation && !uncertain) {
    console.log(`[email] Delivery confirmed for ${orderMatch[1]} from order-update email`);
    return {
      trackingNumber: orderMatch[1],
      carrier: 'amazon',
      emailSubject: subject,
      emailDate,
      itemName: deliveryItemName,
      status: 'delivered',
      poNumber,
    };
  }
  
  // A generic "on the way" does not establish out-for-delivery status.
  const isOutForDelivery = subjectLower.includes('out for delivery');
  
  if (isOutForDelivery && !uncertain) {
    console.log(`[email] Out for delivery for ${orderMatch[1]}`);
    return {
      trackingNumber: orderMatch[1],
      carrier: 'amazon',
      emailSubject: subject,
      emailDate,
      itemName: deliveryItemName,
      status: 'out_for_delivery',
      poNumber,
    };
  }
  
  return null;
}

// Main Amazon email parser - ONLY uses 3 email types
function parseAmazonEmail(text: string, subject: string, fromAddress: string, emailDate: Date): ExtractedPackage | null {
  const from = amazonAddress(fromAddress);
  
  // ONLY process these 3 email types:
  if (from === 'auto-confirm@amazon.com') {
    return parseAmazonOrderConfirmation(text, subject, emailDate);
  }
  
  if (from === 'shipment-tracking@amazon.com') {
    return parseAmazonShippingEmail(text, subject, emailDate);
  }
  
  if (from === 'order-update@amazon.com') {
    return parseAmazonDeliveryEmail(text, subject, emailDate);
  }
  
  // Ignore all other Amazon emails
  return null;
}

// Check if email is from one of the 3 Amazon order senders
function amazonAddress(fromAddress: string) {
  return (fromAddress.match(/^[^<>]*<([^<>]+)>\s*$/)?.[1] ?? fromAddress).trim().toLowerCase();
}

export function isAmazonOrderEmail(fromAddress: string): boolean {
  return AMAZON_ORDER_SENDERS.includes(amazonAddress(fromAddress));
}

function isBhPhotoEmail(fromAddress: string): boolean {
  const address = (fromAddress.match(/<([^<>]+)>\s*$/)?.[1] ?? fromAddress).trim();
  return /^[^@\s<>]+@(?:[a-z0-9-]+\.)*(?:bhphoto|bhphotovideo)\.com$/i.test(address);
}

export function shipmentStructuredText(raw: string): string {
  return raw
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?(?:div|p|tr|td|th|li|h[1-6]|table|section|article)[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;|&#34;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&ndash;|&#8211;/gi, '–')
    .replace(/&mdash;|&#8212;/gi, '—')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function extractBhPhotoItemNames(raw: string): string | undefined {
  const names: string[] = [];
  const addName = (candidate: string) => {
    const cleaned = productLabel(cleanGenericItemCandidate(shipmentStructuredText(candidate)) ?? '');
    if (cleaned && !names.includes(cleaned)) names.push(cleaned);
  };

  const productLinkPattern = /<a\b[^>]*bhphotovideo\.com\/c\/product[^>]*>([\s\S]*?)<\/a>/gi;
  let productMatch;
  while ((productMatch = productLinkPattern.exec(raw)) !== null) {
    addName(productMatch[1]);
  }

  const structured = shipmentStructuredText(raw);
  const itemTablePattern =
    /Item\s+Qty\s+Item\s+Description\s+[A-Z0-9][A-Z0-9_-]{3,}\s+\d+\s+([\s\S]+?)(?=\s+(?:Upon receipt|Box\s*#\d+|Tracking\s*#\d+|To Track Your Order|Keep in Mind|$))/gi;
  let itemMatch;
  while ((itemMatch = itemTablePattern.exec(structured)) !== null) {
    addName(itemMatch[1]);
  }

  return names.length > 0 ? names.join(', ') : undefined;
}

function extractBhPhotoPackages(
  text: string,
  subject: string,
  fromAddress: string,
  emailDate: Date,
): ExtractedPackage[] {
  if (!isBhPhotoEmail(fromAddress) || !/(?:shipped|delivered|package)/i.test(subject)) {
    return [];
  }

  const trackingNumbers = new Set<string>();
  const trackingLabelPattern =
    /Tracking\s*#\s*\d*\s*:\s*([A-Z0-9]{12,22})\b/gi;
  const trackingUrlPattern =
    /[?&](?:amp;)?trackingNumber=(1Z[A-Z0-9]{16}|\d{12,22})\b/gi;

  for (const pattern of [trackingLabelPattern, trackingUrlPattern]) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      trackingNumbers.add(match[1].toUpperCase());
    }
  }

  const itemName = extractBhPhotoItemNames(text);
  const status: ExtractedPackage['status'] = /\b(?:not|attempted|unable|failed|will be|to be|couldn['’]t|expected|scheduled)\b|\?/i.test(subject)
    ? undefined : /\bdelivered\b/i.test(subject) ? 'delivered' : /\bshipped\b/i.test(subject) ? 'shipped' : undefined;

  return Array.from(trackingNumbers).map(trackingNumber => ({
    trackingNumber,
    carrier: trackingNumber.startsWith('1Z')
      ? 'ups'
      : /^\d{12,22}$/.test(trackingNumber)
        ? 'fedex'
        : 'other',
    emailSubject: subject,
    emailDate,
    itemName,
    status,
    isBhPhoto: true,
  }));
}

function cleanGenericItemCandidate(value: string): string | undefined {
  const cleaned = value
    .replace(/^(?:item|product|description)\s*(?:name)?\s*[:#-]\s*/i, '')
    .replace(/\s+(?:SKU|UPC|MPN|Model|Brand)\s*[:#].*$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[•·*]\s*/, '')
    .trim()
    .replace(/[|,;:-]\s*$/, '')
    .trim();

  if (cleaned.length < 4 || cleaned.length > 140 || !/[A-Za-z]{2}/.test(cleaned)) {
    return undefined;
  }
  if (
    /^(?:items?\s+shipped|shipment\s+details?|package\s+shipped|shipped|delivered|order\s+(?:summary|details?|number)|tracking|carrier|status|quantity|qty|price|subtotal|total|shipping|billing|payment|view\s+order|track\s+(?:your\s+)?package|questions?\s+about|faq|thank\s+you|contact\s+us|customer\s+service)\b/i.test(cleaned)
    || /^(?:SKU|UPC|MPN|Model|Brand)\s*[:#]/i.test(cleaned)
    || /^(?:SKU|UPC|MPN|Model|Brand)$/i.test(cleaned)
    || /^(?:order\s+)?(?:sub)?total(?:\s+(?:due|paid))?$/i.test(cleaned)
    || /^(?:\d+\s*(?:units?|items?)|\$[\d,.]+|https?:\/\/|www\.)/i.test(cleaned)
    || (!/\s/.test(cleaned) && /\d/.test(cleaned) && /^[A-Za-z0-9._/-]+$/.test(cleaned))
    || /\b(?:tracking\s*(?:number|#)|unsubscribe|privacy\s+policy|terms\s+of\s+use)\b/i.test(cleaned)
    || /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\b.*\d{4}$/i.test(cleaned)
  ) {
    return undefined;
  }

  return cleaned;
}

function extractGenericShipmentItemNames(raw: string): string | undefined {
  const text = shipmentStructuredText(raw);
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const scored = new Map<string, { name: string; score: number }>();
  const addCandidate = (rawCandidate: string, score: number) => {
    const candidate = cleanGenericItemCandidate(rawCandidate);
    if (!candidate) return;
    const key = candidate.toLowerCase();
    if ((scored.get(key)?.score || 0) < score) scored.set(key, { name: candidate, score });
  };

  for (const line of lines) {
    const explicit = line.match(/^(?:item|product|description)\s*(?:name)?\s*[:#-]\s*(.+)$/i);
    if (explicit) addCandidate(explicit[1], 100);
  }

  for (let i = 0; i < lines.length; i++) {
    if (/^(?:SKU|UPC|MPN|Model)\s*[:#]/i.test(lines[i]) && i > 0) {
      addCandidate(lines[i - 1], 95);
    }
    if (/^Brand\s*[:#]/i.test(lines[i]) && i > 0) {
      addCandidate(lines[i - 1], 90);
    }

    if (/^(?:items?\s+shipped|shipment\s+details?|what(?:'s|\s+is)\s+in\s+(?:this|your)\s+(?:shipment|package))/i.test(lines[i])) {
      for (let j = i + 1; j < Math.min(lines.length, i + 14); j++) {
        const nearbyMetadata = lines.slice(j + 1, j + 4).some(line =>
          /^(?:SKU|UPC|MPN|Model|Brand|Qty|Quantity)\s*[:#]|\$[\d,.]+|\d+\s*units?\b/i.test(line),
        );
        if (nearbyMetadata) addCandidate(lines[j], 90 - (j - i));
      }
    }
  }

  const anchorPattern = /<a\b[^>]*>([\s\S]*?)<\/a>/gi;
  let anchorMatch: RegExpExecArray | null;
  while ((anchorMatch = anchorPattern.exec(raw)) !== null) {
    const anchorText = shipmentStructuredText(anchorMatch[1]).replace(/\n/g, ' ');
    const context = shipmentStructuredText(raw.slice(anchorMatch.index, anchorMatch.index + anchorMatch[0].length + 500));
    if (/\b(?:SKU|UPC|MPN|Model|Brand)\s*[:#]|\$\s*[\d,.]+|\d+\s*units?\b/i.test(context)) {
      addCandidate(anchorText, 92);
    }
  }

  const winners = Array.from(scored.values())
    .filter(({ score }) => score >= 85)
    .sort((a, b) => b.score - a.score)
    .map(({ name }) => name)
    .filter((name, index, all) => !all.some((other, otherIndex) =>
      otherIndex < index && (other.includes(name) || name.includes(other)),
    ))
    .slice(0, 5);

  if (winners.length === 0) return undefined;
  return winners.join(', ');
}

function extractTrackingNumbers(text: string, subject: string, fromAddress?: string, emailDate?: Date, homeDepotContent?: string): ExtractedPackage[] {
  const found: ExtractedPackage[] = [];
  const seenNumbers = new Set<string>();
  const date = emailDate || new Date();
  
  // Amazon identifies an order, a shipment, and sometimes the carrier's physical box.
  // Keep each separately. Avoid generic numeric parsing on Amazon redirects and receipts.
  if (fromAddress && isAmazonOrderEmail(fromAddress)) {
    const order = parseAmazonEmail(text, subject, fromAddress, date);
    if (!order || new Set(text.match(/\b\d{3}-\d{7}-\d{7}\b/g)).size !== 1) return [];
    const amazonOrderRef = order.trackingNumber;
    const link = amazonParcelLink(text, amazonOrderRef);
    const numbers = amazonParcelNumbers(text, shippingEvidence({ from: fromAddress, subject, body: text, auth: '' }).candidates);
    // Multiple tracking numbers or conflicting shipment links cannot safely inherit one status.
    if (numbers.length > 1 || (!link && /\b(?:shipmentId|progress-tracker)\b/i.test(text))) return [];
    return [{ ...order, ...numbers[0], amazonOrderRef, amazonShipmentHash: link?.hash, amazonPackageRef: link?.packageRef }];
  }

  if (fromAddress && isBhPhotoEmail(fromAddress)) {
    const bhPackages = extractBhPhotoPackages(text, subject, fromAddress, date);
    if (bhPackages.length > 0) {
      return bhPackages;
    }
  }
  
  // Check for Amazon tracking pattern (TBA numbers) - for non-order emails
  const amazonMatches = text.match(/TBA\d{12,}/gi) || [];
  for (const match of amazonMatches) {
    if (!seenNumbers.has(match.toUpperCase())) {
      seenNumbers.add(match.toUpperCase());
      found.push({
        trackingNumber: match.toUpperCase(),
        carrier: 'amazon',
        emailSubject: subject,
        emailDate: date,
      });
    }
  }
  
  // STEP 1: Extract tracking numbers from carrier tracking URLs (most reliable)
  // These URLs contain the actual tracking number and tell us which carrier
  
  // UPS tracking URLs - extract tracking number from ups.com links
  // Common URL formats:
  // https://www.ups.com/track?tracknum=1Z14R9671293405710&loc=en_US
  // https://www.ups.com/track?loc=en_US&tracknum=1Z14R9671293405710
  const upsUrlPatterns = [
    // Match tracknum= parameter with 1Z prefix (18 chars total)
    /ups\.com[^"'\s]*[?&]tracknum=(1Z[A-Z0-9]{16})/gi,
    // Match trackingnumber= parameter
    /ups\.com[^"'\s]*[?&]trackingnumber=(1Z[A-Z0-9]{16})/gi,
    // Match inquiryNumber1= parameter
    /ups\.com[^"'\s]*[?&]inquiryNumber1=(1Z[A-Z0-9]{16})/gi,
  ];
  
  for (const pattern of upsUrlPatterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const trackingNum = match[1].toUpperCase();
      console.log(`[email] UPS URL match found: ${trackingNum}`);
      if (!seenNumbers.has(trackingNum)) {
        seenNumbers.add(trackingNum);
        found.push({
          trackingNumber: trackingNum,
          carrier: 'ups',
          emailSubject: subject,
          emailDate: date,
        });
        console.log(`[email] Found UPS tracking from URL: ${trackingNum}`);
      }
    }
  }
  
  // FedEx tracking URLs - multiple formats
  // All FedEx candidates require API validation since URLs can contain case IDs, ticket numbers, etc.
  // Note: Some URLs have HTML-encoded equals signs (&#x3D; or &#61; instead of =)
  const fedexUrlPatterns = [
    /fedex\.com[^"'\s]*(?:tracknumbers?|tracking_ids?|trknbr)(?:=|&#x3D;|&#61;)(\d{12,22})/gi,
    /fedex\.com\/fedextrack[^"'\s]*[?&](?:tracknumbers?|trknbr)(?:=|&#x3D;|&#61;)(\d{12,22})/gi,
    // Match any fedex.com URL containing a tracking number in the path or query
    /fedex\.com[^"'\s]*[\/=](\d{12,15})\b/gi,
    /fedex\.com[^"'\s]*[\/=](\d{20,22})\b/gi,
  ];
  
  for (const pattern of fedexUrlPatterns) {
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const trackingNum = match[1];
      if (!seenNumbers.has(trackingNum)) {
        seenNumbers.add(trackingNum);
        found.push({
          trackingNumber: trackingNum,
          carrier: 'fedex',
          emailSubject: subject,
          emailDate: date,
          needsValidation: true,
        } as ExtractedPackage & { needsValidation?: boolean });
        console.log(`[email] Found FedEx candidate from URL (needs validation): ${trackingNum}`);
      }
    }
  }
  
  // Look for FedEx tracking numbers near the word "FedEx" in plain text
  // FedEx Ground/Home: 12-15 digits, FedEx Express: 12 digits or starts with 96 (22 digits)
  // These all require API validation since 12-15 digit numbers could be phone numbers, order IDs, etc.
  const fedexContextPattern = /fedex[^0-9]{0,50}(\d{12,15})\b/gi;
  let fedexMatch;
  while ((fedexMatch = fedexContextPattern.exec(text)) !== null) {
    const trackingNum = fedexMatch[1];
    if (!seenNumbers.has(trackingNum)) {
      seenNumbers.add(trackingNum);
      found.push({
        trackingNumber: trackingNum,
        carrier: 'fedex',
        emailSubject: subject,
        emailDate: date,
        needsValidation: true,
      } as ExtractedPackage & { needsValidation?: boolean });
      console.log(`[email] Found FedEx candidate from context (needs validation): ${trackingNum}`);
    }
  }
  
  // Also check for number followed by "(FedEx)" pattern
  const fedexLabelPattern = /(\d{12,15})\s*\(?fedex\)?/gi;
  while ((fedexMatch = fedexLabelPattern.exec(text)) !== null) {
    const trackingNum = fedexMatch[1];
    if (!seenNumbers.has(trackingNum)) {
      seenNumbers.add(trackingNum);
      found.push({
        trackingNumber: trackingNum,
        carrier: 'fedex',
        emailSubject: subject,
        emailDate: date,
        needsValidation: true,
      } as ExtractedPackage & { needsValidation?: boolean });
      console.log(`[email] Found FedEx candidate with label (needs validation): ${trackingNum}`);
    }
  }
  
  // Look for anchor tags with tracking numbers that have FedEx nearby
  // Pattern: <a href="...">TRACKING_NUMBER</a> ... (FedEx)
  // or: FedEx ... <a href="...">TRACKING_NUMBER</a>
  const anchorPattern = /<a[^>]*>(\d{12,15})<\/a>/gi;
  let anchorMatch;
  while ((anchorMatch = anchorPattern.exec(text)) !== null) {
    const trackingNum = anchorMatch[1];
    const matchIndex = anchorMatch.index;
    // Check if "FedEx" appears within 100 characters before or after
    const contextStart = Math.max(0, matchIndex - 100);
    const contextEnd = Math.min(text.length, matchIndex + anchorMatch[0].length + 100);
    const context = text.substring(contextStart, contextEnd).toLowerCase();
    
    if (context.includes('fedex') && !seenNumbers.has(trackingNum)) {
      seenNumbers.add(trackingNum);
      found.push({
        trackingNumber: trackingNum,
        carrier: 'fedex',
        emailSubject: subject,
        emailDate: date,
        needsValidation: true,
      } as ExtractedPackage & { needsValidation?: boolean });
      console.log(`[email] Found FedEx candidate from anchor (needs validation): ${trackingNum}`);
    }
  }
  
  // Look for tracking numbers in href attributes pointing to tracking sites
  const hrefTrackingPattern = /href="[^"]*(?:track|trk)[^"]*[\/=](\d{12,15})[^"]*"/gi;
  while ((anchorMatch = hrefTrackingPattern.exec(text)) !== null) {
    const trackingNum = anchorMatch[1];
    const matchIndex = anchorMatch.index;
    // Check if "FedEx" appears within 200 characters before or after
    const contextStart = Math.max(0, matchIndex - 200);
    const contextEnd = Math.min(text.length, matchIndex + anchorMatch[0].length + 200);
    const context = text.substring(contextStart, contextEnd).toLowerCase();
    
    if (context.includes('fedex') && !seenNumbers.has(trackingNum)) {
      seenNumbers.add(trackingNum);
      found.push({
        trackingNumber: trackingNum,
        carrier: 'fedex',
        emailSubject: subject,
        emailDate: date,
        needsValidation: true,
      } as ExtractedPackage & { needsValidation?: boolean });
      console.log(`[email] Found FedEx candidate from href (needs validation): ${trackingNum}`);
    }
  }
  
  // STEP 2: Extract UPS tracking numbers - 1Z pattern is very specific, trust it directly
  // UPS format: 1Z followed by 16 alphanumeric characters (18 total)
  // This format is unique to UPS so we can add without API validation
  const upsMatches = text.match(/\b1Z[A-Z0-9]{16}\b/gi) || [];
  for (const match of upsMatches) {
    const trackingNum = match.toUpperCase();
    if (!seenNumbers.has(trackingNum)) {
      seenNumbers.add(trackingNum);
      found.push({
        trackingNumber: trackingNum,
        carrier: 'ups',
        emailSubject: subject,
        emailDate: date,
      });
      console.log(`[email] Found UPS tracking number: ${trackingNum}`);
    }
  }
  
  // STEP 3: Extract potential tracking numbers that need validation
  // These are numbers that could be tracking numbers but need API verification
  const candidatesForValidation: Array<{number: string, carrier: 'ups' | 'fedex' | 'unknown'}> = [];
  
  // FedEx patterns - various formats
  // Only match numbers that appear near "tracking" context to avoid order numbers
  const cleanText = stripHtml(text);
  
  // Look for numbers explicitly labeled as tracking numbers
  const trackingLabelPattern = /tracking\s*(?:number|#|no\.?|id)?[:\s]+(\d{12,22})/gi;
  let match;
  while ((match = trackingLabelPattern.exec(cleanText)) !== null) {
    const num = match[1];
    if (!seenNumbers.has(num)) {
      // Could be FedEx or needs validation
      candidatesForValidation.push({ number: num, carrier: 'unknown' });
      console.log(`[email] Found labeled tracking candidate: ${num}`);
    }
  }
  
  // FedEx Express (very specific - safe to add without validation)
  const fedexExpressMatches = text.match(/\b96\d{20}\b/g) || [];
  for (const num of fedexExpressMatches) {
    if (!seenNumbers.has(num)) {
      seenNumbers.add(num);
      found.push({
        trackingNumber: num,
        carrier: 'fedex',
        emailSubject: subject,
        emailDate: date,
      });
      console.log(`[email] Found FedEx Express: ${num}`);
    }
  }
  
  // Add candidates that need validation - they'll be validated in scanEmailsForPackages
  for (const candidate of candidatesForValidation) {
    if (!seenNumbers.has(candidate.number)) {
      seenNumbers.add(candidate.number);
      found.push({
        trackingNumber: candidate.number,
        carrier: candidate.carrier === 'unknown' ? 'fedex' : candidate.carrier, // Default to fedex, will be validated
        emailSubject: subject,
        emailDate: date,
        needsValidation: true, // Flag for validation
      } as ExtractedPackage & { needsValidation?: boolean });
    }
  }
  
  // Check for USPS
  const uspsMatches = text.match(/\b(94\d{18,20}|92\d{18,20}|[A-Z]{2}\d{9}US)\b/gi) || [];
  for (const num of uspsMatches) {
    if (!seenNumbers.has(num.toUpperCase())) {
      seenNumbers.add(num.toUpperCase());
      found.push({
        trackingNumber: num.toUpperCase(),
        carrier: 'usps',
        emailSubject: subject,
        emailDate: date,
      });
    }
  }
  
  // For Home Depot emails, try to extract item name and Job/PO Number
  if (fromAddress && isHomeDepotEmail(fromAddress)) {
    console.log(`[email] Processing Home Depot email: "${subject}"`);
    const source = homeDepotContent || text;
    // Extract Job/PO Number once for all packages in this email
    const jobPoNumber = parseHomeDepotJobPO(source);
    
    for (const pkg of found) {
      // Mark as Home Depot package for auto-labeling
      pkg.isHomeDepot = true;
      
      if (!pkg.itemName) {
        const itemName = parseHomeDepotItemName(source, pkg.trackingNumber);
        if (itemName) {
          pkg.itemName = itemName;
          console.log(`[email] Home Depot package ${pkg.trackingNumber} assigned item name: "${itemName}"`);
        } else {
          // Fallback: use "Home Depot Package" as default name
          pkg.itemName = 'Home Depot Package';
          console.log(`[email] Home Depot package ${pkg.trackingNumber} using default name`);
        }
      }
      // Add Job/PO Number to package
      if (jobPoNumber && !pkg.poNumber) {
        pkg.poNumber = jobPoNumber;
        console.log(`[email] Home Depot package ${pkg.trackingNumber} assigned Job/PO: "${jobPoNumber}"`);
      }
    }
  }
  
  // A readable department can describe contents. A numeric prefix and SKU cannot.
  if (isSnapOneEmail(text)) {
    console.log(`[email] Processing Snap One email: "${subject}"`);
    const department = extractSnapOneDepartment(text);
    const snapOnePO = extractSnapOnePO(text);
    const snapOneRef = extractSnapOneReference(text);
    
    for (const pkg of found) {
      // Mark as Snap One package for auto-labeling as "Snap AV"
      pkg.isSnapOne = true;
      
      if (department && !codeOnly(department) && !pkg.itemName) {
        pkg.itemName = department;
        console.log(`[email] Snap One package ${pkg.trackingNumber} named: "${department}"`);
      }
      
      // Add PO number (prefer Purchase order, fallback to Reference)
      if (!pkg.poNumber) {
        if (snapOnePO) {
          pkg.poNumber = snapOnePO;
          console.log(`[email] Snap One package ${pkg.trackingNumber} PO: "${snapOnePO}"`);
        } else if (snapOneRef) {
          pkg.poNumber = snapOneRef;
          console.log(`[email] Snap One package ${pkg.trackingNumber} PO (from Reference): "${snapOneRef}"`);
        }
      }
    }
  }
  
  // For ADI Global emails, extract tracking numbers with item names and PO
  if (fromAddress && isADIEmail(fromAddress, subject)) {
    console.log(`[email] Processing ADI Global email: "${subject}"`);
    const adiPO = extractADIPONumber(subject, text);
    const adiTrackingResults = extractADITrackingNumbers(text, subject);
    
    if (adiTrackingResults.length > 0) {
      // ADI emails have their own tracking number extraction with item name association
      // Clear out any generic matches and use ADI-specific ones
      const adiTrackingNums = new Set(adiTrackingResults.map(r => r.trackingNumber));
      
      // Update existing found packages that match ADI tracking numbers
      for (const pkg of found) {
        const upperTracking = pkg.trackingNumber.toUpperCase();
        if (adiTrackingNums.has(upperTracking)) {
          pkg.isADI = true;
          pkg.carrier = 'ups';
          if (adiPO && !pkg.poNumber) {
            pkg.poNumber = adiPO;
          }
          // Find matching ADI result for item name
          const adiResult = adiTrackingResults.find(r => r.trackingNumber === upperTracking);
          if (adiResult?.itemName && !pkg.itemName) {
            pkg.itemName = adiResult.itemName;
          }
          adiTrackingNums.delete(upperTracking);
        }
      }
      
      // Add any ADI tracking numbers not already in found
      for (const adiResult of adiTrackingResults) {
        if (adiTrackingNums.has(adiResult.trackingNumber) && !seenNumbers.has(adiResult.trackingNumber)) {
          seenNumbers.add(adiResult.trackingNumber);
          found.push({
            trackingNumber: adiResult.trackingNumber,
            carrier: 'ups',
            emailSubject: subject,
            emailDate: date,
            itemName: adiResult.itemName,
            poNumber: adiPO,
            isADI: true,
          });
        }
      }
    }
  }

  const genericItemName = extractGenericShipmentItemNames(text);
  if (genericItemName && !codeOnly(genericItemName)) {
    for (const pkg of found) {
      if (!pkg.itemName) {
        pkg.itemName = genericItemName;
        console.log(`[email] Generic item context for ${pkg.trackingNumber}: "${genericItemName}"`);
      }
    }
  }
  
  return found;
}

function decodeBase64(data: string): string {
  try {
    const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(base64, 'base64').toString('utf-8');
  } catch {
    return '';
  }
}

export function extractTextFromPart(part: any): string {
  let text = '';
  
  if (part.body?.data) {
    text += decodeBase64(part.body.data);
  }
  
  if (part.parts) {
    for (const subPart of part.parts) {
      text += extractTextFromPart(subPart);
    }
  }
  
  return text;
}

function extractHtmlFromPart(part: any): string | undefined {
  if (!part) return undefined;
  if (part.mimeType?.toLowerCase() === 'text/html' && part.body?.data) {
    return decodeBase64(part.body.data);
  }
  for (const child of part.parts || []) {
    const html = extractHtmlFromPart(child);
    if (html) return html;
  }
  return undefined;
}

type GmailMessageRef = { id?: string | null; threadId?: string | null };

async function mergeOriginCandidateMessages(
  gmail: any,
  thirtyDaysAgo: number,
  messages: GmailMessageRef[],
): Promise<Set<string | null | undefined>> {
  // The broad query is capped, so search the vendor domain independently.
  const originQuery = `in:anywhere after:${thirtyDaysAgo} from:originacoustics.com`;
  const originResponse = await gmail.users.messages.list({
    userId: 'me',
    q: originQuery,
    maxResults: 100,
    includeSpamTrash: true,
  });

  const originMessages: GmailMessageRef[] = originResponse.data.messages || [];
  console.log(`[email] Found ${originMessages.length} Origin Acoustics emails`);

  const existingIds = new Set(messages.map(message => message.id));
  for (const originMessage of originMessages) {
    if (!existingIds.has(originMessage.id)) {
      messages.push(originMessage);
      existingIds.add(originMessage.id);
      console.log(`[email] Added Origin Acoustics email not in main search: ${originMessage.id}`);
    }
  }

  return existingIds;
}

async function mergeBhPhotoCandidateMessages(
  gmail: any,
  thirtyDaysAgo: number,
  messages: GmailMessageRef[],
  existingIds: Set<string | null | undefined>,
): Promise<void> {
  // B&H uses both bhphoto.com and bhphotovideo.com. Search independently
  // because the broad shipping query is capped at 100 recent messages.
  const bhQuery = `in:anywhere after:${thirtyDaysAgo} {from:bhphoto.com from:bhphotovideo.com}`;
  let pageToken: string | undefined;
  let foundCount = 0;

  do {
    const response = await gmail.users.messages.list({
      userId: 'me',
      q: bhQuery,
      maxResults: 100,
      includeSpamTrash: true,
      pageToken,
    });

    const bhMessages: GmailMessageRef[] = response.data.messages || [];
    foundCount += bhMessages.length;

    for (const message of bhMessages) {
      if (!existingIds.has(message.id)) {
        messages.push(message);
        existingIds.add(message.id);
        console.log(`[email] Added B&H Photo email not in main search: ${message.id}`);
      }
    }

    pageToken = response.data.nextPageToken || undefined;
  } while (pageToken);

  console.log(`[email] Found ${foundCount} B&H Photo emails`);
}

export async function scanEmailsForPackages(user: User, setPhase: (phase: string) => void = () => {}, deadlineMs = SCAN_DEADLINE_MS, onOrder?: (mail: OrderMessage) => void, locate?: (text: string) => DeliveryLocation | undefined): Promise<{ packages: ExtractedPackage[], receipts: MailResult[], cancelledOrders: Set<string>, newTokens: { accessToken: string; expiry: Date } | null }> {
  const stopFetchingAt = Date.now() + Math.max(0, deadlineMs - 60_000);
  const receipts: MailResult[] = [];
  const scanSignal = AbortSignal.timeout(deadlineMs);
  setPhase('email-auth');
  const client = await getGmailClientForUser(user, scanSignal);
  const gmail = client.gmail;
  const packages: ExtractedPackage[] = [];
  const seenTrackingNumbers = new Set<string>();
  const cancelledOrders = new Set<string>(); // Track cancelled Amazon orders
  
  const thirtyDaysAgo = Math.floor((Date.now() - 30 * 24 * 60 * 60 * 1000) / 1000);
  
  // Query for Amazon order emails, carrier emails, and retailer shipping notifications
  // Also searches for any email mentioning shipping/tracking keywords
  // in:anywhere ensures we search all folders including archives, sent, etc.
  const query = `in:anywhere after:${thirtyDaysAgo} (
    from:auto-confirm@amazon.com OR 
    from:shipment-tracking@amazon.com OR 
    from:order-update@amazon.com OR
    subject:"return label" OR
    subject:"your return" OR
    subject:RMA OR
    subject:shipped OR 
    subject:delivered OR
    subject:"your package" OR
    subject:"on its way" OR
    subject:"ready for shipment" OR
    "has been delivered" OR
    "out for delivery" OR
    "track package" OR
    "track shipment" OR
    "tracking information" OR
    subject:"in transit" OR
    subject:"on the way" OR
    "track your package" OR
    "track your shipment" OR
    "track your order" OR
    "tracking number" OR
    "your order has shipped" OR
    from:ui.com OR
    from:ubnt.com OR
    subject:shipping OR
    subject:shipment OR
    subject:tracking OR 
    subject:delivery OR
    subject:"has shipped" OR
    subject:"is on its way" OR
    subject:"order confirmation" OR
    subject:"your order" OR
    subject:"track your" OR
    subject:"out for delivery" OR
    FedEx OR
    fedex.com OR
    from:fedex.com OR 
    from:ups.com OR 
    from:usps.com OR 
    from:dhl.com OR
    from:bestbuy.com OR
    from:emailinfo.bestbuy.com OR
    from:newegg.com OR
    from:walmart.com OR
    from:target.com OR
    from:homedepot.com OR
    from:lowes.com OR
    from:bhphotovideo.com OR
    from:snapav.com OR
    from:adorama.com OR
    from:crutchfield.com OR
    from:monoprice.com OR
    from:projectorscreen.com OR
    from:parts-express.com OR
    from:autonomic-controls.com OR
    from:billing@originacoustics.com OR
    from:originacoustics.com OR
    "origin acoustics" OR
    from:no-reply@adiglobal.com
  )`;
  
  try {
    setPhase('email-list');
    let pageToken: string | undefined;
    const pages = new Set<string>();
    do {
      const response = await gmail.users.messages.list({
        userId: 'me', q: query, maxResults: 500, includeSpamTrash: true, pageToken,
      });
      const ids = (response.data.messages || []).map((m:GmailMessageRef) => m.id).filter(Boolean);
      await queueMail(user, ids);
      pageToken = response.data.nextPageToken || undefined;
      if (pageToken && pages.has(pageToken)) throw new Error('Gmail repeated a page');
      if (pageToken) pages.add(pageToken);
    } while (pageToken);
    const extras: GmailMessageRef[] = [];
    const existingIds = await mergeOriginCandidateMessages(gmail, thirtyDaysAgo, extras);
    setPhase('email-amazon-list');
    await mergeAmazonCandidateMessages(gmail, thirtyDaysAgo, extras, existingIds);
    setPhase('email-vendor-list');
    await mergeBhPhotoCandidateMessages(gmail, thirtyDaysAgo, extras, existingIds);
    await queueMail(user, extras.flatMap(m=>m.id ? [m.id] : []));

    const { messages } = await mailBatch(user);
    for (const messageRef of messages) {
      scanSignal.throwIfAborted();
      if (receipts.length && Date.now() >= stopFetchingAt) break;
      const receipt:MailResult={id:messageRef.id, source:'Shipping email', receivedAt:new Date(), state:'done'};
      receipts.push(receipt);
      try {
        setPhase('email-message-fetch');
        const message = await gmail.users.messages.get({
          userId: 'me',
          id: messageRef.id!,
          format: 'full',
        });
        
        setPhase('email-message-parse');
        const headers = message.data.payload?.headers || [];
        const subject = headers.find((h: any) => h.name?.toLowerCase() === 'subject')?.value || '';
        const fromHeader = headers.find((h: any) => h.name?.toLowerCase() === 'from')?.value || '';
        const dateHeader = headers.find((h: any) => h.name?.toLowerCase() === 'date')?.value;
        const timestamp = Number(message.data.internalDate) || Date.parse(dateHeader || '');
        const emailDate = new Date(Number.isFinite(timestamp) ? timestamp : Date.now());
        receipt.receivedAt = emailDate;
        // Company rules auto-file some vendor receipts in Trash. Never act on spam or outbound mail.
        if (message.data.labelIds?.some((v:string) => ['SPAM','SENT','DRAFT'].includes(v))) continue;
        
        const bodyText = extractTextFromPart(message.data.payload);
        const fullText = `${subject}\n${bodyText}`;

        if (isFreightQuote(subject)) continue;
        const amazonMail = isAmazonOrderEmail(fromHeader);
        const returning = isReturnMail(subject);
        receipt.isReturn = returning;
        if (amazonMail) receipt.title = bestAmazonItemName(subject, bodyText) ?? undefined;
        const auth = headers.find((h:any)=>h.name?.toLowerCase()==='authentication-results')?.value || '';
        if (isAmazonOrderEmail(fromHeader) && (!authenticated(auth, 'amazon.com') ||
            headers.filter((h:any) => h.name?.toLowerCase() === 'from').length !== 1)) {
          receipt.source = 'Amazon';
          receipt.state = 'validation';
          continue;
        }

        // Ledger autofill only sees order candidates already read by this scan.
        if (onOrder && messageRef.id && !message.data.labelIds?.some((v: string) => ['SPAM','TRASH','DRAFT','SENT'].includes(v))) {
          onOrder({id:messageRef.id, from:fromHeader, subject, date:emailDate, body:bodyText});
        }

        const evidence = shippingEvidence({from:fromHeader,subject,body:bodyText,auth});
        const domain = /@([a-z0-9.-]+\.[a-z]{2,})>?$/i.exec(fromHeader.trim())?.[1];
        receipt.source = evidence.unifi ? 'UniFi' : domain?.toLowerCase().slice(0,90) || 'Shipping email';
        receipt.order = evidence.order;
        // Never run the broad inbound number parser on a return. A return label
        // can contain the original order's tracking number and a different RMA.
        if (returning) {
          if (/\b(?:label|tracking|shipped|shipment|on its way|drop[- ]?off|rma|return (?:for|of))\b/i.test(subject)) {
            receipt.source = amazonMail ? 'Amazon' : receipt.source;
            const product = subject.match(/\breturn (?:label )?(?:for|of)\s+(.+)$/i)?.[1];
            receipt.title = cleanItemTitle(product) ?? receipt.title ?? cleanItemTitle(extractGenericShipmentItemNames(bodyText));
            receipt.state = 'missing';
          }
          continue;
        }
        if (evidence.unifi && !evidence.actionable) continue;
        const deliveryLocation = locate?.(bodyText);
        if (evidence.unifi) receipt.title = uniFiItems(bodyText);
        if (evidence.actionable) receipt.state = evidence.unifi ? 'portal' : 'missing';

        // ===== Origin Acoustics Fulfillment and Invoice Processing =====
        // Sales fulfillment notices contain one or more FedEx numbers directly in the body.
        if (isOriginAcousticsFulfillmentEmail(fromHeader, subject, bodyText)) {
          const trackingNumbers = extractOriginFulfillmentTrackingNumbers(fullText);
          const poNumber = extractOriginFulfillmentPO(fullText);
          console.log(`[email] Origin Acoustics fulfillment: Found ${trackingNumbers.length} tracking numbers`);

          for (const trackingNum of trackingNumbers) {
            if (!seenTrackingNumbers.has(trackingNum)) {
              seenTrackingNumbers.add(trackingNum);
              packages.push({
                trackingNumber: trackingNum,
                carrier: 'fedex',
                emailSubject: subject,
                emailDate,
                deliveryLocation,
                itemName: 'Origin Acoustics Package',
                poNumber,
                isOriginAcoustics: true,
              });
              console.log(`[email] Origin Acoustics fulfillment: Added FedEx ${trackingNum}`);
            }
          }

          if (trackingNumbers.length > 0) {
            receipt.state = 'done';
            continue;
          }
        }

        // Check if this is an Origin Acoustics invoice email with PDF attachment
        if (isOriginAcousticsEmail(fromHeader, subject, bodyText)) {
          console.log(`[email] ORIGIN MATCHED: "${subject}"`);
          
          // Find PDF attachment(s) in the email
          const pdfAttachments: Array<{ filename: string; attachmentId: string }> = [];
          
          const findPDFAttachments = (part: any): void => {
            if (part.filename && part.filename.toLowerCase().endsWith('.pdf') && part.body?.attachmentId) {
              pdfAttachments.push({
                filename: part.filename,
                attachmentId: part.body.attachmentId,
              });
            }
            if (part.parts) {
              for (const subPart of part.parts) {
                findPDFAttachments(subPart);
              }
            }
          };
          findPDFAttachments(message.data.payload);
          
          if (pdfAttachments.length === 0) {
            console.log(`[email] Origin Acoustics: No PDF attachment found`);
          } else {
            // Process each PDF (usually just one invoice per email)
            for (const pdfAtt of pdfAttachments) {
              console.log(`[email] Origin Acoustics: Processing PDF "${pdfAtt.filename}"`);
              
              setPhase('email-attachment-fetch');
              const pdfBuffer = await downloadPDFAttachment(gmail, messageRef.id!, pdfAtt.attachmentId);
              if (!pdfBuffer) {
                receipt.state = 'error';
                console.log(`[email] Origin Acoustics: Failed to download PDF "${pdfAtt.filename}"`);
                continue;
              }
              
              setPhase('email-pdf-parse');
              const parseResult = await parseOriginAcousticsPDF(pdfBuffer);
              
              if (!parseResult.success) {
                receipt.state = 'error';
                console.log(`[email] Origin Acoustics: Parse failed - ${parseResult.error}`);
                continue;
              }
              
              console.log(`[email] Origin Acoustics: Found PO=${parseResult.poNumber}, ${parseResult.trackingNumbers.length} tracking numbers`);
              
              // Create ExtractedPackage entries for each FedEx tracking number
              if (parseResult.trackingNumbers.length && receipt.state !== 'error') receipt.state = 'done';
              for (const trackingNum of parseResult.trackingNumbers) {
                if (!seenTrackingNumbers.has(trackingNum)) {
                  seenTrackingNumbers.add(trackingNum);
                  packages.push({
                    trackingNumber: trackingNum,
                    carrier: 'fedex',
                    emailSubject: subject,
                    emailDate: emailDate,
                    deliveryLocation,
                    itemName: 'Origin Acoustics Package',
                    poNumber: parseResult.poNumber,
                    isOriginAcoustics: true,
                  });
                  console.log(`[email] Origin Acoustics: Added FedEx ${trackingNum}`);
                }
              }
            }
          }
          
          if (receipt.state === 'done' || receipt.state === 'error') continue;
        }
        // ===== End Origin Acoustics Processing =====
        
        // Do not feed vendor portal IDs or redirect tokens to broad numeric patterns.
        // Ignore tracking-looking tokens inside arbitrary redirect URLs. Dedicated
        // vendor parsers still need their original HTML for product names and PO fields.
        const vendorHtml = isAmazonOrderEmail(fromHeader) || isBhPhotoEmail(fromHeader) || isHomeDepotEmail(fromHeader);
        const parseText = vendorHtml ? fullText : fullText.replace(/https?:\/\/[^\s"'<>]+/gi, ' ');
        const extracted: ExtractedPackage[] = evidence.unifi ? [] : extractTrackingNumbers(parseText, subject, fromHeader, emailDate,
          isHomeDepotEmail(fromHeader) ? extractHtmlFromPart(message.data.payload) : undefined);
        
        if (isAmazonOrderEmail(fromHeader)) {
          const amazon = extracted[0];
          if (amazon) amazon.deliveryLocation = deliveryLocation;
          receipt.source = 'Amazon';
          receipt.order = amazon?.amazonOrderRef ?? fullText.match(/\b\d{3}-\d{7}-\d{7}\b/)?.[0];
          receipt.shipment = amazon?.amazonShipmentHash;
          receipt.box = amazon?.amazonPackageRef;
          if (amazon && amazon.trackingNumber !== receipt.order) receipt.tracking = amazon.trackingNumber;
          receipt.title = cleanItemTitle(amazon?.itemName, receipt) ?? receipt.title;
          if (!amazon || (amazon.status !== 'ordered' && !amazon.amazonShipmentHash &&
              amazon.trackingNumber === amazon.amazonOrderRef)) {
            receipt.state = receipt.order ? 'split' : 'missing';
            continue;
          }
          // Defer grouping until reconciliation, where previously seen shipments and
          // business report box IDs are available. Preserve a receipt per message.
          receipt.state = 'done';
          amazon.amazonReceipt = receipt;
          packages.push(amazon);
          continue;
        } else {
          for (const candidate of evidence.candidates) {
            let pkg = extracted.find(p=>p.trackingNumber === candidate.trackingNumber);
            if (!pkg) {
              pkg={...candidate,emailDate,emailSubject:subject};
              extracted.push(pkg);
            }
            pkg.carrier=candidate.carrier;
            delete (pkg as ExtractedPackage & {needsValidation?:boolean}).needsValidation;
            if (evidence.status) pkg.status=evidence.status;
            if (evidence.unifi) {
              pkg.isUniFi=true;
              pkg.itemName = receipt.title;
            }
          }
        }

        // A single unambiguous ID lets review follow permanent package removals.
        if (extracted.length === 1) receipt.tracking = extracted[0].trackingNumber;
        if (receipt.state !== 'done' && !receipt.title) {
          receipt.title = cleanItemTitle(extracted[0]?.itemName, receipt) ??
            cleanItemTitle(extractGenericShipmentItemNames(bodyText), receipt);
        }
        // Status priority for Amazon orders - higher number = more progressed
        const statusPriority: Record<string, number> = {
          'ordered': 0,
          'shipped': 1,
          'out_for_delivery': 2,
          'delivered': 3,
        };
        
        for (const pkg of extracted) {
          pkg.deliveryLocation = deliveryLocation;
          pkg.itemName ??= receipt.title;
          // Check if this candidate needs API validation
          const pkgWithFlag = pkg as ExtractedPackage & { needsValidation?: boolean };
          
          if (pkgWithFlag.needsValidation) {
            // Validate against carrier APIs
            console.log(`[email] Validating candidate: ${pkg.trackingNumber}`);
            setPhase('email-carrier-validation');
            const validation = await validateTrackingNumber(pkg.trackingNumber);
            
            if (!validation) {
              console.log(`[email] Rejected invalid tracking number: ${pkg.trackingNumber}`);
              receipt.state='validation';
              continue; // Keep the source for review without treating an ambiguous ID as a package.
            }
            
            // Use the validated carrier
            pkg.carrier = validation.carrier;
            console.log(`[email] Validated as ${pkg.carrier}: ${pkg.trackingNumber}`);
          }
          
          if (receipt.state !== 'validation') receipt.state = 'done';
          // A number identifies a parcel. It does not authenticate a delivery notice.
          if (!pkg.status && /\b(?:delivered|out for delivery|delivery confirmation)\b/i.test(subject)) receipt.state = 'validation';
          if (!seenTrackingNumbers.has(pkg.trackingNumber)) {
            seenTrackingNumbers.add(pkg.trackingNumber);
            pkg.emailDate = emailDate;
            packages.push(pkg);
            console.log(`[email] Found ${pkg.carrier} package: ${pkg.trackingNumber} (status: ${pkg.status || 'unknown'})`);
          } else {
            // For Amazon orders, we may get multiple emails - keep the most progressed status
            const existing = packages.find(p => p.trackingNumber === pkg.trackingNumber);
            if (existing) {
              existing.deliveryLocation ??= deliveryLocation;
              if (pkg.isHomeDepot) existing.isHomeDepot = true;
              if (pkg.isUniFi) existing.isUniFi = true;
              // Merge item name whenever the new email has a better-quality name
              if (pkg.isHomeDepot
                ? shouldUpgradeHomeDepotName(existing.itemName, pkg.itemName)
                : !existing.isHomeDepot && !!pkg.itemName && amazonNameRank(pkg.itemName) > amazonNameRank(existing.itemName)) {
                existing.itemName = pkg.itemName;
                console.log(`[email] Updated ${pkg.trackingNumber} name to: "${pkg.itemName}"`);
              }
              
              // Always merge PO number if found and not already set
              if (pkg.poNumber && (pkg.isHomeDepot || !existing.isHomeDepot) &&
                  (!existing.poNumber || (pkg.isHomeDepot && isDirtyHomeDepotPO(existing.poNumber)))) {
                existing.poNumber = pkg.poNumber;
                console.log(`[email] Updated ${pkg.trackingNumber} PO to: "${pkg.poNumber}"`);
              }
              
              // Update status only if new status is more progressed
              if (pkg.status) {
                const existingPriority = statusPriority[existing.status || 'ordered'] || 0;
                const newPriority = statusPriority[pkg.status] || 0;
                
                if (newPriority > existingPriority) {
                  existing.status = pkg.status;
                  existing.emailDate = pkg.emailDate;
                  existing.emailSubject = pkg.emailSubject;
                  if (pkg.estimatedDelivery) {
                    existing.estimatedDelivery = pkg.estimatedDelivery;
                  }
                  console.log(`[email] Updated ${pkg.carrier} package ${pkg.trackingNumber} to status: ${pkg.status}`);
                }
              }
            }
          }
        }
      } catch (error: any) {
        scanSignal.throwIfAborted();
        receipt.state = 'error';
        console.error('[email] Message queued for retry');
      }
    }
  } catch (error: any) {
    console.error(`[email] Error listing messages: ${error.message}`);
    throw error;
  }

  
  scanSignal.throwIfAborted();
  // Gmail lists newest first. Replay order confirmations before shipment and
  // delivery messages in this batch, retaining real timestamps and PO details.
  const stage = (p: ExtractedPackage) => !p.amazonOrderRef ? 4 :
    p.status === 'ordered' ? 0 : p.status === 'shipped' ? 1 : p.status === 'out_for_delivery' ? 2 : 3;
  packages.sort((a, b) => stage(a) - stage(b));
  return { packages, receipts, cancelledOrders, newTokens: client.newTokens };
}

export type { ExtractedPackage };

export const gmailTestHelpers = {
  mergeOriginCandidateMessages,
  mergeBhPhotoCandidateMessages,
  extractBhPhotoPackages,
  extractOriginFulfillmentPO,
  extractOriginFulfillmentTrackingNumbers,
  isOriginAcousticsFulfillmentEmail,
  extractGenericShipmentItemNames,
  extractTrackingNumbers,
  parseOriginAcousticsPDF,
};




