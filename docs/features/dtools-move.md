# D-Tools move-out — feature list

New in ProTech OS, wave 4A (decision **D-43**, Dec 12: *"Transfer everything from D-Tools over to the proposals app so I can stop using D-Tools. D-Tools has no part in anything new."*). Builds on the CRM's D-Tools sync ([crm.md](crm.md) CRM-001..), the Projects module's D-Tools import ([projects.md](projects.md), SPN-050 merge and difference reports in [platform-spine.md](platform-spine.md)), Proposals toward replacing D-Tools ([proposals-dtools-replacement.md](proposals-dtools-replacement.md), D-36) and Admin → Data move ([../datamove.md](../datamove.md)). IDs: **DTM-xxx**.

Status: built. `S` = server test `tests/server/dtools-move.test.ts` (a fake D-Tools from `tests/server/fixtures/dtools-move.ts`; nothing reaches the real API); `B` = browser test `tests/e2e/dtools-move.spec.ts` (desktop and phone).

**Read-only on D-Tools.** Only GET calls through the one D-Tools client (`server/integrations/dtools.ts`: paced about 3 calls a second, 429/503 retried with Retry-After). Nothing is created, changed or deleted in D-Tools, and nothing in ProTech OS is deleted either. Imported history never starts automation: no jobs, milestones, purchase requests, shortages, readiness alerts or inbox items.

## How Ben uses it

1. Open **Admin → Data move → D-Tools move-out** on the preview (it has the D-Tools keys; this sandbox and the e2e server do not).
2. **Dry run**: reads a little of everything (page 1 of each list, two jobs with their change orders, three quotes) and shows the totals in D-Tools, what is already here, the field names D-Tools really sends, new fields, and how D-Tools counts labor time. Nothing is written.
3. **Import now**: runs the six steps below. It continues by itself (every minute on the server, and while the page is open), so a large account takes several calls; the page shows each step with *read / new / updated / unchanged or skipped / need you*.
4. **Needs you**: D-Tools clients no customer matched (pick the customer in Customers → D-Tools and review; the next run brings the opportunity over) and quotes with lines that are not catalog products. Fix, then run the import again; it only reads what changed.
5. When nothing is missing, **Cut over** (confirm). Undo is one click.

## The import, step by step

| Step | From D-Tools | Into ProTech OS |
| --- | --- | --- |
| Customers | `Clients/GetClients`, `Clients/GetClient` (only changed ones) | `core.customers`, addresses, contacts — the hourly sync's own code (`upsertCustomer`), then the possible-duplicates check |
| Catalog products | `Products/GetProducts` (incl. inactive) | `core.products` (the one catalog), every product, with labor hours from its labor items; products changed in ProTech OS are left alone |
| Jobs | `Projects/GetProjects` (incl. archived) | `core.projects` headers (`upsertProject`) |
| Job equipment lists | `Projects/GetProject?id=`, `ChangeOrders/GetChangeOrders?projectId=`, `ChangeOrders/GetChangeOrder?id=` | A Projects materials list for every D-Tools job that has none, keyed by the D-Tools id, flagged "Imported from D-Tools — not reconciled" |
| Opportunities | `Opportunities/GetOpportunities` (incl. archived) | Proposals opportunities for the CRM customer (the customer's one Proposals client) |
| Quotes | `Quotes/GetQuotes?opportunityId=`, `Quotes/GetQuote?id=` | Proposals proposals, source "D-Tools import", read-only history |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| DTM-001 | One import of everything useful from D-Tools, in six steps, reading only (GET to the endpoints above) | D-43 | `server/datamove/dtools/move.ts` | S "brings customers, catalog, jobs…, read-only on D-Tools" |
| DTM-002 | Re-runnable until cut over: every record is keyed by its D-Tools id (`datamove.dtools_records` kind + id, and the target tables' own D-Tools ids), so a rerun updates instead of duplicating, and unchanged records (by D-Tools modified date) are not read again | "one-time, re-runnable until cutover" | `move.ts` `getRecord`/`putRecord` | S "running it again duplicates nothing and only reads what changed" |
| DTM-003 | **Dry run**: reads and reports counts, what is already here, field names, new fields (kept in the raw copy) and the labor-time unit; writes nothing | The first preview run tells us the real shapes | `dryRun` | S "a dry run reads a little of everything…", B |
| DTM-004 | Time-budgeted with continuation: each call works about 50 s (20 s from the page) and saves a cursor per step (list page + position, or the last D-Tools id done); at least one record per call, so a run always moves. When D-Tools still says "slow down" after the retries, the run pauses and the next call continues | Vercel's 300 s function limit; D-Tools rate limits | `tickMove`, `pagedStep`, `keysetStep`, `tickWithLease` | S "continues across calls… pauses when D-Tools says slow down" |
| DTM-005 | One caller at a time: the every-minute job `dtools-move` and the open page share a lease (`datamove.lease` "dtools-move"). A run with no progress for 10 minutes is treated as stopped when the next one starts | No overlapping writers | `tickWithLease`, `startMove`, `server/datamove/dtools/jobs.ts`, `vercel.json` | S |
| DTM-006 | Refuses to start without `DTOOLS_API_KEY`/`DTOOLS_BASIC_AUTH`, while a run is going, or after the cut over | Plain messages instead of failures | `startMove` | S "refuses to start…" |
| DTM-007 | The raw D-Tools copy of each opportunity, quote header and job header is kept (`raw` jsonb, unknown fields included) | Fields not used yet are not lost | `putRecord` | S (`someNewField` kept) |
| DTM-010 | Customers, products and jobs use the hourly sync's own writes (`upsertCustomer`, `upsertProduct`, `upsertProject`), every record | One mapping, not two | `server/crm/dtools-sync.ts` (exported) | S |
| DTM-011 | Every D-Tools job gets its equipment list (not only the ones created after the Projects module's baseline): lines from the job, accepted change orders' removals applied, labor left out (the Projects import's own rules); linked to its job | "Older projects' equipment lists" | `equipmentStep`, `selectImportableDToolsItems`, `insertDToolsItems` | S |
| DTM-012 | Imported lists are flagged **"Imported from D-Tools — not reconciled"** (note on the list, the Projects difference panel's badge, and a difference report with trigger `dtools_move` and no reconcile). Completed/archived jobs come in as Complete/Archived (history: never purchasing, shortages, readiness or inbox). Open jobs wait for a person to reconcile: until then the shortage check prepares nothing for them; after that the normal purchasing flow decides. No install date is invented (closed: the completion day; open: D-Tools' start date or none) | "no automatic purchasing"; "completed/archived must never create…" | `equipmentStep`, `server/purchasing/context.ts` `importedNotReconciled`, `shortage.ts`, `client/…/dtools-diff.tsx` | S "no purchase requests, shortages, inbox items…" |
| DTM-013 | A job that already has an equipment list (imported before, or attached to the job by the spine) is left to the Projects module ("Merge from D-Tools") | Never two lists for one job | `equipmentStep` | S (rerun skips) |
| DTM-014 | Opportunities → Proposals opportunities for the CRM customer: the client is the customer's one Proposals client (`clientForCustomer`); stage from D-Tools' words (won, lost, on hold, proposal, estimating, discovery, new; archived = lost); value as the budget; estimated/actual close date; owner, D-Tools stage, value, priority, probability and dates in the notes | "stage/status, owner, value, dates, notes" | `opportunitiesStep`, `opportunityStage`, `opportunityNotes` | S, S "maps opportunity stages" |
| DTM-015 | The customer for a D-Tools client: by D-Tools id (following folded duplicates), reading the client from D-Tools when it is not here yet, else the CRM matcher by name; anything else goes on the existing CRM review list (`import:dtools-move`, "pick the customer"), and the next run uses Ben's pick | "unmatched customers → existing CRM review list" | `customerFor` | S "Ben picks the customer…" |
| DTM-016 | An opportunity changed in ProTech OS after it was imported (its revision moved) is not overwritten by a rerun | ProTech OS wins once someone works on it | `opportunitiesStep` (`localRev`) | S |
| DTM-020 | Quotes → proposals with every line: room (D-Tools location, full name), system, phase, quantity, price, cost, MSRP, taxable, optional/alternate (unselected unless recommended), description, image (https only), the D-Tools catalog id; labor per unit as hours with the line's own labor rate (so the labor price per unit is kept); labor items as labor lines; line discounts and adjustments as adjustment lines; tax rates; payment terms as milestones; service plans as support plans; scope and service text. Lines with quantity 0 are left out (listed) | "line items, rooms/locations, labor lines, discounts, taxes, totals" | `server/datamove/dtools/quote-content.ts` `buildImportedQuote` | S |
| DTM-021 | Imported proposals are **read-only history**: status from D-Tools (accepted / declined / presented), source "D-Tools import", number `DT-<D-Tools number>`, versions in D-Tools order. Nothing can change them: the one save path refuses (`writeQuote`), and presenting, sharing, signing, "Create project", "Design racks" and the pricing rules refuse too | "a version that cannot be edited" | `server/proposals/services/quotes.ts` `IMPORTED_READ_ONLY`, `publications.ts`, `os/client-link.ts`, `os/actions.ts`, `services/projects.ts` | S "an imported proposal cannot be edited, reopened, shared, won or given a job…" |
| DTM-022 | Labor time unit: D-Tools' document does not say whether item labor times are seconds or minutes. Each quote decides from its own labor types (`totalTimeInSeconds`, else labor price ÷ hourly price); product labor hours use seconds unless the latest dry run found minutes | Not guessed blindly | `detectLaborUnit`, `laborUnit` | S "reads D-Tools labor times as seconds or minutes…" |
| DTM-023 | The rebuilt total is compared with D-Tools' price; a difference is shown to Ben (record note and "Needs you"), never hidden | Trust the numbers | `buildImportedQuote` | S "reports a total that does not match D-Tools" |
| DTM-024 | Accepted quotes link to their job when it exists (same D-Tools id, else the customer's job with that number): the opportunity's job link only. The acceptance automation is not run for imported history (no Proposals project, job, equipment list, milestones or purchase requests); a timeline event on the customer records the D-Tools proposal | "do NOT run the acceptance automation" | `quotesStep`, `jobFor` | S |
| DTM-025 | **Revise** on an imported proposal (button on the proposal, or "New version") makes a new Open ProTech OS version on the same opportunity: lines whose D-Tools product is in the catalog point at it (mirrored once into the Proposals catalog, linked by `core_product_id`), other lines stay as custom lines with the D-Tools name and price, marked "Not in the ProTech OS catalog… Check it."; prices stay as quoted until the pricing rules are applied. A won D-Tools opportunity is changed with change orders instead | "Revise… creates a new editable version" | `server/proposals/os/dtools-revise.ts`, `workspace.ts` `quote.duplicate`, `POST /api/proposals/os/quotes/:id/revise`, `QuoteEditor.tsx` | S, B |
| DTM-026 | Quote lines whose product is not a catalog product in D-Tools are listed for Ben ("Needs you") | "quote lines with no product" | `quotesStep` | S, B |
| DTM-030 | **Cut over** (Admin, confirm dialog): the CRM's hourly D-Tools sync (`dtools-sync` job and its manual "Import now") and the Projects auto-import (its own setting, `projects.dtools_import_settings`) switch off, the move-out stops, who and when is recorded | "switches off… records who/when, leaves all data" | `server/datamove/dtools/cutover.ts`, `server/crm/jobs.ts`, `server/crm/admin.ts`, `server/projects/jobs.ts` | S "switches off the hourly sync…", B |
| DTM-031 | **Undo cut over** puts the Projects auto-import back to what it was before and lets the sync and the move-out run again | "Undo cut over re-enables" | `undoCutOver` | S, B |
| DTM-032 | A running move-out stops when D-Tools is cut over | Nothing reads D-Tools after the cut over | `tickMove` | S |
| DTM-033 | The CRM's D-Tools page says when D-Tools was cut over and its "Import now" is off | One story everywhere | `client/src/pages/crm/dtools.tsx`, `GET /api/crm/dtools/status` `cutOver` | B |
| DTM-040 | Every D-Tools product is in the one catalog: the full product list, plus products only seen on quote or job lines (gone from the D-Tools list), added from the line and switched off until someone switches them on | "incl. ones only referenced by quote lines" | `ensureCatalogProduct` | S |
| DTM-041 | The catalog is ProTech OS's after the move: **New product** and **Edit** on Products (name, brand, model, part number, category, supplier, MSRP, sell price, dealer cost, install hours, description, offered or not); `POST /api/catalog/products`, `PATCH /api/catalog/products/:id`, Customers or Proposals manage, audited. A product changed here is never overwritten by the D-Tools sync. Dealer costs only for people who may edit the catalog; technicians never see them (server) | "fully editable and extendable… costs hidden from non-money roles" | `server/spine/catalog.ts`, `server/crm/routes.ts`, `server/crm/dtools-sync.ts`, `client/src/pages/crm/catalog.tsx` | S "managers add and edit products…", B "after the move-out the catalog is edited here…" |
| DTM-050 | **Admin → Data move → D-Tools move-out** page (Data move gets tabs: Replit apps, D-Tools move-out): Dry run, Import now, the import's steps with counts, the dry run's findings, Needs you, Cut over; phone-friendly | "Admin → Data move → D-Tools move-out page" | `client/src/pages/admin/dtools-move.tsx`, `datamove-tabs.tsx` | B |
| DTM-051 | Admins only (signed in; bot tokens refused) | Data moves are Ben's | `server/datamove/dtools/routes.ts` `requireAdmin` | S, B "only admins reach…" |
| DTM-052 | Audit log: dry run and import started (with who), import finished (counts), failed, cut over, cut over undone | "Audit log entries for runs and cutover" | `routes.ts`, `move.ts` | S |
| DTM-060 | MCP `dtools_move_status` (read, `crm:read`): cut over or not, the latest run with counts per kind, what needs Ben; no prices | "MCP tools (read-only) for bots: import status" | `server/datamove/dtools/jobs.ts` | S "dtools_move_status needs crm:read…" |

## Data (migration `0032_dtools_move.sql`)

- `datamove.dtools_runs`: mode (dry_run / import), status, step, cursor, counts per step, dry-run report, error, ticks, who and when.
- `datamove.dtools_records`: kind + D-Tools id (unique), label, local id and revision, D-Tools modified date, status (created / updated / skipped / needs_review), note and review details for Ben, raw D-Tools copy.
- `datamove.dtools_cutover`: one row: active, cut and undone (who, when), the settings before the cut over.
- `core.products`: `labor_hours`, `edited_at`, `edited_by_id`.
- `proposals.opportunities` and `proposals.quotes`: `source` ('' or 'dtools') and `dtools_id` (unique per workspace). `proposals.products.core_product_id` links a Proposals catalog product to the one catalog.

## D-Tools API (public OpenAPI document)

Read Dec 12 2026 from `https://dtcloudapi.d-tools.cloud/swagger/v1/swagger.json` (no key needed; 230 KB, so not copied here). Base `https://dtcloudapi.d-tools.cloud/api/v1`; headers `X-API-Key` and `Authorization: Basic …` (the existing settings). Lists page with `page`, `pageSize`, `includeTotalCount`, and `includeArchived`/`includeInactive`. The move-out uses only GET operations; D-Tools also offers Create/Update operations, which ProTech OS never calls.

- `Opportunities/GetOpportunities` → `{ opportunities: OpportunityLite[], totalOpportunities }`; OpportunityLite: id, type, clientId, clientName, clientNumber, name, number, systemState, stageGroup, stage, priority, price, servicePrice, subscriptionPrice, total, budget, probability, owner, estimatedCloseDate, actualCloseDate, createdDate, modifiedDate, isArchived. (Detail adds addresses, contacts, leadSource, lostReason, quoteIds; not needed.)
- `Quotes/GetQuotes?opportunityId=` → `QuoteLite[]` (id, name, number, version, systemState, state, price, servicePrice, validUntilDate, acceptedDate, createdDate, modifiedDate).
- `Quotes/GetQuote?id=` → QuoteDetail: the lite fields plus opportunityId, scopeOfWork, serviceContractDescription, isExemptFromTax, locations (id, name, fullName, parentId, isOptional), systems, phases, laborTypes (id, name, hourlyCost, hourlyPrice, totalTimeInSeconds), items, adjustments (name, isPercent, percent, amount, isTaxable, applyTo), discounts, taxSettings (taxId, laborTaxId), taxes (id, rate, applyOn), paymentTerms (paymentTerm, isPercent, percent, amount, dueDate), servicePlans (name, pricePerMonth, isRecommended, isClientSelected, isDeclined, …), alternateSets, files.
- QuoteItem: id (integer), catalogId, type, allowanceType, packageType, laborTypeId, name, brand, model, partNumber, shortDescription, description, category, imageUrl, quantity, msrp, unitCost, unitPrice, discount, unitLaborTime, unitLaborPrice, isTaxable, supplier, locationId/location, systemId/system, phaseId/phase, isOptional, isOptionalRecommended, isRecommended, alternateSetId, parentId, packageId, laborItems (laborTypeId, time, price).
- `Projects/GetProject?id=` → ProjectDetail (as the Projects import uses: items, locations, systems, changeOrderIds, scopeOfWork, siteAddress, startDate, completedDate…), `ChangeOrders/GetChangeOrders?projectId=` → ChangeOrderLite[], `ChangeOrders/GetChangeOrder?id=` → items with changeType.
- `Products/GetProducts` → ProductDetail[] incl. laborItems (laborType, time, price).

**To confirm on the first preview run** (the dry run shows them): the unit of item labor times (DTM-022), the words D-Tools uses for quote states and opportunity stages (DTM-014/021 map common words; the original words are kept in the notes and the raw copy), that a won opportunity's project has the same D-Tools id (else the number is used, DTM-024), and that `catalogId` is the product's id. Also not imported (not asked for, available in the API): purchase orders, time entries, service contracts, files.

## Interfaces for other work

| What | Where | Notes |
| --- | --- | --- |
| `proposalProductForCore(ctx, tenantId, coreProduct)` | `server/proposals/os/dtools-revise.ts` | The Proposals catalog product for a ProTech OS catalog product (mirrored once, linked by `core_product_id`). Use it to put a catalog product on a proposal line. |
| `isDToolsCutOver(db)` | `server/datamove/dtools/cutover.ts` | True after the cut over; anything that would read D-Tools should stop. |
| `Quote.importedFrom === 'dtools'` | `shared/proposals/schemas.ts` | Imported history: read-only. |

## Decisions made for Ben

- **The cut over is Admin-only** (the page is under Admin; "manage only" is covered because admins have every manage level).
- **Products only seen on lines come in switched off**, so searches and the consultation drafter do not offer products D-Tools itself no longer lists; switch one on in Products when it is still sold.
- **A product changed in ProTech OS wins**: the D-Tools sync never overwrites it again, even before the cut over.
- **Imported quotes keep D-Tools' prices.** Revise keeps them too and says so; "Apply pricing rules" brings a revision up to ProTech's rules.
- **Open imported jobs wait for a reconcile** before the shortage check prepares anything (the brief's "no automatic purchasing"); Ben or Mike reconciles them in the Projects difference panel.
- **Archived D-Tools opportunities that were not won come in as Lost** (the D-Tools words stay in the notes); reopen one in Proposals to work on it again.
