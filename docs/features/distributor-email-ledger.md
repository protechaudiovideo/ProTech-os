# Distributor balances and returns

With Account Balances view access and `balances:read`, call `balances_status` for the current saved estimates. Compare the last successful fetch, last attempt, statement or opening balance date and warning count. A missing amount means the balance is unknown. An error may leave an older estimate visible.

Use `balances_invoices` to see the invoices in a balance estimate. For the document history behind the distributor workbook, use `balances_mail_ledger` with `site` set to `snapav`, `snapone` or `origin`. Optionally filter by `kind` using `order`, `invoice`, `rma`, `credit`, `payment`, `statement` or `review`. Follow `nextOffset` until null with the same filters. Restart if `lastSyncAt` changes during paging.

Document amounts are in cents. Never sum the history. An order can have a matching invoice, a receipt can overlap a reconciliation and a statement can include prior activity. A return authorization does not reduce a balance. Check the credit memo and confirm any refund separately. The tools read saved records only. They cannot access Gmail, change return status, reconcile balances or submit payments.
