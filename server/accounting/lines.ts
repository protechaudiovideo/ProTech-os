// Invoice lines for QuickBooks (ACC-030..ACC-032).
//
// "By category" (default): deposit, change-order and service invoices are one line on their item; progress and final
// invoices are split into Equipment and Labor (and Sales tax, only if the proposal charged it) in the proportions of
// the job's accepted proposal(s), so QuickBooks reports equipment and labor income separately. Without a proposal to
// split by, the invoice is one "Project billing" line. "Per milestone": every invoice is one line (Deposit, Project
// billing, Change order or Service).
//
// Tax (decision for Ben): ProTech OS amounts are final — the client pays exactly the ProTech OS invoice. Every line is
// sent non-taxable (tax code NON) so QuickBooks adds no tax of its own and the QuickBooks total always equals the
// ProTech OS total and the payment. Proposals charge no sales tax by default (PA contractors pay it on materials);
// when one does, the tax share is its own "Sales tax" line.
import { sql } from 'drizzle-orm';
import type { ItemKey } from '@shared/accounting';
import { calculateQuote } from '@shared/proposals/calc';
import type { Db } from '../db';
import type { IssuedInvoice } from '../money/events';
import { jobLabel, names } from './store';

type Row = Record<string, unknown>;

export interface PlannedLine { item: ItemKey; amountCents: number; description: string }

export type Shares = { equipment: number; labor: number; tax: number };
type SharesSource = (db: Db, jobId: string) => Promise<Shares | null>;
let sharesSource: SharesSource | null = null;
/** Tests hand in the job's split instead of building a whole proposal. */
export function setCategorySharesSource(fn: SharesSource | null) {
  sharesSource = fn;
}

/** The job's contract split: equipment (net of discount), labor (net) and tax, from its proposals. */
export async function categoryShares(db: Db, jobId: string | null): Promise<Shares | null> {
  if (!jobId) return null;
  if (sharesSource) return sharesSource(db, jobId);
  const rows = (await db.execute(sql`select contract_quote from proposals.projects where core_project_id = ${jobId}`)).rows as Row[];
  let equipment = 0;
  let labor = 0;
  let tax = 0;
  let any = false;
  for (const r of rows) {
    try {
      const t = calculateQuote(JSON.parse(String(r.contract_quote ?? '')));
      if (t.subtotalCents <= 0) continue;
      const eq = Math.round((t.netCents * t.equipmentCents) / t.subtotalCents);
      equipment += eq;
      labor += t.netCents - eq;
      tax += t.taxCents;
      any = true;
    } catch { /* not a readable quote */ }
  }
  return any && equipment + labor + tax > 0 ? { equipment, labor, tax } : null;
}

/** Splits cents by weights; the last part takes the remainder so the parts add up exactly. */
export function splitCents(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map((_, i) => (i === weights.length - 1 ? total : 0));
  const out = weights.map((w) => Math.round((total * w) / sum));
  const last = weights.map((w) => w > 0).lastIndexOf(true);
  out[last] = total - out.reduce((t, v, i) => (i === last ? t : t + v), 0);
  return out;
}

const KIND_TEXT: Record<IssuedInvoice['kind'], string> = {
  deposit: 'Deposit', progress: 'Progress payment', final: 'Final payment', change_order: 'Change order', service: 'Service', other: 'Invoice',
};

/** What the invoice is for, in words: the milestone ("Equipment delivery 40%") or the change order. */
export async function invoiceLabel(db: Db, e: IssuedInvoice): Promise<string> {
  if (e.milestoneId) {
    const [m] = (await db.execute(sql`select label, percent from core.invoice_milestones where id::text = ${e.milestoneId}`)).rows as Row[];
    if (m) return `${String(m.label)} (${Number(m.percent)}%)`;
  }
  if (e.changeOrderId) {
    const [c] = (await db.execute(sql`select seq, title from core.change_orders where id::text = ${e.changeOrderId}`)).rows as Row[];
    if (c) return `Change order ${Number(c.seq)}${c.title ? `: ${String(c.title)}` : ''}`;
  }
  return KIND_TEXT[e.kind];
}

export async function planLines(db: Db, e: IssuedInvoice, mode: 'category' | 'milestone'): Promise<{ lines: PlannedLine[]; memo: string }> {
  const n = await names(db, e.customerId, e.jobId);
  const job = jobLabel(n);
  const label = await invoiceLabel(db, e);
  const memo = `${job ? `Job: ${job}. ` : ''}${label}. Invoice ${e.number}.`.slice(0, 1000);
  const what = (s: string) => `${s}${job ? ` · ${job}` : ''}`.slice(0, 4000);
  const single = (item: ItemKey): PlannedLine[] => [{ item, amountCents: e.amountCents, description: what(label) }];
  if (e.kind === 'deposit') return { lines: single('deposit'), memo };
  if (e.kind === 'change_order') return { lines: single('change_order'), memo };
  if (e.kind === 'service') return { lines: single('service'), memo };
  if (mode === 'milestone') return { lines: single('project'), memo };
  const shares = await categoryShares(db, e.jobId);
  if (!shares) return { lines: single('project'), memo };
  const [eq, lab, tax] = splitCents(e.amountCents, [shares.equipment, shares.labor, shares.tax]);
  const lines: PlannedLine[] = [];
  if (eq) lines.push({ item: 'equipment', amountCents: eq, description: what(`Equipment — ${label}`) });
  if (lab) lines.push({ item: 'labor', amountCents: lab, description: what(`Labor — ${label}`) });
  if (tax) lines.push({ item: 'sales_tax', amountCents: tax!, description: what(`Sales tax — ${label}`) });
  return { lines: lines.length ? lines : single('project'), memo };
}

export const dollars = (cents: number) => Math.round(cents) / 100;
