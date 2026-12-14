# Fieldline — feature list

Repo `protechaudiovideo/fieldline` @ 4fb7107 · Not a Replit app (Vercel + Neon) · Hono + React 19 (neither Template A nor B)
Status: **built in ProTech OS (Phase 3)** as the Proposals module. See "ProTech OS status" at the end.

Paths: `server/` = `src/server/`, `shared/` = `src/shared/`, `client/` = `src/client/`. GitHub `main` is the source (see `phase0/diff-fieldline.md`).

**Status key (from Fieldline's own `docs/FEATURE_STATUS.md`, verified 2026-11-19: 182 tests, 17/17 e2e steps):**
✅ working and tested · 🔑 built, waiting on a provider key (tested only against mocked providers) · 🧩 API/domain only, no UI · 🗺 not built.

## Summary

Fieldline is ProTech's proposal and project workspace: clients, opportunities (leads), a full proposal editor with an exact pricing engine and payment milestones, fixed "presented" snapshots, recorded offline approval, conversion to a project with tasks and change orders, a 10,000-product catalog with price-sheet import, call-transcript import with AI-assisted drafting, an MCP/REST agent API, Stripe TEST milestone payments and QuickBooks sandbox read previews. Today one owner account uses it; each sign-up is a separate private workspace. In ProTech OS it becomes the **proposals module** (plan §3 step 6), with its customers, projects and catalog mapped onto the CRM core.

## Screens

Navigation groups (`client/components/AppShell.tsx:41-63`): Work, Library, Money, Connect. Routes from `client/App.tsx:35-64`.

Changed (D-45 redesign): in ProTech OS the internal screens are on the design system (`docs/design-system/`). The groups are the shared module tabs (ModuleTabs, on phones the "New" menu is an icon); every page title is the shared PageHeader (`components/ui` `PageHeader` wraps `components/ds`); type is the system font with money in mono; Fieldline's colours, corners and shadows map to the design-system tokens (signal = warn, success = ok, info = brand; only the TEST purple stays), and status badges use the design system's meanings. The client-facing proposal document, the client portal and the pay pages are unchanged. Before and after: `docs/design-system/screens/proposals-{before,after}-*.png`.

| Route | Page file | What it shows |
| --- | --- | --- |
| `/login` | `client/pages/auth/Login.tsx` | Email + password sign-in. |
| `/setup` | `client/pages/auth/Setup.tsx` | First-run: create owner account and workspace (name, email, password, company). Removed (cut list A6). |
| `/studio` (`/assistant` redirects) | `client/pages/studio/Studio.tsx` | Proposal Studio: AI readiness, transcript library (latest 100), import (paste or file). |
| `/studio/:transcriptId` | `client/pages/studio/TranscriptDetail.tsx` | Numbered transcript segments, saved analysis, selectable suggestions → draft, draft link. |
| `/studio/example` | `client/pages/studio/ExampleProposal.tsx` | Fictional example proposal (TEST). Removed (cut list A6). |
| `/overview` (`/`, `/dashboard` redirect) | `client/pages/overview/Overview.tsx` | Dashboard from saved data: pipeline, presented/awaiting, booked value, active projects, upcoming tasks, stages, recent proposals, next actions, activity. |
| `/opportunities` | `client/pages/opportunities/Opportunities.tsx` | Board and list views, stage filters, drag (or select-menu) to move stage, edit dialog, linked versions and project. |
| `/quotes` | `client/pages/quotes/QuotesDirectory.tsx` | Proposal directory: filters, search, sort, expired highlight, new proposal. |
| `/quotes/:quoteId` | `client/pages/quotes/QuoteEditor.tsx` + `editor/*` | Editor tabs Overview · Quoting · Scope & terms · Service plans · Review; totals panel; actions menu (preview, print, new version, save template, ask agent, open transcript, decline, reopen). |
| `/quotes/:quoteId/preview` | `client/pages/quotes/QuotePreview.tsx` | Customer-document preview and print (outside the shell). |
| `/proposal/:publicationId` | `client/pages/proposal/PublicationView.tsx` | Owner-only fixed snapshot: document, events, compare, record approval, receipt, pay panel, linked project. |
| `/projects` | `client/pages/projects/Projects.tsx` | Project directory. |
| `/projects/:projectId` | `client/pages/projects/ProjectDetail.tsx`, `ChangeOrders.tsx` | Status control, tasks, BOM, accepted links, payment schedule/pay panel, change orders (create, edit, transition, apply). |
| `/clients` | `client/pages/clients/Clients.tsx` | Client list (search/sort, counts, active-project filter), create/edit, mailto/tel links. |
| `/catalog` | `client/pages/catalog/Catalog.tsx`, `ImportWizard.tsx` | Product search/filter/paginate, product form with photo upload, manufacturer library, price-sheet import wizard, export, template, import history. |
| `/payments` | `client/pages/payments/Payments.tsx` | Stripe TEST setup state or connected state, payment requests, embedded checkout, refresh, microdeposit verification, receipts, $80,000 demo. |
| `/accounting` | `client/pages/accounting/Accounting.tsx` | QuickBooks sandbox setup/status, connect/disconnect, read previews (Customers/Items/Invoices). |
| `/agents` | `client/pages/agents/AgentConnections.tsx` | MCP URL, agent tokens, tool list, boundaries, client setup snippets, Plaud guide, "Check agent API". |
| `/settings` | `client/pages/settings/Settings.tsx` | Company identity (name, tagline, email, phone, website, accent color, address, logo), theme (system/light/dark), workspace export. |
| `*` | `client/App.tsx:64` | Not found. |
| (overlay) | `client/components/CommandPalette.tsx` | Cmd/Ctrl+K global search and quick actions. |

## Data

Postgres; every business table has `tenant_id` (`migrations/0001_init.sql`, `0004_payments.sql`, `0005_asset_blobs.sql`). Money in integer cents, percentages in basis points, dates `YYYY-MM-DD` text.

| Table | What it holds | Notes |
| --- | --- | --- |
| `tenants` | Workspace, company settings JSON, revision counter, next quote/project/change-order/payment numbers (start 1001) | One per sign-up |
| `users` | Owner login (email, scrypt hash, role `owner`) | No team members yet |
| `sessions` | Hashed browser session tokens, expiry, last seen | |
| `api_tokens` | Hashed agent tokens (`flk_…`), scopes, last used, revoked | |
| `clients` | Name, contact, email, phone, address | Maps to CRM customers/contacts/properties |
| `opportunities` | Client, name, stage, budget, target date, notes | Maps to CRM pipeline (plan §3) |
| `quotes` | Proposal number, version, status, expiry, content JSON (lines, terms, schedule, plans…), total, parent, source transcript, accepted publication + snapshot | Core of the module |
| `templates` | Reusable proposal content | |
| `projects` | Number, client, opportunity, quote, status, accepted snapshot, BOM, contract and base contract amounts, frozen payment schedule, applied change orders | Links to ProTech Projects module (open question) |
| `tasks` | Project tasks, due date, done, position | |
| `change_orders` | Number, title, reason, status, base revision/lines, proposed content, delta, applied at | |
| `activity` | Activity log (last 100 kept per workspace) | Feeds customer timeline |
| `products` | Catalog (sku, manufacturer, model, category, cost, price, labor hours, taxable, image, supplier, pricing status) | D-Tools will be the master product list (plan §2) |
| `catalog_imports` | Price-sheet import runs (added/updated/batches/rows) | |
| `assets`, `asset_blobs` | Uploaded images metadata + bytes | Move to Vercel Blob |
| `idempotency` | Request id → operation fingerprint → result | |
| `transcripts` | Call transcripts, segments, analysis, provider, status, lease | |
| `publications`, `publication_events` | Immutable proposal snapshots (fingerprint) and created/offline-acceptance events | Audit trail; customer links will show these |
| `payment_requests` | Per project+milestone Stripe TEST requests, attempt/lock/verification fields | |
| `qbo_connections`, `qbo_oauth_states` | Encrypted QuickBooks tokens and one-time OAuth states | |
| `schema_migrations` | Applied migration files | |

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| Vercel (Hono function) + Neon Postgres | Hosting and data (already the target stack) | `DATABASE_URL`/`POSTGRES_URL`, `APP_BASE_URL`, `VERCEL*` | Same; tables move into a `proposals` schema; Hono routes re-hosted on the confirmed Phase 1 server framework |
| PGlite (embedded Postgres) | Local dev and tests | `DATABASE_PATH`, `TEST_DATABASE_URL` | Keep for tests if the shared test setup allows |
| Postgres `asset_blobs` | Uploaded images | (`ASSET_STORAGE_DIR` unused) | Vercel Blob (private) |
| Stripe (TEST only) | Milestone payments, embedded checkout, ACH | `STRIPE_TEST_SECRET_KEY`, `STRIPE_TEST_PUBLISHABLE_KEY` | Same, keys in Vercel; stays off until Ben switches it on (plan §1) |
| OpenAI / Anthropic | Transcript analysis | `AI_PROVIDER`, `OPENAI_API_KEY`, `OPENAI_PROPOSAL_MODEL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_PROPOSAL_MODEL`, `AI_TIMEOUT_MS` | Same, keys in Vercel |
| QuickBooks Online (sandbox, read-only) | OAuth + read previews | `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_REDIRECT_URI`, `QBO_TOKEN_ENCRYPTION_KEY` | Same; share the QuickBooks connection with Timeclock if possible (open question) |
| MCP server + REST agent API | Agents (Claude Code, Codex, Grok) | agent tokens in DB | The one ProTech OS MCP endpoint; tools keep names under a module prefix (plan §5) |
| Manufacturer CDNs | Product photos in the library | — | Same |
| Plaud | Transcripts fetched by the agent, not by Fieldline | — | Same |

## Features

### Sign-in, workspace and security

#### FLD-001 First-run setup
- **ProTech OS:** Removed (Ben, Dec 14 2026: cut list A6). ProTech OS has exactly one workspace (tenant `protech`, created on first use by `server/proposals/index.ts`); there is no Fieldline setup page, sign-up or "setup required / sign-up allowed" state, and `ALLOW_SIGNUP` is gone.
- **What:** On an empty system, `/setup` creates the first workspace and owner (display name, email, password, company). Later sign-ups are refused unless `ALLOW_SIGNUP=true`, which creates another *separate* private workspace.
- **Why:** "The first account is created at /setup; further sign-ups require ALLOW_SIGNUP=true. There is no development bypass identity" (`docs/ARCHITECTURE.md`, Authentication).
- **Where:** `server/routes/auth.ts:47` (`POST /api/auth/setup`), `server/services/tenants.ts:13`; `client/pages/auth/Setup.tsx`.
- **Status (Fieldline docs):** ✅
- **Proof:** Server test: second setup refused without the flag.

#### FLD-002 Password sign-in with rate limit
- **ProTech OS:** Removed (Ben, Dec 14 2026: cut list A6). Fieldline's own sign-in page is gone; ProTech OS sign-in covers it (D-07).
- **What:** Email + password login (scrypt hashes), 10 attempts per 15 minutes per IP + email, same-timing check for unknown emails, then a session cookie.
- **Why:** "Always run a hash comparison to reduce user-enumeration timing differences" (`server/routes/auth.ts:65`).
- **Where:** `server/routes/auth.ts:10,59-73`; `server/auth/passwords.ts:15-31`.
- **Status:** ✅
- **Proof:** Server test: 11th bad attempt returns 429.

#### FLD-003 Sessions and logout
- **ProTech OS:** Removed (Ben, Dec 14 2026: cut list A6). Fieldline's own sessions (and `SESSION_TTL_DAYS`) are gone; ProTech OS sessions cover it (D-07).
- **What:** 32-byte random token in an HttpOnly, SameSite=Lax cookie (Secure on HTTPS), stored hashed, sliding expiry (`SESSION_TTL_DAYS`, default 30, refreshed at most hourly); logout deletes it.
- **Why:** `docs/ARCHITECTURE.md` Authentication.
- **Where:** `server/auth/sessions.ts:15-49`; `server/routes/auth.ts:75` (`POST /api/auth/logout`), `:34` (`GET /api/auth/state`).
- **Status:** ✅
- **Proof:** Server test: expired session rejected; logout invalidates.

#### FLD-004 Workspace isolation
- **What:** Every query filters by the signed-in workspace; another workspace's record looks exactly like a missing one (404).
- **Why:** "Never accept an owner/tenant ID from a request" (`docs/CONVENTIONS.md` Server rules).
- **Where:** `server/services/repo.ts` (all getters), `server/http/hono.ts:22-43`.
- **Status:** ✅ (cross-tenant tests in domain, agent, catalog, payments, QBO suites)
- **Proof:** Server test per area. In ProTech OS this becomes role/permission checks instead (open question 7).

#### FLD-005 Cross-site write protection
- **What:** Writes with a foreign `Origin` or `Sec-Fetch-Site: cross-site` are refused (403); every Vercel address of the project counts as same-origin.
- **Why:** CSRF / DNS-rebinding defence (`docs/ARCHITECTURE.md`); latest commit "Accept every Vercel address of the project as same-origin".
- **Where:** `server/http/hono.ts:83`; `server/config.ts:122`.
- **Status:** ✅ (`tests/origin.test.ts`)
- **Proof:** Server test.

#### FLD-006 Agent tokens
- **What:** Owner creates named `flk_…` tokens (shown once, stored hashed), lists them with last-used time, revokes them. Tokens work only on `/mcp` and `/api/agent`.
- **Why:** "Tokens are scoped to the agent tools only. They cannot sign in, change settings, create payment requests …" (`docs/MCP_SETUP.md` §1).
- **Where:** `server/routes/auth.ts:83,88,99`; `server/auth/sessions.ts:68-91`; `client/pages/agents/AgentConnections.tsx`.
- **Status:** ✅
- **Proof:** Server test: token refused (403) on `/api/workspace`.

#### FLD-007 Security headers
- **What:** CSP (Stripe allowed), X-Frame-Options DENY, nosniff, Referrer-Policy same-origin, Permissions-Policy, `Cache-Control: private, no-store` on API responses; JSON error envelope with fixed codes.
- **Why:** `docs/API.md` header; `vercel.json` headers.
- **Where:** `server/app.ts:16-50`; `vercel.json`; `server/http/errors.ts`.
- **Status:** ✅
- **Proof:** Server test of headers.

#### FLD-008 Health check
- **What:** `GET /api/health` → `{ok, time}`, no auth, no data.
- **Where:** `server/app.ts:61`.
- **Status:** ✅
- **Proof:** Server test.

### Workspace engine (shared by UI, REST and agents)

#### FLD-009 Workspace snapshot and command API
- **What:** `GET /api/workspace` returns revision, company, clients, opportunities, quotes, templates, projects with tasks, change orders, activity, catalog count and business "today". `POST /api/workspace {command, revision, requestId?}` runs one of 21 commands (`client.save`, `product.save`, `opportunity.create/update/stage/win`, `quote.create/save/createFromTemplate/from-transcript/transition/duplicate`, `template.save`, `project.status`, `task.create/toggle`, `company.save`, `changeOrder.create/save/transition/apply`).
- **Why:** "The web app, the REST API and the MCP server share one set of domain services" (`README.md`).
- **Where:** `server/routes/core.ts:18,23`; `server/services/workspace.ts:40-290`; `shared/commands.ts`.
- **Status:** ✅
- **Proof:** Server tests per command (exist in `tests/domain.test.ts`, `tests/smoke.test.ts`).

#### FLD-010 Edit-conflict protection (revisions)
- **What:** Each record stores the revision at which it last changed; a command carrying an older revision for that record gets `409 revision_conflict`. Edits to other records do not conflict. The UI shows a "reload" toast.
- **Why:** "an agent and a browser tab editing the same proposal cannot overwrite each other" (`docs/ARCHITECTURE.md` Consistency model).
- **Where:** `server/services/env.ts:56` (`runMutation`), `assertFresh`.
- **Status:** ✅
- **Proof:** Server test with two writers.

#### FLD-011 Safe retries (idempotency)
- **What:** A `requestId` makes a write safe to retry: same id + same arguments returns the original result; same id + different arguments is `409 idempotency_conflict`. Recorded in the same transaction.
- **Why:** `docs/ARCHITECTURE.md` Idempotency.
- **Where:** `server/services/env.ts:44` (`operationFingerprint`), `:56`.
- **Status:** ✅
- **Proof:** Server test.

#### FLD-012 One writer at a time
- **What:** Every write runs in one Postgres transaction holding a global advisory lock; unique indexes back the rules (one project per quote/opportunity, one approval per snapshot, one payment request per milestone).
- **Why:** "serializing writers, as the design assumes" (`docs/ARCHITECTURE.md`).
- **Where:** `server/db/index.ts:131-137`; `migrations/0001_init.sql` unique indexes.
- **Status:** ✅
- **Proof:** Concurrency test (`tests/domain.test.ts` "concurrency, idempotency and isolation").

#### FLD-013 Activity log
- **What:** Writes add a short activity line (kind, text, link); the last 100 per workspace are kept and shown on the dashboard.
- **Where:** `server/services/env.ts:96-106`; `server/services/repo.ts:346`.
- **Status:** ✅
- **Proof:** Server test.

#### FLD-014 Record limits
- **What:** Caps: 1,000 clients/opportunities/proposals/templates/projects/change orders; 200 lines, 200 tasks, 50 adjustments, 24 milestones, 8 support plans, 50 snapshots per proposal; 10,000 products; field length limits.
- **Where:** `shared/constants.ts:2-53`; checks e.g. `server/services/workspace.ts:95,122,218`.
- **Status:** ✅
- **Proof:** Server test at each cap.

### Clients

#### FLD-015 Clients
- **What:** Create and edit clients (name, contact, email, phone, address); search and sort; mailto/tel links; counts of opportunities/proposals/projects; "active projects" filter. No delete.
- **Why:** "No delete, matching the brief" (`docs/FEATURE_STATUS.md` §4–6).
- **Where:** `server/services/workspace.ts:75` (`client.save`); `client/pages/clients/Clients.tsx`.
- **Status:** ✅
- **Proof:** Browser test (e2e step "Create a client and an opportunity").

### Opportunities (pipeline)

#### FLD-016 Create and edit opportunities
- **What:** New lead for a client with name, budget, target date, notes; editable. The client cannot change once a proposal was Presented/Accepted or the opportunity is Won.
- **Why:** Keeps the approved document's client identity fixed (inferred from `server/services/workspace.ts:137-139` messages).
- **Where:** `server/services/workspace.ts:119,131`.
- **Status:** ✅ ("Full UI (the old app had API only)")
- **Proof:** Server test of the lock.

#### FLD-017 Stage rules
- **What:** Stages new → discovery → estimating → proposal → on hold → won / lost. Won only by converting an accepted proposal into a project; Won cannot move back; Lost must be reopened before new work; creating a proposal moves to Estimating; presenting moves to Proposal.
- **Why:** `docs/FEATURE_STATUS.md` §7–8 "Stages and rules"; messages at `server/services/workspace.ts:164-165`, `server/services/quotes.ts:90-91`.
- **Where:** `server/services/workspace.ts:159-170`; `shared/constants.ts:55-67`.
- **Status:** ✅
- **Proof:** Domain tests.

#### FLD-018 Board and list views
- **What:** Kanban board and list, stage filters, drag cards between stages with a keyboard/select-menu alternative, linked proposal versions and project.
- **Where:** `client/pages/opportunities/Opportunities.tsx`.
- **Status:** ✅ Changed (D-45 redesign): the shared PageHeader with three headline numbers that filter (Open pipeline, Proposals Sent, On Hold), stage views as a Segmented control (Active, Won, Lost, All), the + button for a new opportunity on phones, and on phones the list view is design-system rows (name; client · decision date · versions; budget over the stage badge). Desktop keeps the table; the board is unchanged. Stage badges use the design system's meanings (`StatusBadges.tsx`).
- **Proof:** Browser test.

### Proposals

#### FLD-019 New proposal defaults
- **What:** A new proposal gets: 30-day expiry, labor sell rate $125/h and cost $65/h, 0% discount/tax, default scope and example terms text, presentation grouped by location with prices and hours shown, payment schedule **Deposit 50% on acceptance / Installation 40% before installation / Final 10% on completion**.
- **Why:** "Defaults (editable, not universal terms)" (`docs/PRICING.md` Payment schedule). SOP cross-check: 50/40/10 matches ProTech's default (Notion S67, "Projects, proposals and scheduling - owner instructions", https://app.notion.com/p/419ef63881a681fab860e2041fa01ec8). **Conflict:** the $125/h default does not match the SOP labor rate ($295/h new work, $150/h change orders from 2026-11-18). See open question 1.
- **Where:** `shared/constants.ts:111-128`; `shared/schemas.ts:273-274`; `server/services/quotes.ts:17` (`defaultQuoteContent`).
- **Status:** ✅
- **Proof:** Server test of a new quote's content.

#### FLD-020 Numbers and versions
- **What:** Each proposal gets a unique number per workspace (from 1001) and a version per opportunity; "New version" makes an independent Open copy linked by `parentQuoteId`, original preserved.
- **Where:** `server/services/repo.ts:47` (`nextNumber`); `server/services/workspace.ts:253` (`quote.duplicate`); `client/pages/quotes/QuoteEditor.tsx:389`.
- **Status:** ✅
- **Proof:** Domain test "templates, versions and snapshot independence".

#### FLD-021 Proposal directory
- **What:** List of proposals with status filters, search, sort, expired highlight, new-proposal action.
- **Where:** `client/pages/quotes/QuotesDirectory.tsx`; `client/lib/metrics.ts:15`.
- **Status:** ✅ Changed (D-45 redesign): the shared PageHeader with three headline numbers that filter (Waiting on client, Accepted this month, Drafts), the main views as a Segmented control (All, Active, Accepted, Declined), the + button for a new proposal on phones. Phones list proposals as design-system rows: the proposal's name; customer · number and version · valid-until, expired or accepted date; the total in figures over one status badge (Draft neutral, Presented waiting, Accepted done, Declined problem). Desktop keeps the table, on the tokens. `?status=`, `?waiting=1` links still open the matching filter.
- **Proof:** Browser test.

#### FLD-022 Editor: explicit save, unsaved and locked states
- **What:** Tabs Overview / Quoting / Scope & terms / Service plans / Review. Changes are saved only with Save (no autosave), with a saved/unsaved indicator and a warning when leaving with unsaved changes. Non-Open proposals are read-only.
- **Why:** "Explicit save … (no autosave is claimed)" (`docs/FEATURE_STATUS.md` §9–10).
- **Where:** `client/pages/quotes/QuoteEditor.tsx:38-42,66`; `client/pages/quotes/editor/useQuoteDraft.ts`; `server/services/quotes.ts:193-206` (`saveQuoteContent`, Open-only).
- **Status:** ✅
- **Proof:** e2e step 3 (edit, save, reload).

#### FLD-023 Line items
- **What:** Add catalog products by room (products marked "needs price" are blocked), labor lines (hours), custom lines, allowance lines; remove; reorder by drag or up/down buttons; group by location/system/phase with subtotals, expand/collapse, filter/search; select rows/groups/filtered and batch move or remove.
- **Where:** `client/components/quote/LineEditor.tsx`, `ProductPicker.tsx`; `client/lib/quoteView.ts`; `server/services/quotes.ts:74` (product references must exist).
- **Status:** ✅ (`tests/quote-ui.test.ts` 18 tests; e2e step 4 keyboard reorder)
- **Proof:** Browser test.

#### FLD-024 Line fields and options
- **What:** Per line: quantity (≤4 decimals), unit cost/price, labor hours per unit (≤3 decimals), location/system/phase/category, taxable, description, optional + selected, option group (only one line per group may be selected), labor type, per-line labor rate/cost overrides, image, manufacturer, model.
- **Where:** `shared/schemas.ts:206-231`.
- **Status:** ✅
- **Proof:** Calc tests.

#### FLD-025 Adjustments
- **What:** Signed fixed adjustments (credits or fees) after discount, each optionally taxable.
- **Where:** `shared/schemas.ts:233-239`; `client/pages/quotes/editor/sections.tsx:142`.
- **Status:** ✅
- **Proof:** Calc tests.

#### FLD-026 Internal cost, profit and margin (owner only)
- **What:** Totals panel shows cost, profit and margin %; never in customer documents.
- **Why:** "Internal costing kept out of customer DTOs" (`docs/FEATURE_STATUS.md` §1–3).
- **Where:** `client/pages/quotes/editor/sections.tsx:17` (`TotalsPanel`); `shared/calc.ts:72`.
- **Status:** ✅
- **Proof:** Test that the customer document has no cost fields.

#### FLD-027 Text sections, presentation and cover
- **What:** Summary, scope, terms, assumptions, exclusions, service terms, revision note; presentation options (group by, show item prices, show labor hours); cover image.
- **Where:** `shared/schemas.ts:267-291`; `client/pages/quotes/editor/sections.tsx:68,193`.
- **Status:** ✅
- **Proof:** Document snapshot test.

#### FLD-028 Payment schedule editor
- **What:** 1–24 milestones whose percentages total exactly 100%; unique ids (letters, numbers, `_`, `-`; `install` = `installation`; `demo` reserved); due text. Amounts allocated server-side so they always add up to the total (last milestone gets the remainder).
- **Why:** `docs/PRICING.md` Payment schedule. SOP cross-check: ProTech uses 50/40/10, and 30/30/30/10 for whole-home jobs with separate prewire and install phases; "No 100% upfront project terms" except design fees (Notion S67, link above). Fieldline has no 30/30/30/10 preset and allows a single 100% milestone. See open question 2.
- **Where:** `shared/calc.ts:192` (`validatePaymentSchedule`), `:220` (`allocatePayments`); `client/pages/quotes/editor/sections.tsx:254`.
- **Status:** ✅
- **Proof:** Calc tests "payment allocation".

#### FLD-029 Service (support) plans
- **What:** Up to 8 plans per proposal (name, description, **monthly** price, selected, terms). Shown separately; never added to the one-time total, tax or milestones; selecting one creates no billing.
- **Why:** `docs/PRICING.md` Support plans. SOP cross-check (conflict): Notion says plans are offered **annually** by default, every proposal must include an identified recommended plan (Centros Plus / Priority / Proactive by job size), never default to Signature, alternatives only higher tiers (S66, link above; and "SOP: Fieldline / ProVision Service Plan Billing", https://app.notion.com/p/405ef63881a681628a73c2a81a4fe202, which lists monthly and annual prices). Fieldline stores monthly prices only and has no recommendation rule. See open question 3.
- **Where:** `shared/schemas.ts:257-265`; `shared/calc.ts:285`; `client/pages/quotes/editor/sections.tsx:333`.
- **Status:** ✅ (display only); recurring billing 🗺
- **Proof:** Calc test: plans do not change totals.

#### FLD-030 Templates
- **What:** Save a proposal as a template or update one; create a proposal from a template with fresh line ids and a "review prices" warning.
- **Where:** `server/services/workspace.ts:187` (`quote.createFromTemplate`), `:198` (`template.save`); `server/services/quotes.ts:217`; `client/pages/quotes/QuoteEditor.tsx:443`.
- **Status:** ✅
- **Proof:** Domain test.

#### FLD-031 Proposal states
- **What:** Open → Presented → Accepted, or Presented → Declined; only Open can be edited; Declined only from Presented; Presented/Declined can be reopened (not when the opportunity is Won/Lost); Accepted never changes ("create a new version or a project change order"). The generic command and agents cannot set Presented or Accepted.
- **Why:** `docs/FEATURE_STATUS.md` §11–12.
- **Where:** `server/services/workspace.ts:237-252` (`quote.transition`); `server/services/quotes.ts:195`.
- **Status:** ✅
- **Proof:** Domain tests "quote state machine".

#### FLD-032 Expiry
- **What:** Proposals expire on a date-only expiry; "today" is computed in `BUSINESS_TIMEZONE` (default America/New_York). Expired proposals are highlighted and cannot be presented or approved until the date is updated.
- **Where:** `server/services/quotes.ts:208`; `server/services/publications.ts:284,351`; `shared/dates.ts:15`.
- **Status:** ✅
- **Proof:** Server test with a fixed clock.

#### FLD-033 "Ask a connected agent" instruction
- **What:** A natural-language change request box produces a copyable, scoped instruction for an agent; disabled while there are unsaved changes; never shown as an executed edit.
- **Where:** `client/pages/quotes/QuoteEditor.tsx:540` (`AgentHandoffDialog`).
- **Status:** ✅; in-app conversational editing 🗺
- **Proof:** Browser test.

#### FLD-034 Preview and print
- **What:** Customer preview and browser print/PDF (Letter) with repeated header/footer, page numbers and unclipped photos.
- **Where:** `client/pages/quotes/QuotePreview.tsx`; `client/components/proposal/ProposalDocument.tsx`, `DocFrame.tsx`, `docframe.css`.
- **Status:** ✅ (verified 8-page PDF, `docs/verification/proposal-print.pdf`); server-generated PDF 🗺
- **Proof:** Browser test + PDF page count.

### Pricing engine

#### FLD-035 Exact pricing engine
- **What:** One integer-math engine prices proposals, templates, change orders, projects, documents and payments: equipment/allowance extended = round(qty × price); attached install labor from per-unit hours grouped by effective rate; standalone labor lines; subtotal, discount (bps), adjustments, net ≥ 0, equipment tax and labor tax on discounted taxable bases; total ≤ $100M; profit and margin. Half-up rounding with BigInt.
- **Why:** "One deterministic engine … exact integer math" (`docs/PRICING.md`).
- **Where:** `shared/calc.ts:72` (`calculateQuote`); `shared/money.ts:17-142`.
- **Status:** ✅ (19 calc tests incl. 1.25 × 999 → 1,249)
- **Proof:** Same-data comparison: run Fieldline and the ProTech OS engine on the same exported quotes; totals must match to the cent.

#### FLD-036 Optional lines and option groups
- **What:** Included = all non-optional lines + optional lines that are selected; unselected options show but add zero to totals, hours, cost and BOM; at most one selected line per option group.
- **Where:** `shared/calc.ts:58` (`isLineIncluded`), `:243` (`validateQuoteContent`).
- **Status:** ✅
- **Proof:** Calc tests.

#### FLD-037 Labor hours and rates
- **What:** Labor hours = Σ round(qty × hours-per-unit × 100)/100 plus standalone labor quantities; billed at the line override rate or the proposal labor rate, grouped by rate.
- **Why:** `docs/PRICING.md` Lines. SOP cross-check: ProTech bills **elapsed crew hours** ("two techs from 9 to 5 = 8 project hours", Notion S135, link above). Fieldline has no crew concept; hours are whatever is entered. See open question 1.
- **Where:** `shared/calc.ts:72-190`; `shared/money.ts:61`.
- **Status:** ✅
- **Proof:** Calc tests.

### Snapshots and approval

#### FLD-038 Customer document (no internal data)
- **What:** The customer-facing document contains only allowlisted fields: identity, cover, investment summary, scope, photos, groups, services, options outside total, reconciled totals, milestones, support plans, terms, approval context, next steps. No costs, margins or internal IDs.
- **Where:** `shared/document.ts:105` (`buildCustomerDocument`).
- **Status:** ✅
- **Proof:** Test asserts no cost/ID fields.

#### FLD-039 Fixed snapshots and "Presented"
- **What:** "Preserve" captures an immutable snapshot of the current saved document with a SHA-256 fingerprint (same fingerprint = same snapshot, idempotent). "Present" does that and marks the proposal Presented (moves opportunity to Proposal). Rejected if the saved document changed since review, if expired, if no included lines, or if 50 snapshots already exist. History list and section-by-section comparison with total difference.
- **Why:** "Presented means you recorded that you presented the proposal (nothing is emailed)" (`README.md`).
- **Where:** `server/services/publications.ts:41,168,259-330`; `shared/document.ts:220,275`; `server/routes/core.ts:34,41,48`.
- **Status:** ✅
- **Proof:** Domain tests "publications and offline approval"; e2e step 5.

#### FLD-040 Record offline approval
- **What:** On the exact current Presented snapshot (fingerprint must match), record approver name, required note and an acknowledgment that this is offline approval, not a signature. One approval per snapshot; safe retry. Proposal becomes Accepted with a frozen acceptance snapshot.
- **Why:** "Recorded approval is approval reported to you, not an electronic signature" (`README.md`).
- **Where:** `server/services/publications.ts:331-389`; `server/routes/core.ts:60` (`POST /api/proposals/:id/accept`).
- **Status:** ✅; e-signature 🗺 (ProTech Sign covers signing in ProTech OS)
- **Proof:** Domain test.

#### FLD-041 Approval receipt
- **What:** Downloadable JSON audit receipt stating no signature and no delivery happened.
- **Where:** `server/services/publications.ts:390`; `server/routes/core.ts:53`.
- **Status:** ✅
- **Proof:** Server test.

#### FLD-042 Owner-only snapshot page
- **What:** `/proposal/:publicationId` shows the fixed snapshot, events, whether it matches the current proposal, approval form, receipt, pay panel and linked project — signed-in owner only.
- **Why:** "Proposal pages are owner-only previews, not public links" (`README.md`). Public customer links are part of ProTech OS (plan §2 "Customers").
- **Where:** `client/pages/proposal/PublicationView.tsx`; `server/services/publications.ts:196`.
- **Status:** ✅; public customer links 🗺
- **Proof:** Browser test; signed-out request is refused.

### Projects and change orders

#### FLD-043 Accepted proposal → project
- **What:** An Accepted proposal converts to exactly one project (number from 1001): opportunity becomes Won; contract amount, base contract, payment schedule, BOM and accepted snapshot are frozen; four default tasks are added ("Confirm scope and schedule", "Order equipment", "Install and commission", "Client handover").
- **Why:** "Accepted quote → exactly one project" (`docs/FEATURE_STATUS.md` §13–14); SOP cross-check: "Acceptance is idempotent (creates/links exactly one project)" (`protech-os-replit/docs/PROTECH_OS_HANDOFF.md` §2) — matches.
- **Where:** `server/services/projects.ts:16-90` (`winOpportunity`); `shared/constants.ts:109`.
- **Status:** ✅
- **Proof:** Domain test; e2e step 5.

#### FLD-044 Project page, tasks and completion rule
- **What:** Project directory and detail with BOM, accepted links, schedule; status Planning / In progress / Complete; add and tick tasks with due dates and overdue badges; cannot mark Complete with open tasks; Complete projects are locked until reopened.
- **Where:** `server/services/projects.ts:92-141`; `client/pages/projects/ProjectDetail.tsx:150,183,268`.
- **Status:** ✅. SOP cross-check: ProTech's project stages are handoff → procurement → prewire → trim → programming → commissioning → closeout (handoff §2); Fieldline has 3 statuses. Projects module will own stages (open question 6).
- **Proof:** Domain test; e2e step "Complete project tasks under the completion rule".

#### FLD-045 Change orders
- **What:** Create from the project's current scope, edit while Open (lines, catalog quick-add), Open → Presented → Accepted/Declined, stale-base rejection, apply once (replaces current scope and contract amount; delta = proposed − contract), base contract and original milestone amounts never change.
- **Why:** `docs/PRICING.md` Projects and change orders. SOP cross-check: ProTech keeps **one rolling unsent change-order draft per Won project**, adds each extra order to it, starts a new one after it is sent; CO labor $150/h; itemize actual parts, no catch-all line (Notion S55, S122, S65). Fieldline creates separate change orders on demand. See open question 4.
- **Where:** `server/services/projects.ts:143-231`; `client/pages/projects/ChangeOrders.tsx:16,61`.
- **Status:** ✅; collecting change-order balances 🗺
- **Proof:** Domain tests "projects".

### Catalog

#### FLD-046 Catalog search and product form
- **What:** Server-side search/filter/paginate (60 per page, ≤200), category list, pricing status (Price approved / Needs price / Sample), product form; products identified by manufacturer + SKU (normalized).
- **Where:** `server/routes/catalog.ts:36,54`; `server/services/catalog.ts:13-201`; `client/pages/catalog/Catalog.tsx`, `client/components/catalog/ProductForm.tsx`.
- **Status:** ✅ (10,000-product capacity test)
- **Proof:** Server test.

#### FLD-047 Product photos
- **What:** Authenticated image upload (PNG/JPEG/WebP checked by magic bytes, ≤5 MB), served owner-only with nosniff and sandboxed CSP.
- **Where:** `server/routes/catalog.ts:113,119`; `server/services/assets.ts:11-76`; `server/services/storage.ts:49`.
- **Status:** ✅
- **Proof:** Server test.

#### FLD-048 Manufacturer library
- **What:** Curated list of 9 products with verified official image URLs and provenance; add to catalog as "needs price" (no invented prices).
- **Where:** `server/services/library.ts:161,179`; `server/routes/catalog.ts:97,102`.
- **Status:** ✅
- **Proof:** Server test.

#### FLD-049 Price-sheet import
- **What:** Upload CSV/TSV/XLSX (≤10 MB, ≤10,000 rows), XLSX formulas rejected, header aliases and mapping, preview, field masks, blank price → needs_price, upsert by manufacturer+SKU, batches of 100, import history.
- **Where:** `server/routes/catalog.ts:62,69,92`; `server/services/catalogImport.ts:69-341`; `shared/priceSheet.ts`, `shared/csv.ts`; `client/pages/catalog/ImportWizard.tsx`.
- **Status:** ✅ (15 parsing + 16 API tests)
- **Proof:** Same-data comparison on a sample sheet.

#### FLD-050 Catalog export and template
- **What:** CSV export of every product with formula-injection protection; blank template CSV.
- **Where:** `server/routes/catalog.ts:75,85`; `server/services/catalogImport.ts:343,378`.
- **Status:** ✅
- **Proof:** Server test.

### Proposal Studio (transcripts and AI)

#### FLD-051 Import a call transcript
- **What:** Paste or upload .txt/.md/.srt/.vtt (<300 KB, 40–100,000 characters) for an opportunity, title from filename, source kind (Plaud export, pasted, file, Plaud via agent, agent). Same source + same text = already imported (200); same source + different text = refused (409).
- **Where:** `server/routes/transcripts.ts:15,22,29`; `server/services/transcripts.ts:105-230`; `client/pages/studio/Studio.tsx`.
- **Status:** ✅
- **Proof:** Server tests "transcript import API".

#### FLD-052 Deterministic segmentation
- **What:** Transcript split into numbered segments S0001… with timestamps and speakers, SRT/VTT handled, NOTE blocks kept, ~1,200-character splits; same input → same segments.
- **Where:** `shared/transcript.ts`.
- **Status:** ✅
- **Proof:** Unit tests "transcript segmentation".

#### FLD-053 AI analysis
- **What:** On request, sends the transcript and up to 150 priced catalog candidates to OpenAI (Responses, strict JSON schema, `store:false`) or Anthropic (Messages) with the configured model; result grounded (every item must cite a segment and exact quote; catalog prices only), warnings, timeout, lease so two analyses cannot run at once.
- **Where:** `server/services/ai/analyze.ts:17`, `candidates.ts:43`, `grounding.ts:24`, `prompt.ts:25`, `providers.ts:29-194`; `server/routes/transcripts.ts:35`.
- **Status:** 🔑 provider call (mocked only); ✅ grounding/lease/candidates
- **Proof:** Server tests with fake provider.

#### FLD-054 Review suggestions → draft proposal
- **What:** Pick suggestions from the analysis and create one linked Open draft per transcript; link a quote back to its transcript.
- **Where:** `server/services/transcripts.ts:232,260,316,347`; `server/routes/transcripts.ts:43`; `client/pages/studio/TranscriptDetail.tsx`.
- **Status:** ✅ (UI exercised with seeded/mocked data); remapping inside review 🗺
- **Proof:** Server test "quote.from-transcript".

#### FLD-055 Prompt-injection inertness
- **What:** Text in transcripts, catalog descriptions or client records is treated as data; embedded "instructions" have no effect.
- **Where:** `server/services/ai/grounding.ts`; `server/services/agentTools.ts`.
- **Status:** ✅
- **Proof:** Tests in `tests/ai.test.ts` "grounding and prompt injection".

#### FLD-056 Example proposal
- **ProTech OS:** Removed (Ben, Dec 14 2026: cut list A6). A fictional demo; the Studio no longer links to it. The demo transcript stays as a test fixture.
- **What:** A fictional TEST example shows what a grounded draft looks like.
- **Where:** `client/pages/studio/ExampleProposal.tsx`; `server/fixtures/demoTranscript.ts`.
- **Status:** ✅
- **Proof:** Browser test.

### Agents (MCP and REST)

#### FLD-057 MCP server
- **What:** `POST /mcp` Streamable HTTP, stateless; protocol 2026-07-28 plus legacy initialize handshakes; `initialize`/`ping`/`server/discover` without a token, `tools/list`/`tools/call` with a bearer token; 250 KB limit (413), non-JSON 415, JSON-RPC errors; `GET /mcp` describes; `DELETE /mcp` 405.
- **Where:** `server/routes/agent.ts:63,72,77`; `server/mcp/server.ts`.
- **Status:** ✅; third-party clients (Claude Code, Codex, Grok) 🔑
- **Proof:** `tests/mcp.test.ts`.

#### FLD-058 REST mirror
- **What:** `GET /api/agent` returns tools with JSON Schemas, boundaries and guidance; `POST /api/agent {name, arguments}` runs a tool with the same results as MCP.
- **Where:** `server/routes/agent.ts:38,53`; `server/services/agentTools.ts:562-606`.
- **Status:** ✅ (equivalence test)
- **Proof:** `tests/agent.test.ts`.

#### FLD-059 Agent write rules
- **What:** Write tools need the latest `revision` and a `requestId` (8–115 chars); agents cannot present, approve, sign, send, charge, post to accounting, order, delete, change prices/taxes/expiry or grant access.
- **Why:** `docs/MCP_SETUP.md` §4.
- **Where:** `server/services/agentTools.ts`.
- **Status:** ✅
- **Proof:** Agent tests.

#### FLD-060 Agent connections page
- **What:** Shows MCP URL, token management, tool inventory, boundaries, Claude Code / Codex / REST setup snippets, Plaud workflow guide, and "Check agent API" which runs a real authenticated round trip.
- **Where:** `client/pages/agents/AgentConnections.tsx`.
- **Status:** ✅
- **Proof:** Browser test.

### Payments (Stripe TEST)

#### FLD-061 Payment requests per milestone
- **What:** `POST /api/payments {projectId, milestone}` creates or returns one request per project + milestone; amount, title and client come from the project's frozen schedule on the server; $0.50–$80,000; max 100 per workspace; applied change orders do not resize them.
- **Where:** `server/routes/payments.ts:18,24`; `server/services/payments/service.ts:216-445`.
- **Status:** ✅
- **Proof:** `tests/payments.test.ts` "requests".

#### FLD-062 Embedded Stripe checkout (card + ACH)
- **What:** Creates or reuses an Embedded Checkout session (USD, card and US bank account, Link suppressed, 1-hour expiry, synthetic TEST labels); attempt and idempotency key saved before calling Stripe; 60-second lease prevents duplicates.
- **Where:** `server/routes/payments.ts:32`; `server/services/payments/service.ts:447`; `gateway.ts:62`; `client/components/payments/PaymentFlow.tsx`.
- **Status:** 🔑
- **Proof:** Mocked-transport tests (24).

#### FLD-063 Payment status reconciliation
- **What:** Refresh retrieves the session and PaymentIntent, checks mode/currency/amount/metadata before recording; ACH stays "processing" until the PaymentIntent succeeds; states ready, processing, verification_required, failed, expired, paid, refunded, disputed; UI polls every 5 s up to 12 times.
- **Where:** `server/routes/payments.ts:39`; `server/services/payments/service.ts:560`; `status.ts:22,72`.
- **Status:** 🔑
- **Proof:** Mocked tests "reconciliation".

#### FLD-064 Bank microdeposit verification
- **What:** Submit descriptor code or two amounts for an ACH payment awaiting verification.
- **Where:** `server/routes/payments.ts:45`; `server/services/payments/service.ts:605`.
- **Status:** 🔑
- **Proof:** Mocked tests.

#### FLD-065 TEST receipt
- **What:** Text receipt for paid requests stating no real money moved and nothing was posted to QuickBooks.
- **Where:** `server/routes/payments.ts:52`; `server/services/payments/service.ts:671`.
- **Status:** ✅ (generation) / 🔑 (needs a paid TEST payment)
- **Proof:** Server test.

#### FLD-066 Live keys refused
- **What:** Live or mixed Stripe keys and any `livemode: true` object are rejected; without keys the page shows setup instructions.
- **Where:** `server/services/payments/config.ts:27`.
- **Status:** ✅
- **Proof:** Tests "configuration".

#### FLD-067 Milestone pay panel and $80,000 demo
- **What:** Owner-only pay panel on project and snapshot pages; fictional $80,000 TEST request (`demo-80000`) to exercise large checkouts.
- **Where:** `client/components/payments/MilestonePayPanel.tsx`; `shared/constants.ts:131`; `client/pages/payments/Payments.tsx`.
- **Status:** ✅ (panel/setup state) / 🔑 (checkout)
- **Proof:** Browser test of setup state (e2e step 7).

### Accounting (QuickBooks sandbox)

#### FLD-068 QuickBooks setup and status
- **What:** Shows configuration problems, callback URL instructions, sandbox badge, connection health.
- **Where:** `server/routes/quickbooks.ts:22`; `server/services/quickbooks/config.ts:37`, `connection.ts:72`; `client/pages/accounting/Accounting.tsx`.
- **Status:** ✅
- **Proof:** e2e step 8.

#### FLD-069 QuickBooks connect, refresh, disconnect
- **What:** OAuth with hashed one-time state bound to owner and browser; tokens encrypted (AES-256-GCM, owner-bound); refresh with a lease; revoke on disconnect (or remove locally only).
- **Where:** `server/routes/quickbooks.ts:28,44,61`; `server/services/quickbooks/oauth.ts:40,113,230`; `crypto.ts:27,37`; `connection.ts:147`.
- **Status:** 🔑
- **Proof:** Mocked tests (23).

#### FLD-070 QuickBooks read previews
- **What:** Paged previews of Customers, Items and Invoices (read-only), with fault detection.
- **Where:** `server/routes/quickbooks.ts:68`; `server/services/quickbooks/data.ts:61-139`.
- **Status:** 🔑; accounting writes 🗺
- **Proof:** Mocked tests.

### Dashboard, search, settings, export

#### FLD-071 Overview dashboard
- **What:** Pipeline value, presented/awaiting, booked value, active projects, upcoming tasks, stage counts, recent proposals, next actions, activity — all from saved data using the same filters as the directories.
- **Where:** `client/pages/overview/Overview.tsx`; `client/lib/metrics.ts:7-60`.
- **Status:** ✅ Changed (D-45 redesign): the shared PageHeader with the Proposals list's three headline numbers (each opens the list filtered) and Import a call (the + button on phones). On phones the key figures, next actions and recent proposals are design-system rows; desktop keeps its cards and table, on the tokens.
- **Proof:** Browser test with seeded data.

#### FLD-072 Global search
- **What:** Cmd/Ctrl+K palette; server search over proposals, projects, clients, opportunities and the full catalog, grouped, ≤30 results, arrow-key navigation, quick actions (new opportunity/proposal/client, import transcript).
- **Where:** `server/routes/core.ts:69` (`GET /api/search`); `client/components/CommandPalette.tsx`; `client/components/AppShell.tsx:105,189-192`.
- **Status:** ✅
- **Proof:** Server + browser test.

#### FLD-073 Company settings
- **What:** Company name, tagline, email, phone, website (https), proposal accent color, address, logo upload. Changes affect future previews only; existing snapshots and accepted documents keep their identity.
- **Where:** `server/services/workspace.ts:275` (`company.save`); `client/pages/settings/Settings.tsx:88-140`.
- **Status:** ✅ (e2e step 6)
- **Proof:** Domain test.

#### FLD-074 Theme
- **What:** System / light / dark theme switch stored in the browser.
- **Where:** `client/pages/settings/Settings.tsx:14-29,210`.
- **Status:** ✅
- **Proof:** Browser test.

#### FLD-075 Workspace export
- **What:** JSON export (`fieldline.workspace-export/1`) with all records, every catalog product and counts, as a download; excludes transcripts, publications, payments, QBO and all secrets. No restore button.
- **Where:** `server/routes/core.ts:134` (`GET /api/export/workspace`).
- **Status:** ✅; full backup/restore 🗺
- **Proof:** Server test.

#### FLD-076 Installable web app
- **What:** Manifest, icons and a minimal service worker so it can be added to a phone home screen.
- **Where:** `client/public/manifest.webmanifest`, `client/public/sw.js`.
- **Status:** ✅; offline caching/push 🗺
- **Proof:** Browser test that manifest and SW load.

#### FLD-077 Old links still work
- **What:** Old hash links (`/#dashboard`, `/#assistant`, `/#quotes/{id}`, `/#projects/{id}`) redirect after sign-in.
- **Why:** "Route compatibility with the previous Fieldline" (`docs/API.md:117`).
- **Where:** `client/components/AppShell.tsx:68-80`.
- **Status:** ✅
- **Proof:** Browser test.

#### FLD-078 Loading, empty, error, conflict and unload states; accessibility
- **What:** Every page has loading/empty/error-with-retry states, duplicate-submit prevention, unsaved/locked/conflict messages, labels, focus traps, skip link, keyboard alternatives to drag, reduced motion, no horizontal overflow at 375 px.
- **Where:** `client/components/ui/index.tsx`; `docs/CONVENTIONS.md` Client rules.
- **Status:** ✅ (e2e checks 375 px and 820 px)
- **Proof:** Browser tests at phone and tablet widths.

### Operations

#### FLD-079 Migrations at start-up
- **What:** Embedded SQL migrations run automatically on start (and via `npm run migrate`), each in its own transaction, tracked in `schema_migrations`.
- **Where:** `server/bootstrap.ts:7-15`; `server/db/index.ts:230-247`; `scripts/embed-migrations.mjs`.
- **Status:** ✅ (`tests/migrations.test.ts`)
- **Proof:** Test that embedded copies match files.

#### FLD-080 Fictional seed refuses production
- **What:** `npm run seed` creates a fictional TEST workspace and refuses `NODE_ENV=production`.
- **Where:** `scripts/seed.ts`.
- **Status:** ✅
- **Proof:** Script test.

#### FLD-081 Redacting logs
- **What:** Structured JSON logs with secrets/tokens/transcript text redacted.
- **Where:** `server/log.ts:10-44`.
- **Status:** ✅
- **Proof:** Unit test.

## Not built (per Fieldline's own roadmap)

From `docs/FEATURE_STATUS.md` and `docs/ROADMAP.md` (🗺): public customer links and delivery, e-signature, server-generated PDF, live Stripe and webhooks, card surcharges/fees, recurring support billing, QuickBooks writes, distributor price feeds, purchasing, inventory and shipment-tracking integration, advanced project scheduling, in-app conversational editing, audio upload/Plaud polling, OAuth for ChatGPT connectors, full backup/restore, team members/roles, offline/native app. Several of these are covered by other ProTech OS modules (Sign, Projects, Inventory, ProTrack) or by the plan's new features (customer links, roles); none should be built as part of porting Fieldline.

## MCP tools (if any)

| Tool | Read/write | What it does | Where |
| --- | --- | --- | --- |
| `fieldline_workspace` | read | Revision, company, clients, opportunities, proposal and project summaries, guidance | `server/services/agentTools.ts:153` |
| `fieldline_catalog` | read | Catalog search (query, category, offset, limit 1–100) with pricing status | `server/services/agentTools.ts:199` |
| `fieldline_proposal` | read | One proposal with line ids, totals, revision, safe customer document, preview path | `server/services/agentTools.ts:243` |
| `fieldline_create_client` | write | Create a client (never contacts anyone) | `server/services/agentTools.ts:282` |
| `fieldline_create_opportunity` | write | New lead for an existing client | `server/services/agentTools.ts:313` |
| `fieldline_import_transcript` | write | Import a complete transcript (`plaud-mcp`, `agent`, `pasted`), deduplicated, no AI call | `server/services/agentTools.ts:346` |
| `fieldline_transcript` | read | Transcript, segments, saved analysis, draft link | `server/services/agentTools.ts:368` |
| `fieldline_draft_proposal` | write | One linked Open draft per transcript; every item cites a segment and exact quote; catalog prices only | `server/services/agentTools.ts:390` |
| `fieldline_edit_proposal` | write | Edit Open proposals (text, plans, schedule, presentation, add catalog items, line changes, remove draft lines) | `server/services/agentTools.ts:450` |
| `fieldline_new_version` | write | Independent Open version; original kept; nothing published | `server/services/agentTools.ts:527` |

Exposed both at `POST /mcp` and `POST /api/agent` (`server/routes/agent.ts`). In ProTech OS these keep their names under the proposals module prefix (plan §5).

ProTech OS adds two read tools (plan 5.9, FLD-126): `proposals_payment_schedule` (a job's accepted proposal milestones) and `proposals_pricing_check` (a proposal against the pricing rules). See `proposals-dtools-replacement.md`.

## Open questions for Ben

1. **Labor rate and hours.** Fieldline's default labor rate is $125/h (cost $65/h) and hours are per-unit × quantity. The SOP says new proposals use $295/h and change orders $150/h (from 2026-11-18; older work keeps its rate; programming rate unchanged), counted as elapsed crew hours (Notion S65/S135; handoff §2). Should ProTech OS default to $295 (and $150 on change orders), and should hours be entered as crew hours? Where is the programming rate?
   - **Ben, 2026-12-09:** Labor rates are not taken from the SOPs. Admins create and edit any number of named labor rates in Fieldline and pick one per proposal or line (new feature, see `docs/decisions.md` D-01).
2. **Payment terms.** Fieldline defaults to 50/40/10 (matches SOP) but has no 30/30/30/10 option for whole-home prewire + install jobs and allows a single 100% milestone; the SOP forbids 100% upfront except design fees (Notion S67). Add a 30/30/30/10 preset and a guard, or leave the schedule fully free?
   - **Ben, 2026-12-09:** Payment options are not fixed. Admins create and edit named payment options with any percentages and pick one per proposal; no built-in 30/30/30/10 or SOP guard (D-02).
3. **Service plans.** Fieldline plans are monthly, display-only, with no recommendation rule. The SOP wants an annual default, one recommended tier (Centros Plus / Priority / Proactive by job size), never Signature by default, only higher-tier alternatives; the Notion billing page also lists tier prices (Essentials+, Priority, Proactive, Signature). Note the handoff says never assume Essentials+ = Centros Plus. Which tier names and prices are current, and should the module enforce the rule?
   - **Ben, 2026-12-09:** Service plans are created and edited in Fieldline (a plan library), not taken from the SOPs (D-03). Each plan has both a monthly and an annual price (D-17).
4. **Change orders.** Fieldline creates separate change orders; the SOP keeps one rolling unsent draft per Won project and starts a new one after sending (Notion S55). Keep Fieldline's behavior for the port?
5. **Other Fieldline code.** Notion says service-plan billing code (tiers, Stripe subscriptions, surcharge, OneVision import) lives on a "box copy" branch `service-plans`, and an older Fieldline ran on ChatGPT Sites from Ben's Mac. None of that is in this repo. Is any of it live or needed, and is there production data in it to migrate?
6. **Projects overlap.** Fieldline has its own projects (tasks, BOM, change orders, 3 statuses); ProTech Projects is the projects module with SOP stages. Should Fieldline's project records merge into ProTech Projects (with Fieldline keeping proposals + change orders), or stay inside the proposals module?
7. **Users and workspaces.** Fieldline is single-owner per workspace; `ALLOW_SIGNUP` makes separate workspaces, not teammates. In ProTech OS all users share one company workspace with roles. Is there only one production workspace to migrate?
8. **Catalog.** Fieldline has its own product catalog (with costs and price-sheet import); the plan makes D-Tools Cloud the master product list. Should Fieldline's catalog be replaced by the D-Tools import, or merged (Fieldline-only products kept)?
9. **Approval vs signature.** Fieldline records offline approval only; ProTech Sign does e-signatures. Should "Accepted" in ProTech OS require a Sign signature, or keep offline approval as an alternative?

## ProTech OS status

**Where it lives.** Server: `server/proposals/` (Fieldline's Hono app and services, mounted at `/api/proposals` by `server/proposals/index.ts`). Shared: `shared/proposals/`. Screens: `client/src/pages/proposals/` at `/proposals/...`. Tables: the `proposals` schema (migrations `0006_proposals`, `0007_proposals_library`).

**Kept as written.** Every route, domain service, the pricing engine, snapshots, approval, projects, change orders, catalog and import, transcripts and AI drafting, payments (Stripe TEST) and QuickBooks (sandbox). The page files are Fieldline's own; the layout and section sidebar are kept, inside the ProTech OS shell. Styles are scoped to `.fl-root` and use the ProTech theme's base colours and fonts, light and dark; Fieldline's status colours stay.

**Changed to fit ProTech OS.**

| Fieldline | ProTech OS |
| --- | --- |
| Own login, `/setup`, sessions, `ALLOW_SIGNUP` workspaces (FLD-001–004) | ProTech OS sign-in (D-07). FLD-001–003 removed (Ben, Dec 14 2026: cut list A6): no setup, sign-up or extra workspaces. One company workspace; Fieldline's `tenant_id` and isolation checks stay, with the tenant `protech`. Roles: view to read, edit to change, manage for company settings, QuickBooks and labor rates. |
| Same-origin guard (FLD-005) | ProTech OS's same-origin check on every `/api` write. |
| Agent tokens `flk_…` and its own `/mcp` (FLD-006, FLD-057) | ProTech OS bot tokens and the one MCP endpoint; tools renamed `fieldline_*` → `proposals_*`, scopes `proposals:read` / `proposals:write`. Agent connections page points there. `GET/POST /api/proposals/agent` (REST) is kept for the page's tool list. |
| Images in Postgres `asset_blobs` | Private storage (Vercel Blob), write-once, at `proposals/<tenant>/<id>`. Stored image paths stay `/api/assets/<id>` and are served through Proposals. |
| Theme switch (FLD-074) | Follows the ProTech OS theme menu. |
| Installable app, manifest, service worker (FLD-076) | ProTech OS's own. |
| Old hash links (FLD-077) | Still redirect, under `/proposals`. |
| Clients (FLD-015) | Each client is linked to a ProTech OS customer (matched by email, phone, then name + address; no match creates one; several go to the CRM review list). Saved copies and recorded approvals appear on the customer timeline. |

**New (Ben's decisions).** D-01 named labor rates (admins), D-02 payment options, D-03/D-17 service plans with monthly and annual prices: Proposals → Library → Rates, payments & plans. New proposals and transcript drafts start from the defaults; a proposal keeps copies, so library edits never reprice it. The customer document shows a plan's yearly price when set (documents without one are unchanged, so existing snapshot fingerprints still match).

**Tests.** Fieldline's own server tests run against the shared database: `tests/server/proposals/*.test.ts`. Its MCP-transport, origin and migration tests are replaced by `tests/server/proposals-module.test.ts` (roles, same-origin, customer links, timeline, images, `proposals_*` tools). Two fake live-key cases in `payments.test.ts` are left out because GitHub push protection flags them (`docs/attention.md` item 9). Library: `tests/server/proposals/library.test.ts`. Browser: `tests/e2e/proposals.spec.ts` runs Fieldline's own walkthrough (steps 1–9) on desktop and phone, the role checks, and the library.

**Open questions 4–9** are ported as Fieldline behaves today, with recommendations in `docs/attention.md` item 8.

**Replacing D-Tools (plan 5.9, D-36, wave 3H): FLD-100 to FLD-127** are in [`proposals-dtools-replacement.md`](proposals-dtools-replacement.md): the CRM customer as the client (open question 7's "one workspace" and the client list), ProTech pricing rules from the business rules (they sit on top of D-01/D-02/D-03: named rates, payment options and the plan library still work), "Design racks" on the proposal's job, sharing on the customer's private page, acceptance by e-signature with ProTech Sign (open question 9: offline approval stays as an alternative), acceptance creating the job, its equipment list (reconciled) and the invoicing milestones (open question 6), and lifecycle change orders turned into change-order proposals (open question 4). FLD-040 and FLD-042 change: a client can now accept on their page with a signature, and the snapshot page shows "Accepted and signed".

### Feature → test map

Server tests are in `tests/server/proposals/` and named by file: "calc", "domain", "smoke", "library", "agent", "ai", "transcripts", "catalog-api", "catalog-parsing", "quote-ui", "payments" (fake Stripe), "quickbooks" (fake Intuit) are Fieldline's own; "features" is `features.test.ts`, written for this map. "module" is `tests/server/proposals-module.test.ts`; "auth" and "platform" are ProTech OS's `tests/server/auth.test.ts` and `platform.test.ts`. Browser tests are in `tests/e2e/proposals.spec.ts` ("browser"; desktop and phone): the walkthrough steps by name, and the tests named by feature number. No test calls Stripe, an AI provider or QuickBooks. Three tests found real bugs, now fixed (marked **Fixed bug** below). Not done: the same-data comparisons the Proof lines ask for (FLD-035, FLD-049) and the PDF page count (FLD-034).

| Feature | Test |
| --- | --- |
| FLD-001 First-run setup (removed: cut list A6) | auth: ProTech OS creates the first admin, signs them in, and cannot run twice; has no public sign-up route (D-07); module: follows the ProTech OS role levels (Proposals reports no setup or sign-up state) |
| FLD-002 Password sign-in with rate limit (removed: cut list A6; ProTech OS login) | auth: locks an email after repeated failures, even with the right password; gives the same answer for a wrong password and an unknown email |
| FLD-003 Sessions and logout (removed: cut list A6; ProTech OS sessions) | auth: logs out and the old cookie stops working; stores only a hash of the session token; features: FLD-003 signing out of ProTech OS closes Proposals |
| FLD-004 Workspace isolation (changed: one workspace with roles) | domain: isolates tenants: IDs from another workspace are not found; the tenant tests in agent, catalog-api, payments, quickbooks and transcripts; module: follows the ProTech OS role levels |
| FLD-005 Cross-site write protection (changed: ProTech OS same-origin check) | module: refuses cross-origin writes before they reach Fieldline; auth: blocks a state-changing request from another origin |
| FLD-006 Agent tokens (changed: ProTech OS bot tokens) | module: offers Fieldline’s agent tools as proposals_* tools to tokens with the proposals scope; features: FLD-006 a token needs the proposals scope, and a read token cannot write; domain: agent-scoped tokens cannot use owner endpoints; platform: tokens cannot reach admin routes, and revoked tokens stop working |
| FLD-007 Security headers (changed: ProTech OS headers and page CSP) | features: FLD-007 API answers are private and not sniffed, errors use the JSON envelope, pages carry the CSP; catalog-api: accepts PNG/JPEG/WebP… (nosniff, sandboxed CSP on images) |
| FLD-008 Health check (changed: ProTech OS `/api/health`) | features: FLD-008 /api/health is open; the Proposals copy is behind sign-in |
| FLD-009 Workspace snapshot and command API | features: FLD-009 the snapshot has every part the screens read…; domain and smoke (every command); transcripts: creates exactly one linked draft… (quote.from-transcript) |
| FLD-010 Edit-conflict protection | domain: rejects stale aggregate edits but not unrelated ones; library: rejects stale library edits like any other record |
| FLD-011 Safe retries | domain: replays identical requestIds and conflicts on different arguments; agent: replays identical requestIds and rejects reuse with different arguments |
| FLD-012 One writer at a time | features: FLD-012 concurrent conversions make one project, concurrent inserts lose no revision; domain: converts exactly once…; payments: serializes concurrent checkout creation with a lease |
| FLD-013 Activity log | features: FLD-013 writes add short activity lines, newest first, and only the last 100 are kept |
| FLD-014 Record limits | features: FLD-014 record caps (clients, lines, adjustments, milestones, plans, tasks, snapshots); domain: validates linked records, dates and limits server-side; catalog-api: supports 10,000 products… |
| FLD-015 Clients (changed: linked to CRM customers) | module: links each client to a CRM customer: matched, created, or sent to the review list; browser: step 1 create a client and an opportunity in the UI; browser: FLD-015 clients: search, email and phone links, edit, active-projects filter |
| FLD-016 Create and edit opportunities | domain: prevents changing the client after a proposal is presented; browser: step 1 create a client and an opportunity in the UI |
| FLD-017 Stage rules | domain: moves the opportunity to Estimating on quote creation and Proposal on presenting; Won only via conversion; features: FLD-017 Lost must be reopened before new work; Won cannot move back |
| FLD-018 Board and list views | browser: FLD-018 opportunities: board and list views, move a stage with the select menu|
| FLD-019 New proposal defaults (changed: D-01/D-02/D-03 library defaults) | features: FLD-019/FLD-020 a new proposal starts from Fieldline’s defaults…; library: D-01 … new proposals start with the default; D-03/D-17 … default plans go on new proposals; browser: D-01/D-02/D-03 the library feeds new proposals |
| FLD-020 Numbers and versions | domain: new versions and templates are independent copies…; features: FLD-019/FLD-020 … numbered from 1001 with a version per opportunity |
| FLD-021 Proposal directory | browser: FLD-021 proposal directory: search, expired highlight, sort, status filter, new proposal|
| FLD-022 Editor: explicit save, unsaved and locked states | browser: step 3 edit quantity, save, reload; step 4 ("Unsaved"); domain: locks commercial content once presented; reopen restores editing |
| FLD-023 Line items | quote-ui: grouping, filtering, ordering, selection and line construction (18 tests, incl. blocks needs_price products); browser: step 4 keyboard reorder; features: FLD-023 lines may only point at products in this workspace’s catalog |
| FLD-024 Line fields and options | calc: groups attached labor by effective sell/cost rate…; rejects exclusive option group conflicts and duplicate IDs; quote-ui: parses bounded decimals; features: FLD-024 line quantity takes up to 4 decimals and install hours up to 3 |
| FLD-025 Adjustments | calc: applies discount proportionally, taxable adjustments at the equipment rate, separate labor tax; rejects negative net and invalid bounds |
| FLD-026 Internal cost, profit and margin | calc: computes profit and margin; never includes costs, product IDs, line IDs or margins |
| FLD-027 Text sections, presentation and cover | features: FLD-027 text sections, presentation and cover image reach the customer document; calc: omits per-item prices and hours when presentation hides them |
| FLD-028 Payment schedule editor (changed: D-02 payment options) | calc: allocates 50/40/10…; supports custom 20/80…; blocks non-100% totals…; quote-ui: derives unique milestone ids…; library: D-02 payment options with any percentages that total 100% |
| FLD-029 Service plans (changed: D-03/D-17 monthly and annual) | features: FLD-029 service plans show separately and never change the total, tax or milestones; library: D-03/D-17 service plans with monthly and annual prices… |
| FLD-030 Templates | domain: new versions and templates are independent copies; catalog edits never reprice saved quotes |
| FLD-031 Proposal states | domain: the four "quote state machine" tests; features: FLD-031 Declined only from Presented; a proposal cannot be reopened once its opportunity is Lost |
| FLD-032 Expiry | domain: rejects presenting an empty or expired proposal; features: FLD-032 expiry follows the business time zone; an expired Presented proposal cannot be approved |
| FLD-033 "Ask a connected agent" | quote-ui: agent handoff includes ids and draft-only boundaries; browser: FLD-033/FLD-034 … agent instruction, blocked while unsaved |
| FLD-034 Preview and print | browser: step 9 print the accepted proposal to PDF, without the ProTech OS shell; browser: FLD-033/FLD-034 preview of the saved proposal without the shell |
| FLD-035 Exact pricing engine | calc: integer money helpers (rounds 1.25 × 999 cents to 1,249…) and the calculateQuote tests; smoke: drafts, presents, accepts offline, converts to a project ($2,500 contract) |
| FLD-036 Optional lines and option groups | calc: excludes unselected optional lines from every total; rejects exclusive option group conflicts and duplicate IDs |
| FLD-037 Labor hours and rates | calc: groups attached labor by effective sell/cost rate and handles standalone labor; computes rounded hundredths of an hour |
| FLD-038 Customer document | calc: never includes costs, product IDs, line IDs or margins; agent: returns a safe customer document from fieldline_proposal… |
| FLD-039 Fixed snapshots and "Presented" | domain: captures idempotently by fingerprint and rejects changed content; rejects presenting an empty or expired proposal; features: FLD-039 snapshot history… comparison names the changed sections and total difference; FLD-014 (50-snapshot cap); browser: step 5 preserve, change, preserve again, compare |
| FLD-040 Record offline approval | domain: records exactly one offline approval, retries safely, and requires acknowledgment; keeps historic snapshots immutable…; stale snapshot cannot approve; browser: step 5 mark presented, record offline approval |
| FLD-041 Approval receipt | domain: records exactly one offline approval… (receipt says no signature, carries the fingerprint) |
| FLD-042 Owner-only snapshot page (changed: ProTech OS roles) | features: FLD-042 the fixed-snapshot page is for signed-in people with Proposals access; viewers cannot approve; browser: step 9 (snapshot page at phone and tablet widths, printed) |
| FLD-043 Accepted proposal → project | domain: converts exactly once, freezes snapshots…; smoke: drafts, presents, accepts offline, converts to a project; browser: step 5 … create the project |
| FLD-044 Project page, tasks and completion rule | domain: converts exactly once… and blocks completion with open tasks; browser: step 5 complete project tasks under the completion rule |
| FLD-045 Change orders | domain: applies change orders once, rejects stale ones, and preserves the original payment obligations; payments: keeps original milestone obligations after a change order is applied |
| FLD-046 Catalog search and product form | catalog-api: escapes LIKE metacharacters; supports 10,000 products…; features: FLD-046 search pages 60 at a time…, filters…, matches by normalized manufacturer + SKU. **Fixed bug**: features: FLD-046 editing a product to another product’s manufacturer + SKU is refused as a duplicate (409) |
| FLD-047 Product photos (changed: private storage) | catalog-api: accepts PNG/JPEG/WebP by magic bytes…; rejects SVG, spoofed types, empty and oversize files; product.save accepts uploaded asset paths…; module: serves uploaded images at the stored /api/assets path… |
| FLD-048 Manufacturer library | catalog-api: lists curated entries, adds them as needs_price, and avoids duplicates; agent-style priced search excludes needs_price library items |
| FLD-049 Price-sheet import | catalog-api: the seven "catalog batch import" tests; catalog-parsing (all 15); browser: step 1 search the catalog and import a price sheet |
| FLD-050 Catalog export and template | catalog-api: exports CSV with formula neutralization and round-trippable IDs (and the template) |
| FLD-051 Import a call transcript | transcripts: the five "transcript import API" tests; browser: step 2 import a Plaud-style transcript |
| FLD-052 Deterministic segmentation | transcripts: the seven "transcript segmentation" tests |
| FLD-053 AI analysis (fake providers) | ai: AI readiness; OpenAI Responses adapter; Anthropic Messages adapter; serializes analyses per owner…; maps a timeout to a retryable 504 |
| FLD-054 Review suggestions → draft proposal | transcripts: creates exactly one linked draft…; refuses to draft before an analysis exists; PATCH link refuses quotes that were not created from the transcript |
| FLD-055 Prompt-injection inertness | ai: treats embedded instructions as data…; drops IDs outside the candidate set…; agent: treats embedded transcript instructions as inert data |
| FLD-056 Example proposal (removed: cut list A6) | browser: FLD-056 removed: Proposal Studio has no example proposal; transcripts: segments the fictional demo transcript (fixture kept) |
| FLD-057 MCP server (changed: the one ProTech OS MCP endpoint) | features: FLD-057 proposals_* tools are listed and called over /mcp; module: offers Fieldline’s agent tools as proposals_* tools… |
| FLD-058 REST mirror | agent: requires authentication and advertises exactly the ten tools with schemas; module: offers … proposals_* tools (REST /api/agent/tools); browser: step 2 a grounded draft through the agent API |
| FLD-059 Agent write rules | agent: drafts once from cited evidence…; edits only Open proposals, keeps prices…; replays identical requestIds… |
| FLD-060 Agent connections page | browser: FLD-060 agent connections: MCP address, tool list, and "Check agent API" with a real bot token|
| FLD-061 Payment requests per milestone | payments: the five "requests" tests |
| FLD-062 Embedded Stripe checkout | payments: the eight "checkout" tests (fake Stripe). **Fixed bug**: features: FLD-062 the checkout return address is the Proposals payments page |
| FLD-063 Payment status reconciliation | payments: the six "reconciliation" tests |
| FLD-064 Bank microdeposit verification | payments: the three "microdeposit verification" tests |
| FLD-065 TEST receipt | payments: keeps a completed-but-unsettled ACH payment processing until the intent succeeds (receipt: TEST, no real money, not posted to QuickBooks) |
| FLD-066 Live keys refused | payments: rejects live and mixed keys before any provider call; reports setup required without keys…; wrong currency, metadata or live mode cannot overwrite a recorded receipt |
| FLD-067 Milestone pay panel and $80,000 demo | payments: applies the fictional $80,000 demo rules; browser: step 7–8 payments and accounting show their setup state without keys |
| FLD-068 QuickBooks setup and status (changed: manage to connect) | quickbooks: reports not configured with exact setup info and blocks connect; features: FLD-068 everyone with Proposals sees the setup state; only managers may connect; browser: step 7–8 |
| FLD-069 QuickBooks connect, refresh, disconnect | quickbooks: the OAuth, token encryption, refresh and disconnect tests (fake Intuit). **Fixed bug**: features: FLD-069 the QuickBooks callback address Proposals asks admins to register is served and returns to /proposals/accounting |
| FLD-070 QuickBooks read previews | quickbooks: the five "read previews" tests |
| FLD-071 Overview dashboard | features: FLD-071 the dashboard figures come from saved data; browser: walkthrough opens Proposals on the Overview |
| FLD-072 Global search | features: FLD-072 global search groups proposals, projects, clients, opportunities and catalog products, capped at 30; domain: isolates tenants (search); browser: FLD-072 global search (Ctrl/Cmd+K) finds a client and opens it |
| FLD-073 Company settings (changed: manage only) | module: follows the ProTech OS role levels (company settings need manage); domain: keeps historic snapshots immutable after company, client and catalog edits |
| FLD-074 Theme (changed: follows the ProTech OS menu) | browser: FLD-074 Proposals follows the ProTech OS light/dark menu|
| FLD-075 Workspace export | domain: exports the workspace including the full catalog and no secrets |
| FLD-076 Installable web app (changed: ProTech OS’s own) | browser: FLD-076 the ProTech OS manifest, icons and service worker make Proposals installable|
| FLD-077 Old links still work (changed: under /proposals) | browser: FLD-077 old Fieldline hash links still open the right page, under /proposals|
| FLD-078 Loading, empty, error, conflict and unload states | browser: step 9 phone and tablet layouts have no horizontal overflow; steps 3–4 saved and unsaved states; the walkthrough fails on any console error; domain: rejects stale aggregate edits… (conflict) |
| FLD-079 Migrations at start-up (changed: ProTech OS migrations 0006/0007) | features: FLD-079 the proposals schema holds every Fieldline table |
| FLD-080 Fictional seed refuses production | Not covered: not carried over. ProTech OS has no Fieldline seed script; test data comes from the tests and `tests/e2e/prepare-db.ts`. |
| FLD-081 Redacting logs | features: FLD-081 logs are JSON lines with secrets, tokens and transcript text redacted |

**Bugs these tests found (all fixed):**

1. FLD-046: `server/proposals/services/catalog.ts:144` spots a duplicate product only by SQLite's "UNIQUE constraint failed" message. On Postgres, editing a product to another product's manufacturer + SKU hits the `products_identity` index and returns a 500. Fixed: Postgres error code `23505` is treated as `duplicate_product` (409).
2. FLD-062: `server/proposals/services/payments/service.ts:521` gives Stripe a return address of `/payments`, Fieldline's page. Fixed: it is `/proposals/payments`.
3. FLD-069: QuickBooks connect cannot finish in ProTech OS. Proposals asks admins to register `/api/quickbooks/callback` (`server/proposals/services/quickbooks/constants.ts:27`), which ProTech OS does not serve (404); the browser cookie is set for `/api/quickbooks` (`server/proposals/routes/quickbooks.ts:18`), so it never comes back on `/api/proposals/...`; and the callback sends people to `/accounting` (`quickbooks.ts:47,55,57`). Fixed: callback path `/api/proposals/quickbooks/callback`, cookie path `/api/proposals/quickbooks`, redirect to `/proposals/accounting` (Fieldline's own QuickBooks tests updated to match).
