# Today, approvals inbox, notifications and search — feature list

New in ProTech OS (platform review `docs/platform-review-2026-12.md` §5.2 "Today home and the approvals inbox", principles 3 and 4; decisions D-38, D-42). ID prefix **TOD**.

Home is now **Today**: the cards that matter to the person signed in (Ben, Mike or a technician), then a compact **All apps** grid. Ben's decisions, approvals and the bots' questions land in one **Inbox**, written in plain language, grouped by client, answered in one tap, and never asked twice. Mission Control's TV shows the same questions. Module alerts go to the one notification feed, with choices per person. The search box in the header searches every module the person may open.

Status: built. `S` = server test (`tests/server/today-inbox.test.ts`; Fireflies hand-off also `tests/server/integrations.test.ts`), `B` = browser test (`tests/e2e/today.spec.ts`, desktop and phone). Mission Control's own tests (`tests/server/missioncontrol*.test.ts`, `tests/e2e/missioncontrol.spec.ts`) still pass unchanged.

## For other modules (Purchasing, change orders, payment runs, invoices)

| What | Where | Use it for |
| --- | --- | --- |
| `postInboxItem(db, { type, dedupeKey, customerId?, coreProjectId?, clientLabel?, title, body?, options?, evidenceUrl?, createdBy, onAnswer?, data? })` | `server/inbox/store.ts` | Ask Ben something. Returns `{ item, created }`; the same `dedupeKey` returns the existing item (`created: false`) whatever its status, so nothing is asked twice and a settled item never re-opens. `createdBy` is a label ("Purchasing") or an actor. `evidenceUrl` is a ProTech OS path or an https link (the "Why?" link). Types: `decision`, `purchase_approval`, `change_order_send`, `client_message_send`, `payment_run`, `action_item`. Approval types get Approve / Decline (payment runs also Paid) by default. New items notify everyone who answers the inbox. |
| `registerInboxHandler(key, async ({ db, item, answer, outcome, actor }) => …)` | same | What happens when Ben answers an item posted with `onAnswer: key` (e.g. purchase approval → approve the order). `outcome` is `answered`, `approved`, `declined` or `paid`; `item.data` carries what you posted. Return `{ ok: false, error }` or throw to refuse: the item stays open and nothing is saved. Posting with an unknown handler key is refused, so an answer is never lost. Register at module load. |
| `settleInboxByKey(db, dedupeKey, answer, actor, status)` | same | The decision was made elsewhere (e.g. on the job page): settle the item without running its handler. |
| `registerTodayProvider({ id, roles, module?, level?, order?, load })` | `server/today/registry.ts` | Add a Today card. `roles`: `admin`, `project_manager`, `technician`, `office` (every other role). `module`/`level` hide the card from people without that access (checked on the server). `load({ db, principal, role, today, week })` returns a card (`title`, `count?`, `summary?`, `tone?`, `items`, `href?`, `linkLabel?`, `action?`, `empty`, `wide?`) or `null` to hide it. A provider that throws shows "This card could not load" instead of breaking the page. Field roles must get field-safe data (no costs, prices or pay). |
| `notify(db, { …, category, push? })` | `server/platform/notifications.ts` | Notifications now take a preference `category` (`inbox`, `package_exception`, `low_stock`, `balances`, `rack_lock`, `other`; `shared/notifications.ts`). Without one it is `other` (pushed, as before). |
| `usersWithAccess(db, module, level)` | `server/access/recipients.ts` | The active people whose access to a module is at least a level (who should hear about something). |

Wired already: Mission Control questions (TOD-020), Fireflies action items (TOD-024), change-order approvals from the job lifecycle (TOD-025), purchase approvals (`requestPurchaseApproval`, TOD-026) and the vendor payment run (`proposePaymentRun`, TOD-027). Invoices (Money) add theirs the same way.

## Screens

| Route | File | What it shows |
| --- | --- | --- |
| `/` (Today) | `client/src/pages/today.tsx`, `client/src/pages/main.tsx` (`HomePage`, `AllApps`) | Title "Today", "Good morning, Ada · Saturday, December 12". Cards per role (below), two or three columns on desktop, one on phones. Each card: title, headline number, one-line summary, up to 6–8 rows that open the right screen, a shortcut button (Clock in/out, Open My day) and a link to the module. Friendly empty lines. Then **All apps**: a compact grid of every module the person can open. |
| `/inbox` (Inbox → Waiting) | `client/src/pages/inbox.tsx` | Open items grouped by client (customer, else the bot's client label, else "General"), oldest first, approvals marked with an amber edge. Each: type, job link, who asked and when, title, text (More/Less), **Why?** link, then the one-tap answers (options, or Approve / Decline / Mark paid) and "Or type your own answer". `?item=<id>` scrolls to and outlines that item. |
| `/inbox/answered` (Inbox → Answered) | same | Settled items, newest answer first: the answer, who answered and when, status (Answered, Approved, Declined, Paid, No longer needed). |
| Sidebar | `client/src/shell/AppShell.tsx` | "Today" (was "Home"); "Inbox" with the waiting count for people with Mission Control access. |
| Header search | same (`GlobalSearch`) | Results grouped by kind (Customers, Jobs, Proposals, Packages, Inventory, Racks, Sign documents, Intakes). Arrow keys move, Enter opens, Escape closes, "/" focuses the box. |
| `/notifications` | `client/src/pages/main.tsx` (`PreferencesCard`) | New "What to tell me" card: per kind of notice, "In the app" and "Phone" switches. Only kinds for modules the person can open. |
| Mission Control TV | `client/src/pages/missioncontrol/*` | Shows Grok's questions plus the other open inbox questions and action items; answering on the TV answers the inbox item. Mission Control's own copy of the inbox inside the shell was removed (Ben, Dec 14 2026: cut list A5), so in the app the Inbox is the one place to answer. |

## Today cards (who sees what)

| Card (provider id) | Ben (admin) | Mike (project manager) | Technician | Source |
| --- | --- | --- | --- | --- |
| Clocked in / Not clocked in (`clock`) | if he has a Timeclock employee | yes | yes | Timeclock open entry; shortcut to `/timeclock` |
| Today's job (`jobs-today`) | – | Team schedule | Crew and unassigned jobs | Up to 50 jobs from room visits, install windows, project and service bookings and materials lists. Filter by confirmed attendance, then the day’s visit crew, then the install crew before taking the preview. Use **Show more** for directions, checklists and equipment beyond the first six rows. **Open My Day** opens the field view. If the site needs confirmation, use the review link before traveling. The weekly card links to the same review. |
| [Calls to make](calls-to-make.md) (`calls-to-make`) | All, including unassigned | Own assignments with CRM edit | – | Open CRM calls due by today and new inquiries without a next step |
| Decisions waiting (`inbox`) | yes | – (no Mission Control access) | – | Open inbox items, approvals first; summary by type ("1 purchase approval · 3 decisions") |
| Change orders not sent (`change-orders`) | yes (with totals) | – | – | Job lifecycle `unsentChangeOrders` |
| Jobs at risk this week (`readiness`) | yes | yes | – | Job lifecycle `computeReadiness` for jobs from today to Sunday that are not ready (first blocker, lines short) |
| Upcoming projects (`upcoming-projects`) | yes | yes | – | Next 50 open projects from today onward, ordered by the next project date. Tap one to see the equipment checks and change reminder dates. Requires Projects manage and CRM view. |
| Jobs this week (`jobs-week`) | yes | yes | – | Same schedule; items still to stage per job |
| Purchasing (`purchasing`) | yes (also orders waiting for his approval) | yes | – (no Purchasing) | `purchasingToday`: orders that differ, failed, install date moved, items to order this week, technician flags, deliveries to check in, vendor emails; counts and links, no money |
| Daily reports (`daily-reports`) | yes | yes | – | Job lifecycle `missingDailyReports` for today |
| Packages today (`packages`) | yes | yes | yes | ProTrack counts arrivals due today, out for delivery or delivered on the Eastern business day. Only actual delivery controls the day once delivered. Counts include all eligible parcels. The eight-row preview shows carrier problems first. Picked-up, archived, processed, canceled and return parcels stay out. |
| Low stock (`low-stock`) | yes | yes | – | Inventory's own low-stock rule (project folders excluded); ordered vs not ordered |
| Racks to lock this week (`racks`) | yes | yes | – | Rack Builder racks of this week's jobs that are not locked for install |
| Vendor balances (`balances`) | yes | – (no business finances, D-39) | – | Account Balances: amount due, past due, sites that could not be read |
| Records waiting for a job (`job-links`) | yes, only when there are some | – | – | Spine link review list |

Still to come from other modules (they add their own providers): invoices due or overdue (Money), open punch items.

### Equipment before a project

On **Today**, open an upcoming project. The date comes from active field visits, the installation window, saved project bookings or the dated materials list. Clearing an installation date suppresses the old list date. The checks cover the project's open lists together. Unlinked dated lists appear individually. A job without a list needs review. The weekly and crew views still handle specific visits and dispatch.

Each circle represents a check. Counts refer to equipment lines with every required unit covered. Returned items, placeholders, sundries and extra-parts allowances stay out of these checks.

- **Accounted for** includes client supplies, allocated stock, placed orders and outstanding requests. Check unresolved quantity or equipment holds.
- **Ordered** requires ordered quantities or secured stock for equipment ProTech supplies. A prepared order alone leaves this check open.
- **Processed** needs usable quantities and required tests. A delivery scan alone cannot complete this step.
- **Staged** counts equipment in the bin, loaded or installed. Where older lists have no numeric count, their explicit staging or installation checkmarks still apply.

Amber means work remains. Red starts on the first unfinished deadline in Eastern time. Green covers these equipment checks only. Confirm dispatch and purchase authority separately.

Use **Edit deadlines** to set fixed dates for a project. Use **Reset** next to a custom date and save to return it to automatic timing. Planning and orders use the standard order window including longer room lead times. Processing and staging use the equipment recheck day. These dates change the dashboard only. They do not send reminders or change purchasing, inventory or the installation calendar.

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| TOD-001 | Home is Today: `GET /api/today` returns the person's role (admin, project_manager, technician, office), the Eastern date, a greeting and the cards from the providers they may see. | §5.2 "Home becomes Today, tailored to the person"; the launcher said nothing about today | `server/today/registry.ts` `loadToday`, `routes.ts`, `client/src/pages/today.tsx` | S "Ben sees…", "a technician sees…", "Mike sees…"; B "a technician's Today…" |
| TOD-002 | Cards come from a provider registry (`registerTodayProvider`), filtered by role and module access on the server, ordered by `order`. | Purchasing, change orders, money plug in without touching Today | `registry.ts` | S "other modules add cards…" |
| TOD-003 | A provider that fails shows "This card could not load"; the rest of the page still loads. | One broken module never blanks Ben's morning | `loadToday` | S "other modules add cards…" |
| TOD-004 | Technician's Today: today's job with address, Directions, checklist, equipment (lines not staged; never prices), clock in/out, My day. Server test checks the JSON has no money. | §5.2 Techs; principle 6 enforced on the server | `providers.ts` `jobs-today`, `clock` | S "a technician sees…"; B "a technician's Today…" |
| TOD-005 | Mike's Today: today's job, jobs this week with items to stage, jobs at risk, daily reports missing, purchasing, packages, low stock, racks to lock, clock status. No vendor balances or inbox. | §5.2 Mike; D-39 (no business finances) | `providers.ts` | S "Mike sees…"; B "a technician's Today…" (Mike part) |
| TOD-006 | Ben's Today: decisions waiting, change orders not sent, jobs at risk, jobs this week, purchasing, packages, low stock, racks, vendor balances, records waiting for a job. | §5.2 Ben | `providers.ts` | S "Ben sees…" |
| TOD-007 | "Jobs this week/today" read every schedule source: the job's install window, calendar bookings and the materials list's job date. | One job, many places a date was kept | `server/today/sources.ts` `jobsBetween` | S "a technician sees…" |
| TOD-008 | Compact "All apps" grid under Today (every module the person may open). | Keep the launcher one tap away | `main.tsx` `AllApps` | B (all specs log in through it) |
| TOD-009 | Phone layout: one column, no sideways scroll; outside links (maps) open in a new tab. | Field users are on phones | `today.tsx` | B "…without prices or the inbox" (390 px) |
| TOD-010 | Inbox items (`core.inbox_items`): type, client (customer or label) and job, plain-language title and text, options, status (open, answered, approved, declined, paid, expired), dedupe key, reminder schedule, evidence link, who asked (person, bot or system), who answered and when. | §5.2 approvals inbox | `shared/schema/inbox.ts`, migration `0028_inbox_today.sql` | S |
| TOD-011 | Same dedupe key = same item: a repeat returns the existing item, whatever its status. Settled items never re-open. | "Questions get re-asked… the same item arrives twice" | `postInboxItem` (unique key, insert-or-return) | S "posts once per dedupe key…"; B "…settled items never come back" |
| TOD-012 | Grouped by client, oldest first; settled list newest answer first. | "grouped by client" | `listInbox` | S "groups by client…"; B |
| TOD-013 | One-tap answers: an option, Approve / Decline (/ Paid), or a typed answer. Answering a settled item changes nothing (`already: true`). | "Ben answers in one tap" | `answerInboxItem`, `POST /api/inbox/:id/answer`, `inbox.tsx` | S, B |
| TOD-014 | Who: the inbox follows the Mission Control permission (view = see, edit = answer or post). Admins have it; Project Managers and Technicians do not by default. Approvals (purchase, change order, client message, payment run) can only be settled by a signed-in person: never a bot token or a TV screen. | Ben's decisions; principle 4 (no money or client contact without a human) | `server/inbox/routes.ts`, `answerInboxItem` | S "…only Mission Control access…", "approvals need a person…" |
| TOD-015 | Answer handlers: the item's handler runs before the answer is saved; if it fails the item stays open and Ben sees the reason. Unknown handler keys are refused when posting. | Nothing half-happens | `registerInboxHandler` | S "approvals need a person and run their handler…" |
| TOD-016 | One reminder schedule: a single "N decisions are waiting" notification when items are a day old, three days old, then weekly (job `inbox-reminders`, daily 12:31 UTC). | "Ben gets one reminder schedule, not repeated bot pings" | `sendInboxReminders`, `server/inbox/jobs.ts`, `vercel.json` | S "one reminder schedule…" |
| TOD-017 | MCP tools `inbox_post`, `inbox_list`, `inbox_get`, `inbox_answer` (Mission Control scopes `missioncontrol:read` / `missioncontrol:write`). A bot can record a plain answer (e.g. answered in Grok chat), never an approval. | Bots post through MCP; the app removes duplicates | `server/inbox/tools.ts` | S "MCP tools…" |
| TOD-020 | One Inbox decision per stable Mission Control question ID. The key is `missioncontrol:<id>` or a namespaced digest for IDs that exceed the Inbox key limit with the prefix. Only newly created items trigger one notification after commit. | One list | `syncQuestionsToInbox`, `mergeQuestions` | S "mirrors pushed questions…" |
| TOD-021 | Omitted questions remain open. Only an explicit resolution closes a question. Replays leave settled items hidden and count them in `hidden_answered`. | Never re-asked | `questionMirrors`, `mergeQuestions` | S "question merge and explicit closure" |
| TOD-022 | The TV shows the same inbox: Grok's questions plus the other open decisions and action items (question id `inbox:<id>`); answering on the TV answers the inbox item. Approvals stay off the TV. | "Mission Control's TV view shows the same inbox" | `inboxQuestionsForTv`, `/api/missioncontrol/answer` | S "the TV shows the other open inbox items…", "sending for approval…" |
| TOD-023 | Return the displayed `questionVersion` with each Mission Control answer. A changed question requires fresh review. The answer saves in both places before one permitted delivery attempt. Only genuine saved replies expose [delivery evidence](mission-control.md#saved-replies-and-delivery). Chat acknowledgement triggers no webhook. | One answer, everywhere | `missioncontrol.answer`, `settleQuestion`, `inboxDeliveries` | Server tests for stale answers, held, acknowledged, uncertain and rejected delivery |
| TOD-024 | One work record per Fireflies meeting. Verify linked private revisions, protected originals, waiting commitments, no sends and replay. | S, B |
| TOD-025 | Change orders: "Send for approval" posts a `change_order_send` item for Ben; Approve/Decline there approves it or sends it back (same as the job page); deciding on the job page settles the inbox item. Nothing reaches the client. | §5.5 "Send goes to the inbox for Ben's approval" | `server/inbox/lifecycle.ts`, `server/lifecycle/routes.ts` | S "sending for approval posts an inbox item…" |
| TOD-026 | Purchase approvals: an order that needs Ben's yes posts a `purchase_approval` item (key per request; a newer request for the same order replaces the older item); Approve/Decline there runs `decidePurchaseApproval` (signed-in admins only, like the Purchasing screen); deciding on the Purchasing screen settles the item. Nothing is ordered by the app: GrokBot places approved orders. | §5.4 "otherwise goes to the inbox"; D-37 | `server/inbox/purchasing.ts`, `server/purchasing/orders.ts`, `routes.ts` | S "an order that needs Ben posts an approval…" |
| TOD-027 | The vendor payment run proposal (the 16th) posts a `payment_run` item; a newer proposal makes the older one "no longer needed"; Approve/Decline records the decision (`decidePaymentRun`); nothing is paid. | §5.4 payment run → inbox approval | same, `server/purchasing/payments.ts` | S "the vendor payment run proposal…" |
| TOD-030 | One notification feed with categories: decisions and approvals, package problems, low stock, vendor balance problems, rack locked/unlocked, everything else. | §5.2 "one notification feed collects alerts from every module" | `shared/notifications.ts`, `notify()` | S "module alerts reach people…" |
| TOD-031 | Per-person choices per category: in the app on/off, phone push on/off (default: push for decisions, package problems and everything else; not for low stock, balances or racks). Only for modules the person can open; a bot token cannot change them. | "phone push for urgent ones" | `GET/PUT /api/notifications/preferences`, `PreferencesCard` | S "module alerts…"; B "notification choices…" |
| TOD-032 | Low stock (inventory's rule, not yet ordered) notifies Inventory editors; again only if the count changes while it stays low. | Alerts without spam | `server/today/alerts.ts` `scanModuleAlerts`, job `module-alerts` (:11 and :41) | S |
| TOD-033 | Package problems (carrier exception) notify ProTrack users once per package. | Exceptions need a person | same | S |
| TOD-034 | Rack locked for install or unlocked notifies the other Rack Builder editors. | "rack changes" | `notifyRackLock`, `server/rackbuilder/routes/racks.ts` | S "rack lock changes…" |
| TOD-035 | Vendor balance read problems notify Account Balances users once per failed run. | "balances" alerts | `scanModuleAlerts` | – (same code path as TOD-032) |
| TOD-040 | Federated search `GET /api/search?q=`: customers, jobs, proposals, packages (tracking number or PO), inventory items, racks, Sign documents and intakes; up to 6 per group; at least 2 characters. | §5.2 "Search everything" | `server/core/search.ts` | S "groups results by kind…" |
| TOD-041 | Each result opens the right screen (customer, job hub, proposal, ProTrack filtered to the tracking number, the inventory folder with the item highlighted, the rack, the Sign document, the intake). | One box to find anything | same; ProTrack reads `?q=` | S, B |
| TOD-042 | Permission-filtered on the server: a group is searched only with view access to its module (and the token scope for bots); results never carry prices or costs. | Principle 6 | `canView` | S "filters by permission…"; B (technician check) |
| TOD-043 | Keyboard: arrows, Enter, Escape, "/" to focus; grouped list with headings. | Fast for Ben at a desk | `AppShell.tsx` `GlobalSearch` | B "search finds customers and jobs…" |

## Data

Migration `migrations/0028_inbox_today.sql` adds `core.inbox_items` and `core.notification_preferences`. Nothing existing changed. Two scheduled jobs: `inbox-reminders` (daily) and `module-alerts` (twice an hour).

## Private owner questions

Use the Open Questions for Ben page ID of one current question. `inbox_owner_question` prepares it for the owner’s Inbox with the original edit time. Use a stable heading of up to 240 characters. Keep the full question and all conditions in `body` (up to 4,000 characters). Send only explicit options in `choices`. Supply `[]` when a typed reply is needed or the original options cannot be represented faithfully. Never invent a button, shorten a condition or turn “Typed answer” into a decision. The owner can always type an answer.

Assign any applicable project log, Linear issue and private board row before the owner answers. The question and project log must be separate Notion pages. When recording a readback, use either the compact or hyphenated form of the original Notion page ID. Keep Linear and board IDs exact. If a historical entry reused the question page for a project, verify the real project record separately. Its project result stays uncertain. Use the original page ID for wording revisions. A repeat leaves the item alone. An older open revision is rejected. A changed request after a decision requires a review of the original scope.

The owner must be identifiable under the existing company owner rule. The owner has to issue the owner’s own Mission Control token. A second admin cannot issue one on their behalf. Only the signed-in owner who received the question can answer. The general question, task and Inbox feeds are unsuitable for this private content. No count, title, link, answer or reminder goes to a shared screen or another user. When ownership changes the earlier entries stay private to the original account and require a separate review.

The Inbox saves a dated answer under the displayed version. A stale response requests a fresh review. Activity shows which records still need checking. For an authorized account, `inbox_owner_status` reads the saved answer and destinations by exact page ID. Read each destination before attempting a correction. Record what was actually seen there with `inbox_owner_readback`, the decision, exact target record, check time, reference and `matched`, `missing` or `uncertain`. A later finding can reopen a check without asking the question again.

These are attributed reports of a readback. The tools never write to Notion, Linear or a separate board. They do not deliver an order, send a message, operate a payment or settle follow-up work. No history import, forwarding or automatic retries run. Keep unrelated questions and any customer or supplier commitments separate.

## Decisions made for Ben

- The inbox uses the **Mission Control permission** instead of a new module: whoever answers Mission Control answers the inbox (Admins by default). Give a role Mission Control "edit" to let it answer.
- **Approvals need a signed-in person**: bots and the TV screen can't approve purchases, change orders, client messages or payment runs; those stay off the TV.
- A partial or empty update leaves existing questions open. Preserve each ID across edits and close only confirmed answers. See the [Mission Control push contract](mission-control.md#current-question-push-contract).
- Unmatched meetings stay grouped for review. Uncertain commitments stay visible.
- Low stock, vendor balances and rack lock notices don't push to phones by default; decisions, package problems and everything else do. Each person can change this on the Notifications page.

## Open questions for Ben

1. Should Mike (Project Manager) see the inbox, e.g. for action items assigned to him?
2. Reminder schedule: after 1 day, 3 days, then weekly — is that right, and should approvals remind sooner?

## Meeting follow-through

The Inbox opens on Decisions. Waiting lists commitments from other people. Activity records the outcome and preserves links to the original meeting. Reviewed closes an internal review only. No send, charge, approval or order is implied.

The signed Fireflies intake queues a single job per meeting. Every five minutes the production worker checks new work and subsequent evidence. Linked proposal reviews can use a metered Engineering review with the tested Sales key. The app prepares a separate private proposal version only when customer, scope, evidence and protection checks pass. Unmatched scope, safety decisions and conflicting changes stay in review. A week of waiting creates a grouped check for linked client meetings. A reply alone cannot prove completion.

Authorized admins can process a legacy meeting via inbox_process_meeting with one original reminder ID and confirmPrivateOnly. It accepts no proposed edits. Repeating it returns the recorded outcome. Inspect inbox_meeting_status for scheduler health and inbox_list by lane for results. Use tests/server/meeting-flow.test.ts to verify actual persisted quantities, preserved original, separate commitments, no sends and replay.

### Private meeting rechecks

An admin can inspect the linked open D-Tools proposal with `inbox_meeting_source`. This reads the linked opportunity and current quote without importing history. A verified match can supply a new private child draft. Accepted, ordered, mismatched or incomplete proposals stay protected. Conditional removals only check for presence.

For an outstanding older review with no saved draft, use `inbox_process_meeting` with the original consolidated item ID, `confirmPrivateOnly: true` and `recheck: true`. The audited upgrade runs once. Previously answered actions remain excluded. Review Engineering citations separately from outstanding questions. Research uses the existing allowance and public technical terms. Life safety and site conditions remain open for human verification. No client delivery occurs.
