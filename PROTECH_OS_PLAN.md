# ProTech OS — Build Plan

As of 2026-12-08 · Owner: Ben (ProTech Audio & Video)

ProTech OS is one CRM for ProTech Audio & Video, built around the customer. It brings in all 12 ProTech Replit apps plus Fieldline and ProTech Layout, with every existing feature working and proven by tests.

## 1. Ground rules

- **Every feature keeps working.** Code may be restructured into one consistent codebase and bugs may be fixed, but no existing behavior is lost. Each feature is listed, understood (why it works that way) and tested before its app is called done.
- **Layouts stay the same.** Each app's screens keep their layout; colors and type follow one ProTech theme.
- **No unrequested features.** New features only where this plan names them: CRM core, pipeline, follow-ups, customer timeline, roles, customer links, GrokBot access, the Layout roadmap in section 4a, and the additions Ben asked for in `docs/decisions.md`.
- **Replit apps stay running.** Nothing on Replit is retired, changed or deleted. The only Replit-side action is getting each app's latest code.
- **Read-only on outside systems during the build.** D-Tools Cloud, Notion and the Replit production databases are only read. No texts, emails, payments or orders go out until Ben switches each one on.

## 2. Decisions

| Topic | Decision |
| --- | --- |
| Apps | All 12 Replit apps, plus Fieldline as the proposals module and ProTech Layout as the design-plans module (added 2026-12-14) |
| Users | 4–5 now, up to about 10 |
| Roles | Admin, Project Manager, Technician, Virtual Assistant; admins can add roles |
| Access | Set per role and per user, app by app (e.g. technicians cannot open project management) |
| Customers | No portal for now. Each customer gets a reusable link Ben can change or revoke; it shows their proposals and signatures and updates live |
| Public pages | Intake form and website quote requests stay public |
| Data | All production data from each Replit app moves in; D-Tools Cloud supplies the master customer and product lists |
| Bots | GrokBot can read and update ProTech OS; no other bot |
| Hosting | Vercel + Neon Postgres + Vercel Blob (files); a small Railway worker only if one job truly needs an always-on server |
| Look | protechaudiovideo.com colors and feel; light and dark mode; Mobbin for the shell if the paid plan is added |
| Repos | New `protech-os` repo; the current one is renamed `protech-os-replit` |
| Proposal settings (2026-12-09) | Labor rates, payment options (any percentages) and service plans are created and edited in the proposals module; nothing is fixed from the SOPs |
| Intake form (2026-12-09) | Staff and clients (by link) fill it in; submissions are stored in a secure ProTech OS database |
| Notifications (2026-12-09) | Every module's notifications are in the app with phone push (iOS app later); nothing goes through Slack |
| Sign-up (2026-12-09) | No public sign-up in any module; ProTech OS login only |
| Time rules (2026-12-09) | First 45 min of the drive to the site and of the drive home are unpaid; overtime is anything over 40 h in a Sunday–Saturday week; the same rules in every report, paycheck and bot answer |
| Later (after the build) | Redesign Account Balances (unreliable today) and ProTrack's email checking; rework Rack Builder; a customer portal |

## 3. CRM model and job lifecycle

**Everything hangs off the customer:** Customer → Properties (addresses) → Projects. A customer can have several properties and several projects. Contacts (people) belong to a customer.

**Lifecycle = the pipeline stages** (optional steps marked):

1. Lead: phone call, email, or website quote request
2. Discovery call with Ben
3. Design service agreement signed and paid *(optional, larger jobs)*
4. On-site consultation
5. Design services *(optional)*
6. Proposal (Fieldline module)
7. Signature (Sign module)
8. Project (Projects module)
9. Materials: Projects lists what goes on site and can pull items from Inventory ("we don't need to buy this"); ProTrack tracks incoming shipments
10. Scheduling and confirmations (Auto SMS), field time (Timeclock)
11. Closeout and service

**Pipeline:** each lead/opportunity sits at one stage; follow-up reminders per lead (due date, assignee, done).

**Customer timeline:** one feed per customer of texts, emails, calls, signed documents, proposals and project activity. History is imported from Notion, where most of it is already saved; new events are recorded by the modules.

**Inventory vs Projects:** Inventory is ProTech's own stock. Projects records what is on site per project and can allocate items from Inventory. They stay separate modules sharing product records.

**Master data:** customers and products are imported from D-Tools Cloud (read-only). Records from the 12 apps are matched to them by email, phone, then name + address; anything unmatched goes to a review list for Ben.

## 4. The apps

Two Replit templates are in use, both React + Tailwind/shadcn + Express + Drizzle + Postgres:
- **A** = single package (React 18, Vite, Wouter, TanStack Query, Express, Passport sessions)
- **B** = pnpm monorepo (Express 5, React, OpenAPI + Orval generated client)

| # | App (repo) | Purpose | Tpl | Size (tables / API routes) | Replit-only or external pieces to handle |
| --- | --- | --- | --- | --- | --- |
| 1 | ProTech Projects (`protech-projects`) | Project materials checklist; replaced Excel | A | 17 / 115 | Replit file storage, OpenAI, Excel import/export, MCP endpoint |
| 2 | ProTrack (`protech-protrack`) | Package tracking from vendor/carrier emails; receive, photograph, file | A | 12 / 69 | Gmail via Replit connector, Slack, carrier APIs (incl. USPS), Replit storage, MCP |
| 3 | ProTech Inventory (`protech-inventory`) | Stock, edit lock, audit log, mobile-first | A | 22 / 105 | OpenAI, Slack, ClickSend, MCP |
| 4 | Timeclock Pro (`protech-timeclock`) | Clock in/out with location, timesheets, payroll CSV | A | 17 / 86 | Slack, QuickBooks, MCP (live at protechtimetrack.replit.app/mcp) |
| 5 | Auto SMS (`protech-auto-sms`) | Appointment confirmation texts from calendar events | A | 7 / 32 | ClickSend, Google Calendar via Replit connector, timer every 10 min |
| 6 | Rack Builder (`protech-rack-builder`) | Rack elevation editor | B | 19 | OpenAI, Excel, PDF export, Replit storage |
| 7 | Origin Calculator (`protech-origin-calculator`) | Origin speakers ↔ ProA amplifier matching | B | 10 | OpenAI, Excel, Resend; rules in CALCULATOR_RULES.md |
| 8 | KGEAR Calculator (`protech-kgear-calculator`) | KGEAR speaker calculator | B | 1 | Resend |
| 9 | Project Intake Form (`protech-intake-form`) | Public client/site intake | B | 1 | Public page |
| 10 | ProTech Sign (`protech-sign`) | E-signature; recipients sign by link | B | SQL migrations | pdf-lib/pdf.js, Resend, Replit storage; public signing links |
| 11 | Mission Control (`protech-mission-control`) | Phone-first inbox for bot questions, one-tap answers | B | 7 | Replit login |
| 12 | Account Balances (`protech-account-balances`) | Distributor and bank balances | B | 1 | Plaid, browser scraping (Playwright); port first, redesign later |
| 13 | Fieldline (`fieldline`) | Proposals, catalog, approvals, projects, payments | Hono + React 19 | — | Already on Vercel + Neon; becomes the proposals module |

| 14 | ProTech Layout (`protech-layout`) | AV design plans: floor-plan PDFs marked up with ProTech device icons, rooms, cable runs, legend/title block, client and tech PDF exports | Next.js 16 + React 19 | 1 (projects as JSON) / 7 | Vercel Blob (plan PDFs), pdf.js + pdf-lib in the browser; no other outside services yet. See section 4a |

Not included unless Ben says otherwise: ProTech AI Support (behind-the-scenes support engine).

### 4a. ProTech Layout module

Layout replaces Ben's Adobe Illustrator design plans. Phase 1 of Layout was built as a standalone app (`protechaudiovideo/protech-layout`); its feature list is `docs/features/layout.md` and its placement rules, learned from 21 past design plans in Google Drive, are `docs/layout-placement-rules.md`. The polish plan for bringing it in (D-49) is `docs/plans/layout-polish.md`.

- **Port:** the editor (`src/components/editor`, `src/lib`) is plain React; its pure logic (icons, geometry, legend, export drawing) moves to `shared/layout` and its screens to `client/src/pages/layout`, on the ProTech OS kit (D-45 to D-48). Its 7 Next.js API routes become Express routes under `/api/layout`; its own password login and proxy are dropped in favor of ProTech OS login and roles. Its `projects` JSON records become a `layout` schema (migration 0044): `plans` (each tied to a job, the core project; the drawing is one JSON document with a version number so two people can never overwrite each other) and `plan_files` (the plan PDFs, in private file storage).
- **CRM links:** each design plan belongs to a job, and through it a customer (the title block address comes from the job's property). Plan PDFs and exports appear on the customer timeline (later).
- **Roles:** Admin manages; Project Managers edit plans; Technicians open plans read-only (tech view, export) on phone and tablet; Virtual Assistants have no access. Prices (roadmap) are Admin only; the customer link (roadmap) shows the client version only.
- **Roadmap inside ProTech OS (named here so it is not "unrequested"):**
  1. D-Tools proposal import: each line item (floor > room > item) becomes a device to place; accessories fold into the hover card. Catalog search for adding items; new items go back to D-Tools as a change order or an import file (read-only during the build).
  2. Auto-placement from `docs/layout-placement-rules.md`, every auto-placed icon flagged for review.
  3. Tech mode on tablets: mark done, photos and notes pinned to a spot on the plan.
  4. Photo-to-PDF: clean up and straighten photos of paper plans.
- **Exit check:** every item in `docs/features/layout.md` has a passing test; export PDFs match the standalone app's on the same project.

The old Replit "ProTech OS" never had the apps' code (its notes say "awaiting source"), which is why it rebuilt them from descriptions. Its notes on SOP rules (labor rates, payment terms, service plans) are a useful cross-check, not a source.

## 5. Architecture

- **One TypeScript codebase** on the apps' common stack: React + Vite + Tailwind/shadcn + TanStack Query on the front end; Express + Drizzle on the server; Postgres (Neon). Each app's pages are moved into its own module folder and keep their layouts; only the theme tokens change. The final router and server framework are confirmed in Phase 1.
- **Shell:** login, sidebar with only the modules the user may open, global search, customer pages, light/dark switch.
- **Database:** a `core` schema (customers, properties, contacts, projects, leads, users, roles, permissions, timeline, audit) plus one schema per module holding that app's tables. Module records point at core customers/projects where the app has them.
- **Access control:** roles → permissions per module (view / edit / manage); per-user overrides; admins create roles. Checked on the server for every request, not just hidden in the menu.
- **Customer links:** one revocable link per customer, signed and replaceable; shows proposals and signatures; public intake and quote forms stay open.
- **GrokBot:** one MCP endpoint plus a REST mirror, with a GrokBot token limited by scope. The existing MCP tools of Projects, ProTrack, Inventory and Timeclock keep their names and behavior under module prefixes, so GrokBot's routines move over by changing the URL and token.
- **Background jobs:** Vercel Schedules (Auto SMS every 10 minutes, ProTrack email checks, any nightly syncs). Files in Vercel Blob (private). Email through Resend, texts through ClickSend, team notifications in the app with phone push (no Slack).
- **Replit replacements:** Google Calendar/Gmail through ProTech's own Google OAuth app; Replit file storage → Vercel Blob; Replit login → ProTech OS login; Playwright scraping → a Railway worker if still needed.

## 6. Build phases

Each phase ends only when its exit check passes.

1. **Phase 0 — Source, feature lists, audit.** Get each app's latest code from Replit and compare with GitHub. Write a feature list per app from its code, Replit notes and the Notion SOPs (what it does and why). Write the improvement audit (changes that keep behavior the same). *Exit: Ben approves each app's feature list and the audit items he wants.*
2. **Phase 1 — Foundation.** Repo, shell, login, roles and access, theme from protechaudiovideo.com (light/dark), core schema, files, background jobs, MCP skeleton, tests running on every push, preview deploy on Vercel. *Exit: users with different roles log in on the preview and see only their modules.*
3. **Phase 2 — CRM core.** Customers/properties/projects/contacts, D-Tools import (read-only), pipeline with follow-ups, customer timeline with Notion import, customer links. *Exit: real D-Tools customers browsable on the preview; matching report reviewed by Ben.*
4. **Phase 3 — Lifecycle modules:** Fieldline proposals, Sign, Intake Form, Projects, Inventory.
5. **Phase 4 — Operations and design tools:** ProTrack, Auto SMS, Timeclock, Rack Builder, Origin Calculator, KGEAR Calculator, Mission Control, Layout (port first; then its roadmap in section 4a).
6. **Phase 5 — Account Balances**, ported as-is.
7. **Phase 6 — Data move and go-live.** Rehearsal copy into a separate database branch, checks, Ben's review, then the final copy; GrokBot pointed at ProTech OS; production deploy.
8. **Later:** Account Balances redesign, ProTrack email redesign, customer portal.

*Module exit (Phases 3–5): every item on its feature list has a passing test, each page matches the Replit app side by side, and role access is tested.*

## 7. Testing and proof

- **Feature list per app** in the repo (`docs/features/<app>.md`), every feature with an ID, the reason it exists, and its test.
- **Automated tests** for every feature: server tests for logic and APIs, browser tests for each workflow, on every push.
- **Same-data comparison:** where possible, the old app's calculation and the new module's are run on the same copied data and must agree (calculators, pricing, timesheets, inventory counts).
- **Side-by-side screenshots** of every page, Replit app vs ProTech OS, at desktop and phone widths.
- **Role tests:** each role can open exactly the modules it should, on the server as well as in the menu.
- **No real sends in tests:** email, SMS, Slack, Plaid and carrier calls go to fakes.
- **Status matrix** (like Fieldline's) listing every feature as working and tested, built but waiting on a provider key, or not built.

## 8. Data move

1. Ben adds each Replit app's **production** database address as a private setting (names below), never in chat.
2. A copy job reads each database (read-only), converts it to the new schemas, matches customers to the D-Tools list, and loads it into a **separate Neon branch**.
3. Checks: row counts and totals per table, spot checks of sample records, and the unmatched-customer list for Ben.
4. Files (photos, signed PDFs, uploads) are copied from Replit storage into Vercel Blob and checked by count and size.
5. After Ben signs off, the final copy runs into production. The Replit apps keep running as a backup; new work goes into ProTech OS from that day.

Settings to add: `SRC_PROJECTS_DATABASE_URL`, `SRC_PROTRACK_DATABASE_URL`, `SRC_INVENTORY_DATABASE_URL`, `SRC_TIMECLOCK_DATABASE_URL`, `SRC_AUTOSMS_DATABASE_URL`, `SRC_RACKBUILDER_DATABASE_URL`, `SRC_ORIGIN_DATABASE_URL`, `SRC_KGEAR_DATABASE_URL`, `SRC_INTAKE_DATABASE_URL`, `SRC_SIGN_DATABASE_URL`, `SRC_MISSIONCONTROL_DATABASE_URL`, `SRC_BALANCES_DATABASE_URL`.

Open point for Phase 0: how to read Replit file storage from outside Replit (likely a one-time export per app).

## 9. Setup checklist for Ben (one sitting, so the build can run unattended)

- [x] **Stop approval prompts:** organization connector approvals relaxed (done 2026-12-08).
- [ ] **GitHub:** rename `protechaudiovideo/protech-os` to `protech-os-replit`, create a new empty `protechaudiovideo/protech-os`, and give the Claude GitHub app access to it.
- [ ] **D-Tools Cloud:** confirm the connector appears in the new build session; if not, have an API key ready for the secure form.
- [x] **Vercel:** move to the Pro plan (business use) (done 2026-12-09). The project `protech-os`, its Neon database and its private Blob store were created in Phase 1.
- [ ] **Brand:** logo files (SVG or PNG) and confirmation that protechaudiovideo.com is the color source.
- [ ] **Mobbin (optional):** paid plan, if Mobbin should guide the shell design.
- [ ] **Before Phase 6:** the 12 production database addresses (section 8).
- [ ] **Layout:** D-Tools Cloud API access for proposal import (same key as above); Layout's plan files move from its own Blob store `protech-layout-plans`.
- [ ] **When each module goes live:** provider keys in Vercel (ClickSend, Google OAuth for Gmail/Calendar, OpenAI, Resend, QuickBooks, Plaid, carrier APIs, JustCall).

## 10. How to run the build

- Start a **new session** on `protechaudiovideo/protech-os` once it exists (a fresh session saves tokens).
- Model: **Opus 5.5 at High**; switch to **Extra high** for Phase 1 (foundation) and for each module's parity review.
- Mode: **Auto**, once the connector approval rule is relaxed (section 9).
- First message: *"Read PROTECH_OS_PLAN.md and start Phase 0. Attach the 12 app repos plus fieldline read-only."*
- The build checks in with Ben only at each phase's exit check, for keys or passwords, the first production deploy, the final data copy, and anything that deletes data.
