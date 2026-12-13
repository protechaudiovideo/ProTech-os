# Money, service desk and closeout — feature list

New in ProTech OS (platform review `docs/platform-review-2026-12.md` §5.7 "Money", §5.8 "Service desk", the closeout part of §5.3; decisions D-39, D-40, D-41, D-42). Milestone invoicing, overdue reminders, QuickBooks (read only), labor variance, the Timeclock project rule and open-clock alerts, the job closeout, and the **Service** module (tickets, client sites and their equipment register, service plans). ID prefixes **MNY** (money and closeout) and **SVC** (service desk).

Status: built. `S` = server test (`tests/server/money-service.test.ts`), `B` = browser test (`tests/e2e/money-service.spec.ts`, desktop and phone).

**Nothing here sends, charges or writes anywhere outside ProTech OS by itself.** Since Dec 13 ProTech OS also issues its own invoices with a pay link and takes card and ACH payments through Stripe ([payments.md](payments.md), PAY-xxx); an invoice already sent from D-Tools or QuickBooks can still be recorded by its number. Client reminder emails are off by default and also need `OUTBOUND_ENABLED=true`. QuickBooks is read only and off without its keys. Stripe is prepared only (nothing is charged even with a key). UniFi is read only and off without its key. Slack "payment received" goes through `notifySlack`, which holds everything while sending is off.

## Who sees money (MNY-002, enforced on the server)

| Who | Invoices, amounts, payments, QuickBooks, service billing amounts and rate | Plan prices | Labor hours | Closeout | Service tickets |
| --- | --- | --- | --- | --- | --- |
| Admins (Ben) | yes; approves invoices, service billing and renewals | yes | yes | yes | all |
| Account Balances users (`balances` view or more) | yes ("business finances") | yes | yes | — | as their Service level |
| Project managers (Mike: Projects manage, Proposals edit, no Account Balances) | **no** (D-39: not the business's finances) | yes (list prices, like a proposal) | yes | runs it | manage: coverage, billing preparation (hours only), sites, plans |
| Technicians | **no** | no | no | confirm lines installed | edit: open, update, log work, add equipment |
| Virtual assistants | no (unless given Account Balances) | yes (Proposals view) | no | — | edit |
| Bots (tokens) | never | — | — | never confirm installed | `service:*` scopes; never billing amounts |

This is deliberately **stricter** than the job lifecycle's `seesMoney` (admins, Proposals or Account Balances), which covers scope prices such as change-order lines. Invoices and payments use `seesFinances` (`shared/money.ts`): admins and Account Balances users only. So Mike keeps change-order prices but never sees invoices, payments or service billing totals; technicians see neither.

## Screens

| Route | File | What it shows |
| --- | --- | --- |
| `/projects/:id` → **Invoices** (office only) | `client/src/pages/crm/job-money.tsx` `InvoicesTab` | Set up the schedule (terms + total), each milestone with due date and why, amount (flagged if changed), status (Not invoiced / Invoiced / Paid / Overdue), the pre-send check, **Send for approval**, admin **Approve / Send back**, **Record invoice** (number + link), **Mark paid**, reminders sent or held. `?tab=invoices` opens it. |
| `/projects/:id` → **Labor** (project managers, office) | same, `LaborTab` | Budget vs clocked hours, variance and % used, by person and by type; set the budget (or use the proposal's hours). |
| `/projects/:id` → **Closeout** (field team, project managers) | same, `CloseoutTab` | Lines confirmed installed one by one, open change orders (or acknowledge), **Add to the service register**, **Client guide (PDF)** with or without logins, rack printouts, service plan (enroll / declined), **Trigger the final invoice**; the six-step checklist. |
| `/invoices` (sidebar Finance → Invoices; admins and Account Balances users) | `client/src/pages/money/invoices.tsx` | Owed, overdue, due in 30 days, reminders held; due list; every job's schedule (total, invoiced, paid, owed); labor variance and untagged hours; QuickBooks (connect, read now, disconnect); Stripe status; recent payments; overdue-reminder settings. |
| `/service` (sidebar Operations → **Service**) | `client/src/pages/service/ServiceApp.tsx` | Tickets: open / resolved / all, search, stats (open, high or urgent, clients on a plan, free work in 30 days), New ticket. Table on desktop, cards on phones. |
| `/service/tickets/:id` | same | Status, priority, assignee, service day (Fridays), covered/billable, RMA link, resolution; client, plan, site, OvrC, job; work log (free remote fixes), Timeclock service-call time; billing (prepare → approve → invoice number). |
| `/service/sites`, `/service/sites/:id` | `client/src/pages/service/sites.tsx` | Client sites; a site's equipment register (serial / MAC / IP, warranty date), add or remove equipment, UniFi device health, OvrC link, the jobs' logins and racks, the site's tickets. |
| `/service/plans` | `client/src/pages/service/plans.tsx` | The four tiers (prices for those who see prices), plans with renewal date and renewal state, Enroll, End now, admin Approve renewal / Not renewing; Stripe status. |
| Timeclock → Settings (admins) | `client/src/pages/timeclock-app/pages/settings.tsx` `RequireProjectCard` | "Require a project for on-site, service call and consultation" (default on). |

## Data (migration `0029_money_service.sql`, `core` schema)

`invoice_schedules` (per job: terms, total and where it came from, accepted date), `invoice_milestones` (label, %, due point, scheduled and actual amount, manual due date, closeout trigger date, approval, invoice number/link, payment; hidden instead of deleted; invoice numbers unique), `invoice_reminders` (one per milestone and level), `qbo_connection` (tokens sealed with `DATA_ENCRYPTION_KEY`), `qbo_invoices` (read-only mirror), `job_budgets`, `job_closeout`, `money_settings` (reminder template and switch; service hourly rate), `service_sites`, `site_equipment` (one row per Projects line per site; removed rows hidden), `service_plans` (one active plan per customer), `service_tickets` (number, coverage, billing, `source_ref` unique for bots), `service_work_logs`. The migration also gives existing built-in roles their Service level (Project Manager manage; Technician and Virtual Assistant edit).

Settings (all optional, all off without them): `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_REDIRECT_URI` (defaults to `APP_URL/api/money/qbo/callback`), `QBO_ENVIRONMENT` (`production` | `sandbox`), `STRIPE_SECRET_KEY` (shown only; nothing is charged), `UNIFI_SITE_MANAGER_API_KEY`.

## Interfaces for the lead (wire at merge)

| What | Where | Notes |
| --- | --- | --- |
| `requestInvoiceApproval(db, milestone)` / `setInvoiceApprovalHandler(fn)` | `server/money/approvals.ts` | Called when a milestone passes the pre-send check and is sent for approval (`approval_status = pending`). Default: notification to admins linking to `/projects/<job>?tab=invoices`. Wire to `postInboxItem` (type "invoice send", dedupe key `invoice:<milestoneId>`, subject = customer, title = "<label> (<percent>%) — $amount", evidence = the job's Invoices tab). The answer calls `decideInvoiceApproval(db, id, 'approve' \| 'decline', userId, note)`. The admin **Approve / Send back** buttons on the Invoices tab are the temporary path. |
| `requestServiceBillingApproval(db, ticket)` / `setServiceBillingApprovalHandler(fn)` | `server/service/approvals.ts` | Called when a ticket's billing is prepared (`billing_status = pending_approval`). Default: admin notification to `/service/tickets/<id>`. Dedupe key `service-billing:<ticketId>`. Answer with `decideServiceBilling(db, ticketId, 'approve' \| 'decline', userId, note)` (decline returns it to "prepared"). |
| `requestPlanRenewalApproval(db, plan)` / `setPlanRenewalApprovalHandler(fn)` | same | Called 30 days before a renewal (daily job). Dedupe key `plan-renewal:<planId>:<renewalDate>`. Answer with `decidePlanRenewal(db, planId, 'approve' \| 'decline', userId, note)`: approved plans roll to the next period on the date; declined plans end on the date. |
| Today cards | `server/money/today.ts` | `invoicesDueCard(db, days = 7)` (finance viewers only), `openTicketsCard(db)` (Service view), `plansRenewingCard(db, days = 30)` (Service manage; drop `priceCents` for non-finance), `openClocksCard(db, hours = 12)` (admins / Timeclock managers). `GET /api/money/today` already applies these rules. |
| `createMilestoneSchedule(db, jobId, { terms?, milestones?, totalCents?, acceptedOn?, userId })` | `server/money/milestones.ts` | For Proposals (plan 5.9) on acceptance. Without arguments it uses the accepted proposal's schedule and total (`proposals.projects` linked to the job), else the business rules' standard terms and the D-Tools price. |
| `recordPayment(db, milestone, …)` | `server/money/approvals.ts` | Marks paid (manual or QuickBooks), timeline entry, Slack `payment_received` (gated); a paid deposit confirms the job's "Deposit cleared", which Purchasing's `isDepositCleared` already reads (one flag). |
| `registerStageAuto(key, fn)` | `server/lifecycle/stages.ts` | New small seam: other modules work a stage out. Money registers "Final invoice" (final milestone invoiced or paid) and "Service" (closeout plan step done or the client has a plan). |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| MNY-001 | Money and service never send, charge or write outside ProTech OS on their own; every outside call is behind its keys, a switch that defaults off and/or `OUTBOUND_ENABLED`. | Hard rule | all | S |
| MNY-002 | `seesFinances`: invoices, payments, QuickBooks and service billing amounts only for admins and Account Balances users, on the server. Project managers and technicians get 403 / no amounts. | D-39 | `shared/money.ts`, `server/money/routes.ts`, `server/service/routes.ts` | S "…only finances see it", "tickets…amounts office only", B "technicians and project managers never see invoices" |
| MNY-010 | Milestone schedule per job: the accepted proposal's payment schedule, else the business rules' terms (Standard 50/40/10 or Whole-home 30/30/30/10); total from the accepted proposal, else the D-Tools price, else typed in. Parts always add up (the last takes the remainder). Rebuilding is refused once anything is invoiced or paid; old rows are hidden. | §5.7 | `server/money/milestones.ts` `createMilestoneSchedule`, `splitByPercent` | S "builds the 50/40/10 schedule…", B |
| MNY-011 | Due points: deposit on acceptance; the equipment milestone on the first install day = equipment delivery day (the job's install start); progress by date; the final 10% at substantial completion (the closeout's final-invoice trigger, else the job's Complete stage). A date set by hand wins. Status: Not invoiced, Invoiced, Paid, Overdue (past due and unpaid), with days overdue. | D-40, §5.7 | `dueDateFor`, `milestoneStatus` | S |
| MNY-012 | Amounts can be changed by hand before invoicing; the card shows "Changed from $X" and the pre-send check flags it. | Duplicate/odd amounts | `PATCH /api/money/milestones/:id` | S |
| MNY-020 | Pre-send check: customer with an email, a greeting with a real first name (catches "Hi {Name},", "Customer", blanks), amount = schedule, not already invoiced and the invoice number not used on another milestone. | §5.7 ("would have caught 'Hi {Name},' and the duplicate invoice") | `shared/money.ts` `preSendChecks`, `realGreetingName` | S, B "…catches a missing first name" |
| MNY-021 | **Send for approval** only when every check passes (409 with the reasons otherwise) → `requestInvoiceApproval` (default: admin notification). | Inbox approval | `POST /milestones/:id/request-approval` | S |
| MNY-022 | Ben approves or sends back (admins, signed in). | One decision maker | `decideInvoiceApproval` | S |
| MNY-023 | **Record invoice** (number + link from D-Tools/QuickBooks) only after approval; an admin may record without it with a written reason (e.g. invoices sent before ProTech OS). A number used on another milestone is always refused. Timeline entry. | D-Tools/QBO stay the author | `POST /milestones/:id/invoiced` | S |
| MNY-024 | **Mark paid** (date, reference, method): recorded in the payments ledger (PAY-031); timeline entry, Slack "payment received" through `notifySlack` (held unless Slack and sending are on). A paid deposit confirms the job's "Deposit cleared" (stage bar and Purchasing gate). Admins can undo a payment. | §5.7, PUR-004 | `recordPayment` | S |
| MNY-025 | Job summary count `invoiceMilestones`. | Job spine | `server/money/index.ts` | – |
| MNY-030 | Overdue reminders at 7, 14 and 30 days for invoiced, unpaid milestones: prepared once per level, admins notified in the app. | §5.7 | `server/money/reminders.ts` | S "overdue reminders…" |
| MNY-031 | The client email goes out only with "Email the client" on (default off), a send-from address, a first name, an email address and `OUTBOUND_ENABLED=true`; otherwise it is kept as **held** with the reason. Editable subject and message with placeholders. | Hard rule | `runInvoiceReminders`, Invoices → Overdue reminders | S |
| MNY-032 | Daily job `money-daily` (reminders, plan renewals). | – | `server/money/jobs.ts` | S |
| MNY-040 | QuickBooks Online, read only: off until `QBO_CLIENT_ID`/`QBO_CLIENT_SECRET` (+ `APP_URL` or `QBO_REDIRECT_URI`, `DATA_ENCRYPTION_KEY`) are set ("Off — add … in settings"). | §5.7, principle 4 | `server/money/qbo.ts` `qboStatus` | S, B |
| MNY-041 | Admins connect with Intuit OAuth (state checked; tokens sealed); disconnect any time. | – | `POST /qbo/connect`, `GET /qbo/callback`, `POST /qbo/disconnect` | S |
| MNY-042 | Hourly `money-qbo-sync` reads invoices and payments changed since the last read into `qbo_invoices`; a milestone whose invoice number has a zero balance in QuickBooks is marked paid (source QuickBooks, last payment date). **No writes** (creating invoices and bills is the next step, not built). | Replaces the 2-hour Notion sweep | `syncQbo`, `matchPaidMilestones` | S "…nothing is written" |
| MNY-043 | Stripe for service-plan billing: prepared only; plans record `billing_setup = not_set_up`. (Client invoice payments through Stripe: PAY-015, PAY-020.) | §5.7 "when you're ready to turn it on" | `stripeStatus` | S, B |
| MNY-050 | Labor variance per job: budgeted hours (typed in, else the accepted proposal's labor hours) vs hours clocked on the job's linked Timeclock projects (clock-out − clock-in − breaks; open entries not counted). Variance, % used, by person, by type. Hours only, no pay or cost. | §5.7 | `server/money/labor.ts` | S "compares budgeted hours…", B |
| MNY-051 | Untagged hours: share of clocked hours (last 30 days) not on a job, on the Invoices page. | "71% of hours are untagged" | `untaggedHours` | – |
| MNY-052 | Labor overview across jobs (Invoices page). | Owner dashboard | `laborOverview` | – |
| MNY-054 | Timeclock: on-site, service-call and consultation clock-ins (and switches) need a project — now a company setting, **on by default**; admins can switch it off. The clock-in form follows it. | §5.7 "required at on-site clock-in" | `server/timeclock/company-settings.ts`, `routes.ts`, `clock-in-form.tsx`, Settings | S "job clock-ins need a project…" |
| MNY-055 | Open-clock alerts: anyone clocked in for more than 12 hours gets a notification, and so do the admins, once per entry (hourly `timeclock-open-clocks`). | 46-hour open clock | `server/money/today.ts` `alertOpenClocks` | S "a clock open more than 12 hours…" |
| MNY-056 | PTO and sick leave with balances already exist in Timeclock (TCK-130..137); nothing changed. | §5.7 list | – | – |
| MNY-060 | Invoices overview (admins, Account Balances): owed, overdue, due in 30 days, held reminders, due list, jobs table, recent payments. | §5.2/5.7 | `client/src/pages/money/invoices.tsx`, `GET /api/money/overview` | S, B |
| MNY-061 | "Invoices" in the sidebar under Finance only for admins and Account Balances users; `/invoices` does not exist for others. | D-39 | `AppShell.tsx`, `App.tsx` | B |
| MNY-070 | Closeout tab and checklist: installed per line, no open change orders, service register, client guide, service plan, final invoice. | §5.3 closeout | `server/money/closeout.ts`, `CloseoutTab` | S, B |
| MNY-071 | **Confirm installed**, line by line, by a person on the team (technicians included) in a signed-in session; sets installed quantity, "Installed" and an activity-log entry; Undo. Bots never. | Principle 4, SPN-041 | `confirmLineInstalled` | S "…a bot token cannot" |
| MNY-072 | Open change orders (draft with lines, waiting for Ben, approved not sent) block the final invoice unless a project manager acknowledges them with a note. | §5.3 "open change orders check" | `closeoutView` | S |
| MNY-073 | **Add to the service register**: the job's site (created from its property) gets every installed line once (later runs update serials and MACs). | §5.8 site equipment | `syncRegister` | S, B |
| MNY-074 | Client guide PDF: logo, client and address, equipment installed by room (serial / MAC / IP), each rack top to bottom (locked version), logins summary (names and addresses only; usernames and passwords only when the project manager picks "With usernames and passwords", audited), service plan. No prices. | §5.3 "as-built and client guide" | `server/money/guide-pdf.ts`, `GET /closeout/guide.pdf` | S |
| MNY-075 | Service plan at closeout: enroll (tier, yearly/monthly, start) or record "declined". The lifecycle's **Service** stage is done once this step is. | "six finished clients … never set up" | `POST /closeout/plan`, `registerStageAuto('service')` | S, B |
| MNY-076 | **Trigger the final invoice**: needs every line installed and no open change orders (an admin can override with a reason); the final milestone becomes due today and admins are told. The lifecycle's **Final invoice** stage is done once that milestone is invoiced. | "final invoices go out a month late" | `triggerFinalInvoice`, `registerStageAuto('final_invoice')` | S |
| MNY-080 | Today cards: invoices due/overdue, open tickets, plans renewing, open clocks (`GET /api/money/today`, role-filtered). | §5.2 | `server/money/today.ts` | S |
| SVC-001 | **Service** module in the sidebar (Operations). Built-in roles: Project Manager manage, Technician and Virtual Assistant edit (migration adds it to existing roles). | §5.8, before Feb 1, 2027 | `shared/modules.ts`, `0029_money_service.sql` | S "Service is a module…", B |
| SVC-002 | Tickets: title, details, channel (call, text, email, AI voice line, in person), priority, status (New, Scheduled, In progress, Waiting, Resolved, Closed), assignee, service day (Friday slots), RMA link, resolution. Customer timeline entry. | §5.8 | `server/service/tickets.ts`, `ServiceApp.tsx` | S, B |
| SVC-003 | Covered or billable from the client's plan (an active plan → covered; else billable; warranty by hand). Only project managers and admins change it, and not once billing is prepared. | §5.8 | `defaultCoverage`, `PATCH /tickets/:id` | S |
| SVC-004 | Work log per ticket (remote fix, phone, on site), with "free" for Ben's 10–30 minute remote fixes; free work over 30 days on the Service page. | "see how much free work you're doing" | `POST /tickets/:id/logs`, `freeWorkSummary` | S, B |
| SVC-005 | Time from Timeclock: service-call entries on the ticket's Timeclock project, or on the job's linked projects, while the ticket is open. | §5.8 | `timeclockMinutes` | S |
| SVC-006 | Billing: billable minutes (Timeclock + logged, minus free; covered/warranty never billed) × the service hourly rate, rounded up to the quarter hour → **pending approval** (`requestServiceBillingApproval`) → Ben approves (admin) → the office records the invoice number. Project managers prepare it but see hours, not amounts. | §5.8 "hours plus rate, approval, then the invoice" | `prepareBilling`, routes | S |
| SVC-007 | Service hourly rate: a setting (admins); until set, the business rules' change-order labor rate ($125/h per technician, D-41). | Decision for Ben | `serviceRateCents`, `PUT /api/service/settings` | S |
| SVC-020 | Client sites: customer, property, name, address, OvrC deep link (https only), UniFi host id, notes. | §5.8 | `server/service/sites.ts` | S |
| SVC-021 | Equipment register: name, brand, model, room, quantity, serial, MAC, IP (split from Projects' "serial / MAC / IP" text), installed date, warranty date, notes; add by hand; remove = hidden. | §5.8 | `splitSerialMac`, routes | S, B |
| SVC-022 | The site page links the jobs' logins (Logins tab) and racks (Rack Builder; rack printouts on the closeout). | §5.8 "logins and the rack printout" | `siteLinks` | – |
| SVC-025 | UniFi Site Manager device health (read only, `GET https://api.ui.com/v1/devices`): online/offline per device; off without `UNIFI_SITE_MANAGER_API_KEY`; cached for a minute. | §5.8, official API | `server/service/unifi.ts` | S, B |
| SVC-040 | Plans: Essentials+ $69, Priority $169, Proactive $249, Signature $489 a month; annual 10% off (the default). Price frozen at enrollment. One active plan per client. | Ben's tiers | `shared/service.ts` | S |
| SVC-041 | Renewals: 30 days before, `requestPlanRenewalApproval` (default: admin notification); approved plans roll on the date; declined ones end; admins can also decide on the Plans page. | §5.7 renewal reminders | `runPlanRenewals`, `decidePlanRenewal` | S |
| SVC-042 | Plan prices only for people who see prices (admins, Proposals or Account Balances users). | Principle 6 | `GET /api/service/plans` | S, B |
| SVC-050 | MCP `service_ticket_create` (service:write): GrokBot call/text/email triage and the AI voice line open tickets; the same `sourceRef` opens one ticket; the client is matched by phone or email; returns covered or billable. | §5.8 | `server/service/tools.ts` | S |
| SVC-051 | MCP `service_ticket_list`, `service_ticket_get` (service:read): no billing amounts. | Bots read the desk | same | S |
| SVC-052 | MCP `service_site_equipment` (service:read): a site's register. | Tech questions | same | S |

## Notes and decisions made for Ben

- **Who sees invoices.** Invoices, payments and service billing amounts are for admins and Account Balances users only (D-39: Mike does not see the business's finances). This differs from change-order prices (Proposals users see those). If Val or another office person should see invoices, give them Account Balances "view".
- **Approvals until the inbox is wired.** Invoices, service billing and plan renewals notify admins; Ben approves on the job's Invoices tab, the ticket and the Plans page. The lead wires the inbox through the handlers above.
- **Recording old invoices.** An admin can record an invoice number without the approval step by giving a reason (for invoices already sent from D-Tools). Duplicate numbers are always refused.
- **The deposit.** Marking the deposit milestone paid also confirms "Deposit cleared" on the job (one flag with Purchasing). Undoing the payment does not undo the stage; use the stage's Undo on the job.
- **Final 10%.** "Substantial completion" is when a project manager triggers the final invoice at closeout (or the job is marked Complete).
- **Coverage.** An active plan makes a new ticket "covered" (remote and phone help). What each tier includes beyond that is Ben's to define; on-site work can be switched to billable on the ticket.
- **Service rate.** Until Ben sets it, service billing uses the change-order rate ($125/h per technician). Billable time rounds up to the quarter hour.
- **Renewals.** A renewal waits for Ben's approval 30 days out; if nobody decides, the plan stays active and keeps showing as "Renewal waiting for Ben".
- **QuickBooks.** Read only. Invoices are matched to milestones by invoice number, so record the QuickBooks/D-Tools number exactly.
- **Not built yet:** creating invoices or bills in QuickBooks; Stripe service-plan billing (client invoices are paid online since PAY-xxx); D-Tools labor-line hours as the labor budget (D-Tools does not send labor hours to ProTech OS; the proposal's hours or a typed budget are used).
