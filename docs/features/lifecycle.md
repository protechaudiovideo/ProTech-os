# Job lifecycle: stage gates, readiness, change orders, daily report, My day — feature list

New in ProTech OS (platform review `docs/platform-review-2026-12.md` §5.3 "the job lifecycle with stage gates", §5.5 "change orders: stop the leak", §5.6 "daily report and field app"; decisions D-39, D-41, D-42). Everything hangs off the job (the CRM project, `core.projects`) and its hub page. ID prefix **LIF**.

Status: built. `S` = server test (`tests/server/lifecycle.test.ts`), `B` = browser test (`tests/e2e/lifecycle.spec.ts`, desktop and phone, the My day test at 390 px wide).

Nothing here sends, orders or pays anything. Client messages are prepared only; every kind is **off** until an admin turns it on, and even then they go out only through the existing Auto SMS and email paths, which hold everything while `OUTBOUND_ENABLED` is not `true`.

## Who can do what (checked on the server)

| Who | Can |
| --- | --- |
| Anyone with Customers "view" | See the stage bar, readiness and change orders (without prices unless they see money). |
| Field team: Projects "edit" or more (technicians) | My day; the daily report; tick van sundries; capture a change (photo + note, no prices); view and reveal logins. A technician's "to order" line is a **needed** flag, never a purchase request (D-39). |
| Runs jobs: Projects "manage" (project managers) and admins | Confirm or undo stages, mark Ready (only with no blockers), schedule and crew, kickoff checklist, add/change/remove logins, remove change-order lines, edit the sundries template, see client messages and skip one. |
| Money: admins, Proposals or Account Balances users (as the business-rules page) | Change-order prices, totals and the PDF; with "runs jobs" also send for approval and mark sent. |
| Admins (Ben), signed in | Approve or send back a change order; switch client message kinds on. |
| Bots (token) | `change_order_add_item` (crm:write), `job_lifecycle_get` and `daily_report_list` (crm:read). Never reveal logins, confirm stages, price or approve. |

## Screens

| Route | File | What it shows |
| --- | --- | --- |
| `/projects/:id` (job hub) | `client/src/pages/crm/job.tsx`, `job-lifecycle.tsx` | Header actions **Design racks** (→ `/rack-builder/jobs/:id`, with the rack count) and **Start site intake**. The **stage bar** (14 stages, the current one highlighted, "What's blocking", **Mark … done** / **Mark ready**, **All stages** with details and Undo). Overview adds **Install** (dates, crew, Edit) and **Client messages** (project managers). New tabs: **Readiness** (readiness check per line, pull list, kickoff checklist, van sundries), **Change orders**, **Daily reports** (with "To order (from reports)"), **Logins**. `?tab=change-orders` (or `readiness`, `reports`, `logins`) opens a tab directly. |
| `/my-day` (sidebar "My day" for technicians and project managers) | `client/src/pages/my-day.tsx` | Phone-first: today's job(s), address with directions, Clock in/out, Daily report, Add-on / change (camera), Call client, Equipment (where it is, no prices), Logins, Pull list, Van sundries; "Coming up". |
| `/job-settings` (Admin → Job settings; project managers through "Edit list") | `client/src/pages/job-settings.tsx` | Client messages (send-from address, each kind's switch, subject and text; admins edit, others read only) and the van sundries checklist template. |
| Customer page | `client/src/pages/crm/customers.tsx` | **Start intake** (Intake "edit"), one of the customer hub's quick actions (CRM-HUB-009 in crm.md). |

## Data (migration `0026_lifecycle.sql`, all in the `core` schema)

`job_lifecycle` (install dates, crew, stage confirmations, kickoff, sundries ticks), `job_logins` (labels plain; username, password and notes sealed with `DATA_ENCRYPTION_KEY`; hidden, never deleted), `change_orders` (one draft per job by a partial unique index) and `change_order_items` (unique per job + dedupe key; removed lines kept), `daily_reports` (one per job, day and author), `lifecycle_purchase_requests` (the default purchasing-hooks store), `client_comms` (one per job and kind), `lifecycle_settings`. `intake.intakes.core_project_id` links an intake to its job.

## Interfaces for other work (wired by the lead at merge)

| What | Where | Notes |
| --- | --- | --- |
| `createPurchaseRequest(db, input)` / `setPurchasingHooks({...})` | `server/lifecycle/purchasing-hooks.ts` | Daily report "to order" calls this. Default stores rows in `core.lifecycle_purchase_requests` (`requested`, or `needed` for technicians), deduplicated. Purchasing replaces it with its own function at start-up; `listStoredPurchaseRequests` / `markHandedOff` move rows already stored. |
| `onOrderOutsideScope(db, { jobId, description, quantity, unitPriceCents?, orderLineRef })` | same | Purchasing calls this for an order line outside the accepted scope: it goes on the job's change-order draft once per `orderLineRef`. |
| `requestChangeOrderApproval(db, co)` / `setChangeOrderApprovalHandler(fn)` | `server/lifecycle/approvals.ts` | Called when a change order is sent ("Ready for Ben"). Wired to the approvals inbox (TOD-025, `server/inbox/lifecycle.ts`): a `change_order_send` item (dedupe key `change-order:<id>`) whose answer calls `decideChangeOrder(db, id, 'approve' | 'decline', userId, note)`; deciding on the job page settles the item. `setChangeOrderApprovalHandler(null)` goes back to the admin notification. |
| `missingDailyReports(db, date?)` | `server/lifecycle/daily-reports.ts`, `GET /api/lifecycle/daily-reports/missing` | Today page: jobs being installed today without a report. |
| `unsentChangeOrders(db)` | `server/lifecycle/change-orders.ts`, `GET /api/lifecycle/change-orders/unsent` | Today page: drafts with lines, waiting for Ben, approved but not sent, with totals. |
| Deposit cleared | the `deposit_cleared` stage confirmation (`job_lifecycle.stage_confirmations`) | A manual toggle until invoicing exists. If Purchasing adds its own "deposit cleared" toggle, the lead should make one read the other. |
| `registerStageAuto(key, fn)` | `server/lifecycle/stages.ts` | Another module works a stage out from its data. Money (docs/features/money-service.md) registers "Final invoice" (final milestone invoiced) and "Service" (closeout plan step done); a paid deposit milestone confirms "Deposit cleared". |
| Job summary counts | `server/lifecycle/index.ts` | `racks` (Rack Builder racks linked to the job; was `null`), `changeOrderLines`, `dailyReports`, `logins`. |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| LIF-001 | 14 stages Lead → Intake → Proposal → Accepted → Deposit cleared → Reconciled → Ordered → Ready → Scheduled → Installing → Punch list → Complete → Final invoice → Service. The job is at the first stage not done. | §5.3 | `shared/lifecycle.ts` `STAGES`, `server/lifecycle/stages.ts` | S "works stages out…" , B "a project manager sees the stage bar…" |
| LIF-002 | Worked out from data where possible: intake exists (job or customer); proposal linked or D-Tools project; accepted = proposal project or D-Tools stage past sales; reconciled = D-Tools comparison reconciled (SPN-053); ordered = no line short; scheduled = install date or calendar "project" booking; installing = install day reached or a daily report; complete = CRM completed. | Plan: "computed where possible" | `auto()` in `stages.ts` | S "works stages out…" |
| LIF-003 | A project manager or admin confirms the others by hand (deposit cleared, punch list, final invoice, service…), with an optional note; Undo; each confirmation is audited and goes on the customer timeline. Reconciled is set only in Projects. | Manual confirmation where data does not exist yet | `POST/DELETE /api/lifecycle/jobs/:id/stages/:key` | S "…only lets a project manager confirm…" |
| LIF-004 | "What's blocking": the current stage's reasons, plus what still stands before Ready (kickoff as one line, readiness lines). | §5.3 "what's blocking" | `computeLifecycle` | S, B |
| LIF-005 | **Ready** only by "Mark ready", refused (409) while the kickoff checklist or readiness has anything open. | Ready gate | `stages/ready/confirm` | S "Ready needs the kickoff checklist…" |
| LIF-006 | Install dates and crew (active people); the crew sees the job in My day. | Schedule and assignment | `PUT /api/lifecycle/jobs/:id/schedule`, `ScheduleCard` | S "…schedules the job…" |
| LIF-010 | **Start site intake** from the job (customer + job link) or the customer page; opens the intake. Timeline entry. | §5.3 "Intake starts from the lead or customer" (a lead's customer page) | `POST /api/lifecycle/jobs/:id/intake`, `/customers/:id/intake` | S, B |
| LIF-020 | Kickoff checklist: kickoff meeting, engineering and plan markups, rack design (done automatically when a rack is locked for install; links to the job's racks), project manager's acknowledgment. Who and when are kept. Needed for Ready. | §5.3 kickoff (Ben's 12/2 top fix) | `kickoffState`, `POST …/kickoff/:key` | S, B |
| LIF-030 | Readiness per line: required vs on hand (NextFab, Inventory, Locker, Van, Onsite, Client Supplied, staged or installed) vs in transit (Ordered, Couriered, In Transit, up to the ordered quantity) vs short. No costs. | §5.3 T-2 | `server/lifecycle/readiness.ts` `lineReadiness` | S "readiness counts each line…" |
| LIF-031 | Pull list grouped by NextFab, Inventory and Locker (staged lines struck through). | §5.3 pull list | `computeReadiness` | S, B |
| LIF-032 | Van sundries checklist per job, ticked by the field team (only items on the template). | §5.3 | `POST …/sundries` | S |
| LIF-033 | The sundries template is editable (project managers and admins); 12 starting items. | "editable template" | `PUT /api/lifecycle/settings/sundries`, Job settings | B "Job settings…" |
| LIF-040 | One rolling change-order draft per job (database-enforced); Change order 1, 2, 3… | §5.5 | `getOrCreateDraft` | S |
| LIF-041 | Field capture: "Add-on / change" with photo (shrunk to 1600 px on the phone) and note; technicians cannot price. | §5.5 capture in the field | `AddChangeDialog`, `POST …/change-orders/items` | S, B |
| LIF-042 | Duplicates removed: the same dedupe key on a job is stored once (bots by `sourceRef`, Purchasing by order line, reports by report + text; bots/reports also by kind + text). Catch-all lines ("extra parts", "misc", "sundries"…) are refused. | §5.5 "duplicates removed, no catch-all line" | `addChangeOrderItem`, `isCatchAll` | S "purchasing and bots add to the draft once…" |
| LIF-043 | Labor = technicians × hours × the change-order rate from the business rules ($125/hr per technician, D-41); the rate is frozen when sent. Credits need a recorded promise (what, by whom, when). | §5.5, D-41 | `lineAmountCents`, `validate` | S "change-order math", "field capture, office pricing…" |
| LIF-044 | **Send to Ben for approval**: every line priced → locked as "Ready for Ben" → `requestChangeOrderApproval` (an item in Ben's inbox, TOD-025). The next capture opens a new draft. Nothing reaches the client. | §5.5; inbox wiring later | `lockForApproval`, `approvals.ts` | S |
| LIF-045 | Ben approves (admins in a session only) or sends it back with a note; sent-back lines return to the job's draft. | One decision maker | `decideChangeOrder` | S, B |
| LIF-046 | Approved: a PDF (logo, customer, lines, labor rate, credits with their promise, total, client signature line) and "Mark sent to client" (timeline entry). | "generates a PDF" | `server/lifecycle/co-pdf.ts` | S |
| LIF-047 | Prices, totals and the PDF only for people who see money (server-side). | Principle 6 | `listChangeOrders(money)` | S |
| LIF-048 | Weekly nudge (Mondays): "N jobs have unsent change orders ($X)" to admins, once per run day. | §5.5 weekly nudge | `server/lifecycle/jobs.ts` `lifecycle-weekly` | S |
| LIF-049 | Orders outside the accepted scope go on the draft (`onOrderOutsideScope`, for Purchasing). | §5.5 | `purchasing-hooks.ts` | S |
| LIF-050 | Client messages prepared per job: app-accounts + Wi-Fi email at T-4 (10:00), confirmation text 24 hours before the install (9:00 start), morning-of ETA text (7:30), review request 7 days after "Final invoice", check-in 2 months after "Complete". One per kind per job; a moved date moves the prepared ones; a removed date skips them. | §5.3 client communication | `server/lifecycle/comms.ts` `prepareComms` | S "prepares messages…" |
| LIF-051 | Every kind is **off by default** (Job settings); only admins switch them on. | Hard rule | `getCommSettings`, `PUT /settings/comms` | S, B |
| LIF-052 | Sending only through existing paths: texts via Auto SMS (opt-outs, its send mode: dry run → recorded as dry run; manual approval → queued in Auto SMS; auto → ClickSend, held while `OUTBOUND_ENABLED` is off); emails via the platform sender (held while sending is off or no "send from" address). A confirmation is skipped if Auto SMS already confirmed that phone; the check-in is skipped after recent contact; anything more than 36 hours late is skipped. Hourly job `lifecycle-comms`. | Hard rule; no double texts | `dispatchComms` | S "…nothing is sent with sending off", "with Auto SMS live…" |
| LIF-053 | Templates: the confirmation uses Auto SMS's active project confirmation template; the others are editable in Job settings with placeholders. | "approved templates" | `planFor`, Job settings | S |
| LIF-054 | Client messages on the job (project managers): due time, channel, recipient, status and reason; Skip. | Visibility | `CommsCard`, `POST …/comms/:id/skip` | S "…can skip a prepared message" |
| LIF-060 | Daily report form with 8 sections: done, left, went well, didn't go well, notes, to order, change orders, scope changes. One per job, day and person; filing again updates it. | §5.6 | `shared/lifecycle.ts` `dailyReportSchema`, `DailyReportForm` | S, B |
| LIF-061 | "To order" → purchase requests through `createPurchaseRequest` (technicians: "needed" flags), once per line. | §5.6, D-39 | `submitDailyReport` | S |
| LIF-062 | "Scope changes" → change-order draft lines, once. | §5.6 | same | S |
| LIF-063 | The report goes on the customer's timeline with the job, and admins get a notification. | "the rest goes to the job timeline and Ben's Today" | same | S |
| LIF-064 | Missing reports for jobs being installed today (`missingDailyReports`) for the Today page. | Today shows missing reports | `GET /daily-reports/missing` | S "lists jobs being installed today…" |
| LIF-070 | Purchasing seam with a default store (see Interfaces). | Purchasing built in parallel | `purchasing-hooks.ts` | S |
| LIF-080 | Logins section: Wi-Fi, app, device logins; secrets sealed with `DATA_ENCRYPTION_KEY` (saving refused without it). | §5.3 "no passwords in Slack" | `server/lifecycle/logins.ts` | S "encrypted…" |
| LIF-081 | Lists show labels only; **Show** reveals one login, is audited (`job_login.revealed`, never the secret) and needs a signed-in person — bots never. | Audit on reveal | `POST …/logins/:id/reveal` | S, B |
| LIF-082 | Technicians view and reveal; project managers and admins add, change and remove (hidden, kept). Virtual assistants have no access. | "techs need Wi-Fi on site" | routes | S, B |
| LIF-090 | My day: today's jobs from the install window or a calendar project / service-call booking today; technicians see jobs they are on and unassigned ones, project managers every job today; "Coming up" for their assigned jobs. | §5.6 | `server/lifecycle/my-day.ts` | S "shows a technician…", B "My day on a phone…" |
| LIF-091 | Address with directions (Google Maps), call client, clock in/out (Timeclock), daily report, change capture, equipment with location and status, logins, pull list and sundries; no prices anywhere. | §5.6 | `my-day.tsx` | S, B |
| LIF-092 | Works at 390 px with no sideways scrolling; "My day" in the sidebar for technicians and project managers. | Phone-first | `AppShell.tsx` | B |
| LIF-100 | MCP `change_order_add_item` (crm:write): scope changes from call/text summaries onto the draft, deduped by `sourceRef`, no prices or credits. | §5.5 bot summaries | `server/lifecycle/tools.ts` | S |
| LIF-101 | MCP `job_lifecycle_get` (crm:read): stage, blockers, kickoff, schedule, readiness. No prices. | Bots read the app's state | same | S |
| LIF-102 | MCP `daily_report_list` (crm:read). | "my main bot could check that report" | same | S |
| LIF-110 | **Project stages as in D-Tools** (Ben, Dec 13): Deposit Paid → Project Scheduled → Prewire → Installation → Programming → Finishing Touches → Completed (read from his account). Stored on the job (`dtools_stage`; the D-Tools sync fills it until the cut over). The stage bar shows "Project stage" and the next step; a job at a stage shows the lifecycle steps up to it as done ("Project stage: Installation"), so finished D-Tools jobs are not asked again for kickoff or readiness. | "It didn't categorize them … I want it as close to my D-Tools experience as possible" | `shared/project-stages.ts`, `server/lifecycle/stages.ts` | S `project-stages.test.ts` |
| LIF-111 | A project manager or admin moves a job's stage from the job page (picker in the stage bar); audited, on the customer timeline. Technicians cannot. | Stages move after the cut over | `PUT /api/lifecycle/jobs/:id/project-stage`, `job-lifecycle.tsx` | S |
| LIF-112 | The projects list (Customers → D-Tools projects) sorts by project stage in D-Tools order, newest first within a stage, with stage chips and counts ("Deposit Paid (6)", "Completed (38)") and a stage label on each row on phones. | D-Tools' project list | `GET /api/crm/projects?stage=`, `catalog.tsx` | S |

## Notes and decisions made for Ben

- Change-order "Send" requires every line to be priced; Ben then approves on the job page or in the inbox. The client copy is the PDF, sent by a person; "Mark sent to client" records it.
- Field captures are "Scope change" lines the office prices. Technicians may also add labor lines (technicians × hours) because labor is priced by the rule, not by them.
- Readiness counts a line "on hand" when its status is NextFab, Inventory, Locker, Van, Onsite or Client Supplied, or it is staged/installed. Lines in Ordered/Couriered/In Transit count as in transit up to the ordered quantity; the rest is short.
- The 24-hour confirmation is skipped when Auto SMS already sent a confirmation to the same phone in the 48 hours before, so clients never get two. Leave that kind off if Auto SMS already confirms project calendar events.
- Install start is taken as 9:00 Eastern for the 24-hour text. Times are Eastern.
- "Start site intake" from a lead: open the lead's customer and use the button there.
- ProTech OS change orders are separate from Fieldline's (Proposals) change orders, which stay as they are. Since plan 5.9 (FLD-123), a change order can be turned into a change-order proposal on the same job (**Make a change-order proposal** on its card, for people who edit proposals). The "Proposal" stage is also done while a ProTech OS proposal is in progress for the job (FLD-115).

### Fixed-price changes in the field

From a job’s Change orders tab, choose New field change. A signed-in project manager with job management
and price visibility, or an administrator, can prepare a standalone offer without disturbing the rolling
office draft. Use standard equipment for a client addition. Distinguish missed scope from a correction.
To absorb all work, record a courtesy on the job timeline. For a partial reduction enter the discount
and its private reason. A field authorization does not enable procurement or release the scheduled crew.

Review the crew calendar and enter timing that the client can rely on. The amount includes selected
catalog equipment and one crew estimate at $250 per hour. Round once to the nearest half hour, with
ties up. Minimum labor is 30 minutes on site or one hour for a separate trip. On-site equipment alone
may carry zero minutes. Only the agreed total is presented. No further tax or fee is added at signature.
The original office draft and historical signed records retain their own labor rules.

Creating an offer sends nothing. Share the private link through the existing portal and verify the
signature before proceeding. A refusal stops that offer. Finish early and the signed amount stands.
For additional work, stop and request an additional fixed amount against the signed order. Include only
the incremental scope. Each accepted offer uses the existing invoicing workflow. Never manually charge
the original amount again. Changes to a signed amount require a separate documented financial adjustment.
