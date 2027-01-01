# ProTech Projects — feature list

Repo `protechaudiovideo/protech-projects` @ 64a9918 · Replit app "ProTech Projects" (replId 43c7625b-2d30-4ca2-9461-9e46102ad507) · Template A
Status: **built in ProTech OS (Phase 3)**. See "ProTech OS status" at the end.

Source note: this list is written from the Replit (running) code. Every hand-written file that could be read on Replit is byte-identical to GitHub except `server/dtools.ts` line 5 (Replit hardcodes the D-Tools Basic auth header; GitHub reads `DTOOLS_BASIC_AUTH`) and `.gitignore`. `server/routes.ts` (118 KB) is too large for the Replit file reader, so route behavior below comes from the GitHub copy. Line numbers refer to the GitHub copy. See `diff-projects.md`.

## Summary

ProTech Projects ("ProTech Materials Checklist") replaced the Excel materials workbook. It holds one record per installation project with its equipment lines (what is needed, ordered, staged, installed), scope of work, technician checklist, documents, WiFi and contact details. Gavin (bot, via MCP) and Ben's team (Admin, Manager, User/technician) use it to track every equipment line from D-Tools acceptance to installation. It imports projects from D-Tools Cloud and CSV/Excel, pulls package status from ProTrack, pushes stock deductions to Inventory, reads Inventory reservation notes, and matches product manuals to items.

## Current job links and inventory checks for Grok and Codex

Use these rules for the current app. They supersede earlier instructions about Inventory status and project-level stock counts.

Use `crm_get_job_summary` with the confirmed job ID. History contains published D-Tools quote revisions and changes for authorized proposal readers, exact materials list candidates for Projects readers and invoice review counts for finance readers. An archived acceptance does not release work. Verify signed scope in the original, especially for multiple versions or an internal change. Review candidates on the materials list before linking. A blank installation site needs confirmation.

Use `crm_job_packages` and `crm_package_jobs` for confirmed links from project items or purchasing shipments. Both require CRM and Package Track read access. A job number in PO text alone yields only a candidate. Check the order and tracking record before linking. Finance users can filter `balances_accounting_records` by exact `jobId`. That filter reads local sync records and never initiates a QuickBooks action.

When package sync is enabled, `projects_sync_project_packages` can link a verified local inbound package using a unique project name or matching project number plus order or tracking evidence. Check durable pairs with `projects_list_package_item_links` and review collisions in `projects_list_package_sync_log`. Use the explicit link tools for confirmed split shipments. A manual removal blocks automatic relinking on that list. Never treat a package scan as a receipt.

Only OS admins can read per-unit `msrpCents` and `ourCostCents` in `projects_get_item`. Null indicates an unverified amount. The From Inventory count keeps its existing `qtyFromLocker` API key. Projects displays Required / Ordered. Read `fulfilledFromInventory` on `projects_get_item` or each line of `projects_list_project_items`. Choosing Inventory records intended supply. Fulfilled requires the full positive quantity and zero ordered, with linked room stock or an eligible project folder. On other eligible lines a recorded locker transfer can also cover the quantity. Open orders, requests, stock flags and product checks require review. Check physical stock, staging and installation separately.

For an inventory-only item, zero to order can still mean a shortage. Use `inventory_staging` with Projects and Inventory read access. Review `stockCheck`, physical quantities and any `stockConflict` on purchasing demand. `inventory_check_availability` summarizes by name and can combine different models. Only reserve verified matching stock for its room. The warehouse estimates stock across released jobs by install date. `countedElsewhere` includes earlier lines across projects. Check `stockReviewRequired` in `purchasing_queue` before ordering. Estimates never reserve stock or authorize a purchase. A `pullHold` requires verification of the recorded part or release of its reservation. Keep custody evidence through reviews and returns.

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| any route, logged out | `client/src/pages/landing.tsx` | Marketing landing page with Sign In / Get Started (signup) buttons. |
| `/login` | `client/src/pages/login.tsx` | Email + password sign-in card, link to signup. |
| `/signup` | `client/src/pages/signup.tsx` | Self-registration form (first/last name, email, password with letter+number, confirm). |
| `/` | `client/src/pages/dashboard.tsx` | Project cards (name, client, status badge, item count, % complete), search, Active/Completed tabs, Import and New Project buttons, per-card menu (Export, Duplicate, Mark Complete/Active, Delete). |
| `/projects/:id` (id or name slug) | `client/src/pages/project-detail.tsx` + components | Project header (editable name, status, address, Contact Info, CompanyCam button, WiFi Details card), Scope of Work, Technician Checklist, Documents button, stat buttons (Total/Unstaged/Staged/Installed), search, view menu (By system / Devices, status filter), package sync truck button, expand/collapse, Add Item, project menu; items grouped Location → System in `MaterialsTable`; mobile edit mode with floating bulk-action bar; item drawer. ProTech OS (D-41): the equipment table comes first, right under the title and stat buttons; Contact Info, CompanyCam, WiFi, Scope of Work, Technician Checklist and Documents follow it under "Job details", and the page leaves room at the bottom on phones for the floating search and edit buttons. |
| `/reports` | `client/src/pages/reports.tsx` | Per-project charts: total cost, cost by system ("Cost by Group"), cost by vendor (top 8), items by status, pickup (staging) status. |
| `/manuals` | `client/src/pages/manuals.tsx` | Product manual library: bulk PDF upload, search, count, ZIP download, edit mode (rename, delete, bulk delete, AI match, Link to Items). |
| `/settings` | `client/src/pages/admin-settings.tsx` | Tabs: Account (change password), Features (admin), MCP access (admin, `mcp-admin.tsx`), Dropdown Options (7 categories, add/edit/color/activate/reorder/delete). |
| `/admin/users` | `client/src/pages/admin-users.tsx` | User list with search/role/status filters; make Admin/Manager/User, disable/enable, delete. |
| `/admin/audit` | `client/src/pages/admin-audit.tsx` | Admin audit log (last 100 entries). |
| `/dtools` | `client/src/pages/dtools-sync.tsx` | D-Tools project picker (search, select, import), Sync now, automatic-import panel (toggle, last/next check, baseline, recent runs). |
| other | `client/src/pages/not-found.tsx` | 404 card. |
| (not routed) | `client/src/pages/import.tsx` | Full-page import screen; no route points to it. The dashboard Import dialog (`components/import-dialog.tsx`) is the live import UI. |

Shared layout: `App.tsx` (sidebar + header with theme toggle), `components/app-sidebar.tsx` (Projects, Reports, Product Manuals, Connected apps, Settings, Admin group, user footer with logout).

## Data

| Table | What it holds | Notes |
| --- | --- | --- |
| `projects` | Project name, date, notes, scope, client name/phone/email, site address, CompanyCam URL, WiFi current/new name+password, change-requested flag, status, D-Tools id/number/last sync, calendar last sync | Unique index on `dtools_project_id`. WiFi passwords are plain text. |
| `items` | Equipment lines: group, location, system, type, name, description, qty required/ordered/from locker, pickup 1/2, status 1/2, in-bin-ready, bin label, install location, installed, serial/MAC/IP, cost, discount, extended cost, warranty, invoice/PO, comments, inventory reserved note, backend, brand, category, who supplies, vendor, dates, SKU, tested | Links to project (cascade delete). `inventory_reserved_note` written only by Inventory sync. |
| `item_activity_log` | Per-field change history (user, field, old, new) | Audit trail; cascade on item delete. |
| `item_comments` | Append-only notes per item | API/MCP only; the UI no longer shows them. |
| `dropdown_options` | Configurable lists: pickup_location, status (with color + sort order), group, system, item_type, vendor, brand, category, who_supplies, ready_status; also the reserved `app_setting` row for package sync | Status sort order drives package-sync progression. |
| `feature_settings` | Admin on/off switches for 15 features | `package_sync` and `dtools_auto_import` live in their legacy tables. |
| `project_documents` | Document metadata + object-storage key | Files in Replit Object Storage `project-documents/<projectId>/`. |
| `technician_checklists` | One checklist per project: sections JSON, source scope + hash, status, generation version, revision | Unique per project; optimistic revision. |
| `product_manuals` | Manual name, file name, file URL (object storage, legacy local path, or external link), size | Files in Object Storage `manuals/`. |
| `item_manuals` | Item ↔ manual links with match score (null = manual link) | |
| `dtools_import_settings` | Auto-import enabled, baseline time, next/last check, last success, last error | Single row `dtools-auto-import`. |
| `dtools_import_baseline` | Every D-Tools project seen, with state, eligibility and "import consumed" flags | Prevents back-filling and re-import after delete. |
| `dtools_import_runs` | Import run history (trigger, status, counts, errors) | |
| `inventory_deduction_outbox` | Deduct/revert events for the Inventory app with retry state | Unique deduct per (item, cycle). No FK, kept after item delete. |
| `package_item_links` | Explicit ProTrack package ↔ item links | |
| `package_sync_state` | Last package status seen per (package, item) | Idempotency. |
| `package_sync_log` | Every package-sync decision with reason | Audit trail, no retention. |
| `mcp_credentials` | MCP bearer credentials (hash, prefix, scopes, owner, expiry, revoked) | |
| `mcp_audit` | MCP events (credential, tool, outcome, time) | No payloads. |
| `mcp_rate_limits` | Hashed rate-limit windows | Cleaned hourly. |
| `users` | Email, bcrypt password, names, role (admin/manager/user), status, last login | |
| `sessions` | connect-pg-simple session store | |
| `admin_audit_logs` | Admin actions (role, status, delete, feature toggle, scope refresh) | |
| `user_roles` | Legacy role table | Storage helpers exist; nothing in the app uses them. |
| `conversations`, `messages` | Replit chat boilerplate | Not registered/used. |

## Integrations and Replit-only pieces

| Service | Used for | Env var names | Replaced in ProTech OS by (plan §5) |
| --- | --- | --- | --- |
| PostgreSQL | All data, sessions | `DATABASE_URL` | Neon Postgres (module schema) |
| Express sessions | Login sessions | `SESSION_SECRET` | ProTech OS login |
| D-Tools Cloud API | Project list/detail, change orders, product library | `DTOOLS_API_KEY` (+ Basic auth header hardcoded on Replit; `DTOOLS_BASIC_AUTH` on GitHub) | D-Tools import (read-only), same API |
| ProTech Package Tracker (ProTrack) | Package status → item status | `PACKAGE_TRACKER_API_KEY` (URL hardcoded `protechtracker.replit.app`) | In-process call to the ProTrack module; the fallback to the Replit address was removed (cut list A9) |
| ProTech Inventory | Deduct/revert outbox; reserved-notes read | `INVENTORY_BASE_URL`, `INVENTORY_API_KEY`, `REPLIT_DEPLOYMENT` (default URL `protechinventory.replit.app`) | In-process call to the Inventory module |
| Google Calendar (Replit connector `google-calendar`) | Client address/phone/email lookup | Replit connectors SDK (no env var in code) | The one admin Google Calendar connection in Admin → Integrations (D-44) |
| OpenAI via Replit AI Integrations | Technician checklist, AI manual matching | `AI_INTEGRATIONS_OPENAI_API_KEY`, `AI_INTEGRATIONS_OPENAI_BASE_URL` | Claude, with the same key as Consultations (`ANTHROPIC_API_KEY` or the one pasted on Admin → Integrations) (cut list A11) |
| Replit Object Storage (GCS via sidecar) | Project documents, manuals | `PRIVATE_OBJECT_DIR` (`PUBLIC_OBJECT_SEARCH_PATHS` only in unused boilerplate) | Vercel Blob (private) |
| Local disk `uploads/manuals` | Legacy manual files, multer temp files | — | Vercel Blob; temp files in memory |
| In-process timers | Package sweep 30 min, Inventory worker 1 min, D-Tools wake 5 min | `DTOOLS_AUTO_IMPORT_DEV`, `NODE_ENV` | Vercel Schedules |
| MCP endpoint `/mcp` | GrokBot/Gavin access | — | ProTech OS MCP with module prefix |
| CompanyCam | Link only (button opens URL) | — | Same link field |
| pdf-parse, xlsx, papaparse, archiver | PDF text, Excel/CSV import/export, ZIP | — | Same libraries |

## Features

### Accounts and access

#### PRJ-001 Email and password sign-in
- **What:** Users sign in with email and password; sessions last one week. Disabled accounts are refused.
- **Why:** replit.md "Authentication & Authorization" (local auth replaced Replit login).
- **Where:** `server/replit_integrations/auth/routes.ts:86` (`POST /api/auth/login`), `replitAuth.ts:6` (session, 7-day TTL, secure cookie), `client/src/pages/login.tsx`.
- **Proof:** Server test: valid login sets session; disabled user gets 403; wrong password 401.

#### PRJ-002 Self sign-up; first user becomes admin
- **What:** Anyone can create an account. The very first account becomes admin; every later account becomes "user" and is active immediately and logged in.
- **Why:** replit.md "First user automatically becomes Admin"; attached builder prompt "Email-Password Auth First User Admin".
- **Where:** `auth/routes.ts:52` (`POST /api/auth/register`), `auth/storage.ts:57` (`createUser`), `client/src/pages/signup.tsx`.
- **Proof:** Server test: empty users table → admin; second signup → active user. (See audit A-PRJ-01: open signup.)

#### PRJ-003 Logout and current user
- **What:** Logout destroys the session; `GET /api/auth/user` returns the user without the password hash.
- **Why:** Inferred: standard session app.
- **Where:** `auth/routes.ts:35`, `:121`; `client/src/hooks/use-auth.ts`.
- **Proof:** Server test.

#### PRJ-004 Change own password
- **What:** Signed-in user changes password after confirming the current one (min 8 characters).
- **Why:** MCP.md: password flows are deliberately UI-only.
- **Where:** `auth/routes.ts:133` (`POST /api/auth/change-password`), Settings → Account tab.
- **Proof:** Server test: wrong current password 401; new password works.

#### PRJ-005 Roles and role checks
- **What:** Three roles: admin, manager, user (technician). Checks are case-insensitive. Admin-only: settings writes, users, audit, D-Tools sync, MCP credentials. Admin/Manager: delete project, imports, documents upload/delete, manual upload/link/delete, scope refresh, product library. Everyone signed in: view everything, edit items, edit project info/WiFi/contact, checklists, comments.
- **Why:** Attached prompt "Roles & Access Control must be enforced server-side".
- **Where:** `replitAuth.ts:59` (`requireRole`), `:79` (`requireAdmin`); role list `shared/models/auth.ts:35`.
- **Proof:** Role test matrix per route.

#### PRJ-006 Disabled or deleted users are cut off on next request
- **What:** Every request reloads the user; disabled or missing users lose their session.
- **Why:** Inferred: immediate lock-out.
- **Where:** `replitAuth.ts:34` (`isAuthenticated`).
- **Proof:** Server test.

#### PRJ-007 User management
- **What:** Admin lists users (search name/email, filter role/status), changes role, disables/enables, deletes. Last active admin cannot be demoted, disabled or deleted; admin cannot delete self. Every action is written to the admin audit log.
- **Why:** Inferred; safeguards stated in code comments.
- **Where:** `server/routes.ts:2085`–`2239`, `auth/storage.ts:84`–`165`, `client/src/pages/admin-users.tsx`.
- **Proof:** Server test of each safeguard; browser test of menu actions.

#### PRJ-008 Admin audit log
- **What:** Admin sees promote/demote/role_change/enable/disable/delete, `feature_toggle` and `scope_refresh_dtools` entries (actor, target, details, date), last 100.
- **Why:** Inferred: accountability.
- **Where:** `routes.ts:2307` (`GET /api/admin/audit`), `client/src/pages/admin-audit.tsx`.
- **Proof:** Server test: actions create rows.

### Projects

#### PRJ-009 Project list with live counts
- **What:** Dashboard lists projects newest-updated first with total items, missing, unstaged, staged, installed, tested, total cost, % ready and % complete. Counters skip Returned and dropped rows.
- **Why:** PRO-303 (replit.md "PRO-303"); memory note "Unstaged stat definition".
- **Where:** `server/storage.ts:165` (`getProjects` SQL), `routes.ts:453` (`GET /api/projects`), `dashboard.tsx`.
- **Proof:** Same-data comparison of counts on copied production data.

#### PRJ-010 Project lists never carry WiFi names or passwords
- **What:** List rows include only `wifiChangeRequested`; detail reads include all WiFi fields.
- **Why:** replit.md "WiFi Details".
- **Where:** `server/project-row-mapping.ts:31`, `:39`.
- **Proof:** `server/project-wifi.test.ts`.

#### PRJ-011 Dashboard search and Active/Completed tabs
- **What:** Search by project or client name; Active tab shows every status except Complete (so On Hold and Archived appear under Active); Completed tab shows Complete.
- **Why:** Inferred.
- **Where:** `dashboard.tsx` (tab filter).
- **Proof:** Browser test.

#### PRJ-012 Create project (blank or from template)
- **What:** Name required; client name, site address, date, notes optional. "From Template" adds five placeholder rows `[Add network items]` etc. (qty 0, hidden on the page). REST also accepts phone, email, CompanyCam, scope, WiFi.
- **Why:** Original Excel master template; memory note "No auto-added items" keeps manual template on purpose.
- **Where:** `routes.ts:726` (`POST /api/projects`), `:777` template rows, `components/create-project-dialog.tsx`.
- **Proof:** Server test: template creates 5 placeholder rows.

#### PRJ-013 Project URLs use name slugs
- **What:** Cards link to `/projects/<name-slug>`; duplicates get the id appended; an id URL redirects to the slug.
- **Why:** Inferred: readable links.
- **Where:** `client/src/lib/project-urls.ts`, `project-detail.tsx` (canonical slug redirect).
- **Proof:** Browser test.

#### PRJ-014 Edit project name inline
- **What:** Pencil next to the title; Enter saves, Escape cancels.
- **Why:** Inferred.
- **Where:** `project-detail.tsx` header (~`:715`–`:780`), `routes.ts:798` (`PATCH /api/projects/:id`).
- **Proof:** Browser test.

#### PRJ-015 Project status changes
- **What:** Statuses Active, Complete, On Hold, Archived. Mark Complete / Mark Active from the dashboard card or project menu; Archive from the project menu.
- **Why:** Notion "SOP: Projects App Equipment Status" (D-Tools Completed → set Projects Complete same day; do not archive client rows).
- **Where:** `routes.ts:798` (enum), `dashboard.tsx` `markCompleteMutation`, `project-detail.tsx:329` (`markComplete`) and project menu.
- **Proof:** Server test of enum; browser test.

#### PRJ-016 Duplicate project
- **What:** Copies name ("<name> (Copy)" from the UI, "Copy of Project" default), date, notes, scope, client name, address and all items; new copy is Active. Phone, email, CompanyCam, WiFi and D-Tools link are not copied.
- **Why:** Inferred.
- **Where:** `routes.ts:1029`, `storage.ts:238`.
- **Proof:** Server test of copied/not-copied fields.

#### PRJ-017 Delete project
- **What:** Admin/Manager only; confirmation dialog; deletes its document files from storage first, then the project (items, checklist, documents cascade).
- **Why:** replit.md "Project Documents → Lifecycle".
- **Where:** `routes.ts:850`, dashboard and project menus.
- **Proof:** Server test: files removed, rows gone, technician gets 403.

#### PRJ-018 Contact Info section
- **What:** Collapsible section on the project page showing contact name, phone (tel: link), email (mailto: link) and multi-line site address; edit form saves only changed fields; blank clears; failed save keeps the draft. The address also shows under the title.
- **Why:** Memory note "Project contact semantics" (reuse existing client fields; Gavin supplies sourced values). Notion SOP Setup §3 "Put the verified Contact line first".
- **Where:** `components/project-contact-details.tsx`, `routes.ts:798`.
- **Proof:** `tests/project-contact.browser.mjs`, `server/project-contact.test.ts`.

#### PRJ-019 CompanyCam link
- **What:** Each project can hold one https link on companycam.com (or a subdomain). Header shows "CompanyCam Photos" button or "CompanyCam link not added yet". Empty clears it. Set via REST and MCP (Grok fills it).
- **Why:** replit.md "CompanyCam link"; Notion: photos go to CompanyCam.
- **Where:** `shared/company-cam.ts`, `project-detail.tsx` (`section-company-cam`).
- **Proof:** `server/mcp.test.ts` CompanyCam cases.

#### PRJ-020 WiFi Details card
- **What:** Current network name/password, "Client wants network change" switch, new network name/password. New network shows only when change is requested or new values exist. Passwords masked with Show/Copy. Fields trimmed, max 200, blank = null. Any signed-in user can edit.
- **Why:** replit.md "WiFi Details".
- **Where:** `components/project-wifi-details.tsx`, `shared/project-wifi.ts`.
- **Proof:** `server/project-wifi.test.ts`; browser test.

#### PRJ-021 WiFi passwords never leave single-project reads
- **What:** Passwords are absent from lists, exports, logs (dev request log redacts them as `[redacted]`), AI prompts and audit records; the WiFi save writes only the change flag into the dashboard cache.
- **Why:** replit.md "WiFi Details".
- **Where:** `server/index.ts:55` (`redactWifiSecrets`), `project-wifi-details.tsx` `onSuccess`.
- **Proof:** `server/project-wifi.test.ts` export and redaction tests.

#### PRJ-022 Get client info from Google Calendar
- **What:** Project menu "Get Client Info from Calendar" searches the primary calendar (1 year back, 3 months ahead) for the client name (or project name), picks the best token match, parses address, phone, email from the event; URL-like locations are never used as addresses. Address fills only if empty; manual sync overwrites phone and email when found. Records last sync time.
- **Why:** replit.md "Google Calendar Integration" (primary calendar per user preference).
- **Where:** `server/googleCalendar.ts`, `routes.ts:2241` (`POST /api/projects/:id/sync-calendar`).
- **Proof:** Server test with a fake calendar; see audit A-PRJ-08 (overwrite).

#### PRJ-023 Calendar lookup after CSV import
- **Status:** Removed (Ben, Dec 14 2026: cut list A10). It ran only inside the CSV import, which is gone.
- **What:** Each project created by a CSV import gets a background calendar lookup that only fills empty address/phone/email.
- **Why:** replit.md "Auto-Sync".
- **Where:** `routes.ts:74` (`syncProjectClientInfoFromCalendar`), `:1920`.
- **Proof:** Server test with fake calendar.

### Scope of work

#### PRJ-024 Scope of Work section with formatted display
- **What:** Collapsible scope shown with a bold title, headings and bullet/numbered lists detected from plain text; never rendered as HTML; stored text is not changed.
- **Why:** `shared/scope-blocks.ts` header comment ("so the app matches the D-Tools layout").
- **Where:** `components/formatted-scope.tsx`, `shared/scope-blocks.ts`.
- **Proof:** `tests/scope-blocks.test.ts`.

#### PRJ-025 Edit scope on non-D-Tools projects
- **Status:** Changed (D-51): the scope is edited on every project, imported ones included (PRJ-026 removed).
- **What:** Scope can be edited and saved on projects not linked to D-Tools.
- **Why:** replit.md "D-Tools-only scope of work".
- **Where:** `project-detail.tsx` scope editor, `routes.ts:798`.
- **Proof:** `server/dtools-scope.test.ts`.

#### PRJ-026 D-Tools projects take scope only from D-Tools
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). The scope lock is gone: an imported project's scope is edited in ProTech OS like any other (`PATCH` no longer answers `dtools_scope_locked`).
- **What:** A changed scope on a linked project is rejected (400 `dtools_scope_locked`); re-sending the same value is allowed; the UI shows read-only scope with "Refresh scope from D-Tools".
- **Why:** replit.md; memory note "D-Tools-only scope".
- **Where:** `routes.ts:829`–`838`, `shared/dtools-scope-rules.ts`.
- **Proof:** `server/dtools-scope.test.ts`.

#### PRJ-027 Refresh scope from D-Tools
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). "Refresh scope from D-Tools" is gone from the job page; `POST /api/projects/:id/refresh-scope-from-dtools` answers 410; the MCP tool `refresh_project_scope_from_dtools` is gone.
- **What:** Admin/Manager re-reads the D-Tools scope, formats it, writes only `scope_of_work`; empty D-Tools scope never overwrites; writes an audit entry `scope_refresh_dtools`; reports old/new length.
- **Why:** replit.md.
- **Where:** `routes.ts:508`, `storage.ts:216` (`setProjectScopeOfWork`).
- **Proof:** `server/dtools-scope.test.ts`.

#### PRJ-028 Deterministic scope formatter
- **What:** "Format" button turns pasted HTML/markdown into plain text (headings on own lines, "- " bullets, entities decoded); refuses if wording would change. No AI. Gated by the `ai_scope_formatting` switch.
- **Why:** replit.md ("no longer use AI"); memory note "Scope and technician drafts".
- **Where:** `routes.ts:478` (`POST /api/projects/:id/format-scope`), `shared/dtools-scope-format.ts`, `server/scope-formatting.ts`.
- **Proof:** `server/dtools-scope.test.ts`, `server/scope-formatting.test.ts`.

### Technician checklist

#### PRJ-029 AI-generated technician checklist
- **Status:** Changed (Ben, Dec 14 2026: cut list A11): Claude instead of OpenAI (`server/projects/claude.ts`), same inputs, output and validation.
- **What:** From the scope, the AI produces sections (title, why, tasks). Unsupported facts are forbidden; inferred reasons are prefixed "Inferred:". Output is validated (≤30 sections, ≤30 tasks).
- **Why:** `server/technician-checklist.ts` header comments; Notion "SOP: Projects App Equipment Status → Technician checklists".
- **Where:** `server/technician-checklist.ts:45` (`generateTechnicianChecklist`), `routes.ts:582` (`POST …/technician-checklist/generate`).
- **Proof:** Server test with a fake Claude client.

#### PRJ-030 Lazy one-time generation and reservation
- **What:** Opening the section on a project with scope and no checklist generates once; a pending row with a 10-minute lease prevents duplicate runs; a failed row is not retried automatically; Regenerate asks for confirmation and sends `force`.
- **Why:** Code comments at `routes.ts:602`–`604`, `technician-checklist.tsx:86`, `:197` (`regenerate`).
- **Where:** `routes.ts:133`, `:582`–`690`, `storage.ts:472` (`reserveTechnicianChecklist`).
- **Proof:** Server test of lease/force logic.

#### PRJ-031 Generation discarded if scope changed meanwhile
- **What:** If the scope hash changes during generation, the result is discarded and the row marked failed with a retry message.
- **Why:** `routes.ts:641` comment.
- **Where:** `routes.ts:641`–`654`, `storage.ts:519` (`completeTechnicianChecklist`).
- **Proof:** Server test.

#### PRJ-032 Checklist after D-Tools import
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). The import no longer runs, so nothing triggers this; checklists are still generated from the scope (PRJ-029/030).
- **What:** After a D-Tools import commits, each imported project gets a checklist generated (post-commit; failure never rolls back the import).
- **Why:** `dtools-import.ts:740` comment.
- **Where:** `dtools-import.ts:740`, `technician-checklist.ts:113` (`ensureTechnicianChecklistForProject`).
- **Proof:** Integration test with fake AI.

#### PRJ-033 Edit checklist with revision check
- **What:** Edit mode: rename sections, edit why, add/remove sections and tasks, cancel. Save sends the full sections array + current revision; stale revision returns 409 "Checklist changed elsewhere". Ticking a task saves immediately.
- **Why:** Notion SOP: "read with get_technician_checklist, then save_technician_checklist with the full sections array plus the current revision id".
- **Where:** `routes.ts:692` (`PATCH /api/projects/:id/technician-checklist`), `components/technician-checklist.tsx`.
- **Proof:** Server test 409; browser test.

#### PRJ-034 Stale-scope warning
- **What:** "Scope changed" badge and notice when the scope hash differs from the checklist's source; edits are kept.
- **Why:** `shared/schema.ts:137` comment (checklist stored separately so imports never overwrite technician edits).
- **Where:** `routes.ts:89` (`technicianChecklistResponse`).
- **Proof:** Server test.

### Project documents

#### PRJ-035 Upload project documents
- Managers and administrators can add floor plans and other crew documents. The supported formats are PDF, Word, Excel, CSV, PowerPoint, PNG, JPEG, WebP, TXT and RTF up to 50 MB per file.
- Keep priced proposals in Proposals. Only OS administrators can import a proposal via the existing document API. Checks use the category and filename, so a misleading filename alone cannot establish that a file is suitable for the crew.
- See `server/projects/proposal-documents.ts` and `tests/server/projects-features.test.ts`.

#### PRJ-036 View, preview and download documents
- Documents lists crew files for everyone with Projects access. Open a PDF and pinch or use the minus and plus buttons. Tap the percentage to fit the width again.
- Only OS administrators see the Proposal shortcut. It opens the single identified PDF or the only signed copy. If the original is ambiguous or missing, the shortcut opens the Proposals directory. Proposal checks apply to direct downloads, linked Files and MCP requests.
- See `tests/e2e/project-material-focus.spec.ts` and `tests/server/drive.test.ts`.

#### PRJ-037 Delete document
- Managers and administrators can delete crew documents with confirmation. Only OS administrators can delete a proposal. Deletion removes both the stored file and the row.

### Equipment items

#### PRJ-038 Items grouped by Location then System
- **What:** Items show under Location headings (General last) and System sub-groups in a fixed order (Network, Audio & Video, Security, Lighting, Returns, Sundries, Uncategorized, then A–Z); all groups expanded on first load; expand/collapse all.
- **Why:** Inferred from layout; mirrors D-Tools rooms.
- **Where:** `project-detail.tsx:587`–`672`.
- **Proof:** Browser screenshot comparison.

#### PRJ-039 Dropped rows hidden (PRO-303)
- **What:** Rows with qty ≤0, nothing ordered or from locker, blank/Not Ordered status and not installed are hidden on the project page, Devices view and reports, and excluded from counters; a note says how many were hidden. APIs, MCP and exports still return them.
- **Why:** replit.md "PRO-303"; memory note "Dropped item rule".
- **Where:** `shared/item-visibility.ts`, `shared/item-visibility.ts` (`COUNTED_ITEM_SQL`), `storage.ts:165`.
- **Proof:** `server/item-visibility.test.ts` (JS and SQL agree).

#### PRJ-040 Placeholder rows hidden
- **What:** Rows named `[Add …` (template placeholders) are never shown.
- **Why:** Inferred.
- **Where:** `shared/item-visibility.ts:65`.
- **Proof:** Same test.

#### PRJ-041 Stat buttons and filters
- **What:** Total, Unstaged, Staged, Installed counts; clicking filters the list (Unstaged = not staged, not N/A, not installed).
- **Why:** Memory note "Unstaged stat definition" (button count must equal filtered list).
- **Where:** `project-detail.tsx:549`–`575` (`filteredItems`, `activeFilter`).
- **Proof:** Same-data test: count equals filtered rows.

#### PRJ-042 Item search and status filter
- **What:** Search matches name, system, vendor, pickup location, and status (exact word); view menu filters by one status.
- **Why:** Inferred.
- **Where:** `project-detail.tsx:549` (`filteredItems`).
- **Proof:** Browser test.

#### PRJ-043 Devices view
- **What:** Alternate view summing quantities per device name: total required, staged, at locker, installed, with the same search/filter rules; skips Returned, dropped and placeholder rows.
- **Why:** Inferred.
- **Where:** `client/src/lib/device-summary.ts`, `components/device-summary.tsx`.
- **Proof:** Unit test of aggregation.

#### PRJ-044 Desktop table always editable
- **What:** On desktop, item name, qty ordered, staging (Unstaged/Staged/Taken), status (list, clear or custom text), pickup location and installed are editable inline without Edit mode; details open only from the row menu.
- **Why:** Memory note "Item editing rules" (user asked, Dec 2026).
- **Where:** `components/materials-table.tsx:102` (`desktopEditable = true`).
- **Proof:** Browser test.

#### PRJ-045 Mobile cards require Edit mode
- **What:** On phones, items are cards; editing (name, qty ordered, staging tap-cycle No→Yes→Taken, status picker, installed toggle, pickup) works only in Edit mode.
- **Why:** Memory note "Item editing rules".
- **Where:** `materials-table.tsx` mobile section, `components/mobile-picker.tsx`.
- **Proof:** Browser test at phone width.

#### PRJ-046 Status badge colors
- **What:** Status badges use the admin-chosen color for that status; otherwise a built-in color by keyword; Returned rows are faded.
- **Why:** Inferred.
- **Where:** `materials-table.tsx` `getStatusBadge`, `client/src/lib/status-colors.ts`.
- **Proof:** Screenshot comparison.

#### PRJ-047 Van shown second in status menus
- **What:** Status menus show statuses by sort order but move "Van" to the second position; stored order is unchanged.
- **Why:** Memory note "Status display order" (stored order drives automation).
- **Where:** `client/src/lib/dropdown-options.ts`.
- **Proof:** Unit test.

#### PRJ-048 Add item
- **What:** "Add Item" opens the drawer in create mode (qty 1 default, system preset when added from a group); saves name, type, system, location, qty, cost, pickup, status, etc.
- **Why:** Notion SOP Setup §4 (approved change orders via "+ → Add New Item").
- **Where:** `routes.ts:1073` (`POST /api/projects/:projectId/items`), `components/item-drawer.tsx`.
- **Proof:** Server test; browser test.

#### PRJ-049 Item details drawer
- **What:** Drawer with Details (name, description, brand, system, location, type, SKU, quantities, cost, discount, pickup, delivery status), Manuals and Activity tabs; read-only "Inventory status" note at the top; Track button opens Package Tracker search when a package match exists.
- **Why:** Inferred; Notion training SOP lists these exact fields.
- **Where:** `components/item-drawer.tsx`.
- **Proof:** Browser test.

#### PRJ-050 Location picker from D-Tools rooms
- **What:** Location combobox lists this project's rooms first, then every room from D-Tools-imported projects; typing a new name adds it; can clear.
- **Why:** Memory note "Item editing rules".
- **Where:** `components/location-combobox.tsx`, `routes.ts:1402` (`GET /api/item-locations`), `storage.ts:312`.
- **Proof:** Server test of derived list.

#### PRJ-051 Add a new dropdown value while editing
- **What:** Pickup and status comboboxes offer "Add new option" which creates a dropdown option (any signed-in user).
- **Why:** Inferred.
- **Where:** `components/combobox-with-add.tsx`, `routes.ts:1411` (no role check).
- **Proof:** Server test.

#### PRJ-052 Extended cost calculation
- **What:** Extended cost = qty required × cost per unit − discount (discount is an amount), recomputed on every create and update. Cost/discount inputs strip `$`, `,` and other symbols.
- **Why:** Original Excel column; schema comment.
- **Where:** `storage.ts:272` (`createItem`), `:282` (`updateItem`), `inventory-deduction.ts` (`updateItemWithDeduction`), `routes.ts:123` (`moneyField`).
- **Proof:** Same-data comparison of extended costs.

#### PRJ-053 Status change sets staging (server)
- **What:** Setting status to Couriered, Client Supplied, On-site/Onsite sets staging N/A; Van sets staging "Taken"; leaving an N/A status for another status resets staging to No.
- **Why:** Inferred: those items never pass through the locker.
- **Where:** `routes.ts:1212`–`1222`.
- **Proof:** Server test per status.

#### PRJ-054 Ordered defaults to Required

When you change **Delivery Status** to **Ordered**, an untouched **Ordered** field takes the **Required** quantity, including a new requirement saved at the same time. A number you enter, even zero, takes priority. Saving an item already marked Ordered leaves the count alone unless you edit it.

For a partial order, open the materials project in **Projects**. Tap the item's information button on a phone or choose **View Details** from the row menu on desktop. In **Quantities & Cost**, enter the total units ordered. For two speakers out of five, keep **Required** at 5 and enter **Ordered** as 2. Set **Delivery Status** to **Ordered**, then select **Save Changes**. Check that the saved item shows 2.

Changing only the status in the table or bulk editor fills all five, following the Projects training SOP. If **Ordered** is missing, someone with Projects manage access can add the standard choices under **Settings → Lists → Statuses → Add missing SOP statuses**.

If all five were ordered and only two arrived, keep **Ordered** at 5. For a placed purchase order, a Purchasing editor records the cumulative received count under **Purchasing → Orders** and selects **Check in**.

`PATCH /api/projects/items/:id` and `projects_update_item` use this same rule. Send `{"lastUpdatedStatus1":"Ordered","qtyOrdered":2}` as the update body for two units. Omit `qtyOrdered` on that transition to fill from the new or existing `qtyRequired`. A status alone cannot confirm delivery.

#### PRJ-055 Taken implies Van
- **What:** Setting staging to Taken without a status sets status Van (server and UI).
- **Why:** Inferred: "Taken" means loaded in the van.
- **Where:** `routes.ts:1240`, `inventory-deduction.ts` (`updateItemWithDeduction`), `materials-table.tsx` `updateReadyStatus`.
- **Proof:** `inventory-deduction.integration.test.ts` "Taken derives Van".

#### PRJ-056 Returned clears installed/tested (UI)
- **What:** Choosing Returned in the table also sets staging N/A, installed No, tested No.
- **Why:** Inferred.
- **Where:** `materials-table.tsx` `updateStatus`.
- **Proof:** Browser test.

#### PRJ-057 Pickup locations locked to the dropdown
- **What:** Pickup 1/2 must match an active pickup_location option (case/space-insensitive, saved with the official spelling); others are rejected 400 `invalid_pickup_location` listing allowed values; empty always allowed; an unchanged legacy value stays editable.
- **Why:** replit.md "Pickup locations"; memory note "Item editing rules".
- **Where:** `shared/pickup-locations.ts`, `server/pickup-locations.ts`, `routes.ts:1186`–`1197`.
- **Proof:** `server/pickup-locations.test.ts`.

#### PRJ-058 Pickup auto-fill
- **What:** When Pickup 1 would be empty: Couriered fills "On-site", Inventory fills "Locker" (dropdown spelling). Never overwrites.
- **Why:** replit.md "Pickup locations".
- **Where:** `routes.ts:1223`–`1233`, `shared/item-defaults.ts`.
- **Proof:** `server/item-defaults.test.ts`.

#### PRJ-059 Per-field activity log
- **What:** Each changed field on an item update writes an activity row (user, old, new); the drawer's Activity tab lists them. Package sync writes rows as "Package sync".
- **Why:** replit.md "ItemActivityLog: Audit trail".
- **Where:** `routes.ts:1250`–`1269`, `routes.ts:1343`.
- **Proof:** Server test.

#### PRJ-060 Duplicate item
- **What:** Copies every field of an item (not the Inventory note) into a new row in the same project.
- **Why:** Inferred.
- **Where:** `routes.ts:1279`, table/mobile Duplicate buttons in Edit mode.
- **Proof:** Server test.

#### PRJ-061 Delete items
- **What:** In Edit mode, select items and delete (any signed-in user).
- **Why:** Inferred.
- **Where:** `routes.ts:1298`, `project-detail.tsx:213`.
- **Proof:** Server test.

#### PRJ-062 Bulk edit selected items
- **What:** In Edit mode, select rows / location groups / all, then bulk set Staging (Staged/Taken/Unstaged), Status (any or clear), Pickup Location (any or clear), Installed (Yes/No). Each row goes through the normal update rules.
- **Why:** Notion training SOP ("Bulk operations").
- **Where:** `project-detail.tsx:472` (`bulkUpdateMutation`), `:1385`–`1560`.
- **Proof:** Browser test.

#### PRJ-063 Rename a location or system for a whole project
- **What:** Rename a Location or System heading; all matching items (including "General"/"Uncategorized" defaults) get the new value.
- **Why:** Inferred.
- **Where:** `routes.ts:1309` (`PATCH /api/projects/:id/rename-group`).
- **Proof:** Server test.

#### PRJ-064 Item comments (API/MCP only)
- **What:** Append-only comments per item with count per project. The drawer still fetches them but no longer shows them; they are used through MCP.
- **Why:** Notion SOP Equipment Status: "SO/PO in comments" (bots); UI removal undocumented.
- **Where:** `routes.ts:1354`, `:1364`, `:1063`.
- **Proof:** `server/mcp.integration.test.ts` comment case.

#### PRJ-065 Inventory status note is read-only
- **What:** `inventoryReservedNote` cannot be written by REST (400 "Inventory status is read-only"), MCP, imports or duplication.
- **Why:** replit.md "Inventory reserved notes".
- **Where:** `routes.ts:1075`, `:1149`, `shared/inventory-note.ts`, `shared/schema.ts:276` (omitted from insert schema).
- **Proof:** `server/inventory-reserved-notes.test.ts`.

### Imports and exports

#### PRJ-066 Import dialog (CSV or Excel)
- **Status:** Removed (Ben, Dec 14 2026: cut list A10). An accepted proposal now creates the job (`server/proposals/os/handoff.ts`); Jobs has no Import button.
- **What:** Dashboard Import: drag/drop or browse one .xlsx/.xls/.csv (≤10 MB); shows created projects with item counts and skipped CSV rows with row numbers.
- **Why:** Notion SOP Setup §2 ("Import → Import Data → select CSV → Import → Done").
- **Where:** `components/import-dialog.tsx`.
- **Proof:** Browser test.

#### PRJ-067 CSV import (D-Tools export)
- **Status:** Removed (Ben, Dec 14 2026: cut list A10). `POST /api/import/csv` and `server/projects/csv-import.ts` are gone, with the MCP tool `projects_import_csv`.
- **What:** Admin/Manager. Headers auto-mapped (location/room, system/group, item name, brand + model → name, part number/SKU, quantity, cost/MSRP, supplier → who supplies, vendor, dates, etc.). A "project name" column splits into several projects, else the file name is used. Rows with no name/brand/model are skipped with their source row number (multi-line cells handled). Always creates new projects (never merges).
- **Why:** Notion SOP Setup §2 (native D-Tools CSV import is the baseline); SOP warns top-level Import can create a duplicate.
- **Where:** `routes.ts:1749` (`POST /api/import/csv`), `:1504` column map, `server/csv-import.ts`.
- **Proof:** `server/csv-import.test.ts`; same-data import comparison.

#### PRJ-068 CSV import system renames and new systems
- **Status:** Removed (Ben, Dec 14 2026: cut list A10), with the CSV import.
- **What:** System "Entertainment" → "Audio & Video", "Extra Parts & Materials" → "Sundries" (also when it is the item name); unknown systems are added to the dropdown.
- **Why:** replit.md "System Mapping".
- **Where:** `routes.ts:1802`–`1838`, `:1887`.
- **Proof:** Server test.

#### PRJ-069 CSV client-supplied rows
- **Status:** Removed (Ben, Dec 14 2026: cut list A10), with the CSV import.
- **What:** A "client supplied"/"client" column of "yes" sets status Client Supplied and staging "Yes".
- **Why:** Inferred.
- **Where:** `routes.ts:1892`–`1897`.
- **Proof:** Server test. (Differs from D-Tools import, which sets staging N/A; see audit.)

#### PRJ-070 Excel import (legacy workbook)
- **Status:** Removed (Ben, Dec 14 2026: cut list A10). The Excel job import (`POST /api/import/excel`, MCP tool `projects_import_excel`) went with the CSV one: both made new jobs from a spreadsheet through the same Import dialog. Excel and CSV exports stay.
- **What:** Admin/Manager. Each sheet (except names containing "template") becomes a project; same header mapping; Excel date serials converted; rows without names skipped; brand + model builds the name.
- **Why:** replit.md overview (replaces Excel); attached workbook `All_Jobs_Materials_Checklist`.
- **Where:** `routes.ts:1575` (`POST /api/import/excel`).
- **Proof:** Same-data import of the original workbook.

#### PRJ-071 Unknown pickup values blanked on import
- **Status:** Removed (Ben, Dec 14 2026: cut list A10). Only the CSV and Excel imports used it; `sanitizeImportedPickups` is gone. Typed and D-Tools-imported items keep their pickup rules.
- **What:** Imports clear unknown pickup values and log project/row/value; they never fail on them.
- **Why:** replit.md "Pickup locations".
- **Where:** `shared/pickup-locations.ts` `sanitizeImportedPickups`, `routes.ts:1717`, `:1900`.
- **Proof:** `server/mcp.integration.test.ts` import pickup case.

#### PRJ-072 Manual auto-match after import
- **Status:** Changed (Ben, Dec 14 2026: cut list A10): after a D-Tools import only; the CSV and Excel imports are gone.
- **What:** After Excel, CSV or D-Tools import, items are matched to manuals in the background.
- **Why:** replit.md "Auto-Matching".
- **Where:** `routes.ts:1728`, `:1908`; `dtools-import.ts:747`.
- **Proof:** Integration test.

#### PRJ-073 Export project to Excel (server)
- **What:** Dashboard card Export downloads `<project>.xlsx` with 30 canonical columns (every item, including dropped rows; no WiFi).
- **Why:** Original workbook column order.
- **Where:** `routes.ts:1942` (`GET /api/projects/:id/export/excel`), `exports` switch.
- **Proof:** Same-data export comparison; `project-wifi.test.ts`.

#### PRJ-074 Export project to CSV (server)
- **What:** Same 30 columns as CSV (used by MCP).
- **Why:** Inferred.
- **Where:** `routes.ts:2015`.
- **Proof:** Server test.

#### PRJ-075 Export to CSV from project page (client-side)
- **What:** Project menu "Export to CSV" builds an 11-column CSV in the browser (name, system, qty req/ord, cost, extended, status, staging, installed, vendor, pickup) including all rows.
- **Why:** Inferred.
- **Where:** `project-detail.tsx:290`–`325` (Blob at `:320`).
- **Proof:** Browser test.

### D-Tools

#### PRJ-076 D-Tools project picker and manual import
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). The D-Tools sync page and its Projects menu entry are gone; `GET /api/dtools/projects` and `POST /api/dtools/import` answer 410.
- **What:** Admin sees all D-Tools projects (paged 100 at a time, all pages) with number, state, client, stage, price, created date; already-imported ones show a check and View; select and Import.
- **Why:** replit.md "D-Tools Cloud Integration".
- **Where:** `routes.ts:2867`, `:2894`, `server/dtools.ts:172` (`fetchDToolsProjects`), `dtools-sync.tsx`.
- **Proof:** `server/dtools.test.ts`; browser test.

#### PRJ-077 D-Tools item mapping
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). The import code stays in `server/projects/dtools-import.ts` but nothing calls it; projects already imported keep their data.
- **What:** Name = brand + model (else name); SKU, brand, category (first segment before ">"), supplier → vendor, cost = unit cost / MSRP / unit price, discount, short description, description → comments, system and location names; item type Equipment; staging "- -"; client-supplied → status Client Supplied, who supplies Client, staging N/A. Project: name, client, address, formatted scope, date, status (Completed → Complete, archived → Archived, else Active), D-Tools id/number.
- **Why:** replit.md "Item Mapping", "Status Mapping".
- **Where:** `dtools-import.ts:192`–`350` (`projectStatus`, `itemCost`, `insertDToolsProject`).
- **Proof:** Integration test with fixture payloads.

#### PRJ-078 D-Tools system renames and new systems
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). With the import (PRJ-077).
- **What:** "Entertainment" → "Audio & Video", "Extra Parts & Materials" → "Sundries"; missing systems added to the dropdown.
- **Why:** replit.md "System Mapping".
- **Where:** `dtools-import.ts:257` (`insertDToolsProject`).
- **Proof:** Integration test.

#### PRJ-079 Labor, zero and negative lines skipped
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). With the import (PRJ-077); the pure selection function and its test stay.
- **What:** Labor items and quantities that are not positive numbers are not imported.
- **Why:** Notion SOP Setup §2 ("Keep labor/fees out of equipment purchasing").
- **Where:** `dtools-import.ts:216` (`selectImportableDToolsItems`).
- **Proof:** `server/dtools-co-removed.test.ts`.

#### PRJ-080 Accepted change-order removals reduce quantities
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). With the import (PRJ-077); the pure selection function and its test stay.
- **What:** For change orders whose state starts with "Accepted", removed/negative lines reduce the matching item by id; a line reduced to zero is dropped. Draft/other states and Added lines are ignored. If change orders cannot be read, the import continues without them.
- **Why:** Test names cite real jobs (P-59, P-94); "Added lines never add anything".
- **Where:** `dtools-import.ts:216` (`selectImportableDToolsItems`), `dtools.ts:335` (`fetchDToolsChangeOrders`).
- **Proof:** `server/dtools-co-removed.test.ts`.

#### PRJ-081 No automatic extra items
- **What:** Automatic paths (D-Tools import, startup, sync) never add placeholder, demo or "recommended" rows; an empty D-Tools item list imports as zero items.
- **Why:** Ben 2026-12-07 rule (memory note "No auto-added items"; code comment `dtools-import.ts:351`).
- **Where:** `dtools-import.ts:302`, `:351`.
- **Proof:** `tests/no-auto-items.test.ts`.

#### PRJ-082 Import is atomic per project and fails closed
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). With the import (PRJ-077).
- **What:** Each project and its items insert in one nested transaction; no shell project when detail fetch fails; malformed list/detail payloads (missing items array, bad ids, page count changes, duplicates) abort with an error; upstream bodies are never stored.
- **Why:** `dtools.ts` and `dtools-import.ts:302` comments.
- **Where:** `dtools.ts:172`–`260`, `dtools-import.ts:638` (nested project transaction).
- **Proof:** `server/dtools.test.ts`, `dtools-import.integration.test.ts`.

#### PRJ-083 Each D-Tools project imports once
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). With the import (PRJ-077); the unique index and "consumed" flags stay in the database.
- **What:** Unique index on `dtools_project_id` plus a "consumed" flag mean a project cannot be imported twice, even after the local copy is deleted; duplicates during concurrent runs are counted as skipped.
- **Why:** `shared/schema.ts:88` comment; `shared/schema.ts:441` comment.
- **Where:** `dtools-import.ts:183` (`isDuplicateDToolsProject`), `:108` (`import_consumed`).
- **Proof:** `dtools-import.integration.test.ts` "does not resurrect".

#### PRJ-084 Automatic import every 12 hours, baseline first
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). The hourly job `projects-dtools-import` and its Vercel cron are gone; the in-process scheduler is never started.
- **What:** In production, a 5-minute wake checks a persisted `next_check_at`; every 12 hours it lists D-Tools projects. The first run only records a baseline (no imports); later runs import only new or newly converted projects; failed details stay eligible for the next run. A Postgres advisory lock prevents two processes importing at once. Off outside production unless `DTOOLS_AUTO_IMPORT_DEV=true`.
- **Why:** Memory note "D-Tools automation" (12-hour cadence approved; no back-fill); `dtools-scheduler.ts:8` comment.
- **Where:** `server/dtools-scheduler.ts`, `dtools-import.ts:464` (`runDToolsImport`).
- **Proof:** `dtools-import.integration.test.ts`.

#### PRJ-085 Automatic import panel and Sync now
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). The automatic-import panel is gone; `PATCH /api/admin/dtools/import/settings` and `POST /api/admin/dtools/import/run` answer 410 (the read-only status and history routes stay); the D-Tools switches are hidden in Settings → Features.
- **What:** D-Tools page shows enable/pause switch, scheduler state, last/next check, baseline time, latest error and the last 8 runs; "Sync now" runs immediately even when paused (recorded as manual) without re-enabling. Status refreshes every minute.
- **Why:** `dtools-sync.tsx:73` (`schedulerProcessLifetimeOnly`; scheduler bound to the process).
- **Where:** `routes.ts:2785`–`2865`, `dtools-sync.tsx`.
- **Proof:** Integration test "sync now bypasses the timer".

#### PRJ-086 D-Tools product library
- **What:** Admin/Manager can fetch a de-duplicated list of every non-labor product across all D-Tools projects (brand/model/part), cached 30 minutes; used by AI manual matching.
- **Why:** replit.md "D-Tools Product Library".
- **Where:** `dtools.ts:401` (`fetchDToolsProductLibrary`), `routes.ts:2763`.
- **Proof:** `feature-settings.integration.test.ts` (cache + gate).

#### PRJ-087 D-Tools not configured page
- **Status:** Removed (D-51, Ben Dec 14 2026: D-Tools is no longer used; nothing is imported, synced or merged from it). The page is gone with the D-Tools sync page (PRJ-076).
- **What:** Without `DTOOLS_API_KEY` the page explains how to add it; status endpoint reports `configured`.
- **Why:** Inferred.
- **Where:** `routes.ts:2778`, `dtools-sync.tsx`.
- **Proof:** Browser test.

### Package Tracker (ProTrack) sync

#### PRJ-088 Deterministic package-to-item matching
- **What:** A single explicit link takes priority. Otherwise require a unique project name matching the PO or one matching CRM project number on the PO. The order or tracking number must match the line’s Invoice/PO, narrowed by exact name or whole SKU when needed. A whole tracking token of at least eight characters in comments is also accepted. Sync records a durable link only for verified inbound packages with tracking. Verify split shipments manually. Manual unlinking blocks automatic relinking. Ambiguous claims leave status unchanged.
- **Why:** replit.md "Matching precedence".
- **Where:** `server/package-sync-matching.ts`.
- **Proof:** `server/package-sync-matching.test.ts`.

#### PRJ-089 Package status mapping and forward-only progression
- **What:** pending → Ordered; in_transit/out_for_delivery → In Transit; delivered/processed → Staples only when the location is Staples. Only items in blank/Not Ordered/Ordered/Couriered/In Transit may move, only to a strictly higher status sort order, never at/above Staples; missing target statuses fail closed. Only the status changes (no qty, staging, comments).
- **Why:** replit.md "Status mapping", "Progression"; Notion SOP ("Staples delivery stays unstaged; never invent Received").
- **Where:** `server/package-sync-matching.ts`, `server/package-sync.ts`.
- **Proof:** `package-sync.integration.test.ts`.

#### PRJ-090 Atomic, idempotent sync with log
- **What:** Per-project advisory lock and item row locks; status, activity row ("Package sync") and processed state commit together; a repeated package status (any case) is skipped; every decision is logged with a reason.
- **Why:** replit.md "Idempotency/audit".
- **Where:** `server/package-sync.ts`.
- **Proof:** `package-sync.integration.test.ts`.

#### PRJ-091 Sync triggers
- **What:** Opening a project page syncs once; truck button syncs on demand; MCP tool; background sweep of Active projects every 30 minutes (process timer). Matched Staples items show a truck icon with package name, tracking, carrier and status.
- **Why:** replit.md "Triggers", "UI".
- **Where:** `project-detail.tsx:416` (`syncPackagesMutation`), `routes.ts:2297`, `server/package-sync.ts` (sweep), `materials-table.tsx` `getTrackingIndicator`.
- **Proof:** Integration test; browser test.

#### PRJ-092 Package sync on/off
- **What:** Admin toggle (Settings → Features, or `PATCH /api/settings/package-sync`); off (or Package Tracker app off) means no tracker calls, no sweep, no logs.
- **Why:** replit.md "Settings Toggle".
- **Where:** `server/package-sync.ts`, `routes.ts:2265`, `:2275`.
- **Proof:** Integration test "Toggle off".

#### PRJ-093 Tracker responses must be complete
- **What:** Paginated/incomplete tracker responses are refused; explicit links fetch the full list.
- **Why:** replit.md "Tracker filtering".
- **Where:** `server/package-sync.ts` (tracker fetch).
- **Proof:** Integration test.

#### PRJ-094 Explicit package links (internal API)
- **What:** Link/unlink a package id to an item; list links (by project) and the sync log (by project/decision), paged. No UI.
- **Why:** replit.md "MCP".
- **Where:** `server/package-sync-routes.ts`.
- **Proof:** Integration test.

### Inventory app

#### PRJ-095 Deduction outbox on stock leaving Inventory
- **What:** Changing an item from Inventory to Van, Onsite/On-site, an "Installed" status (if configured) or setting installed = Yes while in Inventory queues one "deduct" event (qty = from-locker if > 0, else qty required, else 1; actor name; project; SKU). Inserts and duplicates never queue.
- **Why:** replit.md "Inventory Deduction Outbox"; Notion "TV mount and stock check" (stock never deducted).
- **Where:** `server/inventory-deduction.ts` (`updateItemWithDeduction`).
- **Proof:** `inventory-deduction.integration.test.ts`.

#### PRJ-096 Revert events and deduct cycles
- **What:** A real move back to Inventory after a deduct queues a "revert" for the current cycle. Only a delivered "restored" result unlocks the next deduct cycle; flag-mode results keep one lifetime deduct. A late departure during a pending restore is kept privately and queued when "restored" arrives.
- **Why:** replit.md (Inventory owns revert mode).
- **Where:** `server/inventory-deduction.ts`.
- **Proof:** Integration test (restore and flag modes).

#### PRJ-097 Outbox delivery worker
- **What:** Worker runs at startup, every minute, after each API/MCP response and after enqueue; posts to `${INVENTORY_BASE_URL}/api/integrations/projects/deduct` with `x-api-key` and `Idempotency-Key`; accepts only known results; retries 1, 2, 4 … 60 minutes up to 48 hours, then failed; no URL leaves rows pending; outside a deployment only localhost receivers are allowed.
- **Why:** replit.md.
- **Where:** `server/inventory-deduction-worker.ts`.
- **Proof:** Integration test.

#### PRJ-098 Inventory switches
- **What:** Deduction needs both "Inventory app connection" and "Inventory app — status updates" on; turning off stops enqueue and sending.
- **Why:** replit.md.
- **Where:** `server/inventory-deduction.ts` (enabled check).
- **Proof:** Integration test "Toggle off".

#### PRJ-099 Outbox read endpoint
- **What:** Paged list of outbox rows (private snapshot hidden).
- **Why:** replit.md.
- **Where:** `server/inventory-deduction-routes.ts`.
- **Proof:** Integration test.

#### PRJ-100 Inventory reserved notes
- **What:** Every minute (and when an item drawer opens) the app asks Inventory for reservation notes in batches of 200 ids and stores them in `inventory_reserved_note` only; omitted ids clear; any failed batch changes nothing; notes containing HTML, links, prices, ids are rejected.
- **Why:** replit.md "Inventory reserved notes".
- **Where:** `server/inventory-reserved-notes.ts`, `routes.ts:1132`.
- **Proof:** `server/inventory-reserved-notes.test.ts`.

### Product manuals

**ProTech OS (D-51, Dec 14).** The library is a compact list grouped by type (Networking, Audio, TVs & video, Control, Power, Cameras, Shades, Other), A–Z inside each, with a one-row filter (counts follow the search) above it; full names wrap, icons are plain 16px, and each row has one small "…" menu (Open; Category for admins and managers). `product_manuals.category` (migration 0046) is set from the name and file name by `shared/projects/manual-categories.ts` (keyword and brand rules, first match wins) on upload and add-link; rows without one (older rows, data-move copies) get it on start-up and on the next list read; a rename re-derives it unless an admin chose it. `GET /api/manuals` adds `fileStatus` (`stored`, `link`, `missing`; `?category=` filters) from one storage listing of `projects/manuals/` (`server/projects/manual-files.ts`, cached a minute). A `missing` manual shows "File not moved yet" and does not link; opening a missing file in a browser gets a plain page, never JSON, and the ZIP leaves it out. Its PDF arrives with the Projects file export (docs/phase-6-plan.md "Files").

#### PRJ-101 Manual library and upload
- **What:** List/search manuals (name or file), count badge; Admin/Manager upload many PDFs (≤50 MB each) with progress; name from file name; files go to object storage (falls back to local disk if storage fails).
- **Why:** replit.md "Product Manuals Database".
- **Where:** `routes.ts:2322`, `:2332`, `manuals.tsx`.
- **Proof:** Server test.

#### PRJ-102 External manual links
- **What:** Admin/Manager add a named http(s) link as a manual and link it to an item from the drawer.
- **Why:** Inferred.
- **Where:** `routes.ts:2365`, `item-drawer.tsx` `handleAddLink`.
- **Proof:** Server test.

#### PRJ-103 Open, rename, delete manuals
- **What:** Open in a new tab; in edit mode rename (click name), delete, bulk delete; delete also removes the stored file and all item links.
- **Why:** Inferred.
- **Where:** `routes.ts:2395`, `:2458`, `/os-manuals/*` (`routes.ts:316`), `/api/manuals/:id/file` (`mcp-files.ts:150`).
- **Proof:** Server test.

#### PRJ-104 Download all manuals as ZIP
- **What:** One ZIP of all stored manual files (links skipped, names de-duplicated).
- **Why:** Inferred.
- **Where:** `routes.ts:2472`.
- **Proof:** Server test.

#### PRJ-105 Automatic manual matching to items
- **What:** Token-overlap score (≥0.4) between item name+brand+SKU and manual name; top 3 linked with a score; old automatic links replaced; manual links kept. "Link to Items" re-runs across all projects.
- **Why:** replit.md "Auto-Matching".
- **Where:** `server/manual-matching.ts`, `routes.ts:2573`.
- **Proof:** Unit test of scoring; same-data comparison.

#### PRJ-106 Link/unlink manuals on an item
- **What:** Drawer Manuals tab shows linked manuals with match %, unlink, permanent delete, list of available manuals to link, Upload PDF (uploads, links, then re-matches).
- **Why:** replit.md "Manual Linking".
- **Where:** `item-drawer.tsx`, `routes.ts:2416`–`2456`.
- **Proof:** Browser test.

#### PRJ-107 AI manual identification and rename
- **What:** For selected manuals (and right after upload), reads up to 3,000 characters of PDF text, sends it with the D-Tools product list to the AI, renames the manual to the exact D-Tools item name or a "Brand Model" name (multi-size manuals get a family name), then re-runs matching across all projects.
- **Why:** replit.md "AI Matching".
- **Where:** `routes.ts:2608`–`2761`.
- **Status:** Changed (Ben, Dec 14 2026: cut list A11): Claude instead of OpenAI, same request and answer; without a Claude key it fails as before.
- **Proof:** Server test with a fake Claude client.

#### PRJ-108 Legacy local manuals move to cloud
- **What:** At startup, manuals stored under `/uploads/` are uploaded to object storage (or their URL repointed if already there); admin can also run "migrate to cloud".
- **Why:** replit.md "Migration".
- **Where:** `routes.ts:346`–`386`, `:2533`.
- **Proof:** `mcp.integration.test.ts` migration case.

### Reports

#### PRJ-109 Project reports
- **What:** Pick a project: total cost and item count; cost by system bar chart; cost by vendor donut (top 8); items by status bar chart; staging pie (Staged/Unstaged/N/A). Cost charts exclude Returned and dropped rows.
- **Why:** replit.md overview ("visual reporting"); PRO-303.
- **Where:** `client/src/pages/reports.tsx`.
- **Proof:** Same-data comparison of totals.

### Settings and configuration

#### PRJ-110 Dropdown options administration
- **What:** Seven categories (pickup locations, statuses, systems, item types, vendors, categories, who supplies): add, rename, status badge color (16 presets), activate/deactivate, move up/down (saves sort order), delete. Status order note: automation only moves items up the list.
- **Why:** replit.md "DropdownOptions"; memory "Status display order".
- **Where:** `admin-settings.tsx`, `routes.ts:1392`–`1491`.
- **Proof:** Server test; browser test.

#### PRJ-111 Dropdown seeding
- **What:** On first start, seeds default pickup locations, statuses, groups, item types, vendors, brands, categories, who-supplies; on later starts only adds a red "Returned" status if missing. No demo project.
- **Why:** Inferred; Ben rule removed demo seed.
- **Where:** `storage.ts:651`.
- **Proof:** Server test on empty DB.

#### PRJ-112 Feature switches
- **What:** Admin turns 17 features on/off: Inventory app, Package Tracker app, external app links, Inventory status updates, package sync, calendar sync, D-Tools, D-Tools auto import, scope formatting, AI checklists, manual matching, AI manual matching, manuals, manual uploads, project documents, reports, exports. Children are unavailable when the parent is off but keep their saved value. Each change is audited. Disabled features return 403 `featureDisabled`, hide menu items/pages and disable buttons; the client never assumes a default.
- **Why:** `shared/feature-settings.ts` header; `use-feature-settings.ts:13` comment.
- **Where:** `server/feature-settings.ts`, `routes.ts:410`, `:419`, `components/feature-gate.tsx`.
- **Proof:** `feature-settings.integration.test.ts`.

#### PRJ-113 Connected apps links
- **What:** Sidebar "Connected apps" links to the Inventory app and Package Tracker when external links and that app are enabled.
- **Why:** Feature definition text.
- **Where:** `app-sidebar.tsx:130`–`136`.
- **Proof:** Browser test.

#### PRJ-114 Light/dark/system theme
- **What:** Theme menu in the header; choice stored in the browser.
- **Why:** MCP.md ("theme is browser-local").
- **Where:** `components/theme-provider.tsx`, `theme-toggle.tsx`.
- **Proof:** Browser test.

#### PRJ-115 Installable web app
- **What:** Manifest and icons for "ProTech Projects" home-screen install.
- **Why:** Inferred (field use on phones).
- **Where:** `client/public/manifest.json`, `client/index.html`.
- **Proof:** Manual check.

### MCP (GrokBot / Gavin)

#### PRJ-116 MCP credentials administration
- **What:** Admin creates a named credential with scopes read/write/settings/delete (read default) and optional expiry; token shown once; list shows prefix, scopes, status; revoke; MCP activity table (paged). 10 creations/minute per admin.
- **Why:** MCP.md; memory "MCP authority" (full operational control chosen).
- **Where:** `server/mcp.ts:39`–`64`, `server/mcp-store.ts:31`, `components/mcp-admin.tsx`.
- **Proof:** `server/mcp.test.ts`.

#### PRJ-117 MCP endpoint and authentication
- **What:** `POST /mcp` Streamable HTTP, stateless JSON mode; Bearer token (SHA-256 hash lookup); credential valid only while issuer is an active admin; other methods 405; cross-origin requests 403; 120 req/min per IP, 60 per credential; JSON up to 8 MB parsed only after auth.
- **Why:** MCP.md.
- **Where:** `server/mcp.ts:66`, `server/mcp-store.ts`, `server/body-parsers.ts`.
- **Proof:** `server/mcp.test.ts`.

#### PRJ-118 MCP tools call the real routes
- **What:** Each tool runs the same Express route (auth as the credential's owner, role checks, feature gates, multer) in-process; only listed routes are reachable.
- **Why:** MCP.md "Operational tools use an explicit manifest".
- **Where:** `server/mcp-route-adapter.ts`, `server/mcp-tools.ts:71` (`tool`).
- **Proof:** `server/mcp.test.ts`, `mcp-empty-response.test.ts`.

#### PRJ-119 MCP confirmation strings and scope rules
- **What:** Deletes and marked bulk tools need `confirm = "<tool>:<id>"` or `"<tool>:all"`; delete also needs write (or settings for dropdown/user deletes); every tool rechecks credential and scope.
- **Why:** MCP.md "Permissions and safety".
- **Where:** `mcp-tools.ts:72` (DELETE implies confirm), `:223`.
- **Proof:** `server/mcp.test.ts`.

#### PRJ-120 MCP safe output
- **What:** Results pass an allowlist of fields (no contact data, serial/MAC, actor ids, storage paths); lists paged (limit 1–100) with total; contact and WiFi fields added back only for get/create/update project; user list reduced to id/role/status; audit to id/action/time; results over 250 KB refused.
- **Why:** MCP.md; replit.md "WiFi Details".
- **Where:** `mcp-tools.ts:185` (`safeOutput`), `:249`–`301`.
- **Proof:** `server/mcp.test.ts`, `project-wifi.test.ts`.

#### PRJ-121 MCP file uploads/downloads
- **What:** Upload tools take base64 (≤5 MiB, safe file name, allowed extension, PDF header for manuals, CSV ≤1,000 rows/100 columns, Excel ≤20 sheets with zip-bomb checks). Downloads return base64 ≤5 MiB. Exports ≤2,000 items; ZIP/migration ≤50 manuals.
- **Why:** MCP.md "File controls".
- **Where:** `server/mcp-files.ts`, `server/mcp-tools.ts`.
- **Proof:** `server/mcp.test.ts`.

#### PRJ-122 MCP audit records
- **What:** Each call records credential, tool, outcome and time only; auth failures recorded without hashes.
- **Why:** MCP.md.
- **Where:** `server/mcp-store.ts` (audit insert), `server/mcp.ts:56`.
- **Proof:** `server/mcp.test.ts`.

#### PRJ-123 MCP error pass-through
- **What:** Pickup-location and D-Tools scope rule messages (400 with code) are passed to the bot; other failures are generic.
- **Why:** `mcp-route-adapter.ts:101` comment.
- **Where:** `mcp-route-adapter.ts:7`.
- **Proof:** `server/pickup-locations.test.ts`.

### Platform

#### PRJ-124 Startup schema guards
- **What:** At start the app creates missing tables/columns/indexes for D-Tools import, technician checklists, feature settings and MCP (additive, never drops).
- **Why:** `dtools-import.ts:73` (`ensureDToolsImportSchema`) comments.
- **Where:** `dtools-import.ts:73`, `feature-settings.ts:28`, `mcp-store.ts:11`.
- **Proof:** Integration tests.

#### PRJ-125 Backups folder never served
- **What:** Any request path containing a `backups` segment returns 404 in dev and production.
- **Why:** Inferred (Replit `backups/` folder holds data).
- **Where:** `server/static.ts:16`, `server/vite.ts:35`.
- **Proof:** Server test.

## MCP tools

All tools are registered in `server/mcp-tools.ts` (route tools lines 74–153, info tools 219–233). Server name `protech-projects`. 76 tools; 74 in ProTech OS since `import_csv` and `import_excel` were removed (cut list A10).

| Tool | Scope (R/W) | What it does | Route |
| --- | --- | --- | --- |
| get_app_overview | read | Purpose, scopes, limits, tool list | info |
| list_features | read | Feature definitions | info |
| get_data_model | read | Short entity description | info |
| list_projects | read | Projects with counts (no WiFi/contact) | GET /api/projects |
| get_project | read | One project incl. contact + WiFi | GET /api/projects/:id |
| create_project | write | New project | POST /api/projects |
| update_project | write | Edit project fields | PATCH /api/projects/:id |
| delete_project | delete (+write, confirm) | Delete project | DELETE /api/projects/:id |
| duplicate_project | write | Copy project | POST /api/projects/:id/duplicate |
| format_project_scope | write | Deterministic scope format | POST /api/projects/:id/format-scope |
| refresh_project_scope_from_dtools | Removed (D-51: D-Tools is no longer used) | Re-read scope from D-Tools | POST /api/projects/:id/refresh-scope-from-dtools |
| get_technician_checklist | read | Checklist + flags | GET /api/projects/:id/technician-checklist |
| generate_technician_checklist | write (confirm) | AI generate (force optional) | POST …/technician-checklist/generate |
| save_technician_checklist | write | Save sections with revision | PATCH …/technician-checklist |
| list_project_documents | read | Document list | GET /api/projects/:id/documents |
| delete_project_document | delete (+write, confirm) | Delete document | DELETE /api/project-documents/:id |
| upload_project_document | write | Upload (base64) | POST /api/projects/:id/documents |
| download_project_document | read | File as base64 | GET /api/project-documents/:id/file |
| list_project_items | read | Items of a project | GET /api/projects/:projectId/items |
| get_item | read | One item | GET /api/items/:id |
| create_item | write | New item | POST /api/projects/:projectId/items |
| update_item | write | Edit an item. Include qtyOrdered for a partial count or zero when changing to Ordered. | PATCH /api/items/:id |
| duplicate_item | write | Copy item | POST /api/items/:id/duplicate |
| delete_item | delete (+write, confirm) | Delete item | DELETE /api/items/:id |
| rename_project_group | write (confirm) | Rename system/location | PATCH /api/projects/:id/rename-group |
| list_item_activity | read | Activity log (serial/backend rows removed) | GET /api/items/:id/activity |
| list_item_comments | read | Comments | GET /api/items/:id/comments |
| add_item_comment | write | Add comment | POST /api/items/:id/comments |
| list_inventory_deduction_outbox | read | Outbox rows | GET /api/internal/inventory-deduction-outbox |
| list_dropdown_options | read | All options | GET /api/dropdown-options |
| create_dropdown_option | settings | Add option | POST /api/dropdown-options |
| update_dropdown_option | settings | Edit option | PATCH /api/dropdown-options/:id |
| delete_dropdown_option | delete (+settings, confirm) | Delete option | DELETE /api/dropdown-options/:id |
| reorder_dropdown_options | settings | Set sort orders | POST /api/dropdown-options/reorder |
| get_feature_settings | read | Effective + requested switches | GET /api/settings/features |
| set_feature_setting | settings (confirm) | Toggle a feature | PATCH /api/settings/features |
| get_package_sync_settings | read | Package sync on/off | GET /api/settings/package-sync |
| set_package_sync_settings | settings (confirm) | Toggle package sync | PATCH /api/settings/package-sync |
| sync_project_calendar | write | Calendar client lookup | POST /api/projects/:id/sync-calendar |
| sync_project_packages | write | Package sync now | POST /api/projects/:id/sync-packages |
| link_package_item | write | Explicit package link | POST /api/internal/package-item-links/link |
| unlink_package_item | write | Remove link | POST /api/internal/package-item-links/unlink |
| list_package_item_links | read | Links (projectId filter) | GET /api/internal/package-item-links |
| list_package_sync_log | read | Sync log (projectId, decision) | GET /api/internal/package-sync-log |
| list_manuals | read | Manual library | GET /api/manuals |
| add_manual_link | write | Add https link manual | POST /api/manuals/add-link |
| rename_manual | write | Rename | PATCH /api/manuals/:id |
| delete_manual | delete (+write, confirm) | Delete manual + file | DELETE /api/manuals/:id |
| list_item_manuals | read | Manuals for an item | GET /api/items/:id/manuals |
| list_project_manuals | read | Item→manuals for a project | GET /api/projects/:id/item-manuals |
| link_item_manual | write | Link manual to item | POST /api/items/:id/manuals |
| unlink_item_manual | delete (+write, confirm) | Remove link | DELETE /api/item-manuals/:id |
| match_manuals | write (confirm) | Auto-match (one or all projects) | POST /api/manuals/match |
| ai_match_manuals | write (confirm) | AI identify + rename (≤20) | POST /api/manuals/ai-match |
| upload_manual | write | Upload PDF (base64) | POST /api/manuals/upload |
| download_manual | read | Manual as base64 | GET /api/manuals/:id/file |
| download_manual_zip | read | All manuals ZIP | GET /api/manuals/download-zip |
| migrate_manuals_to_cloud | settings (confirm) | Move local manuals | POST /api/manuals/migrate-to-cloud |
| get_dtools_status | Removed (D-51: D-Tools is no longer used) | Configured? | GET /api/dtools/status |
| list_dtools_projects | Removed (D-51: D-Tools is no longer used) | D-Tools projects + imported flag | GET /api/dtools/projects |
| list_dtools_products | Removed (D-51: D-Tools is no longer used) | Product library | GET /api/dtools/product-library |
| import_dtools_projects | Removed (D-51: D-Tools is no longer used) | Import selected (≤20) | POST /api/dtools/import |
| get_dtools_import_settings | Removed (D-51: D-Tools is no longer used) | Auto-import status | GET /api/admin/dtools/import |
| get_dtools_import_status | Removed (D-51: D-Tools is no longer used) | Same (alias) | GET /api/admin/dtools/import/status |
| list_dtools_import_history | Removed (D-51: D-Tools is no longer used) | Run history | GET /api/admin/dtools/import/history |
| set_dtools_import_settings | Removed (D-51: D-Tools is no longer used) | Pause/resume auto import | PATCH /api/admin/dtools/import/settings |
| run_dtools_import | Removed (D-51: D-Tools is no longer used) | Sync now | POST /api/admin/dtools/import/run |
| import_csv | Removed (Ben, Dec 14 2026: cut list A10) | CSV import (base64) | POST /api/import/csv (gone) |
| import_excel | Removed (Ben, Dec 14 2026: cut list A10) | Excel import (base64) | POST /api/import/excel (gone) |
| export_project_csv | read | CSV as base64 | GET /api/projects/:id/export/csv |
| export_project_excel | read | Excel as base64 | GET /api/projects/:id/export/excel |
| list_admin_users | settings | id/role/status only | GET /api/admin/users |
| set_user_role | settings (confirm) | Change role | PATCH /api/admin/users/:id/role |
| set_user_status | settings (confirm) | Enable/disable | PATCH /api/admin/users/:id/status |
| delete_user | delete (+settings, confirm) | Delete user | DELETE /api/admin/users/:id |
| list_admin_audit | settings | id/action/time | GET /api/admin/audit |

Not exposed by MCP: login/logout/register/change password, MCP credential management, comment counts, item locations, project document listing of other projects' files outside the tools above.

## Open questions for Ben

1. **Open self-signup.** Anyone who finds the URL can register and immediately see every project, client contact and WiFi password. Should ProTech OS drop public signup (admins invite users)? (Audit A-PRJ-01.)
   - **Ben, 2026-12-09:** Yes. ProTech OS login replaces public sign-up (D-07).
2. **Item comments.** The item drawer still loads comments but no longer shows them; only bots use them through MCP. Keep comments as a bot-only feature, or show them again in the drawer?
3. **Calendar sync overwrite.** Manual "Get Client Info from Calendar" overwrites phone and email, while the import-time lookup and replit.md say "never overwrites". Which is intended?
4. **Client-supplied staging.** CSV import marks client-supplied rows staging "Yes" (Staged), D-Tools import marks them "N/A". Which is right?
5. **Archived / On Hold projects** appear under the dashboard "Active" tab. Intended?
6. **"Taken" staging** counts as Unstaged in the project counter and the reports pie. Intended?
7. **Technicians can delete items, rename groups and create dropdown options**, but cannot upload documents. Should technicians lose item delete / option create in ProTech OS role mapping?
8. **Unused pieces:** `client/src/pages/import.tsx` (not routed), `user_roles` table, Replit chat/audio/image/batch boilerplate, `ObjectUploader`/`use-upload`, the `group` and `ready_status` dropdown types and "brand" seed. Safe to drop in ProTech OS?
9. **Status naming:** schema says project statuses "Active/Completed/Archived", the app uses "Complete" and "On Hold". Confirm the four statuses to keep.
10. **Two different CSV exports** (11-column client-side on the project page vs 30-column server export). Keep both?

## ProTech OS status

**Where it lives.** Server: `server/projects/` (the app's own route, storage and integration files, run on Express 4 in a sub-app mounted at `/api/projects` by `server/projects/index.ts`). Tables: `shared/schema/projects.ts`, schema `projects` (migration `0008_projects`). Screens: `client/src/pages/projects-app/` at `/jobs`.

**Changed to fit ProTech OS.**

| Replit app | ProTech OS |
| --- | --- |
| Landing, login, sign-up, sessions, User Management (PRJ auth features) | ProTech OS sign-in and Admin → Users (D-07). Projects level: manage = the app's Admin, edit = Manager, view = read only. Built-in roles: Project Manager manages; Technician edits (Ben, Dec 9); Virtual Assistant views. |
| Own MCP server and credentials | The one ProTech OS MCP endpoint; tools are `projects_<name>`; scopes `projects:read` / `projects:write`. User-admin tools removed. |
| Replit object storage | ProTech OS private storage under `projects/` (`server/projects/replit_integrations/object_storage.ts`). |
| In-process timers (D-Tools scheduler, package sweep, inventory worker) | D-Tools import: removed (D-51; the hourly job `projects-dtools-import` is gone). Inventory deductions and reserved notes: delivered to the Inventory module inside ProTech OS by the job `projects-inventory-sync` every minute (`server/inventory/projects-link.ts`). Package sync: the 30-minute sweep is the job `projects-package-sync`, and every sync reads the ProTrack module's private 127.0.0.1 address (`server/protrack/projects-link.ts`); it stays off by default (Settings → Features → Package sync). The item drawer's Track button opens `/protrack`. No calls to the live Replit apps. |
| Google Calendar through the Replit connector | Reads the one Google Calendar connected in Admin → Integrations (D-44; integrations.md INTG-045..INTG-054) through the shared calendar service: a name search (`q`) over the calendars ticked there (the app searched only its primary calendar). Not connected: 503 "Google Calendar is not connected. An admin connects it in Admin → Integrations." The Projects Settings "Calendar sync" switch says it uses that calendar, with a link. |
| CSV and Excel job import (PRJ-066–071, PRJ-023) | Removed (Ben, Dec 14 2026: cut list A10): an accepted proposal creates the job (`server/proposals/os/handoff.ts`). |
| OpenAI for the technician checklist and manual identification (PRJ-029–032, PRJ-107) | Claude (cut list A11): `server/projects/claude.ts`, the official Anthropic SDK, the same key and model setting as Consultations, structured JSON answers checked before use. |
| Sidebar layout, theme toggle | Section tabs inside the ProTech OS shell; ProTech OS theme. The never-used copy of the sidebar component was deleted (cut list A9). |
| Request logger with WiFi redaction | Not carried over; the bridge never logs response bodies. |

**Tests.** The app's unit tests and its six integration suites (D-Tools import, feature settings, inventory deductions, package sync, MCP tools), all under vitest in `tests/server/projects/`, run on every push. Its MCP checks now go through the `projects_*` tools; the old credential store, transport and user-admin checks were dropped (listed in each file's header). Module tests: `tests/server/projects-module.test.ts`. Browser: `tests/e2e/projects.spec.ts`.

**Phase 6 (data move).** Copier `server/datamove/copiers/projects.ts` (`SRC_PROJECTS_DATABASE_URL`; tests `tests/server/datamove/projects-inventory.test.ts`). Copied with their ids and columns: projects, items, documents (records), checklists, activity log, comments, manuals (records) and item links, dropdown options (with the package-sync switch row), feature switches and D-Tools import settings (production's replace the ones ProTech OS start-up seeds), D-Tools baseline (production's replace ProTech OS's for the same D-Tools ids) and run history, admin audit log, the Inventory outbox (pending events are then delivered to the Inventory module once; Inventory's copied ledger answers "already processed" for ones it applied), the package-sync log, and the explicit package links (PRJ-094) and package-sync state. Those last two have no id column, so they are copied on their (package id, item id) pair (a composite key, `docs/datamove.md`); a link's `set_by` gets the ProTech OS user with the same email, or `unknown`. The columns that held the app's user ids (created by, changed by, uploaded by, activity, comments, audit actor/target) get the ProTech OS user with the same email, or empty if none (the stored names stay; listed under People not matched). Clients go through the customer matching for the unmatched list only (projects have no customer column). WiFi passwords are copied as stored (ProTech OS stores them the same way). Not copied: users, sessions, MCP credentials/audit/rate limits, the unused `user_roles` and chat tables. Files (documents, manuals) come from the export bundle. If Projects started in ProTech OS before the copy, its seeded default dropdown lists stay beside production's (shown as extra rows).

### Feature → test map

Server tests: `tests/server/projects-features.test.ts` ("features", written for this map), `tests/server/projects-module.test.ts` ("module") and the app's ported tests in `tests/server/projects/` (named by file, e.g. "mcp-integration" for `mcp-integration.test.ts`). ProTech OS platform tests: `tests/server/auth.test.ts` ("auth"), `tests/server/platform.test.ts` ("platform"), `tests/server/inventory-module.test.ts` ("inventory-module"). Browser tests: `tests/e2e/projects.spec.ts` ("browser", desktop and phone unless noted) and `tests/e2e/shell.spec.ts` ("shell browser"). The feature tests never reach an outside host: `fetch` is replaced for the file and answers only D-Tools fixtures and the Inventory module's private 127.0.0.1 receiver; Claude is a fake client (`setProjectsClaude`). The map found five bugs: three from the move into ProTech OS, now fixed ("Fixed bug" below), and two that are also in the Replit app, fixed after Ben's go-ahead ("Bug also in the Replit app, fixed on Ben's go-ahead (Dec 9)"). Not done: the same-data comparisons on copied production data (PRJ-009, 052, 067, 070, 073, 105, 109) and the screenshot comparisons (PRJ-038, 046).

| Feature | Test |
| --- | --- |
| PRJ-001 Email and password sign-in (changed: ProTech OS sign-in) | auth: signs in with the right password…; blocks inactive users; module: follows the ProTech OS role levels (401 signed out); features: the app's own sign-up, login, logout and password routes are gone… |
| PRJ-002 Self sign-up (changed: no public sign-up, D-07) | auth: has no public sign-up route (decision D-07); features: the app's own sign-up… routes are gone (404) |
| PRJ-003 Logout and current user (changed: ProTech OS session) | auth: logs out and the old cookie stops working; features: …/auth/user is the signed-in ProTech OS person (role mapped, no password or hash) |
| PRJ-004 Change own password (changed: ProTech OS account) | auth: changing your password signs out your other sessions; features: the app's … password route is gone (404) |
| PRJ-005 Roles and role checks (changed: Projects manage = admin, edit = manager, view = read only) | module: follows the ProTech OS role levels; features: PRJ-005 Projects manage = the app's admin, edit = manager, view = read only, checked on the server |
| PRJ-006 Disabled users cut off (changed: ProTech OS users) | features: PRJ-006 a person switched off in ProTech OS is cut off on their next Projects request |
| PRJ-007 User management (changed: ProTech OS Admin → Users) | module: follows the ProTech OS role levels (the app's /admin/users answers 404); access.test.ts covers Admin → Users |
| PRJ-008 Admin audit log | features: PRJ-008 feature switches, package sync, D-Tools auto-import and scope refreshes are audited; only the app admin reads the log |
| PRJ-009 Project list with live counts | features: PRJ-009 the list is newest-updated first with live counts that skip Returned and dropped rows |
| PRJ-010 Lists never carry WiFi | project-wifi: list mapping and MCP list exclude passwords…; mcp: list redaction, pagination bounds… |
| PRJ-011 Dashboard search and tabs | browser: PRJ-011/015 dashboard search, Active/Completed tabs and Mark Complete on a card|
| PRJ-012 Create project (blank or template) | module: follows the ProTech OS role levels (create); features: PRJ-012 create blank or from the template (five hidden placeholder rows)… |
| PRJ-013 Name slugs | features: PRJ-013 project links use name slugs…; browser: PRJ-013 project links use the name slug; an id link redirects to it |
| PRJ-014 Edit project name inline | browser: PRJ-014/018/019/020 project header — rename inline (Enter saves, Escape cancels)…|
| PRJ-015 Project status changes | features: PRJ-015 project status is one of Active, Complete, On Hold, Archived; browser: PRJ-011/015 … Mark Complete on a card |
| PRJ-016 Duplicate project | features: PRJ-016 duplicate copies name, date, notes, scope, client, address and every item; not phone, email, CompanyCam, WiFi, D-Tools link or Inventory note |
| PRJ-017 Delete project | features: PRJ-017 delete removes the document files first, then the project…; view-only people cannot delete |
| PRJ-018 Contact Info section | project-contact: actual project create/get/update callbacks preserve the three existing contact fields; mcp: contact, CompanyCam and site-address fields…; browser: PRJ-014/018/019/020 … contact links |
| PRJ-019 CompanyCam link | mcp: contact, CompanyCam and site-address fields…; browser: PRJ-014/018/019/020 … CompanyCam |
| PRJ-020 WiFi Details card | project-wifi: visibility rule…; REST create/PATCH persist WiFi fields…; browser: PRJ-014/018/019/020 … masked WiFi |
| PRJ-021 WiFi passwords stay in single reads (changed: no request logger; the bridge logs no bodies) | project-wifi: list mapping and MCP list exclude passwords…; dev request-log redaction… (checks the bridge logs no bodies); CSV and Excel exports contain no WiFi fields |
| PRJ-022 Client info from Google Calendar (changed: the Admin → Integrations calendar) | features: PRJ-022 not connected: never calls Google, changes no contact field and records no check. Fixed bug: says "no match found" instead of "not connected"; calendar-connection.test.ts "Projects: Get Client Info from Calendar searches the connected calendars" |
| PRJ-023 Calendar lookup after CSV import (removed: cut list A10) | features: PRJ-066..070 removed: the CSV and Excel job imports are gone and create no job |
| PRJ-024 Formatted scope display | scripts: scope blocks |
| PRJ-025 Edit scope on non-D-Tools projects | dtools-scope: PATCH blocks a changed scope on D-Tools projects but allows… (plain project); mcp: … D-Tools scope lock |
| PRJ-026 D-Tools scope lock | dtools-scope: PATCH blocks a changed scope on D-Tools projects…; mcp: … D-Tools scope lock |
| PRJ-027 Refresh scope from D-Tools | dtools-scope: refresh writes only scopeOfWork…; refresh with an empty D-Tools scope…; refresh on an unlinked project returns 400…; features: PRJ-008 … scope refreshes are audited (real route and storage) |
| PRJ-028 Deterministic scope formatter | dtools-scope: formatDToolsScope … (4 tests); format-scope is deterministic and makes no AI call; scope-formatting (3 tests); features: PRJ-028 (switch) … featureDisabled when scope formatting is off |
| PRJ-029 AI technician checklist (changed: Claude, cut list A11) | claude: sends one streamed structured-output request…; without a Claude key nothing is sent; features: PRJ-029 Claude turns the scope into validated sections; inferred reasons are prefixed "Inferred:"; invalid output is refused |
| PRJ-030 Lazy one-time generation | features: PRJ-030 generation happens once: a second open, a live pending lease and a failed row never call the AI again; an expired lease can be retried. Bug also in the Replit app, fixed on Ben's go-ahead (Dec 9): Regenerate / Retry (force) never replaces a draft or failed checklist |
| PRJ-031 Discarded if scope changed | features: PRJ-031 a result is discarded, and the row marked failed, when the scope changed during generation |
| PRJ-032 Checklist after D-Tools import | features: PRJ-032 each D-Tools-imported project gets a checklist after the import commits; an AI failure never rolls the import back |
| PRJ-033 Edit checklist with revision check | features: PRJ-033 saving needs the current revision (409 otherwise); a ticked task saves |
| PRJ-034 Stale-scope warning | features: PRJ-034 a changed scope marks the checklist stale and keeps its edits |
| PRJ-035 Upload documents (changed: ProTech OS storage) | mcp: … document files; mcp-integration: application CRUD… files; features: PRJ-035 managers upload PDF, Office, image and text files under Floor Plan, Proposal or Other… |
| PRJ-036 View, preview, download documents | mcp: … document files (download); features: PRJ-036 everyone with Projects access lists documents; PDFs open inline, ?download=1 and other types download |
| PRJ-037 Delete document | features: PRJ-037 deleting a document removes the stored file and the row; view-only people cannot |
| PRJ-038 Grouped by Location then System | browser: PRJ-038/039/041/042/043 items grouped by Location then System…|
| PRJ-039 Dropped rows hidden | item-visibility (13 tests, incl. counter SQL matches isDroppedItem); features: PRJ-009 …counts skip … dropped rows; browser: PRJ-038/039/… (hidden-rows note) |
| PRJ-040 Placeholder rows hidden | item-visibility: UI helper hides placeholders and dropped rows…; features: PRJ-012 … five hidden placeholder rows |
| PRJ-041 Stat buttons and filters | browser: PRJ-038/039/041/042/043 … stat buttons (count equals the rows shown)|
| PRJ-042 Item search and status filter | browser: PRJ-038/039/041/042/043 … search and status filter|
| PRJ-043 Devices view | features: PRJ-043 the Devices view sums quantities per device name and skips Returned, dropped and placeholder rows; browser: PRJ-038/…/043 … Devices view |
| PRJ-044 Desktop table always editable | browser (desktop): PRJ-044/046/056 the desktop table edits inline without Edit mode…|
| PRJ-045 Mobile cards need Edit mode | browser (phone): PRJ-045/062 phone cards change only in Edit mode…|
| PRJ-046 Status badge colours | browser (desktop): PRJ-044/046/056 … status colours|
| PRJ-047 Van second in status menus | features: PRJ-047 status menus keep the stored order but show Van second |
| PRJ-048 Add item | module: adds and stages equipment items with the app's own rules; mcp-integration: application CRUD…; browser: PRJ-048/049 Add Item opens the drawer in create mode… |
| PRJ-049 Item details drawer | browser: PRJ-048/049 … the details drawer shows Inventory status and Activity|
| PRJ-050 Location picker from D-Tools rooms | features: PRJ-050 the location list is every room on D-Tools-imported projects, trimmed and sorted |
| PRJ-051 Add a dropdown value while editing (changed: needs Projects edit) | features: PRJ-051 anyone who can edit Projects adds a dropdown option while editing an item |
| PRJ-052 Extended cost | features: PRJ-052 extended cost = qty × cost − discount, recomputed on every save; money inputs drop $ and commas |
| PRJ-053 Status sets staging | features: PRJ-053/054/058 status changes set staging, fill Qty Ordered and the empty Pickup 1 |
| PRJ-054 Ordered defaults to Required | `projects-features.test.ts`, `projects/ordered-quantity.test.ts` (staff and MCP), `ordered-quantity.spec.ts` (phone and desktop) |
| PRJ-055 Taken implies Van | inventory-deduction-integration: Taken derives Van and logs the derived status…; browser: PRJ-045/062 … (bulk Taken → Van) |
| PRJ-056 Returned clears installed/tested | features: PRJ-056 (server side) the payload the table sends for Returned saves staging N/A and installed No; browser: PRJ-044/046/056 … Returned fades the row. Bug also in the Replit app, fixed on Ben's go-ahead (Dec 9): tested is not cleared |
| PRJ-057 Pickup locations locked | pickup-locations (6 tests); mcp-integration: application CRUD, pickup rules… |
| PRJ-058 Pickup auto-fill | item-defaults (3 tests); mcp-integration: … Couriered auto-fill; features: PRJ-053/054/058 … (Inventory fills Locker, never overwrites) |
| PRJ-059 Per-field activity log | features: PRJ-059 each changed field writes one activity row with the person's name; the Activity tab reads them |
| PRJ-060 Duplicate item | features: PRJ-060 duplicating an item copies every field except the Inventory note into the same project |
| PRJ-061 Delete items | mcp-integration: application CRUD… (projects_delete_item and REST delete); mcp-empty-response: an empty 204 success is reported as { success: true } |
| PRJ-062 Bulk edit | browser (phone): PRJ-045/062 … bulk edit sets staging on every selected item|
| PRJ-063 Rename a location or system | features: PRJ-063 renaming a Location or System heading renames every matching item, including the General / Uncategorized defaults |
| PRJ-064 Item comments (API/MCP only) | mcp-integration: application CRUD… (comment); features: PRJ-064 item comments are append-only and counted per item for the project |
| PRJ-065 Inventory note read-only | inventory-reserved-notes: Inventory note is excluded from write schemas and copies; Actual API PATCH and create handlers reject both note spellings… |
| PRJ-066 Import dialog (removed: cut list A10) | browser: PRJ-066 removed: Jobs has no Import button |
| PRJ-067 CSV import (removed: cut list A10) | features: PRJ-066..070 removed: the CSV and Excel job imports are gone and create no job; mcp-integration: the import tools are gone |
| PRJ-068 CSV system renames (removed: cut list A10) | as PRJ-067 |
| PRJ-069 CSV client-supplied rows (removed: cut list A10) | as PRJ-067 |
| PRJ-070 Excel import (removed: cut list A10) | as PRJ-067 |
| PRJ-071 Unknown pickups blanked on import (removed: cut list A10) | as PRJ-067 |
| PRJ-072 Manual auto-match after import (changed: D-Tools import only) | dtools-import-integration: establishes baseline, atomically imports… (manual link) |
| PRJ-073 Excel export | mcp-integration: … export_project_excel; project-wifi: CSV and Excel exports contain no WiFi fields; features: PRJ-073/074 Excel and CSV exports have the 30 canonical columns and every item, dropped rows included |
| PRJ-074 CSV export | mcp-integration: … export_project_csv; features: PRJ-073/074 … |
| PRJ-075 Client-side CSV export | project-wifi: … (the client export has no WiFi); browser: PRJ-075 the project menu exports the items as an 11-column CSV, dropped rows included|
| PRJ-076 D-Tools picker and manual import | dtools: enumerates every GetProjects page using totalProjects; features: PRJ-076 the admin picker lists D-Tools projects with "already imported" and imports the selected ones once |
| PRJ-077 D-Tools item mapping | features: PRJ-077/078 D-Tools items and projects are mapped field by field; systems are renamed or added |
| PRJ-078 D-Tools system renames | features: PRJ-077/078 … |
| PRJ-079 Labor, zero, negative skipped | dtools-co-removed: quantity 0 / negative / non-finite are dropped; Labor items are skipped; features: PRJ-077/078 … (labor line) |
| PRJ-080 Accepted CO removals | dtools-co-removed (11 change-order tests); dtools-import-integration (change orders unreadable: import continues) |
| PRJ-081 No automatic extra items | scripts: no automatic placeholder items (Ben 12/7); dtools-import-integration: imports a valid empty detail with zero items |
| PRJ-082 Atomic, fails closed | dtools: fails closed on malformed list and detail payloads; dtools-import-integration: leaves no shell and retries failed detail retrieval… |
| PRJ-083 Imports once | dtools-import-integration: records successful manual IDs so deleting a local project does not resurrect it; uses the database advisory lock and unique index… |
| PRJ-084 Automatic import, baseline first (changed: hourly ProTech OS job) | dtools-import-integration: establishes baseline…; uses the database advisory lock…; features: PRJ-084 (changed: hourly ProTech OS job) projects-dtools-import runs the 12-hour import only when D-Tools is set up and switched on |
| PRJ-085 Auto-import panel and Sync now | dtools-import-integration: sync now bypasses the timer and pause without re-enabling automation; features: PRJ-085 the automatic-import panel shows status and history; pause is audited… |
| PRJ-086 D-Tools product library | feature-settings-integration: blocks lower-level D-Tools calls, including a cached product library, when disabled; features: PRJ-107 … (library without labor lines) |
| PRJ-087 D-Tools not configured | features: PRJ-087 without a D-Tools key the status says not configured and the picker explains it; browser: PRJ-087/113 … D-Tools says it is not configured |
| PRJ-088 Package matching | package-sync-matching (log reasons); package-sync-integration: explicit link overrides PO…; exact PO and order number…; shared order narrows by SKU…; …ambiguous identity changes nothing; tracking token in comments…; PO suffix mismatch…; two packages claim one item… |
| PRJ-089 Status mapping, forward only | package-sync-integration: mappings only…; protected statuses never change…; unconfigured target status fails closed… |
| PRJ-090 Atomic, idempotent sync with log | package-sync-integration: repeated sync and status capitalization do not re-apply; concurrent syncs apply once… |
| PRJ-091 Sync triggers (changed: the ProTrack module inside ProTech OS; sweep is the job `projects-package-sync`) | package-sync-integration: background sweep considers only Active projects; ProTech OS MCP (projects_* tools)… (tracker = ProTrack's private address); features: PRJ-091/092 the 30-minute sweep is a job…; protrack-module: a Projects item picks up a ProTrack package's status in-process… |
| PRJ-092 Package sync on/off (off by default; works with the ProTrack module when switched on) | package-sync-integration: toggle off: no tracker calls, no logs, no sweep…; feature-settings-integration: round-trips package sync…; features: PRJ-091/092 …; PRJ-008 … (audited). Fixed bug: Settings reports package sync on while it is off |
| PRJ-093 Complete tracker responses | package-sync-integration: tracker HTTP adapter validates complete responses… |
| PRJ-094 Explicit package links | package-sync-integration: explicit link overrides PO; link/unlink/list endpoints and MCP scopes; ProTech OS MCP (projects_* tools): link/unlink, filtered logs… |
| PRJ-095 Deduction outbox | inventory-deduction-integration: Inventory → Van: exactly one row…; Locker → Van and inserts/duplicates…; case-insensitive Inventory → On-Site…; Inventory → installed Yes…; an existing Installed status option…; Ordered → Van… never enqueue; inventory-module: takes stock out of Inventory when a Projects item goes to the van… |
| PRJ-096 Revert events and cycles | inventory-deduction-integration: two real returns…; revert without a prior deduct…; revert gating…; flag modes…; restore mode…; late restored response…; late Installed departure… |
| PRJ-097 Delivery worker (changed: job projects-inventory-sync to the Inventory module) | inventory-module: takes stock out of Inventory when a Projects item goes to the van, inside ProTech OS; inventory-deduction-integration: 500, 500, 200…; two workers…; receiver committed but response lost…; timeout stays pending…; missing URL stays pending…; NODE_ENV=production… cannot send to a remote receiver |
| PRJ-098 Inventory switches | inventory-deduction-integration: toggle off: no enqueue AND no sending…; feature-settings-integration: individual app connections suppress their sync… |
| PRJ-099 Outbox read endpoint | inventory-deduction-integration: ProTech OS MCP projects_update_item attributes to the token's user; read tool paginates and exposes outbox |
| PRJ-100 Inventory reserved notes (changed: Inventory module inside ProTech OS) | inventory-reserved-notes: notes reject IDs/prices/HTML…; reserved notes: isolated DEV database and exact local Inventory contract; features: PRJ-100 the projects-inventory-sync job copies Inventory's reservation note onto the item, and clears it… |
| PRJ-101 Manual library and upload (changed: ProTech OS storage) | mcp-integration: … upload_manual; features: PRJ-101 managers upload PDFs to ProTech OS storage, named from the file; everyone with access lists them |
| PRJ-102 External manual links | features: PRJ-102/106 managers add an http(s) link as a manual and link or unlink manuals on an item |
| PRJ-103 Open, rename, delete manuals | mcp-integration: projects_download_manual returns the uploaded manual; features: PRJ-103 manuals open from ProTech OS storage, can be renamed, and delete removes the file and every item link |
| PRJ-104 Manuals ZIP | mcp-integration: … download_manual_zip; features: PRJ-104 the ZIP holds every stored manual once, de-duplicates names and skips links |
| PRJ-105 Automatic manual matching | features: PRJ-105 matching links the top three manuals scoring at least 0.4, replaces old automatic links and keeps manual ones. Fixed bug: "Link to Items" (POST /api/manuals/match) and the project item-manual list answer 500 |
| PRJ-106 Link/unlink manuals on an item | features: PRJ-102/106 …link or unlink manuals on an item. Fixed bug: the drawer's Upload PDF re-match hits the same 500 as PRJ-105 |
| PRJ-107 AI manual identification (changed: Claude, cut list A11) | features: PRJ-107 AI identification renames manuals to the exact D-Tools name or a "Brand Model" name, then re-links items |
| PRJ-108 Local manuals move to storage | mcp-integration: … migrate_manuals_to_cloud; features: PRJ-108 at start-up, manuals still on local disk move to ProTech OS storage |
| PRJ-109 Project reports | browser: PRJ-109 Reports show the total cost of a project without Returned rows|
| PRJ-110 Dropdown options administration | features: PRJ-110 the app admin edits dropdown options: color, active, value, order and delete; others cannot |
| PRJ-111 Dropdown seeding | features: PRJ-111 the first start seeds the default lists (no demo project); later starts only restore a missing red Returned status |
| PRJ-112 Feature switches | feature-settings-integration (7 tests); mcp-integration: … feature gates; features: PRJ-008 … feature switches are audited; PRJ-028 (switch) … |
| PRJ-113 Connected apps links (changed: section tabs in the ProTech OS shell) | browser: PRJ-087/113 section tabs replace the app sidebar (no links to the Replit apps)…|
| PRJ-114 Theme (changed: ProTech OS theme) | shell browser: light and dark mode |
| PRJ-115 Installable web app (changed: ProTech OS is the installable app) | features: PRJ-115 (changed: ProTech OS is the installable app) the ProTech OS manifest and icons are linked from the page |
| PRJ-116 MCP credentials (changed: ProTech OS bot tokens) | platform: only the token hash is stored, and creation is audited without the token; tokens cannot reach admin routes, and revoked tokens stop working; module: offers the app's tools as projects_* to bot tokens with the projects scope |
| PRJ-117 MCP endpoint and auth (changed: the one ProTech OS /mcp) | platform: lists and calls tools over MCP; a token scoped to read cannot pass a module edit check; mcp: lists exactly the tools each token may call, once each |
| PRJ-118 Tools call the real routes | mcp: route adapter preserves middleware denial…; bounded multipart adapter…; mcp-empty-response (2 tests); mcp-integration: application CRUD… |
| PRJ-119 Confirmation strings and scopes | mcp: list redaction, pagination bounds, destructive confirmation…; contact, CompanyCam … scope denial and validation |
| PRJ-120 Safe output | mcp: safe field projection removes authentication, contact and storage fields recursively; list redaction…; project-wifi: list mapping and MCP list exclude passwords… |
| PRJ-121 File uploads/downloads | mcp: file validation rejects traversal, malformed data, excessive rows and unsafe workbook containers; bounded multipart adapter…; mcp-integration: … files |
| PRJ-122 Audit records (changed: ProTech OS audit log) | mcp: list redaction… (audit has the call, never the token); mcp-integration: … (projects_delete_item audited) |
| PRJ-123 Error pass-through | pickup-locations: MCP route adapter passes the pickup validation message through; mcp: … D-Tools scope lock (message passed through) |
| PRJ-124 Startup schema guards | dtools-import-integration and feature-settings-integration (guards run before each suite); features: PRJ-124 start-up schema guards only add (never drop) and keep saved settings across restarts |
| PRJ-125 Backups never served | features: PRJ-125 no path with a "backups" segment is served, inside or outside Projects |
