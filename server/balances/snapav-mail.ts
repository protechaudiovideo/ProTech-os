// SnapAV.com is billed as Snap One. Partner Store and ADI also use these
// domains, so require matching document, sender and account evidence.
import { createHash } from 'node:crypto';
import type { SiteInvoice } from '@shared/balances/types';
import { parseMoneyToCents } from '@shared/balances/money';
import { addDaysIso, parseLooseDate } from './parse';
import type { PartnerEntry } from './partner-ledger';
import type { PartnerMail } from './partner-mail';

export const snapavSearch = 'in:anywhere newer_than:90d {from:snapone.com from:snapav.com from:adiglobal.com} ' +
  '{subject:"Your Snap One Invoice" subject:"Snap One Partner Account Statement" subject:"Thank You For Your Payment" subject:"Credit Memo" subject:RMA} -subject:"Snap One Partner Store"';
export const snapavDocument = /^(?:Your Snap One Invoice #\d+|Snap One Partner Account Statement - S\d+ - .+|Thank You For Your Payment|Credit Memo - S\d+ - .+ - \d+|Snap One (?:Defective )?RMA#\s*-\s*\d+)$/i;

const hash = (s: string) => createHash('sha256').update(s.toUpperCase()).digest('hex');
const clean = (s: string) => s.replace(/&nbsp;|\s+/gi, ' ').trim();

function dateOf(raw?: string) {
  const d = parseLooseDate(raw);
  if (!d || !/^20\d\d-\d{2}-\d{2}$/.test(d) || /-00\b/.test(d) || addDaysIso(d, 0) !== d) return null;
  return d;
}

function cents(raw?: string) {
  if (!raw || !/^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(raw)) return null;
  const value = parseMoneyToCents(raw);
  return value !== null && Number.isSafeInteger(value) ? value : null;
}

function statement(mail: PartnerMail, text: string, accountId: string): PartnerEntry | null {
  if (!/\bCustomer Statement\b/i.test(text) || !text.toUpperCase().includes('ACCOUNT #' + accountId)) return null;
  const date = dateOf(/\bReport Date:.{0,180}?(\d{1,2}\/\d{1,2}\/\d{4})\b/i.exec(text)?.[1]);
  const total = cents(/\bTotal (\$[\d,.]+) /i.exec(text)?.[1]);
  // pdf-parse emits the four header amounts bottom up: available, past due,
  // account balance, credit limit. Verify them against the aging table.
  const header = /Available Limit:.{0,200}?(\$[\d,.]+) \$[\d,.]+ (\$[\d,.]+) (\$[\d,.]+) Due Date Amount/i.exec(text);
  const limitCents = cents(header?.[3]);
  const available = cents(header?.[1]);
  if (!date || total === null || limitCents === null || available === null ||
      total !== cents(header?.[2]) || total + available !== limitCents) return null;
  const invoices: SiteInvoice[] = [];
  let running = 0;
  // Extracted columns are due, amount, issue, running balance (not amount).
  const pattern = /(?:RMA (\d+) )?\bIN (\d{5,12}) ([\d/]+) (\$[\d,.]+) ([\d/]+) (\$[\d,.]+)/gi;
  for (const m of text.matchAll(pattern)) {
    const invoiceNumber = 'IN ' + m[2];
    const dueDate = dateOf(m[3]);
    const amountCents = cents(m[4]);
    const issueDate = dateOf(m[5]);
    if (!dueDate || !issueDate || amountCents === null || dueDate < issueDate ||
        invoices.some(i => i.invoiceNumber === invoiceNumber)) return null;
    running += amountCents;
    if (running !== cents(m[6])) return null;
    invoices.push({ invoiceNumber, issueDate, dueDate, amountCents, balanceCents: amountCents, reference: m[1] ? 'RMA ' + m[1] : null });
  }
  if (running !== total) return null;
  return { kind: 'statement', key: 'statement:' + date, date, account: hash(accountId), messageId: mail.id, invoices, limitCents, cents: total };
}

function invoice(mail: PartnerMail, text: string, id: string): PartnerEntry | null {
  const head = /\bACCOUNT # INVOICE # DUE DATE (S\d+) (\d+) ([\d-]+)/i.exec(text);
  const terms = /\bINVOICE DATE TERMS DUE DATE (.{0,250}?)\b(\d{4}-\d\d-\d\d) (?:(AR|CC) )?(\d{4}-\d\d-\d\d)\b/i.exec(text);
  const dueDate = dateOf(head?.[3]);
  const date = dateOf(terms?.[2]);
  const total = cents(/\bTotal Due (\$[\d,.]+)/i.exec(text)?.[1]);
  if (!head || !terms || head[2] !== id || !dueDate || !date || date > dueDate || terms[4] !== dueDate || total === null) return null;
  const stub = /\bAMOUNT DUE AMOUNT PAID (S\d+) (\d+) ([\d-]+) (\$[\d,.]+)/i.exec(text);
  if (stub && (stub[1] !== head[1] || stub[2] !== id || stub[3] !== dueDate || cents(stub[4]) !== total)) return null;
  const key = 'IN ' + id;
  const rmaNumber = /\bRMA\s*#?\s*(\d{5,12})\b/i.exec(terms[1]!)?.[1];
  // Card sales still carry a printed Total Due, but are outside trade terms.
  // A replacement invoice with a dated balance remains due until credited.
  const balanceCents = terms[3]?.toUpperCase() === 'CC' ? 0 : total;
  return { kind: 'invoice', key, date, account: hash(head[1]!), messageId: mail.id, cents: balanceCents, rmaNumber,
    invoice: { invoiceNumber: key, issueDate: date, dueDate, amountCents: total, balanceCents, reference: rmaNumber ? 'RMA ' + rmaNumber : null } };
}

function credit(mail: PartnerMail, text: string, accountId: string, id: string): PartnerEntry | null {
  const heading = /^([\d/]+) Credit Memo #(\d+)\b/i.exec(text);
  const date = dateOf(heading?.[1]);
  const account = /\b(S\d+) Account:/i.exec(text)?.[1]?.toUpperCase();
  // In the extracted totals block the value immediately precedes Totals ($).
  const total = cents(/\bTOTAL CREDIT\b.{0,260}? (\$[\d,.]+) Totals \(\$\)/i.exec(text)?.[1]);
  if (!date || heading?.[2] !== id || account !== accountId || !total) return null;
  const rmaNumber = /\b(?:D|S)?RMA (\d{5,12})\b/i.exec(text)?.[1];
  return { kind: 'credit', key: 'CM ' + id, account: hash(accountId), date, cents: total, messageId: mail.id, invoiceNumbers: [], rmaNumber };
}

function payment(mail: PartnerMail): PartnerEntry | null {
  const body = clean(mail.body);
  if (/\b(?:declined|pending|failed|rejected|voided|reversed|scheduled|cancelled|canceled|returned)\b/i.test(body)) return null;
  const amount = cents(/\bWe appreciate your invoice payment of (\$[\d,]+\.\d{2})\./i.exec(body)?.[1]);
  const reference = /\bReference: ([\w-]{4,50}) Date: ([a-z]+ \d{1,2}, ?\d{4}) - \d\d?:\d\d\b/i.exec(body);
  const date = dateOf(reference?.[2]?.replace(',', ', '));
  // A receipt with applied credit needs allocation, otherwise the same memo
  // could be deducted twice. Leave it to review.
  if (!reference || !date || !amount || !/Applied Credit\(s\) - \$0(?:\.00)? Reference:/i.test(body)) return null;
  const invoiceNumbers = new Set<string>();
  let total = 0;
  for (const row of body.matchAll(/\bInvoice: IN (\d{5,12}) - Payment Amount: (\$[\d,.]+)/gi)) {
    const id = 'IN ' + row[1];
    const applied = cents(row[2]);
    if (!applied || invoiceNumbers.has(id)) return null;
    invoiceNumbers.add(id);
    total += applied;
  }
  if (total !== amount || invoiceNumbers.size !== body.match(/\bInvoice:/gi)?.length) return null;
  return { kind: 'payment', key: 'receipt:' + hash(date + ':' + reference[1]), date, cents: amount, invoiceNumbers: [...invoiceNumbers], messageId: mail.id };
}

/** The mail adapter verifies domain authentication first. Unknown templates
 * return no entries so the caller creates a review record, never a guessed sum. */
export function parseSnapav(mail: PartnerMail): PartnerEntry[] {
  const subject = clean(mail.subject);
  if (!snapavDocument.test(subject)) return [];
  const from = mail.from.toLowerCase();
  if (/^Thank You For Your Payment$/i.test(subject) && /^noreply@(?:snapone|snapav)\.com$/.test(from)) {
    const paid = payment(mail);
    return paid ? [paid] : [];
  }
  const purchase = /^Your Snap One Invoice #(\d+)$/i.exec(subject);
  const account = / - (S\d+) - /i.exec(subject)?.[1]?.toUpperCase();
  const memo = /^Credit Memo .+ - (\d+)$/i.exec(subject);
  const rmaNumber = /RMA#\s*-\s*(\d+)$/i.exec(subject)?.[1];
  const accounting = /^(?:snaponeaccounting@adiglobal\.com|accounting@snapone\.com)$/.test(from);
  const entries: PartnerEntry[] = [];
  for (const pdf of mail.pdfs) {
    const text = clean(pdf);
    let entry: PartnerEntry | null = null;
    if (purchase && /^orders@(?:snapone|snapav)\.com$/.test(from)) entry = invoice(mail, text, purchase[1]!);
    else if (memo && account && accounting) entry = credit(mail, text, account, memo[1]!);
    else if (account && accounting && /^Snap One Partner Account Statement/i.test(subject)) entry = statement(mail, text, account);
    else if (rmaNumber && /^[^\s@]+@(?:adiglobal|snapone|snapav)\.com$/.test(from)) {
      const detail = /RMA\/Call#:\s*(\d+) Account Number:\s*(S\d+) Date:\s*([\d/]+)/i.exec(text);
      const date = dateOf(detail?.[3]);
      if (detail && detail[1] === rmaNumber && date) {
        entry = { kind: 'rma', key: 'RMA ' + rmaNumber, rmaNumber, account: hash(detail[2]!), date,
          cents: 0, messageId: mail.id, invoiceNumbers: [] };
      }
    }
    if (entry) entries.push(entry);
  }
  return entries;
}
