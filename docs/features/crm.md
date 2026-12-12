# Customers (CRM core) — feature list

New in ProTech OS (plan §3, §6 Phase 2). There is no Replit app to match, so there is no side-by-side layout check; the screens follow the shell's own style.
Status: built in Phase 2. Every ID below has a passing test. `S` = server test in `tests/server/crm.test.ts`, `B` = browser test in `tests/e2e/crm.spec.ts` (desktop and phone).

## Screens

| Route | File | What it shows |
| --- | --- | --- |
| `/customers` | `client/src/pages/crm/customers.tsx` | Search (name, email, phone, address, number), type and active filters, last activity (UI-017), 50 per page, New customer. |
| `/customers/:id` | same | Overview (leads, projects, details, addresses, contacts, customer link) and Timeline (filter by kind, add a note/call/email/text). |
| `/pipeline` | `client/src/pages/crm/pipeline.tsx` | Six main stage columns with count and value, the rest in "Other stages" (or all 11 with "All stages"); move a lead with "Move to <next stage>" or its stage menu (UI-016); open a lead to edit it and its follow-ups. |
| `/follow-ups` | same | Mine or everyone's; Overdue, Today, Coming up; mark done. |
| `/projects`, `/projects/:id` | `client/src/pages/crm/catalog.tsx`, `job.tsx` | D-Tools projects with customer, stage, price, project manager. The tab is labelled "D-Tools projects" (renamed from "Projects", D-41); the sidebar's Projects module is separate. A project's page is the job hub (see [platform-spine.md](platform-spine.md), SPN-012). |
| `/products` | same | D-Tools catalog; cost only for Customers "manage". |
| `/crm/d-tools` | `client/src/pages/crm/dtools.tsx` | Connection test, Import now, recent imports, review list. Customers "manage" only. |
| `/c/:token` | `client/src/pages/customer-link.tsx` | The customer's private page (no login): proposals and signed documents. |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| CRM-001 | Import D-Tools customers, addresses, contacts, projects and products, reading only (GET) | Plan §1 read-only rule; D-Tools is the source of customer records | `server/integrations/dtools.ts`, `server/crm/dtools-sync.ts` | S "imports customers…, read-only" |
| CRM-002 | Later imports fetch only customers changed in D-Tools | Keeps the hourly run inside its time limit | `dtools-sync.ts` | S "a second run reads only what changed" |
| CRM-003 | An import that runs out of time stops cleanly and the next run finishes it | Vercel functions have a 5-minute limit | `dtools-sync.ts` | S "stops at its time budget…" |
| CRM-004 | Hourly import (Vercel Cron, :41) that skips itself when keys are missing | Plan §6 | `server/crm/jobs.ts`, `vercel.json` | S "the hourly job skips…", S "every registered job has a Vercel cron" |
| CRM-005 | Fields that come from D-Tools are read-only here; notes can always be added | One source of truth; nothing is written back to D-Tools | `server/crm/routes.ts` `lockDtools` | S "D-Tools fields are read-only…" |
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
| CRM-018 | Access: view can browse, edit can change, manage runs imports, reviews and links | Plan §5 roles | `requireModule` in each route | S "only Customers manage can sync…", B "the D-Tools page is for…" |
| CRM-020 | Review list choices for possible duplicates: same person (fold into the kept record), remove, or different; folded and removed records stay hidden through later imports and can be restored | D-22 | `server/crm/admin.ts`, `visible.ts`, `dtools.tsx` | S "possible duplicates on the review list", B "a duplicate D-Tools record is folded…" |
| CRM-021 | Notion Clients Knowledge Base into the timeline: one review item per profile, same-name suggestions, later imports go to the chosen customer, dismissed profiles skipped; "Last, First" names and street-name abbreviations still match | D-23 | `admin.ts` `importTimeline`, `matching.ts` | S "importing a source record with many entries…" |
| CRM-019 | GrokBot tools: search and read customers, list/create/move leads, follow-ups, notes, timeline import | Plan §5 MCP | `server/crm/tools.ts` | S "reads and updates the CRM with crm scopes" |

## Open questions

None. Notion source and opportunities were settled in D-23 and D-24.
