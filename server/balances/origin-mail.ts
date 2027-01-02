// Origin sends a separate invoice for each shipment. A sales order, item total,
// return authorization or shipping label alone is never a charge or credit.
import { createHash } from 'node:crypto';
import { parseMoneyToCents } from '@shared/balances/money';
import { localDay } from './config';
import { addDaysIso, parseLooseDate } from './parse';
import type { PartnerEntry } from './partner-ledger';
import type { PartnerMail } from './partner-mail';

export const originSearch = 'in:anywhere newer_than:90d {from:originacoustics.com from:originacoustics.net} ' +
  '{subject:invoice subject:credit subject:statement subject:receipt subject:RA subject:RMA subject:return ' +
  'subject:payment subject:remittance subject:refund subject:"cash sale"}';
export const originDocument = /^(?:Origin Acoustics\s*:{0,2}\s*(?:CU\d+\s+.{1,100}?\s+-\s+)?(?:Invoice|Credit Memo|Cash Sale|RA|RMA|Return Authorization|(?:Account )?Statement|Payment|Receipt|Remittance|Refund)\b|(?:RA|RMA|Return Authorization)\b)/i;

const digest = (s: string) => createHash('sha256').update(s.toUpperCase()).digest('hex');
const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();

function date(raw: string | undefined) {
  const value = parseLooseDate(raw);
  if (!value || !/^20\d\d-(?:0[1-9]|1[012])-(?:0[1-9]|[12]\d|3[01])$/.test(value)) return null;
  return addDaysIso(value, 0) === value ? value : null;
}

function money(raw: string | undefined) {
  if (!raw || !/^\$?(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(raw)) return null;
  const value = parseMoneyToCents(raw);
  return value !== null && Number.isSafeInteger(value) ? value : null;
}

function invoice(text: string, subject: string, messageId: string): PartnerEntry | null {
  const header = /\bInvoice #\s*(\d+) (\d{1,2}\/\d{1,2}\/\d{4})\b/i.exec(text);
  const subjectId = /\bInvoice\s*#\s*(\d+)\b/i.exec(subject)?.[1];
  const fields = /\b(CU\d+) ([\d/]+) ([\d/]+)\b/i.exec(text);
  const issueDate = date(header?.[2]);
  const dueDate = date(fields?.[3]);
  const key = header?.[1];
  const total = /\bTotal (\$[\d,.]+) Amount Due (\$[\d,.]+)(?= |$)/i.exec(text);
  const amountCents = money(total?.[1]);
  const balanceCents = money(total?.[2]);
  if (!key || key !== subjectId || [...text.matchAll(/\bInvoice #\s*(\d+)\b/gi)].some(m => m[1] !== key) ||
      !fields || !issueDate || !dueDate || dueDate < issueDate ||
      issueDate !== date(fields[2]) || dueDate !== date(/\bDue Date:\s*([\d/]+)/i.exec(text)?.[1]) ||
      amountCents === null || balanceCents === null || balanceCents > amountCents) return null;
  const number = /\bSales Order\s*#\s*(\d+)\b/i.exec(text)?.[1];
  return { kind: 'invoice', messageId, key, date: issueDate, cents: balanceCents,
    invoice: { invoiceNumber: key, issueDate, dueDate, amountCents, balanceCents, reference: number ? 'SO-' + number : null } };
}

function cashSale(text: string, subject: string, messageId: string): PartnerEntry | null {
  const id = /\bSale #\s*(\d+)\b/i.exec(text)?.[1];
  const issueDate = date(/\bDate ([\d/]+)/i.exec(text)?.[1]);
  // The NetSuite text layer puts subtotal and shipping values between the labels and amount paid.
  const amountCents = money(/\bAmount Paid (?:[\d,.]+ ){0,2}(\$[\d,.]+)(?= |$)/i.exec(text)?.[1]);
  if (!id || id !== /\bCash Sale\s*#\s*(\d+)\b/i.exec(subject)?.[1] || !issueDate || amountCents === null) return null;
  const key = 'CS-' + id;
  return { kind: 'invoice', messageId, key, date: issueDate, cents: 0,
    invoice: { invoiceNumber: key, issueDate, dueDate: null, amountCents, balanceCents: 0, reference: null } };
}

function statement(text: string, messageId: string): PartnerEntry | null {
  const issued = date(/\bStatement Acct\. No\. CU\d+ Date ([\d/]+)/i.exec(text)?.[1]);
  const due = [...text.matchAll(/\bAmount Due (\$[\d,.]+)(?= |$)/gi)].map(m => money(m[1]));
  if (!issued || due.length !== 2 || due[0] == null || due[0] !== due[1]) return null;
  // Accept only a complete, itemized statement. Multi-column layouts that do
  // not tie out need review instead of silently replacing the prior balance.
  const invoices = [];
  const ids = new Set<string>();
  const rows = /\bDate ([\d/]+) Due Date ([\d/]+) Description Invoice #(\d+) PO # .{0,120}?Orig Inv Amt ([\d,.]+) Open Inv Amt ([\d,.]+) Balance ([\d,.]+)(?= |$)/gi;
  let sum = 0;
  for (const row of text.matchAll(rows)) {
    const issueDate = date(row[1]), dueDate = date(row[2]), invoiceNumber = row[3]!;
    const amountCents = money(row[4]), balanceCents = money(row[5]);
    if (!issueDate || !dueDate || issueDate > issued || dueDate < issueDate || ids.has(invoiceNumber) ||
        amountCents === null || balanceCents === null || balanceCents > amountCents) return null;
    ids.add(invoiceNumber);
    sum += balanceCents;
    if (sum !== money(row[6])) return null;
    if (balanceCents) invoices.push({ invoiceNumber, issueDate, dueDate, amountCents, balanceCents, reference: null });
  }
  if (sum !== due[0] || !ids.size || ids.size !== (text.match(/\bInvoice #\d+/gi) ?? []).length) return null;
  return { kind: 'statement', messageId, key: 'statement:' + issued, date: issued, cents: sum, invoices, limitCents: null };
}

function parsePdf(text: string, subject: string, messageId: string): PartnerEntry | null {
  if (!/\bOrigin Acoustics\b/i.test(text)) return null;
  if (/\bCredit Memo\b/i.test(subject)) {
    const head = /\bCredit Memo #\s*(\d+) ([\d/]+)/i.exec(text);
    const issued = date(head?.[2]);
    const key = head?.[1];
    // The header also contains TOTAL. Only a negative final total posts a credit.
    const footer = text.split(/\bAccount Number\b/i)[1]?.split(/\bTotal /i).at(-1) ?? '';
    const cents = money(/^\((\$[\d,.]+)\)(?= |$)/.exec(footer)?.[1]);
    if (!key || key !== /Credit Memo\s*#\s*(\d+)\b/i.exec(subject)?.[1] || !issued || !cents) return null;
    const rmaNumber = /\bReturn Authorization #\s*(\d+)\b/i.exec(text)?.[1];
    return { kind: 'credit', key, messageId, date: issued, cents, invoiceNumbers: [], rmaNumber };
  }
  if (/\b(?:RA|RMA|Return Authorization)\b/i.test(subject)) {
    const head = /\bReturn Authorization #\s*(\d+) ([\d/]+)/i.exec(text);
    const issued = date(head?.[2]);
    const rmaNumber = head?.[1];
    if (!issued || !rmaNumber) return null;
    return { kind: 'rma', key: 'RA-' + rmaNumber, messageId, date: issued, cents: 0, invoiceNumbers: [], rmaNumber };
  }
  if (/\bStatement\b/i.test(subject)) return statement(text, messageId);
  if (/\bCash Sale\b/i.test(subject)) return cashSale(text, subject, messageId);
  if (/\bInvoice\b/i.test(subject)) return invoice(text, subject, messageId);
  return null;
}

function payment(text: string, messageId: string): PartnerEntry | null {
  if (/\b(?:pending|scheduled|declined|failed|reversed|returned|cancelled|canceled|voided|refunded|rejected|unsuccessful|not paid|not received)\b/i.test(text)) return null;
  const number = /\b(?:Receipt|Payment|Transaction) *(?:number|id|#) *:? *([\w-]{4,50})\b/i.exec(text)?.[1];
  const posted = date(/\b(?:Receipt|Payment|Transaction) date *:? *([\d/]+)/i.exec(text)?.[1]);
  const cents = money(/\b(?:Amount paid|Payment received|Total paid|Amount received) *:? *(\$[\d,.]+)(?= |$)/i.exec(text)?.[1]);
  if (!number || !/\d/.test(number) || !posted || !cents) return null;
  const invoiceNumbers = [...new Set([...text.matchAll(/\bInvoice #\s*(\d+)\b/gi)].map(m => m[1]!))];
  return { kind: 'payment', messageId, key: 'receipt:' + digest(number), date: posted, cents, invoiceNumbers };
}

export function parseOrigin(mail: PartnerMail): PartnerEntry[] {
  const subject = normalize(mail.subject);
  if (!originDocument.test(subject) || !/^[^\s@<>]+@originacoustics\.(com|net)$/i.test(mail.from)) return [];
  const receipt = /\b(?:Receipt|Payment (?:Confirmation|Received|Receipt))\b/i.test(subject);
  const expected = /\bCU\d+\b/i.exec(subject)?.[0].toUpperCase();
  const docs: PartnerEntry[] = [];
  const sources = mail.pdfs.length ? mail.pdfs : [mail.body];
  for (const source of sources) {
    const text = normalize(source);
    const customers = new Set(text.toUpperCase().match(/\bCU\d+\b/g));
    const [customer] = customers;
    const doc = receipt ? payment(subject + ' ' + text, mail.id) : mail.pdfs.length ? parsePdf(text, subject, mail.id) : null;
    if (doc && customer && customers.size === 1 && (!expected || customer === expected)) {
      docs.push({ ...doc, account: digest(customer) });
    }
  }
  if (docs.length < sources.length) {
    docs.push({ kind: 'review', messageId: mail.id, date: localDay(new Date(mail.date)), key: 'review:' + mail.id, cents: 0,
      reason: 'An Origin Acoustics document needs review. No amount was posted for the unreadable document.' });
  }
  return docs;
}
