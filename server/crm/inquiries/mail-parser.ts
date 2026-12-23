import { inquiryFacts, type InquiryFacts, type InquiryInput } from '@shared/inquiries';
import { authenticated } from '../../protrack/shipping-evidence';
import { htmlToText } from '../../purchasing/email-parse';
import { BUSINESS_MAILBOX } from '../../purchasing/ledger-mail';
import { checkNotes } from '../../service/operations';

export const wixSender = 'contact@wix-forms.com';
const wixSubject =
  /^(?:Request a Consultation \(Contact Us\)|Consultation Request|Request a Consultatio(?: 9)?|Request a Consultation) got a new submission$/i;
export type MailChannel = 'website' | 'email';
interface Part {
  mimeType?: string;
  filename?: string;
  body?: { data?: string };
  parts?: Part[];
  headers?: Array<{ name: string; value: string }>;
}
export interface Mail {
  id: string;
  internalDate: string;
  labelIds: string[];
  payload: Part;
}
export interface ParsedMessage {
  input: InquiryInput;
  hold?: string;
}

function textPart(part: Part, mime: string, depth = 0): string {
  if (part.filename || depth > 8) return '';
  if (part.mimeType?.startsWith('multipart/')) {
    for (const nested of part.parts ?? []) {
      const value = textPart(nested, mime, depth + 1);
      if (value) return value;
    }
  }
  const data = part.body?.data;
  if (!data || data.length > 256_000 || part.mimeType !== mime) return '';
  const decoded = Buffer.from(data, 'base64url').toString('utf8').replaceAll('\0', '').trim();
  return mime === 'text/html' ? htmlToText(decoded) : decoded;
}

// Attachment names may establish that plans accompanied an email. Never
// open an attachment or treat a promise to send plans as a delivery.
function includesPlans(part: Part, depth = 0): boolean {
  if (depth > 8) return false;
  if (part.filename)
    return (
      /(?:^|[ ._-])(?:floor[ _-]?)?(?:plans?|blueprints?|drawings?)(?:[ ._-]|$)/i.test(part.filename) &&
      /\.(?:pdf|dwg|dxf|rvt|jpe?g|png)$/i.test(part.filename)
    );
  return !!part.parts?.some((child) => includesPlans(child, depth + 1));
}

// Only recognize fields in the submission block. Do not interpret instructions
// or contact labels inside a visitor's free-form project description.
export function wixFacts(text: string): InquiryFacts | null {
  const sections = text.replaceAll('\r', '').split(/^[ \t]*Submission summary\s*:[ \t]*$/im);
  if (sections.length !== 2 || !/site visitor just submitted your form/i.test(sections[0])) return null;
  const lines = sections[1].split('\n');
  const fields = new Map<string, string>();
  let message = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const field =
      /^(First Name|Last Name|Email|Phone|Zip Code|How did you hear about us\?|Tell us about your project)\s*:\s*(.*)$/i.exec(
        line,
      );
    if (!field) continue;
    const key = field[1].toLowerCase();
    if (fields.has(key)) return null;
    if (key === 'tell us about your project') {
      message = [field[2], ...lines.slice(i + 1)]
        .join('\n')
        .split(
          /^[ \t]*(?:View (?:all )?submissions?|Go to inbox|Open (?:your )?(?:inbox|dashboard)|(?:<?https?:\/\/[^/\s>]*\bwix(?:site|apps|forms)?\.com\/))/im,
        )[0]
        .trim();
      break;
    }
    fields.set(key, field[2].trim());
  }
  const name = [fields.get('first name'), fields.get('last name')].filter(Boolean).join(' ');
  const email = fields.get('email');
  const phone = fields.get('phone');
  if (!name || (!email && !phone) || !message) return null;
  return {
    name,
    email: email || undefined,
    phone: phone || undefined,
    postalCode: fields.get('zip code') || undefined,
    referral: fields.get('how did you hear about us?') || undefined,
    message: message.slice(0, 12000),
  };
}

function address(value: string) {
  const raw = value.toLowerCase().trim();
  return /^(?:"[^"<>@\r\n]*"\s*|[^<>,@"\r\n]*)<([^<>,\s]+)>$/.exec(raw)?.[1] ?? raw;
}

const currentMessage = (text: string) =>
  text.split(/^\s*(?:>|On .{1,220}wrote:|---+\s*Original Message)/im)[0].trim();

// An authenticated platform can refer many unrelated people from one mailbox.
// Look for a referral notice or a customer block alongside contact fields.
// These are reasons to pause only. Never take an identity from the body.
function relayedContact(subject: string, message: string) {
  const body = message.replace(/\s+/g, ' ');
  if (!/\b(?:e-?mail(?: address)?|phone(?: number)?|mobile) *:|@[a-z0-9.-]+\.[a-z]{2,}\b/i.test(body)) return false;
  const notice =
    /\byou(?:['’]ve| have)? (?:just )?(?:received|got) (?:a|an|new) (?:[\w-]+ ){0,6}(?:inquiry|lead|referral|request)\b/i;
  const referralTitle = /^new (?:customer )?(?:lead|referral)(?:$| *[!:.–-]| from\b)/i;
  const customer =
    /\b(?:customer|client|homeowner|consumer|lead)(?:['’]s)? (?:contact )?(?:details|info(?:rmation)?|e-?mail(?: address)?|phone(?: number)?)\b(?= *:| (?:first |full )?name\b| e-?mail\b| phone\b)/i;
  return notice.test(subject) || notice.test(body) || referralTitle.test(subject) || customer.test(body);
}

export function parseMail(mail: Mail, channel: MailChannel, labelId: string | null): ParsedMessage | null {
  if (!Array.isArray(mail.labelIds) || mail.labelIds.some((k) => ['SENT', 'DRAFT', 'SPAM', 'TRASH'].includes(k)))
    return null;
  if (channel === 'email' && (!labelId || !mail.labelIds.includes(labelId))) return null;
  const base = { channel, sourceId: mail.id, receivedAt: new Date(Number(mail.internalDate)).toISOString() };
  const review = (hold: string): ParsedMessage => ({ input: { ...base, facts: {} }, hold });
  const headers = (name: string) =>
    (mail.payload.headers ?? []).filter((h) => h.name.toLowerCase() === name).map((h) => h.value.trim());
  const one = (key: string) => (headers(key).length === 1 ? headers(key)[0] : '');
  const from = address(one('from'));
  const to = address(one('to'));
  const subject = one('subject').replace(/\s+/g, ' ');
  const domain = /^[^<>\s,@]+@([a-z0-9.-]+)$/.exec(from)?.[1];
  // A form notification is never also a direct sales email, even if labeled.
  if (channel === 'email' && (from === wixSender || domain === 'protechaudiovideo.com')) return null;
  if (
    !domain ||
    !authenticated(headers('authentication-results')[0] ?? '', domain) ||
    (to !== BUSINESS_MAILBOX && address(one('delivered-to')) !== BUSINESS_MAILBOX)
  ) {
    return review('Verify the sender and recipient in Gmail.');
  }
  let facts: InquiryFacts | null;
  const plain = textPart(mail.payload, 'text/plain');
  const text = plain || textPart(mail.payload, 'text/html');
  if (channel === 'website') {
    if (from !== wixSender || !wixSubject.test(subject) || to !== BUSINESS_MAILBOX)
      return review('Check the form notification in Gmail.');
    facts = wixFacts(text);
  } else {
    if (/^(auto-replied|auto-generated)/i.test(one('auto-submitted')))
      return review('Check whether this is an automatic reply.');
    const excerpt = currentMessage(text);
    // A plain-text fallback may contain only a link to the HTML notification.
    if (
      relayedContact(subject, excerpt) ||
      (plain && relayedContact(subject, currentMessage(textPart(mail.payload, 'text/html'))))
    )
      return review('Check first. Verify the referred customer in Gmail before selecting a contact.');
    const name = /^([^<>@]+)</.exec(one('from'))?.[1].trim().replace(/^"|"$/g, '');
    facts = excerpt
      ? {
          email: from,
          name: name || undefined,
          message: [subject, excerpt].filter(Boolean).join('\n\n').slice(0, 12000),
        }
      : null;
  }
  if (facts && includesPlans(mail.payload)) facts.plansAttached = true;
  const parsed = inquiryFacts.safeParse(facts);
  if (!parsed.success) return review('Check the original in Gmail. Some fields could not be read.');
  try {
    checkNotes(...Object.values(parsed.data));
  } catch {
    return review('Open the original in Gmail. Sensitive details were withheld.');
  }
  return { input: { ...base, facts: parsed.data } };
}
