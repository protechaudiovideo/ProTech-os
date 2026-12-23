# Customers (CRM core) — feature list

New in ProTech OS (plan §3, §6 Phase 2). There is no Replit app to match, so there is no side-by-side layout check; the screens follow the shell's own style.
Status: built in Phase 2. Every ID below has a passing test. `S` = server test in `tests/server/crm.test.ts`, `B` = browser test in `tests/e2e/crm.spec.ts` (desktop and phone).

## Screens

| Route | File | What it shows |
| --- | --- | --- |
| `/customers` | `client/src/pages/crm/customers.tsx` | Search (name, email, phone, address, number), type and active filters, last activity (UI-017), 50 per page, New customer. |
| `/customers/:id` | same, `client/src/pages/crm/customer-hub.tsx` | The customer hub (plan 5.11, CRM-HUB-xxx below): quick actions (Start intake, New proposal, New rack, New service ticket, Lead, Edit) and the tabs Overview (leads, jobs, details, addresses, contacts, customer link), Jobs, Proposals, Documents, Messages, Service and Timeline (filter by kind, add a note/call/email/text). `?tab=jobs` etc. opens a tab. |
| `/pipeline` | `client/src/pages/crm/pipeline.tsx` | Six main stage columns with count and value, the rest in "Other stages" (or all 11 with "All stages"); move a lead with "Move to <next stage>" or its stage menu (UI-016); open a lead to edit it and its follow-ups. |
| `/follow-ups` | same | Mine or everyone's; Overdue, Today, Coming up; mark done. |
| `/projects`, `/projects/:id` | `client/src/pages/crm/catalog.tsx`, `job.tsx` | Projects (jobs) with customer, stage, price, project manager. The tab is labelled "Projects" (D-51; it was "D-Tools projects", D-41); the sidebar's Projects module is separate. A project's page is the job hub (see [platform-spine.md](platform-spine.md), SPN-012). |
| `/products` | same | The one product catalog; **New product** and **Edit** for Customers or Proposals manage, who also see dealer cost ([dtools-move.md](dtools-move.md) DTM-041, D-43). |
| `/crm/review` | `client/src/pages/crm/review.tsx` | Review list (D-51: the D-Tools connection test, Import now and recent imports are gone; `/crm/d-tools` redirects here). Customers "manage" only. |
| `/c/:token` | `client/src/pages/customer-link.tsx` | The customer's private page (no login): proposals and signed documents. |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| CRM-001 | **Removed (D-51: D-Tools is no longer used; the import, its "Import now" and the hourly `dtools-sync` job are gone, the copied data stays).** Import D-Tools customers, addresses, contacts, projects and products, reading only (GET). Off after the D-Tools cut over (D-43, [dtools-move.md](dtools-move.md) DTM-030); a product changed in ProTech OS is never overwritten (DTM-041) | Plan §1 read-only rule; D-Tools is the source of customer records | `server/integrations/dtools.ts`, `server/crm/dtools-sync.ts` | S "imports customers…, read-only" |
| CRM-002 | **Removed (D-51: D-Tools is no longer used; the import, its "Import now" and the hourly `dtools-sync` job are gone, the copied data stays).** Later imports fetch only customers changed in D-Tools | Keeps the hourly run inside its time limit | `dtools-sync.ts` | S "a second run reads only what changed" |
| CRM-003 | **Removed (D-51: D-Tools is no longer used; the import, its "Import now" and the hourly `dtools-sync` job are gone, the copied data stays).** An import that runs out of time stops cleanly and the next run finishes it | Vercel functions have a 5-minute limit | `dtools-sync.ts` | S "stops at its time budget…" |
| CRM-004 | **Removed (D-51: D-Tools is no longer used; the import, its "Import now" and the hourly `dtools-sync` job are gone, the copied data stays).** Hourly import (Vercel Cron, :41) that skips itself when keys are missing | Plan §6 | `server/crm/jobs.ts`, `vercel.json` | S "the hourly job skips…", S "every registered job has a Vercel cron" |
| CRM-005 | **Removed (D-51): records copied from D-Tools are edited here like any other; no D-Tools tag or note.** Fields that come from D-Tools are read-only here; notes can always be added | One source of truth; nothing is written back to D-Tools | `server/crm/routes.ts` `lockDtools` | S "D-Tools fields are read-only…" |
| CRM-006 | Matching by email, then phone (last 10 digits), then name + address; several matches are never guessed | Plan §8 matching rule | `server/crm/matching.ts` | S "matches by email, then phone…" |
| CRM-007 | Customers sharing an email or phone go on the review list once; nothing is merged automatically | Matching report for Ben | `dtools-sync.ts` `flagPossibleDuplicates` | S "puts customers sharing…" |
| CRM-008 | Review list: attach an unmatched history item to a customer, mark a duplicate as checked, or dismiss | Ben decides, not the system | `server/crm/admin.ts`, `dtools.tsx` | S "timeline import…" , B "D-Tools page…" |
| CRM-009 | Customer list and search (including address and customer number) with active/inactive filter | Find a customer from any detail you have | `routes.ts`, `customers.tsx` | S "lists and searches…", B "view-only staff can browse…" |
| CRM-010 | Add a customer by hand (with a first address), edit manual customers, add or remove addresses and contacts | People not yet in D-Tools | `routes.ts`, `customers.tsx` | S "a manual customer…", B "a new customer gets an address…" |
| CRM-011 | Customer timeline: every change, lead step, follow-up and note in date order, filter by kind, older items on demand | Plan §3 customer timeline | `server/crm/timeline.ts`, `routes.ts` | S "a manual customer… starts its timeline", B "…timeline note" |
| CRM-012 | Timeline import for outside history (Notion and others), safe to repeat, unmatched items to review | Plan §6 "timeline with Notion import" | `admin.ts` `importTimeline`, MCP `crm_import_timeline` | S "adds matched history…" |
| CRM-013 | Pipeline with the 11 lifecycle stages (two optional), owner, value, status open/won/lost | Plan §3 | `server/crm/pipeline.ts`, `pipeline.tsx` | S "creates a lead…", B "a lead moves through the pipeline…" |
| CRM-014 | New lead for an existing or new customer, with an optional first follow-up | Fast phone intake | `pipeline.ts` | S "a lead needs exactly one…", B "a lead moves…" |
| CRM-015 | Follow-ups with due date and assignee; one notification a day per person for anything due or overdue | Replaces Slack reminders (D-10, D-16) | `pipeline.ts` `remindFollowUps` | S "reminds each person once a day…", B "a lead moves…" |
| CRM-016 | Customer link: one active link per customer, replace or turn off, customer page shows no internal data | Plan §6 customer links | `server/crm/links.ts`, `customer-link.tsx` | S "creates, replaces and revokes…", B "admins manage the customer link…" |
| CRM-017 | Product costs only for Customers "manage" | Cost and margin stay with staff who need them | `routes.ts` `/products` | S "hides product costs…", B "view-only staff…" |
| CRM-018 | **Changed (D-51): manage = reviews and links (no imports).** Access: view can browse, edit can change, manage runs imports, reviews and links | Plan §5 roles | `requireModule` in each route | S "only Customers manage can sync…", B "the D-Tools page is for…" |
| CRM-020 | Review list choices for possible duplicates: same person (fold into the kept record), remove, or different; folded and removed records stay hidden through later imports and can be restored | D-22 | `server/crm/admin.ts`, `visible.ts`, `dtools.tsx` | S "possible duplicates on the review list", B "a duplicate D-Tools record is folded…" |
| CRM-021 | Notion Clients Knowledge Base into the timeline: one review item per profile, same-name suggestions, later imports go to the chosen customer, dismissed profiles skipped; "Last, First" names and street-name abbreviations still match | D-23 | `admin.ts` `importTimeline`, `matching.ts` | S "importing a source record with many entries…" |
| CRM-019 | GrokBot tools: search and read customers, list/create/move leads, follow-ups, notes, timeline import | Plan §5 MCP | `server/crm/tools.ts` | S "reads and updates the CRM with crm scopes" |

## The customer page as the hub (plan 5.11)

Plan §5.11: *"The customer page becomes the hub, with these tabs: Overview; Jobs (each with Equipment, Racks, Packages, Time); Proposals; Documents (Sign and intakes); Messages; Timeline. Quick actions: Start intake, New proposal, New rack."* The modules keep their records; the hub reads them (one endpoint per tab, `server/crm/hub.ts`) and links into the module that owns each one. A tab or action shows only with its module's access, and the server checks the same rule (403 otherwise). `S` = `tests/server/customer-hub.test.ts`, `B` = `tests/e2e/customer-hub.spec.ts` (desktop and phone).

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| CRM-HUB-001 | Tabs Overview, Jobs, Proposals, Documents, Messages, Service, Timeline as underline tabs with counts (`GET /api/crm/customers/:id/hub`); `?tab=` opens one and the address follows the tab | One place for everything about a customer | `customers.tsx`, `customer-hub.tsx` `HubNav`, `hub.ts` | S "Proposals…" (counts), B "an admin sees every hub tab…" |
| CRM-HUB-002 | **Jobs**: each job (D-Tools project) with its stage from the job lifecycle (current stage, "n of 14" and a progress bar), D-Tools stage, project manager, and counts of equipment lines, racks, packages and time entries (each only with Projects / Rack Builder / ProTrack / Timeclock access), linking to the job hub's tab, Rack Builder, or the job (`GET …/jobs`, 25 newest) | "Jobs (each with Equipment, Racks, Packages, Time)" | `customerJobs` | S "Jobs: stage from the job lifecycle…", B |
| CRM-HUB-003 | Money on Jobs: the job's price only for people who see scope prices (`seesMoney`: admins, Proposals, Account Balances); invoiced / paid / owed only for finance viewers (`seesFinances`: admins, Account Balances), so Mike sees the price but never invoices (D-39, MNY-002). The amounts are left out of the answer, not hidden | Field roles never see totals; Mike not the business's finances | `customerJobs` | S "…price for money viewers, invoice amounts for finance only", B "a project manager sees job prices but never invoice amounts" |
| CRM-HUB-004 | The customer page and the CRM project read views (`/api/crm/customers/:id`, `/api/crm/projects`, `/api/crm/projects/:id`) no longer send a D-Tools job's price to people without `seesMoney` (technicians saw it on the customer page before) | Enforced on the server, not only hidden | `routes.ts` `priceFor` | S "…no longer carry the price for technicians", B "a technician gets only the tabs…" |
| CRM-HUB-005 | **Proposals** (Proposals view): the opportunities of the Proposals clients linked to this customer (FLD-015), each with its stage and latest proposal (number, version, status, total), and accepted Proposals projects; read-only links into Proposals (`GET …/proposals`, reads the `proposals` tables, Proposals code untouched) | "Proposals" tab | `customerProposals` | S "Proposals: the opportunities, latest proposal…" |
| CRM-HUB-006 | **Documents** (Sign or Intake view): Sign documents of the customer and site intakes of the customer or of any of its jobs; each part only with its module (`GET …/documents`) | "Documents (Sign and intakes)" | `customerDocuments` | S "Documents and Messages…" |
| CRM-HUB-007 | **Messages** (Auto SMS view): texts to and from any phone of the customer or its contacts (matched on the last 10 digits, sent and inbound), newest first, read-only, with status ("Held (sending is off)" while outbound is off) (`GET …/messages`) | "Messages" tab; nothing is sent from here | `customerMessages` | S "Documents and Messages…" |
| CRM-HUB-008 | **Service** (Service view): the customer's tickets and service plan from the Service module's own API (`/api/service/tickets?customerId=`, `/api/service/plans`); plan price only when Service sends it (`seesMoney`) | Service desk next to the customer | `ServiceTab` | B "an admin sees every hub tab…" |
| CRM-HUB-009 | Quick actions: **Start intake** (Intake edit), **New proposal** (Proposals edit; opens the new-opportunity form, as Proposals cannot preselect a client yet), **New rack** (Rack Builder edit; the job's racks, or a "Which job?" menu when there are several), **New service ticket** (Service edit; the Service form opens with the customer picked, `/service?new=1&customerId=…`), Lead and Edit (Customers edit) | "Quick actions: Start intake, New proposal, New rack" | `QuickActions`, `ServiceApp.tsx` | B "an admin sees…", B "a technician gets only the tabs and actions of their modules…" |
| CRM-HUB-010 | Bots: the hub endpoints need Customers view, plus the module's scope for each tab (`hasScope`), like the module's own API | Same rules for people and bots | `canRead` | S (module checks) |

## Customer activity and financial access

The timeline, customer previews, last activity and call queue use the caller’s
current permissions before paging or counting. Technicians can see that the
client accepted the proposal or change order, its date and the job. They see
ordinary job notes and equipment updates. Portal titles, references and text
with scope prices require Proposals or Account Balances access. Invoices and
payment events require Account Balances access. Admins have both grants.

Each token also needs the read scope for the module granting that access.
An admin's `crm:read` token alone gets field-safe job and portal details.
The same rules cover `crm_get_customer` and `crm_timeline` through MCP and
the authenticated API mirror. Legacy customer links get generic portal
steps and no payment activity in their proposal history.

Raw notifications, read receipts and device enrollment require a signed-in
person. `core_notifications` returns a caller's own permitted metadata with
`core:read` and the requested module's read scope. It excludes private financial
events without the corresponding grant, including when an exact ID is supplied.
Tests live in `tests/server/crm-portal-privacy.test.ts`.

## Open questions

None. Notion source and opportunities were settled in D-23 and D-24.
