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
  // The Partner Store moved to an estimated ledger. Like buildView, suppress previous
  // portal data until that ledger's first attempt, even when a legacy site row exists.
  const partner = ids.includes('snapone') && partnerUsesGmail() ? await partnerSnapshot(db) : null;
  const rows = await db.select({
    id: sites.id, lastStatus: sites.lastStatus, lastReason: sites.lastReason, lastAttemptAt: sites.lastAttemptAt,
    fetchedAt: sites.fetchedAt, queuedAt: sites.queuedAt, lockedUntil: sites.lockedUntil, lockKind: sites.lockKind,
    due: sql<unknown>`${sites.data}->'balanceDueCents'`,
    available: sql<unknown>`${sites.data}->'availableCreditCents'`,
    creditLimit: sql<unknown>`${sites.data}->'creditLimitCents'`,
    invoices: withInvoices ? sql<unknown>`${sites.data}->'invoices'` : sql<unknown>`null`,
  }).from(sites).where(inArray(sites.id, [...ids]));
  return ids.map(id => {
    const stored = rows.find(row => row.id === id);
    const ledger = id === 'snapone' ? partner : null;
    const row = ledger && !ledger.attemptedDay ? undefined : stored;
    const status = row?.lastStatus === 'ok' || row?.lastStatus === 'error' ? row.lastStatus : 'pending';
    const leased = stored?.lockedUntil && stored.lockedUntil > new Date();
    return {
      site: id, name: SITE_NAMES[id], status, reason: reason.parse(row?.lastReason),
      fetchedAt: row?.fetchedAt?.toISOString() ?? null, lastAttemptAt: row?.lastAttemptAt?.toISOString() ?? null,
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
  description: 'Read last saved vendor balances and available credit in cents with fetch and attempt dates. An error can retain older numbers. Partner Store estimates may be incomplete. Never refreshes or logs in.',
  input: { site: site.optional() },
  async handler(input, { db }) {
    const rows = await snapshot(db, input.site ? [input.site] : SITE_IDS);
    return { sites: rows.map(({ invoices, ...summary }) => summary) };
  },
});

registerTool({
  name: 'balances_invoices', module: 'balances', access: 'read', strictInput: true,
  description: 'List stored vendor invoices, dates and amounts in cents. Optional exact invoice number. Payment blocks flag unresolved or confirmed activity. An unblocked invoice does not establish payment eligibility.',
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
