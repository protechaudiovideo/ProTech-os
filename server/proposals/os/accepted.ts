// What other modules get when a ProTech OS proposal is accepted (plan 5.9 → 5.7 invoicing tracker).
//
//   onProposalAccepted(listener)        — called once per accepted proposal, after its job and equipment list
//                                         exist. The money module (invoicing milestones) registers here.
//   getAcceptedPaymentSchedule(db, id)  — the same data for a job, any time later (null when the job's proposal
//                                         was not accepted in ProTech OS, e.g. a D-Tools job).
//
// Milestones are the accepted proposal's own schedule with amounts allocated from its total (they always add up
// to the total; the last milestone takes the rounding), each with a dueEvent the tracker can schedule:
// acceptance, actual prewire completion, first equipment installation, usable handover, final punch
// or the signed agreement's own progress/date terms.
import { billingIdentity } from '../../money/identity';
import { sql } from 'drizzle-orm';
import { milestoneDueEvent, type MilestoneDueEvent } from '@shared/proposals/pricing-rules';
import type { Db } from '../../db';

export interface AcceptedMilestone {
  /** Stable id within the proposal (deposit, equipment, progress, completion…). */
  key: string;
  label: string;
  percent: number;
  amountCents: number;
  /** The proposal's due text, e.g. "First install day (equipment delivery day)". */
  due: string;
  dueEvent: MilestoneDueEvent;
}

export interface ProposalAcceptedEvent {
  coreProjectId: string;
  customerId: string | null;
  /** projects.projects.id: the job's equipment list made from the proposal. */
  materialsProjectId: string | null;
  proposal: { quoteId: string; number: string; version: number; projectId: string; projectNumber: string };
  totalCents: number;
  acceptedAt: string;
  method: 'offline_acceptance' | 'e_signature';
  signerName: string;
  paymentSchedule: AcceptedMilestone[];
}

type Listener = (e: ProposalAcceptedEvent) => Promise<void> | void;
const listeners = new Set<Listener>();

/** Registers a listener; returns a function that removes it. Listener errors are logged, never thrown. */
export function onProposalAccepted(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function emitProposalAccepted(e: ProposalAcceptedEvent): Promise<void> {
  for (const fn of listeners) {
    try {
      await fn(e);
    } catch (err) {
      console.error('[proposals] onProposalAccepted listener failed', err instanceof Error ? err.message : err);
    }
  }
}

/** The accepted proposal's payment schedule for a job (most recent acceptance), or null. */
export async function getAcceptedPaymentSchedule(db: Db, coreProjectId: string): Promise<ProposalAcceptedEvent | null> {
  const owner = await billingIdentity(db, coreProjectId);
  if (!owner.valid) return null;
  const [r] = (await db.execute(sql`
    select h.*, p.number as project_number, p.base_contract_cents, p.accepted, q.number as quote_number, q.version as quote_version,
           cp.customer_id
      from proposals.job_handoffs h
      join proposals.projects p on p.id = h.project_id
      join proposals.quotes q on q.id = h.quote_id
      left join core.projects cp on cp.id = h.core_project_id
     where h.core_project_id = ${coreProjectId}
     order by h.created_at desc limit 1`)).rows as Array<Record<string, unknown>>;
  if (!r || !owner.customerId || r.customer_id !== owner.customerId || !owner.quoteIds.includes(String(r.quote_id))) return null;
  const accepted = JSON.parse(String(r.accepted ?? '{}')) as { acceptedAt?: string | null };
  return {
    coreProjectId,
    customerId: r.customer_id ? String(r.customer_id) : null,
    materialsProjectId: r.materials_project_id ? String(r.materials_project_id) : null,
    proposal: { quoteId: String(r.quote_id), number: String(r.quote_number), version: Number(r.quote_version), projectId: String(r.project_id), projectNumber: String(r.project_number) },
    totalCents: Number(r.base_contract_cents),
    acceptedAt: accepted.acceptedAt ?? String(r.created_at),
    method: r.method === 'e_signature' ? 'e_signature' : 'offline_acceptance',
    signerName: String(r.signer_name ?? ''),
    // Legacy handoffs may have classified "prewire complete" as substantial completion.
    // Re-read the original clause without writing back to the signed record.
    paymentSchedule: (JSON.parse(String(r.milestones ?? '[]')) as AcceptedMilestone[]).map(m => ({
      ...m, dueEvent: milestoneDueEvent({ id: m.key, label: m.label, due: m.due ?? '' }),
    })),
  };
}

// ---------- A proposal was just accepted (AUT-010) ----------
// Called right after a quote becomes Accepted (offline approval recorded in Proposals, or the client's ProTech Sign
// signature), whether or not its project exists yet. The automations module (server/automations/acceptance.ts)
// listens here to set the job up. Listener errors are logged, never thrown: acceptance itself is already saved.

export interface QuoteAcceptedEvent {
  quoteId: string;
  method: 'offline_acceptance' | 'e_signature';
  actorName: string;
  signerName?: string;
}

type QuoteListener = (e: QuoteAcceptedEvent) => Promise<void> | void;
const quoteListeners = new Set<QuoteListener>();

export function onQuoteAccepted(fn: QuoteListener): () => void {
  quoteListeners.add(fn);
  return () => quoteListeners.delete(fn);
}

export async function emitQuoteAccepted(e: QuoteAcceptedEvent): Promise<void> {
  for (const fn of quoteListeners) {
    try {
      await fn(e);
    } catch (err) {
      console.error('[proposals] onQuoteAccepted listener failed', err instanceof Error ? err.message : err);
    }
  }
}
