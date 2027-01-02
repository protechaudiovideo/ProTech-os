// Stored-only reads. buildView and getSite initialize missing rows. Never load browser sessions,
// payment methods, screenshots, credentials, or provider diagnostics into the MCP response.
import { desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { SITE_IDS, SITE_NAMES, SITE_REASONS, type SiteId } from '@shared/balances/types';
import { balanceRuns as runs, balanceSites as sites } from '@shared/schema';
import { hasScope } from '../access/middleware';
import type { Db } from '../db';
import { registerTool } from '../platform/mcp';
import { partnerUsesGmail } from './config';
import { ledgerRows, MAIL_KINDS } from './mail-rows';
import { partnerSnapshot } from './partner-sync';
import { blockedInvoices } from './store';

const site = z.enum(SITE_IDS);
const cents = z.number().int().nullable().catch(null);
const date = z.iso.date().nullable().catch(null);
const invoice = z.object({
  invoiceNumber: z.string().trim().min(1).max(128),
  issueDate: date, dueDate: date, amountCents: cents, balanceCents: cents,
});
const reason = z.enum(SITE_REASONS).nullable().catch(null);

async function snapshot(db: Db, ids: readonly SiteId[], withInvoices = false) {
  // Do not relabel a legacy portal balance as an email estimate before a successful import.
  const ledgers = partnerUsesGmail() ? await Promise.all(ids.map(id => partnerSnapshot(db, id))) : [];
  const rows = await db.select({
    id: sites.id, lastStatus: sites.lastStatus, lastReason: sites.lastReason, lastAttemptAt: sites.lastAttemptAt,
    fetchedAt: sites.fetchedAt, queuedAt: sites.queuedAt, lockedUntil: sites.lockedUntil, lockKind: sites.lockKind,
    due: sql<unknown>`${sites.data}->'balanceDueCents'`,
    available: sql<unknown>`${sites.data}->'availableCreditCents'`,
    creditLimit: sql<unknown>`${sites.data}->'creditLimitCents'`,
    invoices: withInvoices ? sql<unknown>`${sites.data}->'invoices'` : sql<unknown>`null`,
  }).from(sites).where(inArray(sites.id, [...ids]));
  return ids.map((id, index) => {
    const stored = rows.find(row => row.id === id);
    const ledger = ledgers[index];
    const row = ledger && !ledger.lastSyncAt ? undefined : stored;
    const attempted = ledger && !ledger.attemptedDay ? undefined : stored;
    const status = attempted?.lastStatus === 'error' ? 'error' : row?.lastStatus === 'ok' ? 'ok' : 'pending';
    const leased = stored?.lockedUntil && stored.lockedUntil > new Date();
    return {
      site: id, name: SITE_NAMES[id], status, reason: reason.parse(attempted?.lastReason),
      fetchedAt: row?.fetchedAt?.toISOString() ?? null, lastAttemptAt: attempted?.lastAttemptAt?.toISOString() ?? null,
      statementDate: date.parse(ledger?.statementDate), openingBalanceDate: date.parse(ledger?.openingBalanceDate),
      lastPaymentDate: date.parse(ledger?.lastPaymentDate), rmaCount: ledger?.rmaCount ?? null,
      estimate: !!ledger, warningCount: ledger?.warnings?.length ?? 0,
      queued: !!stored?.queuedAt, refreshing: !!leased && stored?.lockKind === 'run',
      balanceDueCents: cents.parse(row?.due), availableCreditCents: cents.parse(row?.available),
      creditLimitCents: cents.parse(row?.creditLimit),
      invoices: Array.isArray(row?.invoices) ? row.invoices : [],
    };
  });
}

registerTool({
  name: 'balances_status', module: 'balances', access: 'read', strictInput: true,
  description: 'Read last saved vendor balances and available credit in cents with fetch and attempt dates. An error can retain older numbers. Email estimates may be incomplete. Check dates and warningCount before use. Never refreshes or logs in.',
  input: { site: site.optional() },
  async handler(input, { db }) {
    const rows = await snapshot(db, input.site ? [input.site] : SITE_IDS);
    return { sites: rows.map(({ invoices, ...summary }) => summary) };
  },
});

registerTool({
  name: 'balances_invoices', module: 'balances', access: 'read', strictInput: true,
  description: 'List invoices in a saved balance estimate, dates and amounts in cents. Use balances_mail_ledger for email history. Optional exact invoice number. Payment blocks flag unresolved or confirmed activity. An unblocked invoice does not establish payment eligibility.',
  input: {
    site, invoiceNumber: z.string().trim().min(1).max(128).optional(),
    offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(100).default(25),
  },
  async handler({ site, invoiceNumber, offset, limit }, { db }) {
    const { invoices, ...summary } = (await snapshot(db, [site], true))[0]!;
    const valid = invoices.flatMap(value => {
      const parsed = invoice.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    });
    const matching = valid.filter(i => !invoiceNumber || i.invoiceNumber === invoiceNumber);
    const page = matching.slice(offset, offset + limit);
    const blocked = page.length ? await blockedInvoices(db, site) : new Map();
    return {
      ...summary, total: matching.length, omittedInvalid: invoices.length - valid.length,
      nextOffset: matching.length > offset + limit ? offset + limit : null,
      invoices: page.map(i => ({ ...i, paymentBlocked: blocked.has(i.invoiceNumber) })),
    };
  },
});

registerTool({
  name: 'balances_mail_ledger', module: 'balances', access: 'read', strictInput: true,
  description: 'Read stored distributor email history by site and optional kind. Includes invoices, return authorizations (RMA), credits and receipts. Values are document amounts in cents, not additive. Use balances_status for the net estimate. Never scans mail or initiates payment.',
  input: {
    site, kind: z.enum(MAIL_KINDS).optional(),
    offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(100).default(25),
  },
  async handler({ site, kind, offset, limit }, { db }) {
    const ledger = await partnerSnapshot(db, site);
    const rows = ledger.lastSyncAt ? await ledgerRows(db, site) : [];
    const matching = kind ? rows.filter(r => r.kind === kind) : rows;
    return {
      site, lastSyncAt: ledger.lastSyncAt, warningCount: ledger.warnings.length, total: matching.length,
      nextOffset: matching.length > offset + limit ? offset + limit : null,
      rows: matching.slice(offset, offset + limit),
    };
  },
});

registerTool({
  name: 'balances_run_history', module: 'balances', access: 'read', strictInput: true,
  permitted: p => p.access.balances === 'manage' && hasScope(p, 'balances', 'manage'),
  description: 'Review up to 25 stored vendor run outcomes and durations. Requires Account Balances manage and balances:write for tokens. No screenshots or raw diagnostic messages.',
  input: { site, limit: z.number().int().min(1).max(25).default(25) },
  async handler({ site, limit }, { db }) {
    const rows = await db.select({
      id: runs.id, startedAt: runs.startedAt, finishedAt: runs.finishedAt, durationMs: runs.durationMs,
      trigger: runs.trigger, outcome: runs.outcome, reason: runs.reason,
    }).from(runs).where(eq(runs.siteId, site)).orderBy(desc(runs.startedAt), desc(runs.id)).limit(limit);
    return { site, runs: rows.map(row => ({
      ...row, reason: reason.parse(row.reason),
      trigger: z.enum(['schedule', 'retry', 'refresh', 'manual']).nullable().catch(null).parse(row.trigger),
      outcome: z.enum(['running', 'ok', 'error', 'skipped']).nullable().catch(null).parse(row.outcome),
    })) };
  },
});
