// Stub of the invoicing contract (P1 implements it; its real file replaces this one at merge).
import type { Db } from '../db';
import type { InvoiceKind } from './events';

/** Issues (creates and numbers) a ProTech OS invoice; returns the client's pay link. Idempotent per (source key). */
export async function issueInvoice(_db: Db, _input: { sourceKey: string; kind: InvoiceKind; jobId: string | null; customerId: string | null; label: string; amountCents: number; dueDate?: string | null; milestoneId?: string | null; changeOrderId?: string | null; autoSend?: boolean }): Promise<{ invoiceId: string; number: string; payUrl: string }> {
  throw new Error('Invoicing is not built yet');
}

/** The client's pay link for an existing invoice (public, unguessable token). */
export async function invoicePayUrl(_db: Db, _invoiceId: string): Promise<string> {
  throw new Error('Invoicing is not built yet');
}
