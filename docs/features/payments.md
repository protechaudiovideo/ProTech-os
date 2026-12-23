# Payments and invoicing — feature list

New in ProTech OS (Ben, Dec 13: "full payment processing … essentially the same as D-Tools … make a payment either through credit card or ACH … list of payments … progress payments sent out automatically based on the payment schedule"). ProTech OS now **issues** its own invoices (INV-1001, INV-1002 …) with a private pay link, takes card and bank (ACH) payments through Stripe, keeps a payments ledger, and issues progress invoices by itself as milestones come due. It builds on Money (`money-service.md`: milestone schedules MNY-010..012, the pre-send check MNY-020, approvals MNY-021/022, Mark paid MNY-024, reminders MNY-030/031) and Fieldline's Stripe gateway (FLD-127). ID prefix **PAY**.

Status: built. `S` = server test `tests/server/payments.test.ts` (a fake Stripe, no network); `B` = browser test `tests/e2e/payments.spec.ts` (desktop and phone, the fake Stripe inside the e2e server).

**Nothing reaches a client, Stripe live mode or email on its own.** Invoice and receipt emails each have a switch (default off) and also need `OUTBOUND_ENABLED=true` and a send-from address; otherwise they are kept as **held** with the reason. Sending an invoice waits for Ben's approval unless he switches "Send invoices automatically" on. Stripe stays in test mode until Ben switches **Live payments** on (admin, signed in, typed confirmation, audited) with live keys and deployment approval. In production, use `STRIPE_PAYMENTS_ENABLED=true` with the signing secret to keep all other outbound services held. Card and bank numbers never reach ProTech OS (Stripe's own fields collect them); we keep brand or bank name and the last 4 digits.

## Verifying invoice delivery

The ordinary send action claims one provider request for the current invoice. A second caller or a repeated approval cannot send an extra copy. Invoices and reminders require a successful provider response with a receipt ID. Delivery is held for review if that ID is missing or blank, the provider reports a conflict, the response contradicts a receipt, the provider times out or the worker exits without recording the outcome. An administrator checks the original recipient, attempt time and provider reference when available, then records the provider outcome and supporting note. A verified send requires its date. Confirming that the provider never accepted the message leaves the invoice ready for a separate action.

An administrator can choose **Invoice actions → Send another copy** for an already sent invoice. Confirm the current recipient, balance and reason. Changed details, another attempt, an unresolved contact or a pending transfer stop the resend. The original invoice number and first delivery date stay intact. Sending another copy does not collect payment. The `money_invoice_get` tool reports delivery separately from settlement. It cannot resolve an attempt, request a copy or collect a payment.

## Confirming payment

Payments shows the bank transfer notice and the settled receipt separately. Each email is reserved once before a provider request. A successful response needs a provider ID. A missing confirmation, conflict, timeout or interrupted request requires an office check with the provider. There is no automatic retry. An older entry marked sent without provider evidence appears as previously recorded. `money_payments` and `money_payment_get` expose only the phase, time and status of each email. This does not change the payment, its public receipt or the invoice balance.

Use `money_invoice_get` or the read-only invoice detail API to check `settlement.state` and `settlement.paid`. A bank transfer still clearing shows `processing`. Disputes, pending refunds and conflicting records show `review`. Both states pause payment buttons on the project portal. The invoice can still carry a reserved credit during a dispute. Use `money_payments` to check individual receipts. Payment details require both CRM and Account Balances read access.

## Invoice payment instructions

New invoices offer bank transfer (ACH) first and also accept cards. The stock instructions no longer invite checks. If online payment is unavailable, the page directs the payer to contact the office. Staff can still record a check already received.

Payment settings apply to new schedules and standalone invoices. Each schedule keeps the payment instructions in effect when it was created. Invoices for that schedule keep the same wording. Migration `0102_invoice_instructions.sql` records the previously displayed payment text once for existing invoices and agreements. It leaves the source settings and existing invoice rows untouched. Only the exact former default is replaced for new work. Custom text stays in use.

The `money_payment_settings` tool distinguishes standard bank-first instructions from custom wording. Custom text and checkout links stay private. See `tests/server/payment-terms.test.ts` and `tests/e2e/payment-terms.spec.ts`.

## Customer and agreement checks

A saved signature stays attached to its original agreement. If a job has moved to another customer, the office must reconcile the original customer and job before setup resumes. A name, address or phone number cannot authorize a reassignment. A conflicting handoff leaves the lead open and creates no installation tasks, deposit or new payment link.

Invoice issuance, approval, delivery, checkout and follow-up recheck the customer. Earlier payment links cannot show the new owner's job. Use `money_milestone_check` for the reason a milestone is held. `proposals_payment_schedule` returns no terms for a conflicting link. Existing jobs without a ProTech OS agreement keep their separate billing workflow.

## Card fees

At checkout the payer chooses a payment method after the server prepares the total. The app cannot yet verify card fee eligibility at that point. New Stripe checkout requests therefore add no fee, even when a saved rate is on. Bank payments also have no added fee. The office sees the saved preference and the actual client rate separately. Other settings can be saved without editing either fee field.

The tool `money_payment_settings` reports whether the fee is configured and applied. It omits the rate and any card details. Only the isolated local test provider simulates a credit card fee. The guard leaves earlier payment intents, receipts, provider costs and invoice balances as recorded. See `tests/server/card-fees.test.ts` and `tests/e2e/card-fees.spec.ts`.

## Who sees what (on the server)

| Who | Invoices, payments, amounts, settings | Refund, void, undo a payment, live switch, settings | The pay page |
| --- | --- | --- | --- |
| Admins (Ben) | yes | yes (signed in) | — |
| Account Balances users (e.g. Val) | yes; make invoices, record checks, ask Ben to send | no | — |
| Project managers, technicians | **no** (403; D-39) | no | — |
| Grok and Codex | Read settings with Account Balances. Client invoices and payments also require CRM. | no | — |
| The client | only their invoice, through its private link | — | yes, no login |

The caller needs both the account permissions and matching read scopes. The `money_payment_settings` tool shows fee status, delivery switches and Stripe readiness without keys or webhook addresses. It cannot change settings or make a test payment. The `money_invoices`, `money_invoice_get`, `money_payments` and `money_payment_get` tools share the same field restrictions as the token API. They omit checkout and verification links, contact details, staff notes, payment method details and processor references. The same exclusions apply to token CSV exports and search.

## Screens

| Route | File | What |
| --- | --- | --- |
| `/pay/:token` (public) | `client/src/pages/pay/PayPage.tsx` `PayPage` | Invoice summary, amount due, "Bank transfer (ACH) · No fee" and "Card", Stripe's Payment Element (Financial Connections bank login, micro-deposits fallback), processing/verification notices, payments made, the job's payment schedule, terms, link to the printable invoice. Phone first (≥ 40 px targets, no sideways scroll). |
| `/pay/:token/receipt/:paymentId` (public) | same, `ReceiptPage` | Paid / processing, amount (card fee shown), method, date, invoice, balance now, print. |
| `/pay/:token/invoice` (public) | same, `PrintableInvoice` | Letter-size invoice with the ProTech logo, bill-to, project, lines, totals, payment schedule, terms and the pay address; **Print or save as PDF**. |
| `/payments` (Finance → **Payments**) | `client/src/pages/money/payments.tsx` | Totals (received, Stripe fees, refunded, net, bank payments clearing); filters (search customer/job/invoice, from/to, status, method); table on desktop, cards on phones; **Export CSV**; a payment's details with **Refund…** (admin, amount, reason, confirm) and **Undo** for payments recorded by hand; **Payment settings** card. `?payment=<id>` opens one. |
| `/invoices/:id` | `client/src/pages/money/invoice-detail.tsx` | One invoice: amount, paid, balance, due, who and which job, send state (waiting for Ben / held with the reason / sent), lines, **Copy pay link**, client view, printable, **Email it now** (admin) or **Ask Ben to send it**, **I sent the link myself**, **Record a payment**, **Void** (admin), payments, payment schedule. |
| `/invoices` | `client/src/pages/money/invoices.tsx` | New card **Invoices from ProTech OS** (open first, search, show all); the Stripe card now shows the mode and links to Payments; reminders accept `{payLink}`. The rest is unchanged. |
| `/projects/:id?tab=invoices` | `client/src/pages/crm/job-money.tsx` + `client/src/pages/money/billing.tsx` `BillingCard` | **Invoices and payments** on top: invoiced / paid / balance / overdue, "Issue invoices automatically as milestones come due" switch, each invoice (copy pay link, record a payment, client view), payments, **New invoice**. Each milestone shows its invoice (number, open balance, sent/held/waiting) and **Issue invoice now**; "Record a D-Tools invoice" stays for invoices sent before. |
| `/customers/:id` (Overview) | `client/src/pages/crm/customers.tsx` + `BillingCard` | The customer's invoices, payments and balance (finance viewers only); **New invoice** for work without a job. |
| Today | `server/money/today-cards.ts` | **Payments** card: received this week, bank payments clearing, overdue invoices (admins and Account Balances users). |

## Data (migration `0035_payments.sql`, `core` schema)

`invoice_number_seq` (starts at 1001), `invoices` (number, source key, kind, status, job, customer, milestone, change order, lines, amount, paid, pending, due date, pay token, sent/approval/void state), `payments` (the ledger: method, status, provider and reference, livemode, amount, card fee charged, toward invoice, Stripe fee, refunded, method detail, processing/verification state, settled, undone, receipt state), `payment_receipts` (provider outcome by payment and phase), `payment_refunds`, `stripe_events` (each webhook event once). `invoice_schedules.auto_invoice` (new schedules built on acceptance: on; schedules typed in on older jobs: off). `invoice_reminders.invoice_id` (reminders for invoices that are not milestones; `milestone_id` and `job_id` may now be empty). Payment settings live in `money_settings` under `payments`.

## Interfaces (for the client portal, QuickBooks sync and automations)

| What | Where | Notes |
| --- | --- | --- |
| `issueInvoice(db, { sourceKey, kind, jobId, customerId, label, amountCents, dueDate?, milestoneId?, changeOrderId?, autoSend? })` → `{ invoiceId, number, payUrl }` | `server/money/invoices-api.ts` | Idempotent per source key, and per milestone (one live invoice each). The customer comes from the job when not given. `autoSend` overrides the setting for this one invoice. A voided invoice frees its source key. |
| `invoicePayUrl(db, invoiceId)` | same | `APP_URL/pay/<token>`. |
| `issueChangeOrderInvoice(db, { changeOrderId, jobId, customerId, label, totalCents, autoSend? })` | same | Applies "Change orders invoiced on acceptance" (default 100%); source key `change-order:<id>`. P2 may call this, or `issueInvoice` with `kind: 'change_order'` and its own amount. |
| Deposit at signing | `server/money/automation.ts` `onAccepted` | On `onProposalAccepted` the schedule is made if missing and the deposit invoice is issued at once, so the client portal can link to its pay page right after signing: find it with `issueInvoice(db, { sourceKey: 'milestone:<depositMilestoneId>', kind: 'deposit', milestoneId, … })` (returns the existing one) or `invoicePayUrl`. |
| `onInvoiceIssued`, `onPaymentRecorded`, `onPaymentChanged` | `server/money/events.ts` | `invoiceIssued` once per invoice. `paymentRecorded` once, when a payment first counts as money received (a card when it succeeds, a bank payment when it clears, a check when recorded); never for pending or failed attempts. `paymentChanged` for every later change of such a payment (refund, dispute, a payment by hand undone: status `failed`). |
| `runInvoiceAutomation(db, { jobId?, today? })` | `server/money/automation.ts` | Also runs in `money-daily` and when the closeout triggers the final invoice. |
| `createMilestoneSchedule` | `server/money/milestones.ts` | Unchanged signature. Now idempotent for the system's acceptance call (`terms: 'proposal'`, `userId: null`): a second call returns the schedule already built, so proposals, automations and payments can each call it. Refused once an invoice is issued from the schedule. |
| `decideInvoiceApproval` | `server/money/approvals.ts` | Unchanged; approving a milestone that has a ProTech OS invoice now emails that invoice (`onMilestoneApproved`). |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| PAY-001 | Invoices issued by ProTech OS, numbered INV-1001, INV-1002 … from a database sequence; a number already recorded on a milestone (from D-Tools/QuickBooks) is skipped. | "invoices … the same as D-Tools" | `server/money/invoices.ts` `allocateNumber` | S "numbers invoices…" |
| PAY-002 | One invoice per source key (milestone, change order, by hand) and one live invoice per milestone; asking again returns it. Voiding frees the source key so the same source can be invoiced again with a new number. | No duplicate invoices | `issue`, `voidInvoice` | S "numbers invoices…", S "only an admin voids…" |
| PAY-003 | Kinds: deposit, progress, final, change order, service, other. Statuses: draft → issued → sent → partially paid → paid; void. Balance due = amount − paid (bank payments clearing shown apart). | D-Tools-style | `shared/payments.ts` | S "PAY rules" |
| PAY-004 | `issueInvoice` / `invoicePayUrl` (the contract); `emitInvoiceIssued` on every new invoice. | P2/P3 contract | `server/money/invoices-api.ts`, `events.ts` | S |
| PAY-005 | Customer timeline: invoice issued, sent, voided; payments and refunds. | One history | `addTimeline` calls | – |
| PAY-010 | Sending emails the invoice with a **View and pay** button to the client's email, greeting by first name. Held (with the reason) when: no email, no real first name ("Hi {Name},"), "Email invoices" off, `OUTBOUND_ENABLED` off, no send-from address, or the email service refuses. Admins are told when an automatic send is held. | Hard rule; MNY-020 greeting check | `sendInvoice`, `server/money/emails.ts` | S "…approving sends it…", S "…automatic sending on…" |
| PAY-011 | **I sent the link myself** marks it sent (e.g. Ben texted the link). Sent = the milestone counts as invoiced (reminders start). | Email may be off | `markSent`, `POST /api/money/invoices/:id/mark-sent` | S "overdue reminders…" |
| PAY-012 | Printable invoice: logo, bill-to, project, lines, totals, payment schedule, terms, pay address; print or save as PDF. | "PDF/printable view" | `PrintableInvoice` | B "…the printable invoice" |
| PAY-013 | Public pay page at `/pay/<43-character token>`: no login, never cached or indexed, rate-limited; shows no internal ids, costs or notes. | Clients pay from phones | `server/money/pay-routes.ts`, `PayPage` | S "shows the invoice without internal ids…", B |
| PAY-014 | The amount is the invoice's open balance, worked out on the server (the full amount, or what is left after earlier payments); the browser never sends an amount. Nothing is payable while a bank payment for the balance is clearing. | Safety | `publicInvoiceView`, `POST /:token/intent` | S |
| PAY-015 | Pay by **card** or **bank (ACH)** with Stripe's Payment Element on a PaymentIntent (`card`, or `us_bank_account` with instant bank login through Financial Connections and micro-deposits when the bank is not listed). Stripe.js loads only on the pay page. | Ben: card or ACH | `server/money/stripe.ts`, `StripeForm` | S, B |
| PAY-016 | Receipt page after paying; receipt email (paid, or "processing" for a bank payment) only with "Email receipts" on, sending on and a send-from address; held otherwise. | Receipts | `sendReceipt`, `ReceiptPage` | S "receipts are held…", B |
| PAY-017 | Only the isolated local credit card example includes a simulated fee. Real checkout withholds unverified fees. Earlier receipts keep the amount charged. | Checkout eligibility | `checkoutFees`, `PaymentSettingsCard` | S and B card fees |
| PAY-018 | Bank payments show **processing** until they clear (Stripe `payment_intent.succeeded`); then paid. A bounced bank payment becomes failed, reopens the invoice and tells the admins. Micro-deposits show Stripe's verification link. | ACH takes days | `intentState`, `applyPaymentIntent` | S "ACH stays processing…", S "…micro-deposits…", B |
| PAY-019 | A declined card is recorded as failed (with Stripe's reason); the client can try again. | – | same | S "a declined card…", B |
| PAY-020 | Stripe modes: **off** (the page directs the payer to the office), **test** (`sk_test_`/`pk_test_`), **live** only with live keys **and** Live payments on **and** production permission (`STRIPE_PAYMENTS_ENABLED=true` with the webhook secret, or the existing `OUTBOUND_ENABLED=true` path). Mixed or unknown keys are off. Keys never leave the server. `STRIPE_SECRET_KEY`, `STRIPE_PUBLISHABLE_KEY` (Fieldline's `STRIPE_TEST_*` names are read when these are not set). | Hard rule | `stripeState` | S "refuses live keys…" |
| PAY-021 | Every Stripe write has our idempotency key: the PaymentIntent (invoice + method + amount + paid so far + day: reopening the page reuses it) and each refund. No SDK auto-retries. | Hard rule | `pay-routes.ts`, `refundPayment` | S |
| PAY-022 | Webhook `POST /api/webhooks/stripe`: raw body checked against `STRIPE_WEBHOOK_SECRET` (400 when wrong, 503 when not set); each event handled once (`stripe_events`, errors retried by Stripe); the PaymentIntent is read back from Stripe before anything is recorded, so a forged event body cannot mark anything paid. Handles `payment_intent.succeeded/processing/payment_failed/requires_action/canceled`, `checkout.session.completed`, `charge.refunded`, `charge.dispute.created`; events for anything else (e.g. Fieldline's own test deposits) are recorded as ignored. | Hard rule | `server/money/webhooks.ts` | S "refuses unsigned…", S "…a forged event body…" |
| PAY-023 | Stripe's fee comes from the charge's balance transaction (fetched when not expanded); net = amount − fee − refunds. | "fees, net" | `applyPaymentIntent` | S |
| PAY-024 | A test event while running live (or the reverse) is ignored; refunds refuse a payment made in the other mode. | Keep test and live apart | `handleStripeEvent`, `refundPayment` | S |
| PAY-025 | A fake Stripe (PaymentIntents, charges, fees, refunds, disputes, events) for tests and local runs (`PAYMENTS_FAKE_STRIPE=1`, ignored in production); the pay page shows a stand-in form in its place. | No real money in tests | `server/money/stripe-fake.ts`, `FakeForm` | S, B |
| PAY-030 | Payments ledger: every payment, from Stripe or recorded by hand, with method, status (processing, paid, failed, refunded, partly refunded, disputed; undone), Stripe's fee, net, invoice, job, customer, refunds; brand/bank and last 4 only. | "list of payments" | `core.payments`, `server/money/payments.ts` | S |
| PAY-031 | Record a payment by hand (check, cash, wire, a card or ACH taken elsewhere) on an invoice: never more than what is open. **Mark paid** on a milestone (MNY-024) goes through the same ledger (toward its invoice if it has one). An admin can undo a payment recorded by hand (kept, marked undone); a payment made online is refunded instead. | One ledger | `recordManualPayment`, `voidManualPayment`, `POST /api/money/milestones/:id/paid` | S "Mark paid on a milestone…", B "…a check recorded by hand…" |
| PAY-032 | Refunds, full or partial, by an admin signed in who confirms; Stripe refunds the card/bank; refunds come off what the payment put toward the invoice first; the invoice (and its milestone) reopens. Audited. | "refund (full/partial, admin, confirm)" | `refundPayment`, `POST /api/money/payments/:id/refund` | S "refunds…", B "…a partial refund by an admin" |
| PAY-033 | A dispute marks the payment disputed and tells the admins. | Know at once | `intentState`, `afterChange` | S "a dispute…" |
| PAY-034 | `emitPaymentRecorded` once per payment when it first counts as money in; `emitPaymentChanged` for later changes (see Interfaces). | P3 contract | `announce` | S |
| PAY-035 | The invoice's paid amount, pending amount and status follow the ledger. Fully paid → its milestone is paid (source Stripe or by hand) and a paid deposit confirms "Deposit cleared" (Purchasing's gate); a refund that reopens it un-pays the milestone. | MNY-024 | `recomputeInvoice` | S "a card payment is recorded…" |
| PAY-036 | Payments page: filters (dates, status, method, customer/job/invoice search), totals (received, Stripe fees, refunded, net, clearing). | – | `listPayments`, `payments.tsx` | S "lists payments…", B |
| PAY-037 | CSV export with the same filters (formula-safe cells). Audited. | Bookkeeping | `paymentsCsv`, `GET /api/money/payments.csv` | S |
| PAY-038 | A payment's details: amounts, card fee charged, toward invoice, fee, refunds, receipt state, links to the invoice, job and customer. | – | `PaymentDialog` | B |
| PAY-040 | Automatic schedules use the agreed deposit at acceptance, all prewire finished where applicable, the first actual installation and usable handover. The daily worker, acceptance and manual issuance share the same evidence and duplicate checks. Handover notification evaluates only the final installment. | Ben: "progress payments … automatically" | `server/money/automation.ts` | S "issues the deposit at acceptance…" |
| PAY-041 | "Send invoices automatically" (default **off**): on → the invoice email with its pay link goes out by itself (held if anything is missing); off → it waits for Ben: milestone invoices through the milestone approval (inbox item "invoice:<milestone>", the same one the existing send-for-approval flow uses), other invoices as an "Invoice to send" item; one tap (approve) sends it. Account Balances users ask Ben; Ben can **Email it now**. | Reuse the approval flow | `requestSendApproval`, `onMilestoneApproved`, inbox handler `money.invoice_send` | S "…waits in Ben's inbox…", S "…automatic sending on…" |
| PAY-042 | The closeout's **Trigger the final invoice** issues the final invoice right away on schedules that invoice by themselves. | "final when the job is complete" | `triggerFinalInvoice` | S |
| PAY-043 | Approved deposit, service and other standard overdue emails at 7, 14 and 30 days include the payment link. Project installments and signed changes stay in private office review. See MNY-030. | – | `runInvoiceReminders` | S "overdue reminders carry the pay link…" |
| PAY-044 | Only schedules that invoice by themselves take part: schedules the system built on acceptance are on; schedules typed in on older D-Tools jobs are off until someone switches "Issue invoices automatically" on the job (so invoices D-Tools already sent are never issued twice). | Safe start | `invoice_schedules.auto_invoice`, `PUT /api/money/jobs/:id/auto-invoice` | S |
| PAY-045 | Change-order invoices: `issueChangeOrderInvoice` (or `issueInvoice` kind `change_order`) when a change order is accepted; "Change orders invoiced on acceptance" = 100% by default (the full amount), or a set share. | Ben: "change orders the same: accept, sign, pay, and then an invoice" | `invoices-api.ts` | S "a change order is invoiced in full…" |
| PAY-046 | The deposit invoice exists the moment the proposal is accepted, so the client can pay it right at signing (the portal links to its pay page). | D-Tools parity | `onAccepted` | S |
| PAY-050 | Payment settings (admins; everyone in finance sees them): send automatically, email invoices, email receipts, read-only card fee status, change-order share, invoice terms. Audited. | – | `PUT /api/money/payments/settings`, `PaymentSettingsCard` | S |
| PAY-052 | **Live payments** switch: admin, signed in, types LIVE in a confirm dialog; audited on and off; the ordinary settings save cannot change it. | Hard rule | `POST /api/money/payments/settings/live` | S "refuses live keys…" |
| PAY-053 | The settings card shows the Stripe mode, what is missing, and the webhook address to give Stripe. | Setup | `GET /api/money/payments/settings` | B |
| PAY-060 | Job's Invoices tab: invoices, payments, balance, new invoice, record a payment, copy pay link, issue a milestone's invoice now, per-job automatic invoicing. | – | `BillingCard`, `job-money.tsx` | B "the job's Invoices tab…" |
| PAY-061 | Customer page: the customer's invoices, payments and balance; new invoice without a job. | – | `BillingCard` | – |
| PAY-062 | Today: **Payments** card (received this week, clearing, overdue invoices). | "Today/Ben shows payments received and overdue" | `today-cards.ts` | – |
| PAY-063 | Invoices page: **Invoices from ProTech OS** (open first, search, all). | – | `invoices.tsx` | – |
| PAY-064 | Invoice page for the office (send, mark sent, record a payment, void, copy link, printable). | – | `invoice-detail.tsx` | B |
| PAY-070 | Invoices and payments only for admins and Account Balances users, on the server (`seesFinances`); project managers and technicians get 403 and no Payments link. | D-39, MNY-002 | `payments-routes.ts` | S, B "project managers and technicians never see payments…" |

## Before going live (what Ben sets up outside ProTech OS)

1. **Stripe keys** (Vercel settings): `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` from the Stripe dashboard. Start with the **test** keys (`sk_test_…`, `pk_test_…`) and pay an invoice with Stripe's test card 4242 4242 4242 4242 and test bank.
2. **Bank payments**: in Stripe → Settings → Payment methods, turn on **ACH Direct Debit** (and Financial Connections, which it uses for the bank login).
3. **Webhook**: in Stripe → Developers → Webhooks, add the endpoint `https://<your ProTech OS address>/api/webhooks/stripe` with the events `payment_intent.succeeded`, `payment_intent.processing`, `payment_intent.payment_failed`, `payment_intent.requires_action`, `payment_intent.canceled`, `charge.refunded`, `charge.dispute.created`, `checkout.session.completed`; put its signing secret in `STRIPE_WEBHOOK_SECRET`. Test and live mode each have their own endpoint and secret: change the secret when you go live.
4. **Going live**: replace the keys with the live ones (`sk_live_…`, `pk_live_…`) and the live webhook secret, set `STRIPE_PAYMENTS_ENABLED=true` on production only, then Payments → Payment settings → **Live payments** (type LIVE).
5. **Client emails** (optional): Payments → Payment settings → "Email invoices …" and/or "Email receipts …", plus a send-from address (Invoices → Overdue reminders → Send from) and `RESEND_API_KEY` with sending on.
6. `APP_URL` must be the public address, so pay links in emails point to it.

## Notes and decisions made for Ben

- **Who sends.** Ben (admin) sends invoices; Account Balances users make invoices, record checks and ask Ben to send. With "Send invoices automatically" off (the default), every invoice waits in the inbox for one tap.
- **Card fees** are held at zero on new client payments. The original saved preference stays visible to the office.
- **Change orders** are invoiced in full on acceptance by default; set a share (e.g. 50%) in the settings if you want a deposit instead.
- **Older D-Tools jobs** keep working as before: their schedules do not issue invoices by themselves until "Issue invoices automatically" is switched on for the job, and an invoice sent from D-Tools can still be recorded by its number.
- **Paying the balance.** The pay page always asks for the whole open balance (no client-chosen partial amounts); a check for part of it can be recorded by hand.
- **Pay links** do not expire; voiding the invoice stops payment on it. The token is stored with the invoice so the link can be sent again.
- **Fieldline's Payments page** (Proposals → Payments, FLD-127's embedded checkout) is unchanged and stays test-only; its Stripe events reaching the new webhook are ignored.
- **Not built:** client-chosen partial payments, saving a client's card or bank for later (autopay), service-plan billing through Stripe (still prepared only), refunds of a card fee alone, and a server-made PDF file (the printable page prints or saves as PDF).
