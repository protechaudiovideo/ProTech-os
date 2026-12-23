# D-Tools history on a job

Open **Invoices** on the project. The history card shows archived invoice numbers, dates and US dollar amounts separately from the ProTech OS ledger. Archived records do not establish payment, collection status, confirmed outstanding balances or earned installments. Check the signed agreement, original invoices and receipts before billing.

- A positive link requires the complete project number, the current job customer and the verified archived account for that customer. A matching name or a similar project number is insufficient. Ambiguous links and unreadable records show **Reconcile** without disclosing unverified invoice details.
- **Unmatched** means the earlier invoice is not linked to a schedule installment. **Possible duplicate** flags an overlapping number or amount for review. A matching number and amount on one recorded external installment shows **On schedule**. Existing duplicate controls still block issuance on that installment.
- If an invoice was already sent, use the existing **Record an invoice** action only after verifying the correct milestone, amount and number. Verify receipts separately. Never create a replacement invoice to collect the earlier amount.
- For a separate new charge, review the originals and confirm that the work has not been billed. The signed-in finance user confirms this for the current invoice. A changed history or ledger requires a fresh review. The audit records who reviewed it, the new invoice, job, review revision and record count. This does not modify the archive.
- Legacy job schedules remain manual. The existing signed terms and milestone evidence still apply. Independent service ticket charges and signed change orders keep their own verification and duplicate checks. Standalone customer invoices without a job have no reliable project match.

## Agent access

With CRM and Balances read access, use `money_milestones` with `jobId` even when no native schedule exists. The `history` property is also available in `money_invoices` filtered by job, `money_invoice_get` for a linked invoice, `money_milestone_check` and the owner-only `money_job_profitability`. An unresolved match makes the milestone check return `ok: false`. Never use archive status as proof of payment or assume a native unbilled figure accounts for earlier third-party invoices. Review and invoice issuance remain signed-in actions.

The history view reads the existing encrypted archive. It starts no import, send, payment or reminder and requires no new database migration.
