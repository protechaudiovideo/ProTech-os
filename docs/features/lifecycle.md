# Job lifecycle: stage gates, readiness, change orders, daily report, My day — feature list

New in ProTech OS (platform review `docs/platform-review-2026-12.md` §5.3 "the job lifecycle with stage gates", §5.5 "change orders: stop the leak", §5.6 "daily report and field app"; decisions D-39, D-41, D-42). Everything hangs off the job (the CRM project, `core.projects`) and its hub page. ID prefix **LIF**.

Status: built. `S` = server test (`tests/server/lifecycle.test.ts`), `B` = browser test (`tests/e2e/lifecycle.spec.ts`, desktop and phone, the My day test at 390 px wide).

Nothing here sends, orders or pays anything. Client messages are prepared only; every kind is **off** until an admin turns it on, and even then they go out only through the existing Auto SMS and email paths, which hold everything while `OUTBOUND_ENABLED` is not `true`.

## When the equipment list is missing

An authorized project manager or administrator with access to Clients and Projects can open **Readiness → All equipment → Review list**. This comparison is available for a separate, active D-Tools list with the same ID, number and title. The app checks for conflicting clients or installation sites. Confirm any missing address against the signed job. Check the equipment in Projects before an authorized person links it. A comparison leaves readiness, ordering, payment status and the original records unchanged.

A conflicting, paused, completed or ambiguous record gives office staff a reason to check the originals without showing its contents. Previously dismissed records and jobs with a signed handoff or kickoff history stay out of these suggestions. If there is no suggestion, check the source records before starting another list.

## Who can do what (checked on the server)

| Who | Can |
| --- | --- |
| Anyone with Customers "view" | See the stage bar, readiness and change orders (without prices unless they see money). |
| Field team: Projects "edit" or more (technicians) | My day; the daily report; tick van sundries; capture a change (photo + note, no prices); view and reveal logins. A technician's "to order" line is a **needed** flag, never a purchase request (D-39). |
| Runs jobs: Projects "manage" (project managers) and admins | Confirm or undo stages, mark Ready (only with no blockers), schedule and crew, kickoff checklist, add/change/remove logins, remove change-order lines, edit the sundries template, see client messages and skip one. |
| Money: admins, Proposals or Account Balances users (as the business-rules page) | Change-order prices, totals and the PDF; with "runs jobs" also send for approval and mark sent. |
| Signed-in owner | Approve or return a change order. Signed-in administrators control message types and review individual deliveries. |
| Bots (token) | `change_order_add_item` (crm:write), `job_lifecycle_get` and `daily_report_list` (crm:read). Never reveal logins, confirm stages, price or approve. |

## Screens

Use the [room visit and inspection guide](field-visits.md) for dispatch, sequencing, return work and quality review. The whole-job equipment totals are separate from these decisions.

| Route | File | What it shows |
| --- | --- | --- |
| `/projects/:id` (job hub) | `client/src/pages/crm/job.tsx`, `job-lifecycle.tsx` | Header actions **Design racks** (→ `/rack-builder/jobs/:id`, with the rack count) and **Start site intake**. The **stage bar** (14 stages, the current one highlighted, "What's blocking", **Mark … done** / **Mark ready**, **All stages** with details and Undo). Overview adds **Install** (dates, crew, Edit) and **Client messages** (project managers). New tabs: **Readiness** (readiness check per line, pull list, kickoff checklist, van sundries), **Change orders**, **Daily reports** (crew, lead, parts and follow-ups), **Logins**. `?tab=change-orders` (or `readiness`, `reports`, `logins`) opens a tab directly. |
| `/my-day` (sidebar "My day" for technicians and project managers) | `client/src/pages/my-day.tsx` | Phone-first: today's job(s), address with directions, Clock in/out, Daily report, Add-on / change (camera), Call client, Equipment (where it is, no prices), Logins, Pull list, Van sundries; "Coming up". |
| `/job-settings` (Admin → Job settings; project managers through "Edit list") | `client/src/pages/job-settings.tsx` | Client messages (send-from address, each kind's switch, subject and text; admins edit, others read only) and the van sundries checklist template. |
| Customer page | `client/src/pages/crm/customers.tsx` | **Start intake** (Intake "edit"), one of the customer hub's quick actions (CRM-HUB-009 in crm.md). |

## Data (migration `0026_lifecycle.sql`, all in the `core` schema)

`job_lifecycle` (install dates, crew, stage confirmations, kickoff, sundries ticks), `job_logins` (labels plain; username, password and notes sealed with `DATA_ENCRYPTION_KEY`; hidden, never deleted), `change_orders` (one draft per job by a partial unique index) and `change_order_items` (unique per job + dedupe key; removed lines kept), `daily_reports` (one reviewed report per job and date, with historical authors preserved), `lifecycle_purchase_requests` (the default purchasing-hooks store), `client_comms` (one per job and kind), `lifecycle_settings`. `intake.intakes.core_project_id` links an intake to its job.

See [daily reports](daily-reports.md) for the lead, crew evidence, follow-ups, outages and optional formatting.

## Interfaces for other work (wired by the lead at merge)

| What | Where | Notes |
| --- | --- | --- |
| `createPurchaseRequest(db, input)` / `setPurchasingHooks({...})` | `server/lifecycle/purchasing-hooks.ts` | Daily report "to order" calls this. Default stores rows in `core.lifecycle_purchase_requests` (`requested`, or `needed` for technicians), deduplicated. Purchasing replaces it with its own function at start-up; `listStoredPurchaseRequests` / `markHandedOff` move rows already stored. |
| `onOrderOutsideScope(db, { jobId, description, quantity, unitPriceCents?, orderLineRef })` | same | Purchasing calls this for an order line outside the accepted scope: it goes on the job's change-order draft once per `orderLineRef`. |
| `requestChangeOrderApproval(db, co)` / `setChangeOrderApprovalHandler(fn)` | `server/lifecycle/approvals.ts` | Called when a change order is sent ("Ready for Ben"). Wired to the approvals inbox (TOD-025, `server/inbox/lifecycle.ts`): a `change_order_send` item (dedupe key `change-order:<id>`) whose answer calls `decideChangeOrder(db, id, 'approve' | 'decline', userId, note)`; deciding on the job page settles the item. `setChangeOrderApprovalHandler(null)` goes back to the admin notification. |
| `missingDailyReports(db, date?)` | `server/lifecycle/daily-reports.ts`, `GET /api/lifecycle/daily-reports/missing` | Today page: jobs being installed today without a lead report. Crew notes alone keep it open. |
| `unsentChangeOrders(db)` | `server/lifecycle/change-orders.ts`, `GET /api/lifecycle/change-orders/unsent` | Today page: drafts with lines, waiting for Ben, approved but not sent, with totals. |
| Deposit cleared | the `deposit_cleared` stage confirmation (`job_lifecycle.stage_confirmations`) | The stage also reads Purchasing. A cleared deposit requires a matching customer. A manual stage confirmation alone never authorizes a purchase. |
| `registerStageAuto(key, fn)` | `server/lifecycle/stages.ts` | Another module works a stage out from its data. Money (docs/features/money-service.md) registers "Final invoice" (final milestone invoiced) and "Service" (closeout plan step done); a paid deposit milestone confirms "Deposit cleared". |
| Job summary counts | `server/lifecycle/index.ts` | `racks` (Rack Builder racks linked to the job; was `null`), `changeOrderLines`, `dailyReports`, `logins`. |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| LIF-001 | 14 stages Lead → Intake → Proposal → Accepted → Deposit cleared → Reconciled → Ordered → Ready → Scheduled → Installing → Punch list → Complete → Final invoice → Service. The job is at the first stage not done. | §5.3 | `shared/lifecycle.ts` `STAGES`, `server/lifecycle/stages.ts` | S "works stages out…" , B "a project manager sees the stage bar…" |
| LIF-002 | Worked out from data where possible: an intake matches the job, customer and installation property; proposal linked or D-Tools project; accepted = proposal project or D-Tools stage past sales; reconciled = D-Tools comparison reconciled (SPN-053); ordered = no line short; scheduled = install date or calendar "project" booking; installing = install day reached or a daily report; complete = CRM completed. | Plan: "computed where possible" | `auto()` in `stages.ts` | S "works stages out…" |
| LIF-003 | A project manager or admin confirms the others by hand (deposit cleared, punch list, final invoice, service…), with an optional note; Undo; each confirmation is audited and goes on the customer timeline. Reconciled is set only in Projects. | Manual confirmation where data does not exist yet | `POST/DELETE /api/lifecycle/jobs/:id/stages/:key` | S "…only lets a project manager confirm…" |
| LIF-004 | "What's blocking": the current stage's reasons, plus what still stands before Ready (kickoff as one line, readiness lines). | §5.3 "what's blocking" | `computeLifecycle` | S, B |
| LIF-005 | **Ready** only by "Mark ready", refused (409) while the kickoff checklist or readiness has anything open. | Ready gate | `stages/ready/confirm` | S "Ready needs the kickoff checklist…" |
| LIF-006 | Install dates and crew (active people); the crew sees the job in My day. | Schedule and assignment | `PUT /api/lifecycle/jobs/:id/schedule`, `ScheduleCard` | S "…schedules the job…" |
| LIF-010 | **Start site intake** on the job records the job, customer and resolved site. [Site matching](#site-intake-matching) keeps unconfirmed forms out of the job. Customer-only forms stay in the customer history. Both actions open the form and add a timeline entry. | §5.3 "Intake starts from the lead or customer" (a lead's customer page) | `POST /api/lifecycle/jobs/:id/intake`, `/customers/:id/intake` | S, B |
| LIF-020 | [Project kickoff](job-kickoff.md) derives the meeting, plan review, all applicable rack locks and assigned manager’s acknowledgment from the current accepted package. Legacy jobs retain the manual checklist. Ready requires independent confirmation. | §5.3 kickoff | `kickoffState`, `…/pm-package`, `…/pm-decisions`, legacy `POST …/kickoff/:key` | S, B |
| LIF-030 | Compare required, physically counted, in-transit and missing quantities. A location alone cannot prove receipt. Readiness and My Day separate quantities to confirm from physical shortfalls. Check the counts before buying. A partial count still shows missing units. Room visits additionally check staging, checkout and on-site operation. No costs. | §5.3 T-2 | `server/lifecycle/readiness.ts` `lineReadiness` | S "readiness counts each line…" |
| LIF-031 | Pull list grouped by NextFab, Inventory and Locker (staged lines struck through). | §5.3 pull list | `computeReadiness` | S, B |
| LIF-032 | Van sundries checklist per job, ticked by the field team (only items on the template). | §5.3 | `POST …/sundries` | S |
| LIF-033 | The sundries template is editable (project managers and admins); 12 starting items. | "editable template" | `PUT /api/lifecycle/settings/sundries`, Job settings | B "Job settings…" |
| LIF-040 | One rolling change-order draft per job (database-enforced); Change order 1, 2, 3… | §5.5 | `getOrCreateDraft` | S |
| LIF-041 | Field capture: "Add-on / change" with photo (shrunk to 1600 px on the phone) and note; technicians cannot price. | §5.5 capture in the field | `AddChangeDialog`, `POST …/change-orders/items` | S, B |
| LIF-042 | Duplicates removed: the same dedupe key on a job is stored once (bots by `sourceRef`, Purchasing by order line, reports by stable issue ID). Catch-all lines ("extra parts", "misc", "sundries"…) are refused. | §5.5 "duplicates removed, no catch-all line" | `addChangeOrderItem`, `isCatchAll` | S "purchasing and bots add to the draft once…" |
| LIF-043 | New orders lock $125 per technician per hour. Enter the actual count and bill up to two. For one hour, one technician costs $125 and two or more cost $250. Record elapsed time once in project variance. Older orders retain their original rate and unit. Credits need a recorded promise (what, by whom, when). | §5.5, D-41 | `lineAmountCents`, `validate` | S "change-order math", "field capture, office pricing…" |
| LIF-044 | **Send to Ben for approval**: every billable line priced and classified → locked as "Ready for Ben" → `requestChangeOrderApproval` (an item in Ben's inbox, TOD-025). The next capture opens a new draft. Nothing reaches the client. | §5.5; inbox wiring later | `lockForApproval`, `approvals.ts` | S |
| LIF-045 | Ben approves or returns a change with a note. Office lines return to the draft. A returned field quote preserves its own estimate and revision history. | One decision maker | `decideChangeOrder` | S, B |
| LIF-046 | Approved: a PDF (logo, customer, lines, labor rate, credits with their promise, total, client signature line) and "Mark sent to client" (timeline entry). | "generates a PDF" | `server/lifecycle/co-pdf.ts` | S |
| LIF-047 | Prices, totals and the PDF only for people who see money (server-side). | Principle 6 | `listChangeOrders(money)` | S |
| LIF-048 | Weekly nudge (Mondays): "N jobs have unsent change orders ($X)" to admins, once per run day. | §5.5 weekly nudge | `server/lifecycle/jobs.ts` `lifecycle-weekly` | S |
| LIF-049 | Orders outside the accepted scope go on the draft (`onOrderOutsideScope`, for Purchasing). | §5.5 | `purchasing-hooks.ts` | S |
| LIF-050 | Client messages prepared per job: app-accounts + Wi-Fi email at T-4 (10:00), confirmation text 24 hours before the install (9:00 start), morning-of ETA text (7:30), review request 7 days after "Final invoice", check-in 2 months after "Complete". One scheduled draft per kind per job. Date, recipient, equipment and wording changes clear approval. Removing a date supersedes a pending draft. | §5.3 client communication | `server/lifecycle/comms.ts` `prepareComms` | S "prepares messages…" |
| LIF-051 | Every kind starts **off**. Only an administrator can switch one on and review the exact delivery. | Hard rule | `getCommSettings`, `PUT /settings/comms` | S, B |
| LIF-052 | Sending only through existing paths: texts via Auto SMS (opt-outs, its send mode: dry run → recorded as dry run; manual approval → queued in Auto SMS; auto → ClickSend, held while `OUTBOUND_ENABLED` is off); emails via the platform sender (held while sending is off or no "send from" address). A confirmation is skipped if Auto SMS already confirmed that phone; the check-in is skipped after recent contact; anything more than 36 hours late is skipped. Hourly job `lifecycle-comms`. | Hard rule; no double texts | `dispatchComms` | S "…nothing is sent with sending off", "with Auto SMS live…" |
| LIF-053 | Templates: the confirmation uses Auto SMS's active project confirmation template; the others are editable in Job settings with placeholders. | "approved templates" | `planFor`, Job settings | S |
| LIF-054 | Project messages show due time, channel, recipient, reason, review status and delivery evidence. A manager can skip a pending message. | Visibility | `CommsCard`, `POST …/comms/:id/skip` | S "…can skip a prepared message" |
| LIF-060 | Daily report form with 8 sections: done, left, went well, didn't go well, notes, to order, change orders, scope changes. One confirmed lead per job and day. Crew notes retain authorship. Corrections keep the same issues. | §5.6 | `shared/lifecycle.ts` `dailyReportSchema`, `DailyReportForm` | S, B |
| LIF-061 | "To order" → purchase requests through `createPurchaseRequest` (technicians: "needed" flags), once per line. | §5.6, D-39 | `submitDailyReport` | S |
| LIF-062 | "Scope changes" → change-order draft lines, once. | §5.6 | same | S |
| LIF-063 | The report goes on the customer's timeline with the job, and admins get a notification. | "the rest goes to the job timeline and Ben's Today" | same | S |
| LIF-064 | Missing reports for jobs being installed today (`missingDailyReports`) for the Today page. | Today shows missing reports | `GET /daily-reports/missing` | S "lists jobs being installed today…" |
| LIF-070 | Purchasing seam with a default store (see Interfaces). | Purchasing built in parallel | `purchasing-hooks.ts` | S |
| LIF-080 | Logins section: Wi-Fi, app, device logins; secrets sealed with `DATA_ENCRYPTION_KEY` (saving refused without it). | §5.3 "no passwords in Slack" | `server/lifecycle/logins.ts` | S "encrypted…" |
| LIF-081 | Lists show labels only; **Show** reveals one login, is audited (`job_login.revealed`, never the secret) and needs a signed-in person — bots never. | Audit on reveal | `POST …/logins/:id/reveal` | S, B |
| LIF-082 | Technicians view and reveal; project managers and admins add, change and remove (hidden, kept). Virtual assistants have no access. | "techs need Wi-Fi on site" | routes | S, B |
| LIF-090 | My day: today's jobs from the room visits, confirmed attendance, install window or a calendar project / service-call booking today; technicians see jobs they are on and unassigned ones, project managers every job today; "Coming up" for their assigned jobs. | §5.6 | `server/lifecycle/my-day.ts` | S "shows a technician…", B "My day on a phone…" |
| LIF-091 | Google Maps uses the installation property. When the site needs confirmation, use **Review installation site** in Kickoff or Site intakes. Technicians should check with their project manager before traveling. The same rule applies to Today, `core_today` and `job_my_day`. The field view includes the client call action, clock, daily report, changes, equipment status, logins, pull list and sundries. Prices stay hidden. | §5.6 | `my-day.tsx` | S, B |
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
- On Readiness and My Day, a location or client-supplied label alone needs a quantity check. Check the actual receipt, pull, staged units or installation. An order only establishes the quantity expected. If the goods are still shipping, choose the correct shipping status. To record the actual arrival, open **Inventory → Project reservations → Receiving and staging** or check in a linked purchase order.
- The extra parts allowance stays on the estimate. It never needs to be ordered, pulled, installed or checked off for closeout. This applies to the current configured allowance name and the original standard labels. Count specific items such as brackets and wire ties.
- The 24-hour confirmation is skipped when Auto SMS already sent a confirmation to the same phone in the 48 hours before, so clients never get two. Leave that kind off if Auto SMS already confirms project calendar events.
- Install start is taken as 9:00 Eastern for the 24-hour text. Times are Eastern.
- "Start site intake" from a lead: open the lead's customer and use the button there.
- ProTech OS change orders are separate from Fieldline's (Proposals) change orders, which stay as they are. Since plan 5.9 (FLD-123), a change order can be turned into a change-order proposal on the same job (**Make a change-order proposal** on its card, for people who edit proposals). The "Proposal" stage is also done while a ProTech OS proposal is in progress for the job (FLD-115).

### Fixed-price changes in the field

From a job’s Change orders tab, choose New field change. A signed-in project manager with job management
and price visibility, or an administrator, can prepare a standalone offer without disturbing the rolling
office draft. Use standard equipment for a client addition. Distinguish missed scope from a correction.
Record who requested the work, explicitly classify any ProTech mistake and select the scope exception.
For an existing unpriced office scope line, choose **Quote on site**. Converting it preserves the
original line ID and removes it from the open office draft. A returned or refused field change gets
a linked revision. Its earlier estimate stays on record.

A manager can prepare a standard addition at full price. All discounts, missed scope, mistakes,
courtesies, major scope, disputes and unusual margin impacts go to Ben for a separate decision.
Record proposed reductions and the private reason. Courtesies retain effort and equipment internally.
Only Ben’s approval records the no-charge note. Missing equipment costs are shown as incomplete.
The owner account comes from `PROTECH_OWNER_USER_ID` or the sole eligible active administrator.
If the owner is ambiguous, decisions stay blocked.

An internal decision enables presentation only. It never triggers a purchase or releases the crew.

Review the crew calendar and enter timing that the client can rely on. The amount includes selected
catalog equipment and labor. Record actual headcount and elapsed minutes. For new changes, bill
$125 per technician hour for up to two people at once. A solo hour costs $125. Three technicians
working together for one hour cost $250. Keep all three on the record. Round the visit once to the nearest half hour, with
ties up. Minimum labor is 30 minutes on site or one hour for a separate trip. On-site equipment alone
may carry zero minutes. Only the agreed total is presented. No further tax or fee is added at signature.
The original office draft and historical signed records retain their own labor rules.

Creating an offer sends nothing. Share the private link through the existing portal and verify the
signature before proceeding. A refusal stops that offer. Finish early and the signed amount stands.
For additional work, stop and request an additional fixed amount against the signed order. Include only
the incremental scope. Each accepted offer uses the existing invoicing workflow. Never manually charge
the original amount again. Changes to a signed amount require a separate documented financial adjustment.

### Project messages

Moving an installation or a room visit invalidates the previous message review. Supersede the old draft and review the updated client message before sending. Check [the affected order window](purchasing.md#when-an-installation-moves) on the same job.

Migration `0104_install_date_clear.sql` records an explicit date removal. Today, install reminders and Purchasing ignore an old materials list date after a removal. A crew-only edit leaves the date policy unchanged. Only a recorded transition from a date to an explicit empty date establishes a historical removal.

A project manager can draft an introduction, scheduling request, construction readiness check,
reminder, progress update or decision request in **Project messages**. Select one current client
or identified builder on the customer record. Complete any bracketed prompts. Arrival notices and
preparation messages use the existing install schedule. Review the sender, recipient, due time,
message and equipment before approving delivery. Only a signed-in administrator can approve a
specific version. All delivery switches and Auto SMS controls still apply.

The hourly worker rechecks current contact information, dates, linked visits, signed scope,
equipment and reviewer authority. A different version requires fresh review. Delivery uncertainty
stops retries. Provider submission stays separate from confirmed delivery. A held or queued Auto SMS
record is still pending. Verify its history before following up. Unresolved service tickets and
payment disputes hold feedback requests.

### Temporary access

Use **Logins → Create private form** for Wi-Fi, an app or a device. Select 4, 24 or 72 hours.
Verify the recipient before privately sharing the one-time link. The app sends nothing. The form
uses a URL fragment, stores only the token digest, accepts a single submission and never displays
a previous answer. The encrypted temporary login expires with its form. Job managers and assigned
technicians can reveal it in the signed-in job view. Revoking clears the sealed value immediately.
Expired values become unavailable on expiry and are cleared by the hourly worker. Temporary entries
are excluded from guides and agent reads. Removing or changing access on the client’s device is
a separate step.

Verify these flows with `tests/server/job-communications.test.ts`, `tests/server/lifecycle.test.ts`,
`tests/server/field-change-portal.test.ts`, `tests/e2e/job-messages.spec.ts` and
`tests/e2e/field-change.spec.ts`.

## Site intake matching

**Match site intakes** on Today gives admins and project managers one task per open job that has intake records but none confirmed for the installation property. Open **Documents**, review the form and compare its saved address with the job. If it covers an earlier site, keep it in history and start a separate intake. A signed job with an unclear installation address goes through **Kickoff**. On an older CRM job with no assigned site, a signed-in manager with CRM and Intake edit access can choose a customer property and explicitly confirm both the job and the intake. A single, non-billing property can supply the site on these older jobs when there are no other properties.

Only a matching form contributes to the intake count, the automatic stage and Engineering sources. A customer's standalone questionnaire stays in their history. The job records the property on manual stage confirmations too. An import or manual confirmation cannot override a conflicting intake. Reassigning the job or correcting the address invalidates the earlier match. Historical forms remain available to authorized Intake staff. Only Intake editors can read sealed answers.

Migration `0103` preserves a job intake's private link when its full saved site address uniquely matches the job's site and customer, ignoring case, commas, periods and whitespace. It leaves every link record and all existing answers intact. Standalone links continue working. Unverified links cannot read or save. A manager's confirmation retires prior links, and a move to a different property retires affected links even if the job later moves back. Use **Client link** on a confirmed form to create a replacement. The app never sends it automatically.

Grok and Codex can use `core_today` with `intake-matches`, `intake_list` with a CRM job ID, and `intake_get` to review site status. `intake_confirm_site` requires a job manager with Intake, CRM and Projects write access and an explicit confirmation of the existing job property. Use the current form version and the site version from `intake_get`. This tool never assigns a property. Only signed-in staff can confirm forms with sealed answers or a prior private link. The raw staff questionnaire and private link controls require a staff session. The MCP tools and their API mirror omit free-text answers, credentials and private links.
