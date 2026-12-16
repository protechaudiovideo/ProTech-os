# Accounting: QuickBooks Online sync — feature list

New in ProTech OS (Ben, Dec 13: "linked and synced with QuickBooks. Invoices should be created in QuickBooks … full payment processing, full accounting"). Two-way accounting like D-Tools' QuickBooks integration: ProTech OS invoices, payments, Stripe fees and refunds go to QuickBooks Online; payments and voids the bookkeeper enters in QuickBooks come back. ID prefix **ACC**.

Status: built. `S` = server test (`tests/server/accounting.test.ts`, against a fake QuickBooks in `tests/server/fake-qbo.ts`; nothing reaches Intuit), `B` = browser test (`tests/e2e/accounting.spec.ts`, desktop and phone).

**Nothing is written to QuickBooks until Ben switches "Send to QuickBooks" on (Finance → Accounting, default off) and `OUTBOUND_ENABLED=true`.** Until then every invoice and payment waits on the Accounting page as "Waiting to send", with the reason. Reading from QuickBooks (the mapping lists, payments entered there) only needs the connection.

## How it works

1. P1's payments engine emits `onInvoiceIssued`, `onPaymentRecorded` and `onPaymentChanged` (`server/money/events.ts`). The accounting listeners only add rows to `core.accounting_records` (the queue and the sync log); they never call QuickBooks.
2. The job `accounting-qbo-sync` (every 10 minutes, Vercel cron) sends what is due when writing is allowed, then reads back what changed in QuickBooks. Admins can press **Sync now** or **Retry**.
3. `core.accounting_links` remembers which QuickBooks record each ProTech OS customer, job, invoice, payment, fee and refund is, so nothing is created twice and nothing loops.

## Screens

| Route | File | What it shows |
| --- | --- | --- |
| `/accounting` (sidebar Finance → **Accounting**; admins and Account Balances users) | `client/src/pages/money/accounting.tsx` | Counts (waiting to send, needs your pick, sent, failed); a red banner when QuickBooks needs reconnecting; **QuickBooks** (connected or why not, last sync, Connect / Disconnect); **Send to QuickBooks** (the switch, why nothing is written yet, sub-customer per job, invoice lines by category or per milestone, Stripe fees as an expense); **Items and accounts** (each category's QuickBooks item, deposit, fee and refund accounts, with the default each would use); **Pick the QuickBooks customer** (review list); **Sync log** (All / Waiting / Needs your pick / Failed / Sent: what, when, amount, status, the QuickBooks link, the error in plain words, **Retry**, Show more); **Send earlier invoices** (backfill dry run, then Queue). Cards stack on a phone, buttons are at least 40 px. |
| `/invoices` → QuickBooks card | `client/src/pages/money/invoices.tsx` | Unchanged except the note now links to Accounting. |

## Data (migration `0037_accounting_sync.sql`, `core` schema, `shared/schema/accounting.ts`)

`accounting_settings` (one row: the switch, the mapping as JSON, the inbound cursor, the one-time token alert, last run), `accounting_links` (local type + id ↔ QuickBooks type + id, sync token, origin `protech` / `matched` / `quickbooks`, `active` / `voided`), `accounting_records` (one row per thing to do, unique dedupe key, status `waiting` / `pending` / `review` / `sent` / `failed` / `skipped`, Intuit requestid, attempts, next try, plain error, detail, review candidates). The connection and tokens stay in `qbo_connection` (`server/money/qbo.ts`, sealed with `DATA_ENCRYPTION_KEY`).

## Interfaces for the lead (wire at merge)

| What | Where | Notes |
| --- | --- | --- |
| `setAccountingLedger({ recordPayment, voidInvoice, listIssuedInvoices, listPayments })` | `server/accounting/ledger.ts` | P1's payments ledger. `recordPayment(db, p)` records a payment entered in QuickBooks on invoice `p.invoiceId` with `provider: 'quickbooks'`, `providerRef: 'qbo:<id>'`, emits `onPaymentRecorded` as usual and returns `{ paymentId }`. `voidInvoice(db, invoiceId, reason)` voids the ProTech OS invoice. The two list functions feed the backfill. Until wired, the default works on today's milestone invoices (a QuickBooks payment marks the milestone paid; a void is logged for Ben). |
| `queueInvoiceVoid(db, invoiceId, reason?)` | `server/accounting/queue.ts` (exported from `server/accounting`) | P1 calls it when a ProTech OS invoice is voided. A changed invoice needs nothing new: emit `onInvoiceIssued` again with the same `invoiceId` and the new amount, due date or customer. |
| Optional `refundedCents` on a `RecordedPayment` | `onPaymentChanged` | The total refunded so far. Without it, `refunded` means the whole amount and `partially_refunded` is logged for Ben to enter by hand. The contract type is unchanged (an extra field). |
| `feeCents` | `onPaymentRecorded` / `onPaymentChanged` | The Stripe fee; it may arrive later on a change event. |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| ACC-001 | Uses the existing QuickBooks connection: off until `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `APP_URL` (or `QBO_REDIRECT_URI`) and `DATA_ENCRYPTION_KEY` are set and an admin connects (Intuit OAuth, state checked). Connect and disconnect from Accounting or Invoices. | Plan 5.7, principle 4 | `server/money/qbo.ts` | S, B |
| ACC-002 | **Send to QuickBooks**: admin switch, default off, audited (`accounting.send_on` / `send_off`). Writes also need `OUTBOUND_ENABLED=true`. Until both, everything is queued and shown as "Waiting to send" with the reason ("Send to QuickBooks is off", "Sending is switched off for ProTech OS", "QuickBooks is not connected"). | Hard rule | `server/accounting/settings.ts` `sendBlocker`, `PUT /api/accounting/settings` | S "queues invoices and payments while off…", B |
| ACC-003 | Status: connection, switch, whether writing is allowed and why not, counts waiting / needs your pick / sent / failed / skipped, last run. | "Is it working?" | `accountingStatus`, `GET /api/accounting` | S, B |
| ACC-004 | Intuit OAuth 2.0 refresh: within a minute of expiry, under a row lock (two refreshes never spend the refresh token twice), the rotated refresh token always stored; a 401 from the API forces one refresh and a retry; `invalid_grant` is a token problem. | Intuit's refresh flow | `qboAuth`, `server/accounting/client.ts` | S "a 401 refreshes the token once…" |
| ACC-005 | Token problem: the run stops, every record keeps waiting (no attempt counted), admins get one notification ("QuickBooks needs to be connected again", link to Accounting) and the page shows a banner; reconnecting clears it. | "a token problem notifies Ben once" | `tokenProblem` in `server/accounting/sync.ts` | S "a revoked authorization…" |
| ACC-010 | Every write carries Intuit's `requestid`. After a network problem, timeout, 5xx or a busy record (5010) the next try reuses it, so QuickBooks applies the write once; after a refusal the next try is a new request. | Idempotent writes | `runStep`, `QboClient.write` | S "is idempotent…", "a refusal is failed…" |
| ACC-011 | Failed writes retry with backoff (5, 10, 20 … minutes, at most 12 hours) and stop after 8 tries ("press Retry"); **Retry** (admin) resets and sends at once when writing is allowed. | "Failed writes retry with backoff" | `backoffMs`, `MAX_ATTEMPTS`, `POST /records/:id/retry` | S, B |
| ACC-012 | A 429 (QuickBooks allows about 500 requests a minute per company) ends the run without failing anything; the rest goes next run. At most 200 records per run, one at a time. | Rate limits | `runAccountingSync` | S "…a 429 ends the run" |
| ACC-013 | Errors in plain words (duplicate name, duplicate number, deleted or inactive record, closed period, missing field, sign-in), never tokens or bodies. | Ben reads the log | `plainFault` | S, B |
| ACC-014 | Accounting API v3 with minor version 75, production or sandbox from `QBO_ENVIRONMENT`; each log row links to the record in QuickBooks (invoice, payment, customer, expense, journal entry, refund receipt). | Current API | `QBO_MINOR_VERSION`, `qboWebUrl` | S, B |
| ACC-020 | Customer matching against active QuickBooks customers (jobs excluded): same name 2, same email 2, same phone 1. One candidate with name or email → linked; several → linked only when one has both name and email and beats the rest; otherwise the review list. Phone alone never links (spouses share numbers). | "match each customer … ambiguous → a review list" | `matchCustomer` | S "matches a customer…" |
| ACC-021 | Review list: the possible QuickBooks customers with email, phone and why; Ben picks one or **Create a new one**; the invoices and payments waiting on it follow. A name QuickBooks already uses (an inactive customer, a vendor) also lands here with the reason. | Ben decides unclear matches | `processCustomer`, `POST /records/:id/pick` | S "ambiguous matches…", B |
| ACC-022 | No match → the customer is created: display name (no colons, 100 characters), first and last name, company, email, phone, mobile, billing address, and a "[ProTech OS] customer …" note. | "create when missing" | `processCustomer` | S "creates the customer…" |
| ACC-023 | Jobs as QuickBooks sub-customers ("jobs"), **on by default** like D-Tools: "Kitchen and theater (P-68)" under the customer, bill with parent; an existing sub-customer with that name is reused; a name used elsewhere gets the customer's name in front. | D-Tools parity | `processJob`, `customerRefFor` | S |
| ACC-024 | With sub-customers off, invoices and payments go to the customer. | Setting | `jobsAsSubCustomers` | S "with jobs as sub-customers off…" |
| ACC-030 | `onInvoiceIssued` → QuickBooks invoice: number = the ProTech OS number, invoice date, due date, the job (or customer), message "Job: Kitchen and theater (P-68). Equipment delivery (40%). Invoice 2041.", a private "[ProTech OS] invoice …" note, email and print status "not set" (QuickBooks never emails the client). | "Invoices should be created in QuickBooks" | `processInvoice` | S "creates the invoice…" |
| ACC-031 | Lines **by category** (default): deposit, change-order and service invoices are one line on their item; progress and final invoices are split into Equipment and Labor (and Sales tax when the proposal charged it) in the proportions of the job's accepted proposal(s), to the cent; without a proposal, one "Project billing" line. **Per milestone**: one line per invoice. | Equipment and labor income apart | `planLines`, `categoryShares`, `splitCents` | S |
| ACC-032 | Tax: every line is non-taxable (`NON`); QuickBooks adds no tax, so its total always equals the ProTech OS invoice and the payment. See decisions. | Totals must match | `buildInvoiceBody` | S |
| ACC-033 | An invoice with the same number already in QuickBooks is linked when customer and amount match (a lost answer, or one made by hand), otherwise it fails in plain words instead of making a second. | No duplicates | `processInvoice` | S "is idempotent…", "refuses to adopt…" |
| ACC-034 | The same invoice issued again with another amount, due date or customer → the QuickBooks invoice is updated (fresh sync token, sparse update). Changed before it was sent → only the newest version is sent. | "update when the invoice changes" | `queueInvoiceIssued`, `processInvoiceUpdate` | S "updates the QuickBooks invoice…" |
| ACC-035 | `queueInvoiceVoid` → the QuickBooks invoice is voided (once). Voided before it was sent → nothing to do. Already voided from QuickBooks → nothing (no echo). | "Void … when the invoice changes" | `queueInvoiceVoid`, `processInvoiceVoid` | S |
| ACC-036 | Every listener is idempotent: the same event twice, or a webhook retry, adds nothing. | Events repeat | dedupe keys | S |
| ACC-040 | Item mapping for Equipment, Labor, Project billing, Deposit, Change order, Service and Sales tax. Defaults: the QuickBooks item with that name, else a new Service item on the sales income account; what is found or created is remembered and shown. | "Items mapping … with sensible defaults" | `server/accounting/mapping.ts` | S |
| ACC-041 | `onPaymentRecorded` (succeeded) → QuickBooks payment applied to its invoice, for the same customer or job, dated when received, reference = the Stripe id (last 21 characters), deposited to Undeposited Funds or the account Ben picks. | "Payment applied to its invoice" | `processPayment` | S "applies the payment…" |
| ACC-042 | A payment waits for its invoice to reach QuickBooks (the same run picks it up once the invoice is sent); a payment without an invoice, or on a voided one, is recorded unapplied. | Order of events | `processPayment`, second pass in `runAccountingSync` | S "ACH waits…" |
| ACC-043 | Stripe fees (setting, **on by default**) → an expense on "Merchant fees" (found, or created as an expense account) or the picked account: an Expense paid from the deposit account when that is a bank or clearing account, a journal entry out of Undeposited Funds otherwise, so what is left there matches Stripe's payout. A fee known later is sent later. | "Stripe fees recorded as an expense" | `processFee` | S "…books the Stripe fee…", "with a bank clearing account…" |
| ACC-044 | Refunds → a refund receipt for the amount refunded since last time (full, then partial), on the invoice's item, paid from the refund account (default: the deposit account). Partly refunded without an amount → logged for Ben, nothing guessed. | "refunds as refund receipts" | `queuePayment`, `processRefund` | S "…refunds become refund receipts" |
| ACC-045 | ACH: pending payments wait ("Waiting for the bank") and go only once they succeed; a failed ACH is never sent; a payment that fails after it was sent is voided in QuickBooks. | "ACH pending payments only once they succeed" | `queuePayment`, `processPaymentVoid` | S |
| ACC-046 | Disputes are logged ("nothing changed in QuickBooks; a lost dispute arrives as a refund"). | Plain record | `queuePayment` | – |
| ACC-050 | From QuickBooks back: each run reads changes since the last run (change data capture, Invoice and Payment, at most 30 days back). A payment entered in QuickBooks against an invoice ProTech OS sent is recorded in ProTech OS through the payments ledger with provider `quickbooks` (method from QuickBooks: check, cash, card, ACH, wire). | "pull payments recorded directly in QuickBooks" | `server/accounting/inbound.ts` | S "a check entered in QuickBooks…" |
| ACC-051 | No loops: ProTech OS's own payments are linked and carry a "[ProTech OS]" note; payments recorded from QuickBooks are linked (origin `quickbooks`) and the payment listener ignores provider `quickbooks`; nothing is written back. | "Avoid loops" | `queuePayment`, `pullInbound` | S |
| ACC-052 | An invoice voided or deleted in QuickBooks is voided in ProTech OS through the ledger, once; the link is marked voided first, so ProTech OS's own void is not sent back. | "and invoice voids" | `pullInbound` | S |
| ACC-053 | A payment that came from QuickBooks and was later deleted there is logged for Ben to check. | Plain record | `pullInbound` | – |
| ACC-054 | Until P1's ledger is wired, the default ledger marks the milestone paid (source QuickBooks) for a QuickBooks payment and logs voids for Ben. | Works today | `milestoneLedger` | S "with the default ledger…" |
| ACC-060 | Job `accounting-qbo-sync` every 10 minutes (lease 280 s); a second pass in the same run sends what waited on something sent earlier in the run. **Sync now** for admins. | Timely sync | `server/accounting/jobs.ts`, `vercel.json` | S "registers the 10-minute sync job…" |
| ACC-070 | Backfill dry run (admins): every issued invoice and recorded payment from the ledger, each "new", "queued" or "sent"; nothing written. | "dry-run list first" | `backfillPreview`, `GET /api/accounting/backfill` | S, B |
| ACC-071 | Backfill queue: only the new ones (all, or the ids given), once; they go out like any other record, and an invoice QuickBooks already has is linked (ACC-033). Audited. | "send existing issued invoices and payments" | `runBackfill`, `POST /api/accounting/backfill` | S |
| ACC-080 | **Accounting** under Finance in the sidebar and `/accounting` only for admins and Account Balances users; others get "Page not found". | D-39 | `AppShell.tsx`, `App.tsx` | B |
| ACC-081 | Server: viewing needs `seesFinances` (bots need `balances:view`); changing (switch, mapping, Retry, Sync now, picks, backfill) needs an admin in a signed-in session; every change audited. Project managers and technicians get 403. | D-39, MNY-002 | `server/accounting/routes.ts` | S "only admins and Account Balances users…", B |
| ACC-082 | Counts and the token banner at the top of the page. | At a glance | `accounting.tsx` | B |
| ACC-083 | The switch, why nothing is written yet, and the options (sub-customer per job, invoice lines, Stripe fees). | – | `Sending` | B |
| ACC-084 | Mapping screen: QuickBooks items and accounts (deposit: bank and current-asset accounts; fees: expense accounts; refunds: bank, current-asset and credit-card accounts), each with "Default: … (found / created when first needed)". Without a connection it lists the defaults. | "a mapping screen with sensible defaults" | `MappingCard`, `GET /api/accounting/mapping` | S, B |
| ACC-085 | Review list on the page: candidates as buttons, **Create a new one**. | – | `ReviewList` | B |
| ACC-086 | Sync log: filters, what, when, amount, status, QuickBooks link, the error or reason in plain words, next try, **Retry**, **Show more**; cards on every width, no sideways scroll on a phone. | "a sync log (each record …)" | `SyncLog`, `GET /api/accounting/records` | S, B |
| ACC-090 | Wired to the payments ledger (payments.md) at merge: a payment entered in QuickBooks is recorded in the ledger as provider `quickbooks` (once per QuickBooks payment; it pays the invoice and is never queued back), a void read from QuickBooks voids the ProTech OS invoice without queuing a void back, an invoice voided in ProTech OS queues the QuickBooks void (or drops the queued copy if it was never sent), and the backfill lists the ledger's issued invoices and counted payments. | One ledger, no loops | `server/accounting/payments-ledger.ts`, `onInvoiceVoided` in `server/money/invoices.ts` | S `accounting-payments.test.ts` |

## Decisions made for Ben

- **Tax.** ProTech OS amounts are final: the client pays exactly the ProTech OS invoice, so every QuickBooks line is non-taxable and QuickBooks never adds its own tax. Proposals charge no sales tax by default (Pennsylvania contractors pay tax on materials when buying); if a proposal does charge it, the tax share is its own "Sales tax" line. If Ben's accountant wants QuickBooks to calculate tax instead, that is a later change (totals would then differ from what the client paid).
- **Lines.** By category (equipment and labor apart) is the default, because it lets QuickBooks report equipment and labor income separately; one line per milestone is a setting.
- **Deposits.** Deposit invoices use the "Deposit" item. Created by default on the sales income account; if the accountant books deposits as a liability ("Customer deposits"), map the Deposit item to an item on that account.
- **Where payments go.** Undeposited Funds by default (the bookkeeper groups them into bank deposits as today). Stripe fees then come out of Undeposited Funds by journal entry, so the amount left there equals Stripe's payout. Picking a "Stripe clearing" bank account instead makes fees a normal Expense from it.
- **Jobs.** Each job is a sub-customer, like D-Tools; turn it off to invoice the customer directly.
- **Matching.** A phone number alone never links a customer; Ben picks.
- **Inbound.** QuickBooks is read every 10 minutes (no Intuit webhook to set up). Only payments against invoices ProTech OS sent come back; other QuickBooks activity is left alone.
- **Existing D-Tools invoices.** The backfill links an invoice QuickBooks already has when its number, customer and amount match, so old D-Tools invoices are not duplicated. A same-number invoice for another customer or amount stops with a plain error.

## Before going live

1. Intuit Developer: a production app (Accounting scope) with redirect URI `https://<APP_URL>/api/money/qbo/callback`; in Vercel set `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_ENVIRONMENT=production` (`DATA_ENCRYPTION_KEY` and `APP_URL` are already set).
2. In QuickBooks: Account and settings → Sales → turn on **Custom transaction numbers**, so invoices keep ProTech OS numbers.
3. In ProTech OS, Finance → Accounting: **Connect QuickBooks** (an admin who is a QuickBooks company admin).
4. Check **Items and accounts** (or keep the defaults), pick any customers on the review list, and look at **Send earlier invoices** (dry run) before queueing.
5. Switch **Send to QuickBooks** on. Writes also need `OUTBOUND_ENABLED=true` (the app-wide sending switch).

## Open questions for Ben

1. Should deposits be booked as income (default) or as a customer-deposits liability until the job is invoiced in full?
2. Keep Undeposited Funds for card and ACH payments, or use a "Stripe clearing" bank account for Stripe payouts?
3. Send the invoices already issued from D-Tools through the backfill (they are linked, not duplicated), or start with new invoices only?
