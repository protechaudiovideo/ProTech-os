// The mailbox adapter verifies origin and extracts PDF text. Persist only ledger fields,
// never attachment content, mail bodies, customer names or payment credentials.
import { createHash } from 'node:crypto';
import { parseMoneyToCents } from '@shared/balances/money';
import type { SiteId, SiteData, SiteInvoice, PortalCheck, PartnerLedgerView } from '@shared/balances/types';
import { SNAPONE_CREDIT_LIMIT_CENTS, SNAPONE_NET_DAYS, localDay } from './config';
import { addDaysIso, parseLooseDate } from './parse';
import type { PartnerMail } from './partner-mail';

type Document = {
  messageId: string;
  key: string;
  date: string;
  cents: number;
  account?: string;
  rmaNumber?: string;
};

export type PartnerEntry = Document & (
  | { kind: 'statement'; invoices: SiteInvoice[]; limitCents: number | null }
  | { kind: 'invoice'; invoice: SiteInvoice }
  | { kind: 'payment' | 'credit' | 'rma'; invoiceNumbers: string[] }
  | { kind: 'review'; reason: string }
);

export type PortalRecord = PortalCheck & {
  date: string;
  userId: string;
  account: string;
  priorPayments: string[];
};

export interface PartnerLedger {
  portalCheck?: PartnerLedgerView['portalCheck'];
  data: SiteData;
  statementDate: string | null;
  lastPaymentDate: string | null;
  warnings: string[];
  invoiceCount: number;
  paymentCount: number;
}

function calendarDate(text: string | undefined): string | null {
  const iso = parseLooseDate(text);
  return iso && /^20\d\d-\d\d-\d\d$/.test(iso) && addDaysIso(iso, 0) === iso ? iso : null;
}

function invoice(invoiceNumber: string, issueDate: string, amountCents: number, balanceCents = amountCents): SiteInvoice {
  return { invoiceNumber, issueDate, dueDate: addDaysIso(issueDate, SNAPONE_NET_DAYS), amountCents, balanceCents, reference: null };
}

const dollar = /(?:-\s*)?\$?\s*(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}(?![\d.,])/;
const slashDate = /\d{1,2}\/\d{1,2}\/\d{4}/;

function cents(raw: string | undefined) {
  const value = parseMoneyToCents(raw);
  return value !== null && Number.isSafeInteger(value) ? value : null;
}

function amount(text: string, label: RegExp) {
  const field = new RegExp(label.source + '\\s*:?\\s*(' + dollar.source + ')', 'i');
  return cents(field.exec(text)?.[1]);
}

function accountKey(text: string) {
  const account = /\bAccount number(?: Account terms Credit limit Credit available)?\s*:?\s*(S\d+)\b/i.exec(text)?.[1];
  return account ? createHash('sha256').update(account.toUpperCase()).digest('hex') : undefined;
}

function statement(text: string, messageId: string): PartnerEntry | null {
  const date = calendarDate(/Account statement \d+ of \d+ ([\d/]+) Page Date/i.exec(text)?.[1] ??
    /\bDate\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{4})\b/i.exec(text)?.[1]);
  const total = amount(text, /\bTotal balance due(?: Past due balance)?/);
  const closing = amount(text, /\bTotal account balance/);
  const account = accountKey(text);
  if (!date || !account || total === null || (closing !== null && total !== closing)) return null;
  const limitCents = amount(text, /\bCredit limit(?: Credit available S\d+ Net \d+ Days)?/);
  const invoices = new Map<string, SiteInvoice>();
  // The final column is the running account balance. Only the penultimate column
  // represents the amount owed for this invoice.
  const pattern = new RegExp(
    '(' + slashDate.source + ') (INV-\\d+) (?:[^/]{1,100}? )??(' + slashDate.source + ') (' + dollar.source + ') ' + dollar.source,
    'gi',
  );
  for (const m of text.matchAll(pattern)) {
    const issue = calendarDate(m[1]);
    const due = calendarDate(m[3]);
    const value = cents(m[4]);
    if (!issue || !due || value === null || value <= 0) continue;
    const id = m[2]!.toUpperCase();
    invoices.set(id, { ...invoice(id, issue, value), dueDate: due });
  }
  return { kind: 'statement', key: 'statement:' + date, messageId, account, date, cents: total, limitCents, invoices: [...invoices.values()] };
}

function purchase(text: string, messageId: string): PartnerEntry | null {
  const date = calendarDate(/\bInvoice date\s*:?\s*([\d/]+)/i.exec(text)?.[1]);
  const id = /\bInvoice number\s*:?\s*(INV-\d+)\b/i.exec(text)?.[1]?.toUpperCase();
  const total = amount(text, /\bInvoice total/);
  const applied = amount(text, /\bApplied payment/);
  const balance = amount(text, /\bInvoice balance/);
  const account = accountKey(text);
  if (!date || !id || !account || total === null || total < 0 || balance === null || balance < 0 || balance > total) return null;
  if (applied !== null && total - Math.abs(applied) !== balance) return null;
  const row = invoice(id, date, total, balance);
  row.dueDate = calendarDate(/\bDue date\s*:?\s*([\d/]+)/i.exec(text)?.[1]) ?? row.dueDate;
  row.reference = /\bSales order number\s*:?\s*(SO-\d+)\b/i.exec(text)?.[1]?.toUpperCase() ?? null;
  return { kind: 'invoice', key: id, messageId, account, date, cents: balance, invoice: row };
}

function credit(text: string, messageId: string): PartnerEntry | null {
  const date = calendarDate(/\bCredit memo date\s*:?\s*([\d/]+)/i.exec(text)?.[1]);
  const id = /\bCredit memo number\s*:?\s*(SCN-\d+)\b/i.exec(text)?.[1]?.toUpperCase();
  const account = accountKey(text);
  const total = amount(text, /continued business\. Total/) ?? amount(text, /\bTotal(?=\s*:?\s*-)/);
  if (!date || !id || !account || total === null || total >= 0) return null;
  const rmaNumber = /\bRMA number\s*:?\s*(RMA-\d+)\b/i.exec(text)?.[1];
  return { kind: 'credit', key: id, messageId, account, date, cents: -total, invoiceNumbers: [], rmaNumber };
}

function receipt(text: string, messageId: string): PartnerEntry | null {
  if (/\b(?:scheduled|pending|declined|voided|failed|rejected|returned|reversed|cancelled|canceled)\b/i.test(text)) return null;
  const date = calendarDate(/\b(?:Payment|Receipt|Transaction) date\s*:?\s*([\d/]+)/i.exec(text)?.[1]);
  const id = /\b(?:Receipt|Payment|Transaction|Confirmation)\s*(?:number|ID|#)\s*:?\s*([\w-]{4,50})\b/i.exec(text)?.[1];
  const paid = amount(text, /\b(?:Amount paid|Payment received|Total paid|Amount received)/);
  if (!date || !id || !/\d/.test(id) || !paid || paid < 0) return null;
  const invoiceNumbers = [...new Set(text.toUpperCase().match(/\bINV-\d+\b/g) ?? [])];
  const key = 'receipt:' + createHash('sha256').update(id.toUpperCase()).digest('hex');
  return { kind: 'payment', key, messageId, date, cents: paid, invoiceNumbers, account: accountKey(text) };
}

const normalized = (text: string) => text.replace(/\s+/g, ' ').replace(/−/g, '-').trim();

export function parsePartnerMail(mail: PartnerMail): PartnerEntry[] {
  const subject = normalized(mail.subject);
  if (/^Snap One Partner Store (?:RMA|Return)\b/i.test(subject)) {
    const text = normalized([subject, ...mail.pdfs, mail.body].join(' '));
    const refs = [...new Set([...text.matchAll(/\b(?:RMA|Return authorization)(?: number)?\s*[:#-]?\s*(?:RMA-)?(\d{4,12})\b/gi)].map(m => 'RMA-' + m[1]))];
    return refs.map(rmaNumber => ({ kind: 'rma', messageId: mail.id, key: rmaNumber, rmaNumber, cents: 0,
      date: localDay(new Date(mail.date)), invoiceNumbers: [...new Set(text.match(/\bINV-\d+\b/g) ?? [])] }));
  }
  const receiptSubject = /\bSnap One Partner Store (?:Receipt|Payment (?:confirmation|received))\b/i.test(subject);
  if (!receiptSubject && !/\bSnap One Partner Store (?:Invoice|Credit memo|Account statement)\b/i.test(subject)) return [];
  const payment = receiptSubject ? receipt(normalized(mail.body), mail.id) : null;
  const docs = mail.pdfs.flatMap(raw => {
    const text = normalized(raw);
    const entry = receiptSubject ? receipt(text, mail.id)
      : /\bCredit memo number\b/i.test(text) ? credit(text, mail.id)
      : /\bInvoice number\b/i.test(text) ? purchase(text, mail.id)
      : /\bAccount statement\b/i.test(text) ? statement(text, mail.id)
      : null;
    return entry ? [entry] : [];
  });
  if (receiptSubject) {
    if (!docs.length && payment) docs.push(payment);
    const accountId = /\bRECEIPT - (S\d+)\b/i.exec(subject)?.[1];
    if (accountId) {
      const account = accountKey('Account number ' + accountId);
      for (const entry of docs) entry.account ??= account;
    }
    if (docs.length) return docs;
  } else if (docs.length && docs.length === mail.pdfs.length) return docs;
  return [...docs, {
    messageId: mail.id, date: localDay(new Date(mail.date)), kind: 'review', key: 'review:' + mail.id, cents: 0,
    reason: receiptSubject
      ? 'A Partner Store receipt needs review. No payment was deducted for it.'
      : 'A Partner Store document could not be read. Verify the balance against the statement.',
  }];
}

function sum(rows: SiteInvoice[]) {
  return rows.reduce((amount, row) => amount + (row.balanceCents ?? 0), 0);
}

/** Rebuild in document-date order. A statement replaces all previously inferred activity.
 * Repeated deliveries and re-running the scan must not change the result. */
export function reconcilePartnerLedger(entries: PartnerEntry[], record?: PortalRecord, site: SiteId = 'snapone', opening?: { at: string; received: Map<string, string> }): PartnerLedger {
  const warnings = new Set<string>();
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date) || a.messageId.localeCompare(b.messageId));
  const anchor = sorted.findLast(e => e.kind === 'statement');
  const data: SiteData = {
    balanceDueCents: null, creditLimitCents: null, availableCreditCents: null, invoices: [], paymentMethods: [], creditMemos: [],
  };
  const empty = (reason: string): PartnerLedger => ({
    data: { ...data, creditMemos: [] }, statementDate: null, lastPaymentDate: null, warnings: [reason], invoiceCount: 0, paymentCount: 0,
  });
  if (!anchor) return empty('A readable account statement is needed to establish the starting balance.');
  if (sorted.some(e => e.kind === 'statement' && e.date === anchor.date && (e.cents !== anchor.cents || e.account !== anchor.account))) {
    return empty('Conflicting distributor statements need review before the balance can be calculated.');
  }

  // A new statement supersedes the portal comparison. A portal check documents
  // closed invoices only, and is never evidence of a specific card transaction.
  const check = record && record.statementDate === anchor.date && record.account === anchor.account ? record : undefined;
  const settled = new Set(check?.invoiceNumbers);
  // Exclude conflicting copies instead of choosing whichever Gmail returned first.
  const documents = new Map<string, PartnerEntry>();
  const conflicts = new Set<string>();
  for (const entry of sorted) {
    if (entry.kind === 'statement' || entry.kind === 'rma' || entry.date < anchor.date) continue;
    if (entry.kind === 'review') {
      warnings.add(entry.reason);
      continue;
    }
    if (entry.account && entry.account !== anchor.account) {
      warnings.add('A document for a different distributor account was excluded.');
      continue;
    }
    if (entry.kind === 'invoice' && anchor.invoices.some(i => i.invoiceNumber === entry.key)) continue;
    if (entry.date === anchor.date && !(opening && entry.kind === 'invoice' && (opening.received.get(entry.messageId) ?? '') > opening.at)) {
      warnings.add('Activity dated the same day as the statement was excluded. Check whether it was already included.');
      continue;
    }
    const copy = documents.get(entry.key);
    if (copy && (copy.date !== entry.date || copy.cents !== entry.cents || copy.kind !== entry.kind)) conflicts.add(entry.key);
    else documents.set(entry.key, entry);
  }
  if (conflicts.size) warnings.add('Conflicting copies of a distributor document were excluded. Check the vendor records.');

  const open = new Map(anchor.invoices.map(i => [i.invoiceNumber, i]));
  let complete = sum(anchor.invoices) === anchor.cents;
  if (!complete) warnings.add('The statement total is available but its invoice details could not be reconciled.');
  let balance = anchor.cents;
  let paymentCount = 0;
  let lastPaymentDate: string | null = null;
  for (const entry of documents.values()) {
    if (conflicts.has(entry.key)) continue;
    if (entry.kind === 'invoice') {
      if (entry.cents > 0) open.set(entry.key, entry.invoice);
      balance += entry.cents;
    } else if (entry.kind === 'credit') {
      balance -= entry.cents;
      data.creditMemos.push({ memoNumber: entry.key, originalCents: entry.cents, remainingCents: null });
    } else if (entry.kind === 'payment') {
      if (site !== 'snapone' && !entry.account &&
          (!entry.invoiceNumbers.length || entry.invoiceNumbers.some(id => !open.has(id)) ||
           sum(entry.invoiceNumbers.map(id => open.get(id)!)) !== entry.cents)) {
        warnings.add('An unallocated receipt needs review. No payment was deducted.');
        continue;
      }
      if (check && !check.priorPayments.includes(entry.key) &&
          (entry.date <= check.date || entry.invoiceNumbers.some(id => settled.has(id)) ||
           (!entry.invoiceNumbers.length && entry.cents === check.settledCents && entry.date.slice(0, 7) === check.cycle.slice(0, 7)))) {
        warnings.add('A receipt may overlap the portal reconciliation. No additional payment was deducted. Review it in Gmail.');
        continue;
      }
      // The invoice balance is already net of applied payments. A separate receipt
      // for that payment must not lower the account balance a second time.
      const alreadyApplied = entry.invoiceNumbers.reduce((value, id) => {
        const doc = documents.get(id);
        if (!doc || doc.kind !== 'invoice' || conflicts.has(id)) return value;
        return value + (doc.invoice.amountCents ?? doc.cents) - doc.cents;
      }, 0);
      if (alreadyApplied > 0) {
        warnings.add('A payment may already be applied on the invoice. Check the receipt before deducting it separately.');
        continue;
      }
      balance -= entry.cents;
      paymentCount++;
      lastPaymentDate = entry.date;
      const referenced = entry.invoiceNumbers.map(n => open.get(n)).filter((row): row is SiteInvoice => !!row);
      if (referenced.length === entry.invoiceNumbers.length && sum(referenced) === entry.cents) {
        for (const row of referenced) open.delete(row.invoiceNumber);
      } else {
        complete = false;
        warnings.add('Payment received. The receipt does not identify exactly which invoices were settled.');
      }
    }
    if (!Number.isSafeInteger(balance)) return empty('The Partner Store balance could not be calculated safely.');
  }
  let portalCheck: PartnerLedger['portalCheck'];
  if (check) {
    const rows = [...settled].map(id => open.get(id)).filter((row): row is SiteInvoice => !!row);
    if (rows.length !== check.invoiceNumbers.length || sum(rows) !== check.settledCents) {
      return empty('The invoice amounts changed after the portal comparison. Verify the latest statement.');
    }
    for (const id of settled) open.delete(id);
    balance -= check.settledCents;
    portalCheck = { date: check.date, count: settled.size, settledCents: check.settledCents };
  }
  if (data.creditMemos.length) warnings.add('Credit memos reduce the balance. Individual invoice amounts are shown before credits.');
  data.creditLimitCents = anchor.limitCents ?? (site === 'snapone' ? SNAPONE_CREDIT_LIMIT_CENTS : null);
  data.balanceDueCents = balance;
  data.availableCreditCents = data.creditLimitCents === null ? null : Math.max(0, data.creditLimitCents - balance);
  data.invoices = complete ? [...open.values()] : [];
  return { data, portalCheck, statementDate: anchor.date, lastPaymentDate, warnings: [...warnings], invoiceCount: data.invoices.length, paymentCount };
}
