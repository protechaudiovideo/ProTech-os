// QuickBooks Online accounting sync (docs/features/accounting.md, ACC-xxx). Listens to the money events
// (server/money/events.ts): issued invoices and recorded or changed payments are queued for QuickBooks; nothing is
// written until "Send to QuickBooks" is on and OUTBOUND_ENABLED=true. Exports the seams the payments engine wires.
import { onInvoiceIssued, onPaymentChanged, onPaymentRecorded } from '../money/events';
import { queueInvoiceIssued, queuePayment } from './queue';
import './mcp-status';
import '../balances/mcp-status';
import './jobs';
import './payments-ledger';

onInvoiceIssued(async (db, e) => { await queueInvoiceIssued(db, e); });
onPaymentRecorded(async (db, e) => { await queuePayment(db, e); });
onPaymentChanged(async (db, e) => { await queuePayment(db, e); });

export { accountingRoutes } from './routes';
export { queueInvoiceVoid, queueInvoiceIssued, queuePayment } from './queue';
export { setAccountingLedger, type AccountingLedger, type InboundPayment } from './ledger';
export { runAccountingSync } from './sync';
