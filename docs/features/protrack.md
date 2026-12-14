# ProTrack — feature list

Repo `protechaudiovideo/protech-protrack` @ a16fad8 · Replit app "ProTrack" (replId 020152e7-be4c-4d40-b1d4-bef3bfccd0ba) · Template A
Status: draft for Ben's review (Phase 0)

Source compared: the Replit app (last updated 2026-12-08 17:00 UTC) and the GitHub snapshot (2026-12-08 17:20 UTC). All hand-written files match except `server/auth.ts`: the GitHub copy was sanitized (admin seed read from env vars), while Replit hard-codes the seeded admin login; **Replit wins** and TRK-003 describes the live behavior. `server/routes.ts` (105 KB) is over the Replit reader's size limit and could not be compared; it is described here from GitHub. `replit.md`, `.replit` and `.agents/memory/*` exist only on Replit (gitignored on purpose) and were read there. See `phase0/diff-protrack.md`.

## Summary

ProTrack is ProTech's shared package tracker. It reads ProTech's Gmail for vendor and carrier emails (Amazon, Home Depot, Snap One, Origin Acoustics, ADI, B&H and generic FedEx/UPS/USPS mail), creates a package per tracking number, and keeps the status current from the FedEx, UPS and USPS APIs. When a box arrives, staff photograph it, "process" it into a storage location (Locker, On-Site, Van, Ben's House or a custom place), and later mark it picked up. Slack channels get a message at each step. Users are admins and technicians; bots (Remy, Gavin, Grok) use it through an MCP endpoint, and ProTech Projects reads it through an external API.

Per the Notion SOPs, ProTrack is for **shipped carrier packages only** (FedEx, UPS, USPS, Amazon and similar), not will-call, courier or store pickup orders, and processing is **manual only** ("SOP: Orders Ledger, Amazon Returns & ProTrack", https://app.notion.com/p/3f0ef63881a6812a9df5fb59e384db2d).

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/` or `/landing` (logged out) | `client/src/pages/landing.tsx` | Login form (email, password). Link to register. |
| `/register` (logged out) | `client/src/pages/register.tsx` | Sign-up form: first name, email, password, confirm password. |
| `/` (logged in) | `client/src/pages/home.tsx` | Main dashboard. Sticky header: ProTrack logo, theme toggle, **Add Package**, sync button with "last email sync" time under it, user menu (Settings, Audit Logs for admins, Log out). Stats cards. Status tabs with counts: All (deployed), Pending, In Transit, Out for Delivery, Delivered, Exception, Processed, Canceled. Search box, carrier filter, label filter, grid/list toggle (desktop), select mode, CSV export. Package cards (grid) or rows (list). Bulk action bar. Dialogs: add package, process location, delete confirms. Package detail sheet. |
| (sheet on `/`) | `client/src/components/package-detail.tsx` | (ProTech OS, D-45: the package's own screen, see TRK-024.) Package detail: name, tracking number (copy, carrier link), carrier, status, progress tracker, estimated/actual delivery, P.O., delivery location, notes, labels, photos and camera, storage location and "Processed by", tracking history (toggle), delivery map (removed, cut list A4), Cancel Order / Restore, mark picked up, process, delete. Full screen on phone. |
| `/photos` | `client/src/pages/unassigned-photos.tsx` | Photo gallery (ProTech OS, D-45: "Received photos", see TRK-047). Tabs: All (unassigned + photos already on packages) and Unlinked. Take/upload photos, assign to a package, delete, select many and bulk delete. |
| `/settings` | `client/src/pages/settings.tsx` | Admins: Email Integration (Gmail), Amazon Orders (info card; removed, cut list A4), Notifications (Slack toggles), Package Processing (photo requirement), User Management, MCP Integration. Everyone: Labels (list + manager). |
| `/audit-logs` | `client/src/pages/audit-logs.tsx` | Admin only (others see a "not allowed" message). Activity log grouped by day (Today, Yesterday, date), filters: action group, user, start/end date, search; refresh button. |
| any other path | `client/src/pages/not-found.tsx` | 404 page. |

## Data

| Table | What it holds | Notes |
| --- | --- | --- |
| `sessions` | Login sessions (connect-pg-simple) | 1-year TTL. |
| `users` | Accounts: email, bcrypt password hash, names, role (`admin`/`technician`), email-scan settings, Gmail OAuth tokens and Gmail address, Amazon session cookies + flags, legacy UniFi fields | Gmail tokens and Amazon cookies are stored in plain text. UniFi fields unused (kept on purpose, replit.md "User Preferences"). |
| `packages` | One row per tracking number (or Amazon order number): carrier, name, description (notes), status, estimated/actual delivery, current location, fromEmail, emailSubject, amazonTrackingUrl, poNumber, deliveryLocation, nameManuallyEdited, photos (array of `/objects/...` paths), isArchived, processedLocation, processedBy, timestamps | Shared by all users. `userId` = creator (cascade delete!). `poNumber` holds the client/company name (Notion naming SOP). No unique index on tracking number. |
| `tracking_events` | Status history per package: status, location, lat/long, description, timestamp | Cascade on package delete. |
| `labels` | Shared labels: name, color | Vendor labels are auto-created by the scanner. |
| `package_labels` | Package ↔ label links | Many-to-many. |
| `unassigned_photos` | Photos taken before they are linked to a package: photo path, notes | |
| `push_subscriptions` | Web-push endpoints per user | Client never subscribes today (see TRK-106). |
| `audit_logs` | Who did what: user, action, entity, details (`name|tracking|summary`), IP, time | Audit trail; cascade-deleted with the user. |
| `app_settings` | Single row `default`: Slack master switch, 7 per-type Slack switches, `photoRequiredForProcessing` | Created on first read. |
| `mcp_credentials` | MCP bearer credentials: name, SHA-256 hash, prefix, scopes, expiry, revoked, last used, rate counter | Full token never stored. |
| `mcp_activity` | MCP call metadata: credential, user, tool, outcome, time | No arguments or results. |
| `unifi_automation` | Legacy singleton row for retired UniFi automation | Unused; kept to avoid destructive migration. |

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| Gmail API (Google OAuth, per-user, `gmail.readonly` + `userinfo.email`) | Email scanning | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; redirect from `REPLIT_DOMAINS` | ProTech's own Google OAuth app. Note: the code uses its own OAuth client, not the Replit Gmail connector that replit.md and `.replit` describe. |
| FedEx Track API | Live tracking, validating email candidates | `FEDEX_CLIENT_ID`, `FEDEX_CLIENT_SECRET`, `FEDEX_ACCOUNT_NUMBER` | Same API, keys in Vercel. |
| UPS Track API | Live tracking, validation | `UPS_CLIENT_ID`, `UPS_CLIENT_SECRET` | Same. |
| USPS API v3 | Live tracking | `USPS_CLIENT_ID`, `USPS_CLIENT_SECRET` | Same. |
| Slack incoming webhooks | Delivery, new package, processed, pickup, photo messages | `SLACK_WEBHOOK` (fallback), `SLACK_WEBHOOK_DELIVERY`, `SLACK_WEBHOOK_ARCHIVE`, `SLACK_WEBHOOK_PICKUPS`, `SLACK_WEBHOOK_PROCESSED`, `SLACK_NEW_PACKAGES_WEBHOOK` | Same webhooks (fakes in tests). |
| Web Push (VAPID) | Browser push on status change | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_EMAIL` | Keep or drop (client never subscribes, see Open questions). |
| Replit App Storage (GCS sidecar) | Package and unassigned photos (`/objects/uploads/<uuid>`) | `PRIVATE_OBJECT_DIR`, `PUBLIC_OBJECT_SEARCH_PATHS` | Vercel Blob (private). Photos must be copied (see diff report). |
| Postgres (Replit) | All data | `DATABASE_URL` | Neon, `protrack` schema. Copy from `SRC_PROTRACK_DATABASE_URL`. |
| Sessions / login | Email + password, sessions | `SESSION_SECRET`; GitHub copy also `ADMIN_SEED_EMAIL`, `ADMIN_SEED_PASSWORD` (Replit hard-codes these, see TRK-003) | ProTech OS login. |
| In-process scheduler (`setInterval` every 60 s) | Auto email scan + carrier refresh | — | Vercel Schedule (ProTrack email checks). |
| Keep-alive cron endpoint | External ping that triggers overdue scans | `CRON_SECRET`, `CRON_SECRET_NEXT` | Vercel Schedule; endpoint may be dropped. |
| External API for ProTech Projects | `GET /api/external/packages` | `EXTERNAL_API_KEY`, `EXTERNAL_API_KEY_NEXT` | Becomes an internal module call; keep the REST path during migration. |
| MCP endpoint `/mcp` | GrokBot/Remy/Gavin access | (credentials in DB) | ProTech OS MCP endpoint, tools under a `protrack` prefix, same names and behavior. |
| Amazon.com cookie scraping | Legacy order sync (backend only) | — | Likely drop (see Open questions). |
| Replit OIDC (`server/replitAuth.ts`) | Not used (dead file) | `ISSUER_URL`, `REPL_ID` | Drop. |
| pdf-parse | Origin Acoustics invoice PDFs | — | Same library. |
| Leaflet / OpenStreetMap tiles | Delivery map in package detail | — | Removed with the map (cut list A4). |

## Features

### Accounts and access

#### TRK-001 Email and password login
- **What:** A user logs in with email and password. Wrong email or password gives the same "Invalid email or password" message.
- **Why:** Replaced Replit login so techs can sign in on any phone (replit.md "Authentication Flow").
- **Where:** `server/auth.ts:43` (`POST /api/login`), `client/src/pages/landing.tsx:77`.
- **Proof:** server test: good login sets a session; bad password and unknown email both return 401 with the same message.

#### TRK-002 Self-registration limited to the company domain
- **What:** Anyone with a `@protechaudiovideo.com` email can create an account (first name, email, password ≥ 6 chars, confirm). Other domains get a vague "Unable to register" error. New users are technicians and are logged in at once.
- **Why:** Code comment "Domain validation - must match admin domain"; replit.md "New users default to technician".
- **Where:** `server/auth.ts:92-161` (`POST /api/register`), `client/src/pages/register.tsx`.
- **Proof:** server test: company email succeeds as technician; other domain, short password and mismatch are rejected.

#### TRK-003 Seeded admin account
- **What:** On every server start, the admin account for ProTech's shared company mailbox is created if missing, or its password is reset to a fixed value. Registering with that mailbox address also gives admin. **Replit wins here:** on Replit the address and password are hard-coded in `server/auth.ts`; the GitHub snapshot reads them from `ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD` and skips seeding when unset (the snapshot was sanitized). The live behavior is the hard-coded one.
- **Why:** Code comment "Always update the password hash on startup to ensure consistency".
- **Where:** Replit `server/auth.ts` `seedAdminUser()` and register handler (GitHub `server/auth.ts:186-221`, `:127-128`).
- **Proof:** server test with a seed configured: admin exists after boot; registering the seed address yields role admin. ProTech OS login replaces this; the hard-coded password must not be carried over (audit A-TRK-01).

#### TRK-004 Sessions and logout
- **What:** Sessions are stored in Postgres and last one year. Log out by POST or GET `/api/logout` (GET redirects to `/`).
- **Why:** replit.md "Session-based authentication with 1-year TTL" (techs stay logged in on phones).
- **Where:** `server/auth.ts:7-27`, `:164-183`.
- **Proof:** browser test: login survives reload; logout returns to the login page.

#### TRK-005 Two roles: admin and technician
- **What:** Admins can change Gmail, scan schedule, Slack/photo settings, users, MCP credentials and see audit logs. Technicians can view, add, edit, process, photograph, label, delete packages and trigger a sync. Checked on the server with `isAdmin`.
- **Why:** replit.md "Role-Based Permissions".
- **Where:** `server/routes.ts:86-101` (`isAdmin`); admin routes at `:196`, `:215`, `:249`, `:274`, `:1569`, `:1643`, `:2288`, `:2368`, `:2443`, `:2476`; `server/admin-services.ts:47-65`; `client/src/pages/settings.tsx:60`.
- **Proof:** role test: a technician gets 403 on every admin route and does not see admin sections.

#### TRK-006 Current user without secrets
- **What:** `GET /api/auth/user` returns the user but strips password hash, Gmail tokens, Amazon and UniFi cookies.
- **Why:** Code comment "Credentials and encrypted vendor sessions must never reach the browser".
- **Where:** `server/routes.ts:158-173`, `client/src/hooks/useAuth.ts`.
- **Proof:** server test: response has no token/hash/cookie fields.

#### TRK-007 Look up a user's name by ID
- **What:** Any logged-in user can fetch id, first/last name and email of a user (used to show "Processed by").
- **Why:** Inferred: package detail needs the processor's name.
- **Where:** `server/routes.ts:176-193` (`GET /api/users/:userId`), `client/src/components/package-detail.tsx:424`.
- **Proof:** browser test: processed package shows the processor's name.

#### TRK-008 Admin user management
- **What:** Admins list users (email, name, role, created), change a role between admin and technician (cannot demote self), and delete a user (cannot delete self), each with a confirm dialog.
- **Why:** replit.md roles; there is no invite flow, users self-register then an admin promotes them (docs/mcp.md).
- **Where:** `server/routes.ts:196-271`, `client/src/components/user-management.tsx`. Deleting a user also deletes every package, label and audit row they created (DB cascade), see audit A-TRK-04.
- **Proof:** server test for role change, self-demotion block, self-delete block.

### Package dashboard

#### TRK-009 Shared package list for the whole team
- **What:** All users see the same packages and labels. The dashboard loads all non-processed packages with their labels and refreshes every 30 s and when the tab regains focus.
- **Why:** replit.md "Packages and labels are shared across all users (team-based tracking)".
- **Where:** `server/routes.ts:355-367` (`GET /api/packages/active`), `server/storage.ts:234`, `client/src/pages/home.tsx:171-175`. Also `GET /api/packages` (all, with labels) at `server/routes.ts:322`.
- **Proof:** browser test: a package created by user A appears for user B within 30 s.

#### TRK-010 Status tabs and counts
- **What:** Tabs All (= "Deployed": everything except processed and canceled), Pending, In Transit, Out for Delivery, Delivered, Exception, Processed, Canceled. Counts come from the server: deployed / processed / canceled.
- **Status:** Changed (D-45 redesign): Active / Processed / Returns sit under the page title (a segmented switch, both sizes) instead of the status tabs and the phone pill; the Active count is the server's deployed count. The other statuses (out for delivery, in transit, waiting for tracking, delivered, exception, canceled) are in Filter; Canceled is only there.
- **Why:** replit.md "Canceled Packages"; Processed is the "filed" end state.
- **Where:** `client/src/pages/home.tsx:430-445`, tabs around `:997-1060`; `server/routes.ts:369` (`GET /api/packages/counts`), `server/storage.ts:289-315`.
- **Proof:** same-data comparison of the three counts; browser test of each tab's filter.

#### TRK-011 Processed tab is paged on the server
- **What:** Processed packages are fetched 20 per page with server-side search (tracking, name, carrier, P.O.), carrier filter and label filter.
- **Why:** Inferred: processed packages grow without limit, so they are paged instead of loaded at once.
- **Where:** `server/routes.ts:34-40`, `:378-409` (`GET /api/packages/processed`), `server/storage.ts:242-288`, `client/src/pages/home.tsx:216-247`.
- **Proof:** server test: page/limit/total/totalPages, limit capped at 20, invalid carrier → 400.

#### TRK-012 Search and filters
- **What:** Search matches tracking number, name, carrier or P.O. (300 ms debounce for the processed query). Filters by carrier and by one label. Changing a filter resets the page and selection.
- **Status:** Changed (D-45 redesign): Search sits under the switch; carrier, label and (on Active) status are chips in a Filter sheet (a dialog on desktop), with a "Showing … · Clear" line while any is on. A search or filter with no result says so and offers Clear filter.
- **Why:** Inferred: find a box by client name (P.O. holds the client name per Notion naming SOP).
- **Where:** `client/src/pages/home.tsx:160-169`, `:425-460`, `client/src/components/package-filters.tsx`.
- **Proof:** browser test: searching a P.O. value finds the package.

#### TRK-013 Deployed sort order
- **What:** Deployed packages are sorted Picked up, Delivered, Out for delivery, In transit, Pending (others last).
- **Status:** Changed (D-45 redesign): Active packages are grouped, in this order: Needs a look (exception), Delivered (picked up first), Out for delivery, Arriving (in transit), Waiting for tracking (pending, unknown); inside a group the soonest arrival first. Problems moved from last to first.
- **Why:** Inferred: what is physically here comes first.
- **Where:** `client/src/pages/home.tsx:426-460`.
- **Proof:** browser test with one package per status.

#### TRK-014 Stats cards
- **What:** Five cards: Total Packages (deployed), Pending, In Transit, Out for Delivery, Delivered. On phones a tap on a card sets the status filter.
- **Status:** Changed (D-45 redesign): Three headline numbers under the title, each a filter (tap again to clear): Arriving today (out for delivery, or due today and not here), In transit, Problems (exceptions, red when any). The total is the Active count on the switch.
- **Why:** design_guidelines.md "Dashboard Stats".
- **Where:** `client/src/pages/home.tsx:617-631` (counts), `:736` (render), `client/src/components/stats-cards.tsx`.
- **Proof:** same-data comparison of the numbers.

#### TRK-015 Grid or list view
- **What:** Desktop users switch between cards and compact rows; the choice is saved in the browser (`protrack-view-mode`). Phones always use cards. ProTech OS: the compact list is the default on desktop (D-41).
- **Status:** Changed (D-45 redesign): The card grid and the grid/list toggle are gone (and `protrack-view-choice` with them): one row design. A row is the package's name over carrier · P.O. · tracking number (labels as a small neutral chip on wider screens), one status badge with the app-wide colours, and a chevron; the whole row opens the package. Desktop rows add ship-to, expected/delivered day and photo count columns, and an inline Process button on delivered packages.
- **Why:** replit.md "Package List Views".
- **Where:** `client/src/pages/home.tsx:124-158`, `client/src/components/package-card.tsx`, `client/src/components/package-list-row.tsx`.
- **Proof:** browser test at desktop and phone widths.

#### TRK-016 Sync button: email scan, then carrier refresh
- **What:** One button runs the email scan and then refreshes all active packages from carriers, one after the other. A small "last email sync" time (Eastern) shows the last completed scan.
- **Status:** Changed (D-45 redesign): "Check now" sits in the page's context line ("From emails · checked Dec 14, 3:05 PM"), on phones and desktop alike.
- **Why:** Code comment "sequential to avoid duplicate notifications"; scan first "to get P.O. numbers".
- **Where:** `client/src/pages/home.tsx:182-213`, `:282-305`.
- **Proof:** browser test with fake Gmail/carriers: both calls run in order; timestamp updates.

#### TRK-017 Select mode and bulk actions
- **What:** Select packages (or select all in view), then bulk Delete (confirm), Process (location dialog), or Restore (unarchive).
- **Status:** Changed (D-45 redesign): "Select" in the page header turns the rows into checkboxes (Select all / Done in the header) with an action bar docked above the tab bar: Process, Add label (new: adds one label to every selected package, without the one-package rename of TRK-032), Delete (a confirm that says photos and history go too), Cancel; on Processed, Mark active instead of Process. Long-press is gone.
- **Why:** replit.md "Bulk Operations".
- **Where:** `client/src/pages/home.tsx:488-555`, bulk bar `:762-1095`.
- **Proof:** browser test of each bulk action.

#### TRK-018 CSV export
- **What:** Exports the current view as `packages-YYYY-MM-DD.csv` with Tracking Number, Carrier, Name, Status, Estimated Delivery. On the Processed tab it fetches every page first.
- **Status:** Changed (D-45 redesign): Export CSV is in the ProTrack menu ("…"), on phones too.
- **Why:** Inferred: share or archive lists outside the app.
- **Where:** `client/src/pages/home.tsx:558-612`.
- **Proof:** browser test: file has header and one row per package.

#### TRK-019 Carrier tracking links
- **What:** Tracking numbers link to FedEx, UPS or USPS tracking pages; Amazon links to the order page (or a stored Amazon tracking URL).
- **Why:** Inferred: one tap to the carrier's page.
- **Where:** `client/src/components/carrier-icon.tsx:55-110`.
- **Proof:** unit test of URL building per carrier.

#### TRK-020 Amazon order link stays in the browser
- **What:** Amazon order links go through `/api/amazon-orders/:orderId/open`, which checks the `123-1234567-1234567` format and redirects to Amazon's order page with `nodl=1`.
- **Why:** Code comment: opening Amazon directly "can trigger the native Amazon app through a universal link"; Replit agent memory `.agents/memory/amazon-business-deep-links.md` (Amazon Business has no per-order deep link).
- **Where:** `server/routes.ts:339-353`, `client/src/components/carrier-icon.tsx:98`.
- **Proof:** server test: valid id → 302 to Amazon; bad id → 400.

#### TRK-021 Empty and loading states
- **What:** Skeleton cards while loading; empty-state illustration when there are no packages.
- **Status:** Changed (D-45 redesign): Design-system empty states (no packages yet with Add package; filtered to nothing with Clear filter; nothing processed yet) and skeleton rows.
- **Why:** design_guidelines.md "Empty State", "Skeleton Loading".
- **Where:** `client/src/pages/home.tsx:1108-1118`, `client/src/components/empty-state.tsx`, `client/src/components/skeleton-card.tsx`.
- **Proof:** screenshot comparison.

#### TRK-022 Phone bottom bar and card gestures
- **What:** On phones a floating bottom bar shows **Deployed** and **Processed** tab buttons and a blue camera button that slides out **Take Photo** (opens `/photos?mode=camera`) and **Photos** (`/photos`). While the detail sheet or select mode is open the bar switches to **Deployed / Process / Delete** actions (plus Cancel in select mode). Long-pressing a card (750 ms) starts select mode. Desktop cards show **Process** (or **Deployed** on processed cards) and a delete icon. Amazon cards show a status phrase ("Order placed", "On the way", ...) instead of a carrier location; other cards show the carrier location or "Awaiting scan".
- **Status:** Changed (D-45 redesign): The floating Active/Processed/camera pill is retired. Phones: the shell's + button is **Take photo** (camera at once, the photo goes to Received photos, which opens on Unlinked); Add package is in the header; Processed is on the switch; the open package's Process / Delete moved into the package. Received photos to link show as a row above the list. Long-press select is gone (Select in the header). Amazon's status phrases show in the package ("Amazon says").
- **Why:** design_guidelines.md "Mobile-First Considerations"; inferred: receiving happens on a phone.
- **Where:** `client/src/pages/home.tsx:1380-1572`, `client/src/components/package-card.tsx` (`handleTouchStart`, `getAmazonLocationFromStatus`).
- **Proof:** browser test at phone width: long-press selects, bottom-bar actions work.

### Adding and editing packages

#### TRK-023 Add a package by hand
- **What:** Form with tracking number (at least 5 characters), carrier (FedEx default, UPS, USPS, Amazon, Other), package name (required), P.O. (required) and one optional label. Duplicate tracking numbers are refused. The app fetches carrier data at once; if none, it adds a "Package tracking started" event. Sends the new-package Slack message (source "Manual Entry") and logs `create`.
- **Status:** Changed (D-45 redesign): A bottom sheet on phones (a dialog on desktop) with labels above 44px fields, native carrier and label pickers, and errors that say how to fix them.
- **Why:** Training SOP: "search for the actual tracking number before Add Package. If new, use tracking number, verified carrier, a useful package name" (Notion "01 · Projects app setup…", https://app.notion.com/p/41bef63881a681cb8da9f01d0b27a283).
- **Where:** `server/routes.ts:411-492` (`POST /api/packages`), `client/src/components/add-package-form.tsx:62-95`.
- **Proof:** server test with fake carrier: package + events created; duplicate → 400; Slack fake called once.

#### TRK-024 Package detail sheet
- **What:** Shows all package fields, a 4-step progress stepper (Ordered → In Transit → Out for Delivery → Delivered; red on exception; compact bar on cards), tracking history (toggle), and an OpenStreetMap map of events that have coordinates (no carrier integration fills coordinates today, so it shows "No location data available").
- **Status:** Changed (Ben, Dec 14 2026: cut list A4): the delivery map was removed; the rest of the sheet stays. Event coordinates are still stored and returned by the API and MCP tools.
- **Status:** Changed (D-45 redesign): The package is its own screen: full screen on a phone (back button, the phone's back gesture closes it; the address carries `?package=<id>`), a large dialog on desktop. Top: the status badge with Change, the name with Rename, carrier · number · P.O., one primary action that follows the state (Mark received → Add photo → Process; Mark active when processed; Restore package when canceled) and a square "…" with the rest. Then bands: Tracking (number with copy and edit, expected or delivered day, last seen, updated, the carrier link, and a timeline of the tracking events with the steps still to come), P.O. and labels (with notes), Delivery location (ship-to, storage location, processed by), Photos, Activity (source, added, and for admins the package's entries from the activity log).
- **Why:** design_guidelines.md "Package Detail Modal", "Progress Tracker".
- **Where:** `client/src/components/package-detail.tsx`, `client/src/components/progress-tracker.tsx`, `client/src/components/delivery-map.tsx`; `server/routes.ts:494` (`GET /api/packages/:id`), `:1202` (`GET /api/packages/:id/events`).
- **Proof:** browser test opens detail and toggles history.

#### TRK-025 Rename a package (and lock the name)
- **What:** Edit or clear the name. Any name change marks it "manually edited" so later emails never overwrite it.
- **Status:** Changed (D-45 redesign): Rename only on the package's screen (rows no longer edit).
- **Why:** Code comment "Mark name as manually edited when user changes it". Naming rule: name = item name only, no SO numbers, vendor, client names or dashes ("SOP: ProTrack Naming (owner Remy)", https://app.notion.com/p/41cef63881a681d790acda4268ff4f54). The app does not enforce the rule.
- **Where:** `server/routes.ts:533-536`, `client/src/components/package-detail.tsx:163`, `package-card.tsx:232`, `package-list-row.tsx:142`.
- **Proof:** server test: PATCH name sets `nameManuallyEdited`; a later scan does not rename it.

#### TRK-026 Edit the tracking number
- **What:** Change or clear the tracking number from the detail view; logged as `edit_tracking`.
- **Status:** Changed (D-45 redesign): In the Tracking band.
- **Why:** Inferred: fix a mistyped number.
- **Where:** `client/src/components/package-detail.tsx:331`, `server/routes.ts:619-622`.
- **Proof:** server test: audit row "Tracking number changed from X to Y".

#### TRK-027 Edit the P.O. (client or company)
- **What:** Edit or clear the P.O. field from card, row or detail.
- **Status:** Changed (D-45 redesign): Only on the package's screen (P.O. and labels band); rows no longer edit.
- **Why:** Notion naming SOP: P.O. = residential client name, or company name, or "Business Expenses"; no SO numbers, vendor or tracking. ProTech Projects searches packages by this field (TRK-071).
- **Where:** `client/src/components/package-detail.tsx:250`, `package-card.tsx:247`, `package-list-row.tsx:128`; audit at `server/routes.ts:636-638`.
- **Proof:** browser test; external API returns the package by the new P.O.

#### TRK-028 Delivery location
- **What:** Set where the box is being shipped: presets Staples, On Site, Ben's House, or custom text, or clear.
- **Status:** Changed (D-45 redesign): Only on the package's screen: Ship to → Change opens a sheet with the presets, "Somewhere else…" and Clear.
- **Why:** Notion Rule 44: the ProTech ship-to at Staples is exactly "Staples"; a client site is "{FirstName}'s House" (SOP: Orders Ledger…, https://app.notion.com/p/3f0ef63881a6812a9df5fb59e384db2d).
- **Where:** `client/src/components/package-list-row.tsx:51` (presets), `package-card.tsx:51`, `package-detail.tsx:287-310`, `:1140-1170`.
- **Proof:** browser test of preset, custom and clear.

#### TRK-029 Notes
- **What:** Free-text notes (stored in `description`) editable in the detail view.
- **Status:** Changed (D-45 redesign): In the P.O. and labels band.
- **Why:** Inferred.
- **Where:** `client/src/components/package-detail.tsx:371`.
- **Proof:** browser test.

#### TRK-030 Field-level audit for edits
- **What:** Each package edit writes the most specific audit action: archive, unarchive, process ("Stored in X"), cancel, restore, or per field: rename, edit_tracking, edit_location, edit_status, carrier change, P.O. change, photo added/removed; otherwise "Details updated". Details use `name|tracking|summary`.
- **Why:** Inferred: the audit page shows readable, per-field history.
- **Where:** `server/routes.ts:589-652`.
- **Proof:** server test: one PATCH per field produces the expected action and text.

#### TRK-031 Delete packages
- **What:** Delete one package (confirm) or many (bulk, confirm). Events, labels links go with it. Audit `delete` / `bulk_delete` lists name|tracking.
- **Why:** Inferred.
- **Where:** `server/routes.ts:777-833`, `client/src/components/package-detail.tsx:470`, `client/src/pages/home.tsx:307-333`.
- **Proof:** server test.

#### TRK-032 Adding a label can rename the package
- **What:** When a label is added from a card or the label picker, a non-Amazon package that was not renamed by hand is renamed to "<Label> Package" (e.g. "Snap AV Package").
- **Status:** Changed (D-45 redesign): Labels are added on the package's screen (the card picker is gone); same rename rule. Bulk Add label does not rename.
- **Why:** Code comment "Preserve user-entered package names when labels change"; "Only update name if not manually edited and not an Amazon package".
- **Where:** `client/src/components/package-card.tsx:182-215`, `client/src/components/label-manager.tsx:270-330`.
- **Proof:** browser test: unnamed UPS package + label "ADI" → name "ADI Package"; manually named package keeps its name.

### Lifecycle: process, pick up, cancel, restore

#### TRK-033 Manual status change
- **What:** Set status to pending, in transit, out for delivery, delivered, picked up, processed, exception or canceled. Adds a tracking event ("Marked as …"). Delivered sets the actual delivery time. Same status with no location = no-op.
- **Status:** Changed (D-45 redesign): Change (next to the status badge, or "…" → Change status) opens a sheet of statuses; Processed asks for the location. "Mark received" (delivered) is the primary action while a package is not here yet.
- **Why:** Inferred: carriers miss scans; staff correct them.
- **Where:** `server/routes.ts:662-775` (`PATCH /api/packages/:id/status`).
- **Proof:** server test per status.

#### TRK-034 Process a package into a storage location
- **What:** Processing requires a location: Locker, On-Site, Van, Ben's House or Custom (typed). The `__custom` placeholder and blanks are refused (`LOCATION_REQUIRED`). Stores who processed it. Adds event "Processed - stored in <Location>", logs `process`, sends the "Package Processed" Slack message.
- **Status:** Changed (D-45 redesign): One Process sheet for a package and for many: Locker preselected, On-Site, Van, Ben's House or "Somewhere else…" (typed). One package uses the status route (audited "process"); many use bulk process.
- **Why:** replit.md "Package Processing Flow". Notion: on Staples delivery, Gavin photographs the box and processes it to the locker in ProTrack; processing is manual only, bots must never auto-process (Rule 71, https://app.notion.com/p/3f0ef63881a6812a9df5fb59e384db2d).
- **Where:** `server/routes.ts:681-698`, `:738-749`; UI dialog `client/src/pages/home.tsx:1297-1330`, `package-detail.tsx:845-875`, `:1385-1413`.
- **Proof:** server test: no location → 400; location saved with processedBy and event.

#### TRK-035 Bulk process
- **What:** Process many packages to one location; per-package event and Slack message; one `bulk_process` audit row; partial errors reported.
- **Why:** replit.md "Bulk Operations".
- **Where:** `server/routes.ts:909-985` (`POST /api/packages/bulk-process`), `client/src/pages/home.tsx:335-380`.
- **Proof:** server test.

#### TRK-036 Move a processed package
- **What:** Change the storage location of a processed package; adds event "Storage location changed to …" and audit `edit_location`.
- **Status:** Changed (D-45 redesign): Stored in → Move opens a sheet with the locations or a typed one.
- **Why:** replit.md "Storage Location (editable dropdown with Custom option)".
- **Where:** `server/routes.ts:516-525`, `:563-572`; `client/src/components/package-detail.tsx:531`.
- **Proof:** server test.

#### TRK-037 Photo required before pick-up
- **What:** Marking a package picked up (archiving) needs at least one photo, else `PHOTOS_REQUIRED` and a "take at least 1 photo" toast.
- **Why:** Code comment "Require at least 1 photo before marking as picked up (archiving)"; Notion: Gavin photographs on receipt.
- **Where:** `server/routes.ts:538-547`, `client/src/components/package-detail.tsx:428-460`.
- **Proof:** server test: no photo → 400 PHOTOS_REQUIRED; with photo → archived.

#### TRK-038 Pick up (archive) with Slack photo message
- **What:** When newly archived, Slack "Package Picked Up" goes to the archive channel with P.O., tracking, carrier, name, time and up to 3 photos (+N more).
- **Why:** replit.md Slack "Archive Channel … (with photos)".
- **Where:** `server/routes.ts:574-587`, `server/slack.ts:213-330`.
- **Proof:** server test with Slack fake.

#### TRK-039 Bulk pick up
- **What:** Bulk archive skips packages with no photo (lists them), turns processed packages into picked_up, and sends pickup messages only for newly archived ones.
- **Why:** Code comments "Skip packages without enough photos", "If processed, reset status to picked_up".
- **Where:** `server/routes.ts:836-906` (`POST /api/packages/bulk-archive`). Not called by the current UI (see Open questions).
- **Proof:** server test.

#### TRK-040 Restore (unarchive)
- **What:** Bulk restore sets archived packages back to active and processed packages back to delivered. Detail "unarchive" sets status delivered.
- **Why:** Code comment "reset status to delivered (most common prior state)".
- **Where:** `server/routes.ts:988-1029`, `client/src/components/package-detail.tsx:1416-1426`.
- **Proof:** server test.

#### TRK-041 Cancel and un-cancel an order
- **What:** "Cancel Order" sets status canceled; canceled packages leave Deployed and Processed and show only on the Canceled tab; "Restore" sets them back to pending. Audit `cancel` / `restore`.
- **Status:** Changed (D-45 redesign): "…" → Cancel order asks first (a sheet instead of the browser's confirm); canceled packages are under Filter → Canceled, where the package's primary action is Restore package.
- **Why:** replit.md "Canceled Packages": kept in the DB so email syncs never re-create them.
- **Where:** `client/src/components/package-detail.tsx:1245-1280` ("Cancel Order" / "Restore Package"); `server/routes.ts:750-753`.
- **Proof:** browser test; scan test: canceled package unchanged after a scan.

#### TRK-042 Photo requirement setting for processing
- **What:** Admin switch "Require photos for processing" (default on). The card text says "Packages need at least 2 photos to be processed".
- **Why:** docs/mcp.md: processing "obeys the photo-requirement setting (default enabled)".
- **Where:** `client/src/components/photo-requirements-settings.tsx`, `server/routes.ts:2386`. Enforced only by MCP (`server/mcp-operations.ts:43-46`); the web app and REST routes do not check it (see audit A-TRK-08).
- **Proof:** MCP test: process without photo is refused when on, allowed when off.

### Photos

#### TRK-043 Photo upload to storage
- **What:** The browser asks for a presigned upload URL, uploads the image straight to Replit storage, then saves the `/objects/...` path on the package. Paths not starting with `/objects/` are refused.
- **Why:** Code comment "Validate that photoUrl is from our object storage".
- **Where:** `server/replit_integrations/object_storage/routes.ts:38-63`, `client/src/hooks/use-upload.ts`, `server/routes.ts:1220-1270` (`POST /api/packages/:id/photos`).
- **Proof:** server test with a fake blob store.

#### TRK-044 Camera capture on a package
- **What:** From a card or detail: take a photo, choose from camera roll, or pick from "received photos" (unassigned); take another; remove a photo; go straight to Process from the photo dialog. Photo count badge on cards.
- **Status:** Changed (D-45 redesign): Photos band: Take photo and Add from library (camera roll or received photos, in sheets); "Add photo" is the package's primary action while it has none. The "Photo saved — add another?" sheet keeps Take another, Choose from library, Done and Process.
- **Why:** Inferred: receive-and-photograph on a phone in one flow.
- **Where:** `client/src/components/camera-capture.tsx:27-400`.
- **Proof:** browser test on phone width.

#### TRK-045 Remove a photo
- **What:** Remove one photo from a package; audit `remove_photo` with the new count. The file stays in storage.
- **Status:** Changed (D-45 redesign): A tap on a thumbnail opens the photo large with Remove photo (the hover-only delete button did not work on phones).
- **Why:** Inferred.
- **Where:** `server/routes.ts:1272-1314` (`DELETE /api/packages/:id/photos`), `client/src/components/camera-capture.tsx:373`.
- **Proof:** server test.

#### TRK-046 Slack message on each photo
- **What:** Each package photo upload posts the photo, name, P.O., tracking, carrier and count to the pickups channel (if the photo toggle is on).
- **Why:** Inferred: the team sees what arrived.
- **Where:** `server/routes.ts:1243-1263`, `server/slack.ts:413-505`.
- **Proof:** server test with Slack fake.

#### TRK-047 Photos page (unassigned photos)
- **What:** Page titled "Received Packages". Floating camera and gallery buttons take or upload photos without a package (`/photos?mode=camera` opens the camera at once). Tabs "All Photos" (unlinked + already on packages) and "Unlinked". Link an unlinked photo to an active (not archived) package, delete one, enlarge a photo, or select many / "Delete All" (linked ones are only removed from their package).
- **Status:** Changed (D-45 redesign): Titled "Received photos", with a way back to Packages, All photos / Unlinked as a switch, photo tiles, the + button to take a photo and Upload in the header, Select with Delete / Delete all in a bar, and linking in a sheet with a package search.
- **Why:** Inferred: photograph boxes first, match them to packages later.
- **Where:** `client/src/pages/unassigned-photos.tsx`, `server/routes.ts:1317-1419` (`GET/POST /api/unassigned-photos`, `PATCH/DELETE /api/unassigned-photos/:id`, `POST /api/unassigned-photos/:id/assign`).
- **Proof:** browser test: upload, assign, photo moves to package and leaves the unlinked list.

#### TRK-048 Serve photos by path
- **What:** `GET /objects/<path>` streams the image. No login check (Slack needs to load the images).
- **Why:** Template comment "For public files, no auth needed"; Slack image blocks use absolute app URLs (`server/slack.ts:236-246`).
- **Where:** `server/replit_integrations/object_storage/routes.ts:73-84`, `objectStorage.ts`.
- **Proof:** server test. Decide privacy model first (audit A-TRK-03).

#### TRK-049 Full-size photo viewer
- **What:** Tap a photo to open it large.
- **Why:** Inferred.
- **Where:** `client/src/components/camera-capture.tsx` (`PhotoGallery`, thumbnails with delete and a large-view dialog), `client/src/pages/unassigned-photos.tsx` (enlarged photo with Link / Delete); `client/src/contexts/photo-dialog-context.tsx` only tracks whether a photo dialog is open so the detail sheet does not close under it.
- **Proof:** browser test.

### Labels

#### TRK-050 Shared labels
- **What:** Create, rename, recolor and delete labels (name + color). Everyone can manage labels.
- **Why:** replit.md "labels - Custom labels … (shared across all users)".
- **Where:** `server/routes.ts:1422-1492`, `client/src/components/label-manager.tsx`, `client/src/pages/settings.tsx`.
- **Proof:** server test CRUD.

#### TRK-051 Tag packages with labels
- **What:** Add or remove labels on a package (card, row, detail, add form). Audit `add_label` / `remove_label`.
- **Status:** Changed (D-45 redesign): On the package's screen, and in bulk from Select (TRK-017).
- **Why:** Inferred: group by vendor or job.
- **Where:** `server/routes.ts:1495-1564`, `/api/package-labels-map` at `:1433`.
- **Proof:** server test.

### Carrier tracking

#### TRK-052 Carrier detection from the number
- **What:** USPS: 91/92/93/94/82/70 + 18–22 digits, or 2 letters + 9 digits + "US". FedEx: 12–22 digits. UPS: "1Z" + 16. Amazon: "TBA" + 12+ digits. Else "other".
- **Why:** Code comments "USPS patterns - check before FedEx since some overlap".
- **Where:** `server/tracking.ts:34-61`.
- **Proof:** unit test table of sample numbers.

#### TRK-053 FedEx live tracking
- **What:** OAuth client-credentials token (cached), Track API call, events and location. Status map: DL/"delivered" → delivered; OD/"on fedex vehicle" → out for delivery; label/created/initiated/tendered codes → pending (checked before in-transit); IT/AR/DP/PU/scans → in transit; OC without movement → pending; DE/CA/SE/delay → exception; unknown → pending.
- **Why:** Code comment "Default to pending (safer than in_transit for label-only packages)".
- **Where:** `server/tracking.ts:378-630`.
- **Proof:** unit tests of the status map with recorded FedEx responses.

#### TRK-054 UPS live tracking
- **What:** OAuth token, Track API. Status map: D/KB → delivered; O → out for delivery; I/P/X or transit words → in transit; E or exception words → exception; M/MV or label words → pending; default in transit.
- **Why:** Inferred from carrier codes.
- **Where:** `server/tracking.ts:248-375`, `:631-739`.
- **Proof:** unit tests with recorded UPS responses.

#### TRK-055 USPS live tracking
- **What:** USPS API v3 (`/tracking/v3/tracking/<n>?expand=DETAIL`). Status from statusCategory text: delivered, out for delivery, in transit (accepted/processed/arrived/departed), exception (alert/undeliverable/returned), else pending. Expected/predicted delivery date and events.
- **Why:** Plan §4 lists USPS as a carrier API.
- **Where:** `server/tracking.ts:88-247`.
- **Proof:** unit tests with recorded USPS responses.

#### TRK-056 Amazon has no live tracking
- **What:** Amazon packages are never sent to a carrier API; their status comes only from Amazon emails.
- **Why:** Code comment "Amazon packages are tracked via email parsing, not API/URL scraping"; replit.md "No real-time tracking".
- **Where:** `server/tracking.ts:847-852`.
- **Proof:** unit test: `fetchTrackingData(..., 'amazon')` returns null without network.

#### TRK-057 No fake data
- **What:** If a carrier API is not configured or returns nothing, the package keeps its status (only `lastUpdated` changes).
- **Why:** Code comment "No simulated data … prevents fake tracking data from being shown to users".
- **Where:** `server/tracking.ts:881-884`.
- **Proof:** unit test.

#### TRK-058 Refresh one package
- **What:** Refresh button pulls carrier data, updates status, location, ETA, sets actual delivery once, adds new events (de-duplicated by status + timestamp), notifies on status change, logs `refresh`. Processed and canceled packages are left alone.
- **Why:** Code comment "Don't refresh processed or canceled packages - they should retain their status".
- **Where:** `server/routes.ts:1114-1199` (`POST /api/packages/:id/refresh`).
- **Proof:** server test with fake carrier.

#### TRK-059 Refresh all
- **What:** Refreshes every package that is not archived, processed or canceled, same rules as TRK-058; one audit row with counts.
- **Why:** replit.md "Refresh All".
- **Where:** `server/routes.ts:1032-1112` (`POST /api/packages/refresh-all`).
- **Proof:** server test.

#### TRK-060 Network deadlines
- **What:** Every carrier request has a 30 s deadline that also cancels a stalled response body.
- **Why:** Code comment in `request-timeout.ts`; replit.md "Gmail/carrier request deadlines".
- **Where:** `server/request-timeout.ts`, used in `server/tracking.ts`.
- **Proof:** existing test `server/request-timeout.test.ts`.

### Email scanning (Gmail)

#### TRK-061 Connect Gmail (admin)
- **What:** Admin clicks Connect Gmail, approves Google (read-only mail + email address), and the tokens and Gmail address are saved on that user. A one-time state token (5 min) protects the callback. Disconnect clears tokens and turns scanning off. Both are audited.
- **Why:** Code comment "Gmail OAuth routes with CSRF protection"; replit.md roles.
- **Where:** `server/routes.ts:1566-1654` (`GET /api/gmail/auth`, `GET /api/gmail/callback`, `POST /api/gmail/disconnect`), `server/gmail.ts:45-154`, `client/src/components/email-scan-card.tsx:60-100`.
- **Proof:** server test with fake Google: bad/expired state redirects with `gmail_error`.

#### TRK-062 Scan settings
- **What:** Show connection (email address) and scan settings; admin turns auto-scan on/off and picks Manual, every 15 min, 30 min, 1 h, 6 h, or daily.
- **Why:** replit.md "Automatic Sync While Away" (15 minutes for the connected account).
- **Where:** `server/routes.ts:1657-1670`, `:2262-2307`, `client/src/components/email-scan-card.tsx:300-320`.
- **Proof:** server test: technician cannot PATCH settings.

#### TRK-063 Manual email scan
- **What:** "Scan now" (or the dashboard sync) scans the logged-in user's Gmail and reconciles packages (TRK-086–TRK-093). Returns the number of new packages. Users without Gmail get "Gmail not connected".
- **Why:** replit.md: technicians "can trigger manual email scans".
- **Where:** `server/routes.ts:1672-2259` (`POST /api/email/scan`).
- **Proof:** server test with a fixture mailbox (fake Gmail).

#### TRK-064 What mail is searched
- **What:** Last 30 days, all folders including Spam and Trash, up to 100 messages from a broad query (Amazon's 3 senders; subjects shipped/shipping/shipment/tracking/delivery/"has shipped"/"is on its way"/"order confirmation"/"your order"/"track your"/"out for delivery"; FedEx; senders fedex, ups, usps, dhl, bestbuy, newegg, walmart, target, homedepot, lowes, bhphotovideo, snapav, adorama, crutchfield, monoprice, projectorscreen, parts-express, autonomic-controls, originacoustics, adiglobal). Plus separate searches for Origin (100), all Amazon mail (all pages) and B&H (all pages), merged without duplicates.
- **Why:** Code comments "The broad query is capped, so search the vendor domain independently"; "Amazon must not compete with unrelated mail for the broad search's 100 slots". Replit agent memory `.agents/memory/vendor-fulfillment-emails.md` (Origin sales notices and B&H mail were missed by the capped search) and `email-scan-paths.md` (this inbox archives mail, so `in:anywhere` is required). Notion: vendor mail is auto-trashed in Ben's Gmail, so scans must include Trash (SOP Orders Ledger, rule 6).
- **Where:** `server/gmail.ts:1874-1946`, `:1807-1872`, `server/gmail-transport.ts:105-124`.
- **Proof:** existing tests `gmail.test.ts` (vendor discovery), `gmail-transport.test.ts` (Amazon paging).

#### TRK-065 Scan time limits
- **What:** A whole scan stops after 10 minutes. Each Google call has a 30 s deadline, no retries, 50 MB response cap, using its own HTTP transport.
- **Why:** Code comment "Do not rely on fetch's abort propagation to settle a stalled body reader in the production runtime"; replit.md.
- **Where:** `server/gmail.ts:1875`, `server/gmail-transport.ts:1-98`.
- **Proof:** existing test `gmail-transport.test.ts`.

#### TRK-066 UniFi is retired
- **What:** Mail from `ui.com` is skipped. Any `/api/unifi/*` call returns 410. The UniFi label is no longer auto-added; B&H packages lose a wrongly inferred UniFi label.
- **Why:** replit.md "User Preferences": Ben asked to remove UniFi entirely after it blocked syncing; do not restore it; keep history.
- **Where:** `server/gmail.ts:1973-1974`, `server/routes.ts:2513-2516`, `server/vendor-labels.ts:36-48`.
- **Proof:** existing test `unifi-removal.test.ts`.

### Email parsing rules (vendor and carrier detection)

#### TRK-067 Amazon: only three senders, order number as the key
- **What:** Only `auto-confirm@amazon.com`, `shipment-tracking@amazon.com` and `order-update@amazon.com` are parsed. The Amazon order number (`123-1234567-1234567`) is the package's tracking number and carrier is "amazon". Other Amazon mail is ignored, and carrier numbers inside Amazon mail are not parsed.
- **Why:** Code comments "ONLY process these 3 email types", "Return early - don't parse carrier numbers from Amazon emails"; replit.md "Uses order number (not tracking number) as identifier".
- **Where:** `server/gmail.ts:173-178`, `:1179-1204`, `:1386-1395`.
- **Proof:** unit test per sender with fixture mail.

#### TRK-068 Amazon order confirmation
- **What:** auto-confirm mail → status "ordered" (pending), estimated delivery from "Your estimated delivery date is: <Month> <day>" (first date of a range; next year if the month is before the email's month; noon UTC).
- **Why:** Code comments "Use the email's year, not the current server time", "Create date at noon UTC to avoid timezone shifting".
- **Where:** `server/gmail.ts:950-1006`.
- **Proof:** unit test incl. Dec → Jan rollover.

#### TRK-069 Amazon shipped mail
- **What:** shipment-tracking mail → "shipped" (in transit), estimated delivery from "Expected Delivery <weekday,> <Month> <day>".
- **Why:** As above.
- **Where:** `server/gmail.ts:1008-1070`.
- **Proof:** unit test.

#### TRK-070 Amazon order-update mail
- **What:** Delay notices ("delivery estimate update", "delay", "new estimated delivery date") → shipped with the new full date. Delivered wording → delivered. "Out for delivery"/"on the way" → shipped. Anything else is used only if it carries a P.O.
- **Why:** Code comments "Check if this is a DELAY notification, not a delivery".
- **Where:** `server/gmail.ts:1072-1177`.
- **Proof:** unit tests for delay, delivered, out-for-delivery, unknown.

#### TRK-071 Amazon item name
- **What:** Name from the subject first ("order of …", "Delivered: …", "Shipped: …", "Ordered: …", "Arriving …: …", with Amazon's invisible quantity marks), adding "+N more" for "and N more items". Category-only subjects ("Ordered: 1 Essentials item") become e.g. "1 Essentials item". If no name in the subject, the first product link text or product image alt text from the body (trimmed to about 60 chars). Default "Amazon Package"; new Amazon packages with no name are called "Amazon Order".
- **Why:** replit.md "Item Naming"; code comments.
- **Where:** `server/gmail.ts:807-916`, `server/routes.ts:2008-2010`.
- **Proof:** unit tests with real subject samples.

#### TRK-072 Name quality ranking and upgrades
- **What:** Names rank 0 (placeholder/status word/junk/no letters), 1 (category-only), 2 (real product title). A later email replaces the name only if its rank is higher (or the Home Depot upgrade rule applies) and the name was not edited by hand.
- **Why:** Code comment "Rank a package name by quality so a better name always replaces a worse one".
- **Where:** `server/gmail.ts:918-941`; used at `server/routes.ts:2142-2146`, `:2223-2227`, `server/scheduler.ts:271-278`.
- **Proof:** unit test of `amazonNameRank`; scan test that a manual name is kept.

#### TRK-073 Amazon Business P.O.
- **What:** Reads the P.O. from Amazon Business mail: HTML table cell next to a "P.O. Number"/"PO #"/"Purchase Order" label (not "P.O. Box", not inside words like "Power"), or plain-text patterns. Cleans tags, invisible characters and trailing boilerplate ("View or edit order", URLs, totals), keeps 2–50 chars, rejects words like order/tracking/total.
- **Why:** Code comments in `extractAmazonPO`. P.O. holds the client name (Notion naming SOP).
- **Where:** `server/gmail.ts:186-278`.
- **Proof:** unit tests with HTML and text fixtures.

#### TRK-074 Dirty P.O. repair
- **What:** A stored P.O. containing "view or edit", a URL, a newline or over 50 chars (or Home Depot field/address garbage) is replaced by a clean value from a newer email; otherwise an existing P.O. is never overwritten.
- **Why:** Code comment "dirty boilerplate from an old parser bug".
- **Where:** `server/gmail.ts:943-948`, `server/home-depot-email.ts:145-149`; used in `server/routes.ts:2150`, `:2216`, `server/scheduler.ts:266`.
- **Proof:** unit test.

#### TRK-075 Amazon timeline events
- **What:** A new Amazon package gets synthetic history: "Order placed" (1 day before a shipped/delivered email, or at the order email), "Shipped" (at the email, or 2 days before delivery), "Delivered". Later status emails add one event each.
- **Why:** Code comment "include all prior stages".
- **Where:** `server/routes.ts:2030-2074`, `:2171-2185`.
- **Proof:** scan test (manual-scan path only, see TRK-087).

#### TRK-076 B&H Photo shipments
- **What:** Mail from bhphoto.com / bhphotovideo.com whose subject mentions shipped, delivered or package. Tracking numbers from "Tracking #N: …" labels and `trackingNumber=` link parameters; carrier UPS for 1Z, FedEx for 12–22 digits, otherwise "other" (e.g. OnTrac). Item names from product links and the item table. Status delivered if the subject says delivered. Label "B&H Photo".
- **Why:** Code comment "B&H is the shipment source even when the product itself is made by Ubiquiti"; Replit agent memory `.agents/memory/vendor-fulfillment-emails.md` (real B&H shipments use `Tracking #1` with Fdx or OnTrac numbers; delivered mail uses package links).
- **Where:** `server/gmail.ts:1206-1293`, `:1397-1402`, `server/vendor-labels.ts:16-24`.
- **Proof:** existing tests in `gmail.test.ts` (shipped, delivered, OnTrac).

#### TRK-077 Origin Acoustics fulfillment emails
- **What:** Any `@originacoustics.com` sender with "fulfilled" in the subject or "tracking numbers:" in the body. Takes every 12–22 digit number in the tracking section as FedEx, P.O. from "PO # …", name "Origin Acoustics Package", label "Origin Acoustics".
- **Why:** Code comment "Sales fulfillment notices contain one or more FedEx numbers directly in the body"; Replit agent memory `.agents/memory/vendor-fulfillment-emails.md` (a two-number notice once yielded only the first number, and the PO swallowed the order summary).
- **Where:** `server/gmail.ts:581-609`, `:2030-2055`; fixture `server/fixtures/origin-fulfillment-plural.html`.
- **Proof:** existing tests in `gmail.test.ts`.

#### TRK-078 Origin Acoustics invoice PDFs
- **What:** Only from `billing@originacoustics.com` with "Invoice #" or "Cash Sale #" in the subject. Downloads each PDF attachment, reads the text. P.O.: "PO # <value> Sales Order Sales Order", or the text between "Net NN" terms and "Sales O" (fixes split last letters). FedEx numbers: 12, 15 or 20–22 digits (spaces/dashes removed), not 92/94-prefixed 20+ digit USPS numbers, not starting 201/202 (dates); max 15 per invoice. Other Origin mail is not parsed.
- **Why:** Code comment "STRICT MATCHING - ONLY process these specific email formats".
- **Where:** `server/gmail.ts:544-805`, `:2057-2124`.
- **Proof:** unit test with a sample invoice PDF text.

#### TRK-079 Home Depot shipments
- **What:** Sender contains homedepot.com. Uses the HTML part. Job/PO: value after "Job/PO Number" in the same cell or the next one only, cut at the next field label, carrier, date or delivery words, ≤ 79 chars, never an address, URL or "N/A". Item name only from explicit product links (`/p/`), product image alt text (not logos/banners) or Item/Product/Description labels, matched to the right shipment by "Shipment N of M" headings or the nearest tracking number; default "Home Depot Package". A better name replaces "Home Depot Package"/carrier words. Label "Home Depot".
- **Why:** Code comment "Conservative … Do not infer a product from arbitrary text near a tracking number"; Notion SOP: Home Depot store pickup is not ProTrack until a carrier ships.
- **Where:** `server/home-depot-email.ts`, `server/gmail.ts:180-184`, `:1648-1676`.
- **Proof:** existing test `home-depot-email.test.ts`.

#### TRK-080 Snap One shipments (FedEx mail)
- **What:** Any scanned email whose text says "Snap One" or "SnapOne". Package name = "Department number" value; P.O. = "Purchase order number", else "Reference". Label "Snap AV".
- **Why:** Code comment "These come from FedEx tracking updates with 'Snap One' in the personal message"; replit.md auto-labeling. Notion: Partner Store mail has no tracking; only shipped orders belong in ProTrack.
- **Where:** `server/gmail.ts:297-392`, `:1678-1706`.
- **Proof:** unit test with a FedEx/Snap One fixture.

#### TRK-081 ADI Global shipments
- **What:** From `no-reply@adiglobal.com` with "your package is on the way" or "order #" in the subject. P.O. from the subject "PO #: …" (else body "PO Number:"). UPS 1Z numbers from "Tracking Number:" and "UPS #" sections, each with the item name before "Quantity:". Carrier forced to UPS. Label "ADI".
- **Why:** replit.md "ADI Global" auto-labeling.
- **Where:** `server/gmail.ts:394-542`, `:1708-1753`.
- **Proof:** unit test with the ADI sample (attached_assets has PDFs of real mails).

#### TRK-082 Generic carrier numbers
- **What:** From any other matching mail: Amazon TBA numbers; UPS numbers in ups.com links (`tracknum`, `trackingnumber`, `inquiryNumber1`); bare UPS 1Z numbers (trusted); FedEx Express `96` + 20 digits (trusted); FedEx candidates from fedex.com links, "FedEx" within 50 chars, "(FedEx)" labels, links near "FedEx", and any "tracking number: 12–22 digits" (need validation); USPS 94/92 + 18–20 digits or `XX#########US`.
- **Why:** Code comments "1Z pattern is very specific, trust it directly"; "12-15 digit numbers could be phone numbers, order IDs".
- **Where:** `server/gmail.ts:1404-1646`.
- **Proof:** existing test "generic tracking extraction"; unit table per pattern.

#### TRK-083 Validate doubtful numbers with the carrier
- **What:** Candidates marked "needs validation" are checked against UPS (1Z) or FedEx (digits) or both; if no carrier knows the number it is dropped; otherwise the carrier is set from the API that answered.
- **Why:** Code comment "Validate against carrier APIs … Skip invalid tracking numbers".
- **Where:** `server/gmail.ts:2138-2156`, `server/tracking.ts:1030-1088`.
- **Proof:** scan test with fake carriers.

#### TRK-084 Generic item name
- **What:** If no vendor rule named the package, the scanner looks for explicit "Item/Product/Description:" lines, the line above SKU/UPC/MPN/Model/Brand lines, lines in "Items shipped / Shipment details / What's in this package" sections, and links followed by product metadata; keeps up to 5 names (comma-joined) and drops boilerplate, prices, dates and SKUs.
- **Why:** Replit agent memory `.agents/memory/vendor-fulfillment-emails.md`: a Tri-State shipment showed its product beside SKU/brand/price but produced a nameless package; use a vendor-independent fallback instead of one-off parsers.
- **Where:** `server/gmail.ts:1295-1379`, `:1755-1763`.
- **Proof:** existing tests in `gmail.test.ts`.

#### TRK-085 One package per number within a scan
- **What:** If several emails mention the same number in one scan, they merge: most advanced status wins (with its date/subject/ETA), a better name wins, a P.O. is filled if missing (Home Depot values win over non-HD).
- **Why:** Code comment "For Amazon orders, we may get multiple emails - keep the most progressed status".
- **Where:** `server/gmail.ts:2158-2199`.
- **Proof:** unit test.

### Reconciling scan results with packages

#### TRK-086 Create packages found in email (manual scan)
- **What:** New UPS numbers are created even if UPS has no data yet (pending); already delivered UPS/FedEx packages are created archived. FedEx numbers are created with live data if FedEx knows them, else pending. Amazon uses the mapped email status and is archived if first seen as delivered. Others start pending with one "Tracking started from email" event. Each new package gets vendor labels, a push/Slack status message and a "New Package Added – Email Scan" Slack message.
- **Why:** Code comments "trust the 1Z format, create package even if API has no data yet", "Auto-archive if already delivered".
- **Where:** `server/routes.ts:1820-2126`.
- **Proof:** scan test with fixture mailbox and fake carriers/Slack.

#### TRK-087 Create packages found in email (scheduled scan)
- **What:** The background scan creates new packages with the mapped email status only: no carrier lookup at creation, no auto-archive, no events, no new-package Slack message, and only Amazon/Home Depot/Snap AV/Origin/B&H labels (not ADI). The carrier refresh step that follows fills status for non-delivered packages.
- **Why:** Not intended: Replit agent memory `.agents/memory/email-scan-paths.md` says the two paths "do NOT share code" and every rule must be applied to both (the "P.O. always blank" bug came from this). See audit A-TRK-06 and Open questions.
- **Where:** `server/scheduler.ts:190-236`.
- **Proof:** scan test through the scheduler path; same-data comparison with TRK-086 decides which behavior to keep.

#### TRK-088 Update existing packages from email
- **What:** Processed and canceled packages are never changed by a scan. Otherwise: status only moves forward (pending → in transit → out for delivery → delivered; scheduler also respects picked_up), estimated delivery filled if empty (Amazon: replaced), P.O. filled or repaired, name upgraded unless edited by hand.
- **Why:** Code comment "Processed and canceled are user-controlled terminal states"; Replit agent memory `.agents/memory/email-scan-paths.md` (a carrier "delivered" once turned a canceled package back to delivered and it reappeared in Deployed).
- **Where:** `server/routes.ts:2126-2243`, `server/scheduler.ts:236-279`, `server/package-reconciliation.ts`.
- **Proof:** existing test `package-reconciliation.test.ts` plus scan tests.

#### TRK-089 Vendor auto-labels
- **What:** Labels are created on first need with fixed colors: Amazon (#FF9900), Home Depot (#F96302), Snap AV (#0066CC), Origin Acoustics (#00897B), B&H Photo (#D71920), ADI (#1565C0). Origin and B&H labels are also applied to existing packages by name/subject ("Origin Acoustics", "B&H Photo") on every scan.
- **Why:** replit.md "Auto-Labeling by Supplier" (it says "Amazon Shipment" in one place; the code uses "Amazon"). Replit agent memory `.agents/memory/vendor-fulfillment-emails.md`: vendor labels name the shipping source, not the product maker.
- **Where:** `server/routes.ts:1702-1807`, `server/scheduler.ts:136-188`, `server/vendor-labels.ts:1-24`.
- **Proof:** scan test: label names and colors.

#### TRK-090 Vendor label backfill at startup
- **What:** On every server start, Origin Acoustics and B&H labels are added to any package whose name/subject shows the vendor, and UniFi labels are removed from B&H packages. Counts are logged.
- **Why:** Code comment "Remove labels previously inferred from product names".
- **Where:** `server/vendor-labels.ts:26-86`, `server/index.ts:59-65`.
- **Proof:** existing test "vendor labels retain other vendors but no longer auto-label UniFi".

#### TRK-091 Canceled order handling in scans
- **What:** The scan result has a "cancelled orders" list; such packages are set to canceled and not re-created. The list is never filled by the current parser, so in practice only manual cancel exists.
- **Why:** Existing test "a cancellation found in the same scan prevents package recreation".
- **Where:** `server/gmail.ts:1880`, `server/routes.ts:1691-1698`, `:1821-1824`, `server/scheduler.ts:126-132`.
- **Proof:** keep the unit test; see Open questions.

#### TRK-092 Last scan time and audit
- **What:** `lastEmailScan` is saved only after a scan completes; a manual scan writes audit "Email scan found N new package(s)".
- **Why:** replit.md "Last-scan timestamps still represent completed email reconciliation, not merely an attempted scan".
- **Where:** `server/routes.ts:2246-2248`, `server/scheduler.ts:282-284`.
- **Proof:** scan test.

#### TRK-093 Gmail token refresh
- **What:** Expired Gmail access tokens are refreshed with the refresh token before a scan and the new token is saved.
- **Why:** Inferred.
- **Where:** `server/gmail.ts:99-131`, `server/routes.ts:1683-1689`, `server/scheduler.ts:119-124`.
- **Proof:** server test with fake Google.

### Background jobs

#### TRK-094 Automatic scan scheduler
- **What:** Every 60 s the server checks users with scanning on, a Gmail token and a non-manual interval; due users get a background scan. Start-to-start timing, never two scans at once for the same user, overdue scans run at startup, a warning is logged if a scan runs over 5 minutes.
- **Why:** replit.md "Automatic Sync While Away".
- **Where:** `server/scheduler.ts:19-83`, `:371-442`, `server/scheduler-runner.ts`, `server/index.ts:98`.
- **Proof:** existing test `scheduler-runner.test.ts`; in ProTech OS a Vercel Schedule test.

#### TRK-095 Scheduled scan then carrier refresh
- **What:** After each background email scan, every package that is not archived, processed or canceled is refreshed from its carrier (carrier re-detected from the number). Delivered packages only get `lastUpdated` touched. Status changes send notifications.
- **Why:** Code comment "Now refresh all non-archived package statuses from carrier APIs".
- **Where:** `server/scheduler.ts:286-364`.
- **Proof:** scheduler test with fakes.

#### TRK-096 Keep-alive endpoint
- **What:** `GET /api/cron/keepalive?secret=…` (CRON_SECRET or CRON_SECRET_NEXT, constant-time, fails closed) triggers overdue scans and returns counts. Caller IP/agent is logged, never the secret.
- **Why:** Code comment "This prevents the server from sleeping and triggers auto-scans".
- **Where:** `server/routes.ts:119-155`, `server/key-match.ts`.
- **Proof:** existing test `key-match.test.ts`; server test for 401.

#### TRK-097 Opening the app triggers an overdue scan
- **What:** Loading email settings (the dashboard does every 30 s) starts a background scan if the user's scan is overdue.
- **Why:** Code comment "Check if scan is overdue and trigger in background".
- **Where:** `server/routes.ts:2270-2275`.
- **Proof:** server test.

#### TRK-098 Database safety limits
- **What:** Pool of 10, 10 s connect timeout, 30 s statement timeout.
- **Why:** Code comment "Cancel blocked SQL on the server so a scan cannot hold its running lock forever".
- **Where:** `server/db.ts`.
- **Proof:** config check.

### Notifications

#### TRK-099 Slack: out for delivery and delivered
- **What:** When a package becomes out for delivery or delivered (from carrier, email or manual), Slack gets "🚚 Out for Delivery – name" or "✅ Delivered – name" with P.O., tracking, carrier, name, delivery time (Eastern). The same package + status is not sent twice within 30 minutes.
- **Why:** replit.md "Delivery Channel"; code comment "30 minute window to prevent duplicates across scheduler runs". Notion: Gavin is pinged only for real Staples/site receiving.
- **Where:** `server/notifications.ts:33-55`, `server/slack.ts:54-72`, `:127-211`.
- **Proof:** server test with Slack fake (dedupe window).

#### TRK-100 Slack: new package
- **What:** "📦 New Package Added – name" with P.O., tracking, carrier, source (Manual Entry or Email Scan) to the new-packages channel.
- **Why:** replit.md "New Packages Channel".
- **Where:** `server/slack.ts:588-680`; callers `server/routes.ts:471`, `:1903`, `:1990`, `:2116`.
- **Proof:** server test.

#### TRK-101 Slack: processed and picked-up status
- **What:** "Package Processed" (processed channel) when processed; "picked up" message (pickups channel) when status is set to picked_up.
- **Why:** Inferred: separate channels per step.
- **Where:** `server/slack.ts:506-585`, `:683-760`.
- **Proof:** server test.

#### TRK-102 Notification switches
- **What:** Admin toggles on the Settings screen: Slack master on/off, then Out for Delivery, Delivered, Pickup, Photo, Processed and New Package (shown only while the master is on; technicians see them disabled). Each change is audited. The API also accepts an "archive" switch that is not on screen and has no effect (its sender is never called).
- **Why:** Inferred: control channel noise.
- **Where:** `server/routes.ts:2357-2428` (`GET/PATCH /api/settings`), `server/slack.ts:11-52`, `client/src/components/notification-settings.tsx`.
- **Proof:** server test: switch off → no Slack call.

#### TRK-103 Web push messages
- **What:** On a new package or status change, browser push "Package Update: <name> is now in transit / out for delivery / …" goes to the acting user's subscribed devices; expired subscriptions (404/410) are deleted. Endpoints: subscribe, unsubscribe, VAPID public key. Service worker shows the message and opens the app on click.
- **Why:** design_guidelines.md "Notification Permission Prompt".
- **Where:** `server/notifications.ts:57-111`, `server/routes.ts:2309-2355`, `client/public/sw.js`, `client/src/hooks/use-push-notifications.ts` (hook not used by any screen).
- **Proof:** server test with web-push fake. See Open questions (feature looks unfinished).

### Settings and audit

#### TRK-104 Settings page by role
- **What:** Admins see Email Integration, Amazon Orders, Notifications, Package Processing, User Management, MCP Integration and Labels; technicians see Labels only.
- **Why:** replit.md roles.
- **Where:** `client/src/pages/settings.tsx:47-110`.
- **Proof:** role browser test.

#### TRK-105 Amazon Orders card
- **Status:** Removed (Ben, Dec 14 2026: cut list A4). An information card only; the Email Integration card above it already says whether Gmail is connected.
- **What:** Information card: "Amazon orders are tracked via email notifications", shows whether Gmail is connected.
- **Why:** replit.md "Amazon Order Tracking (Email-Based)".
- **Where:** `client/src/components/amazon-connection-card.tsx`.
- **Proof:** screenshot comparison.

#### TRK-106 Amazon cookie sync (backend only)
- **What:** Admin can save Amazon session cookies (checked against Amazon), disconnect, see status; any user can trigger a sync that scrapes "Your Orders" (last 30 days) and creates packages. No screen calls these.
- **Why:** Inferred: older approach replaced by email parsing.
- **Where:** `server/routes.ts:2430-2511`, `server/amazon.ts`.
- **Proof:** only if kept (see Open questions).

#### TRK-107 Audit log
- **What:** Every package, label, photo, email and settings action writes who, what, entity, details and IP. Admin page filters by action group, user, date range and free text, shows up to 500 rows grouped by day with readable summaries. Server limit 1–1000 (default 200); user names joined in one lookup.
- **Why:** Inferred: who changed what (bots and techs share the data).
- **Where:** `server/routes.ts:42-63`, `:273-319` (`GET /api/admin/audit-logs`), `server/storage.ts:542-580`, `client/src/pages/audit-logs.tsx`.
- **Proof:** server test of filters; browser test of grouping.

### External API for ProTech Projects

#### TRK-108 Package lookup by P.O.
- **What:** `GET /api/external/packages` with header `X-API-Key`; optional `?po=` does a case-insensitive "contains" match on P.O. Returns `{ packages, total }` with id, tracking, carrier, name, P.O., status, estimated/actual delivery, current location, processed location, archived flag, label names, created, last updated. Caller IP/agent logged.
- **Why:** replit.md "External API (Public Endpoint)"; ProTech Projects shows incoming shipments per project (plan §3 step 9).
- **Where:** `server/routes.ts:2518-2565`.
- **Proof:** server test: no key/wrong key → 401; `po` filter works; field list matches.

#### TRK-109 Two-slot API keys
- **What:** Both the external API and keep-alive accept a current and a next key so keys can be rotated; empty slots never match; all slots compared in constant time.
- **Why:** Code comment in `key-match.ts`; replit.md "old key slots, intentionally left empty".
- **Where:** `server/key-match.ts`.
- **Proof:** existing test `key-match.test.ts`.

### MCP for bots

#### TRK-110 MCP endpoint
- **What:** `POST /mcp`, Streamable HTTP, stateless, JSON responses. GET/DELETE → 405. Only the app's own hosts; no query string; cross-origin browsers refused; 180 requests/min per IP; bodies that look like credentials (bearer tokens, password/cookie fields) refused.
- **Why:** docs/mcp.md "Connection" and "Explicit security boundaries".
- **Where:** `server/mcp.ts`.
- **Proof:** existing test `mcp.test.ts` (405, host, origin).

#### TRK-111 MCP credentials screen (admin)
- **What:** Admin creates a credential (name, scopes read/write/admin, optional expiry), sees the full token once, lists credentials (prefix, scopes, last used, expiry, revoked), revokes one, and sees recent MCP activity. Same-origin and JSON required; 30 requests/min per admin.
- **Why:** docs/mcp.md "Connection".
- **Where:** `server/admin-services.ts:39-111` (`GET/POST /api/admin/mcp/tokens`, `DELETE /api/admin/mcp/tokens/:id`, `GET /api/admin/mcp/activity`), `client/src/components/mcp-settings.tsx`.
- **Proof:** existing opt-in test `mcp.database.test.ts`.

#### TRK-112 MCP authentication and scopes
- **What:** `Bearer ptmcp_<64 hex>`; stored as SHA-256 hash; must be unexpired, unrevoked and its issuer still an admin; checked again on every tool call. Scopes are exact (admin does not imply read/write). 120 calls/min per credential, counted in the database.
- **Why:** docs/mcp.md.
- **Where:** `server/mcp-security.ts`, `server/admin-services.ts:17-33`, `server/mcp-tools.ts:139-157`.
- **Proof:** existing tests in `mcp.test.ts`.

#### TRK-113 MCP privacy
- **What:** Activity stores only tool name and outcome. Outputs drop keys like token, cookie, session, emailSubject, amazonTrackingUrl, photos and redact URLs/secrets in text. Console logs during MCP calls are replaced by a fixed line.
- **Why:** docs/mcp.md "Activity stores only …".
- **Where:** `server/mcp-security.ts:34-49`, `server/mcp-logging.ts`.
- **Proof:** existing test "recursive redaction".

#### TRK-114 MCP business guards
- **What:** Process needs a real location and a photo when the setting is on; pick-up needs a photo; completed or canceled packages must be restored before reactivation; deletes need `confirmId` = id; photo deletion cannot remove the last required photo; user deletion refused if the user owns packages or labels; no self-demotion, no last-admin removal; email scan 5-minute cooldown per admin.
- **Why:** docs/mcp.md; Notion Rule 71 "Never auto-process ProTrack packages … unless Ben explicitly names that package" (bot-side rule, not enforced by the app).
- **Where:** `server/mcp-operations.ts:43-91`, `:156-339`.
- **Proof:** existing test "business photo/location/self/last-admin guards".

### Look and feel

#### TRK-115 Theme
- **What:** Light, dark or system theme toggle (saved as `packtrack-theme`). Inter and Manrope fonts, ProTrack sky-blue logo tile. ProTech OS: the toggle and logo tile were removed (D-41); the shell's theme switch applies.
- **Status:** Changed (D-45 redesign): Design-system tokens and system font, light and dark; no colours of ProTrack's own (labels keep the colour a person picked as a small dot).
- **Why:** replit.md "Styling"; design_guidelines.md.
- **Where:** `client/src/components/theme-provider.tsx`, `theme-toggle.tsx`, `client/src/index.css`.
- **Proof:** screenshot comparison in both themes.

#### TRK-116 Eastern time everywhere
- **What:** All dates and times shown in America/New_York (sync time, ETAs, events, Slack times).
- **Why:** Inferred: ProTech is in Philadelphia.
- **Where:** `client/src/lib/date-utils.ts:4`, `server/routes.ts` (`formatInTimeZone`), `server/slack.ts`.
- **Proof:** unit test of formatters.

#### TRK-117 Phone-friendly app
- **What:** Mobile layout (full-screen detail sheet, cards only), app icons and a service worker so it can be added to the home screen.
- **Status:** Changed (D-45 redesign): Phone first on the shell's tab bar: rows, a full-screen package, bottom sheets, the + button.
- **Why:** design_guidelines.md "Mobile-First Considerations".
- **Where:** `client/index.html`, `client/public/*`, `client/src/hooks/use-mobile.tsx`.
- **Proof:** phone-width screenshots.

### Returns going back to vendors (ProTech OS, Ben Dec 13)

Ben: "add a returns section to the package tracker as a place for the returns to be tracked instead of going into the main receiving feed." Built with Purchasing's "Request a return" (docs/features/purchasing.md PUR-130..PUR-147). Server tests in `tests/server/purchasing-returns.test.ts`, browser tests in `tests/e2e/returns.spec.ts` (desktop and phone).

#### TRK-118 Return packages
- **What:** `packages.is_return` (migration `0042_returns_requests`, default false: every existing package stays a delivery) marks a package going back to a vendor. Purchasing makes one when a return is marked dropped off / shipped with a tracking number, or when GrokBot (Remy) reports a carrier and tracking number with the label: search by tracking number first (one package per number), named after the item only, the vendor as the delivery location, the RMA (else the PO name) in the P.O. field. The purchase return links it (`purchasing.returns.package_id`).
- **Why:** Ben, Dec 13.
- **Where:** `shared/schema/protrack.ts`, `server/purchasing/returns.ts` `ensureReturnPackage`.
- **Proof:** server test "a base64 label moves the return to Label ready…"; browser test "type an item, request a return…".

#### TRK-119 Returns tab
- **What:** ProTrack → **Returns** (`/protrack/returns`, next to Packages and Received photos): each return package with the item, vendor, RMA, carrier and tracking number, where the carrier has it (Label created → In transit → Delivered to vendor, or Carrier problem), days since drop-off, and the purchase return's status ("Sent back", "Waiting for refund", "Refunded"…). Never an amount. Tapping one opens the purchase return for people with Purchasing view; for others, or for a package marked as a return by hand, it opens the package. Phone-friendly (one column, full-width rows).
- **Status:** Changed (D-45 redesign): Rows in the design system: the item, then vendor · RMA · carrier and number, then the refund status and days since drop-off, with the carrier step as the one badge; the same Active / Processed / Returns switch as Packages; a design-system empty state.
- **Why:** Ben, Dec 13.
- **Where:** `GET /api/protrack/packages/returns` (`server/protrack/routes.ts`), `client/src/pages/protrack-app/pages/returns.tsx`, `ProtrackApp.tsx`.
- **Proof:** server test (the tab lists it; a technician gets no link and no amounts); browser test (desktop and phone), `mobile.spec.ts`.

#### TRK-120 Kept out of receiving
- **What:** Return packages are left out of the receiving feed: the package list, Active list, Processed list and the Active/Processed/Canceled counts (`storage.getPackages`, `getActivePackages`, `getProcessedPackagesPage`, `getPackageStatusCounts`), Today's packages due and carrier problems (`server/today/sources.ts`), the "out for delivery" and "delivered" notifications, the Projects module's P.O. lookup, and the bot's `protrack_list_packages`. So nothing asks anyone to check them in, stage them or photograph them as received.
- **Why:** "instead of going into the main receiving feed".
- **Where:** `server/protrack/storage.ts`, `notify.ts`, `tools.ts`, `server/today/sources.ts`.
- **Proof:** server tests "a base64 label…" and "a person marks it dropped off…" (not in lists or counts, no delivery notification); browser test (not on Packages).

#### TRK-121 Followed until the vendor has it
- **What:** The carrier refresh (Refresh all and the background job) still follows return packages (`getPackages({ includeReturns: true })`). When one becomes Delivered (carrier or a person), the purchase return becomes "Waiting for refund" with the delivery time, once.
- **Why:** Ben's brief: "a delivered event on a return updates the return to delivered to vendor, waiting for refund".
- **Where:** `storage.updatePackage` → `onReturnPackageDelivered` → `server/purchasing/returns.ts` `returnPackageDelivered`.
- **Proof:** server test "a person marks it dropped off…".

#### TRK-122 "This is a return" by hand
- **What:** In a package's detail, **This is a return** (ProTrack edit) moves it to the Returns tab; **Not a return: back to Packages** moves it back. Audited.
- **Status:** Changed (D-45 redesign): In the package's "…" menu.
- **Why:** Packages already in ProTrack (an Amazon return label scanned from email) can be moved.
- **Where:** `POST /api/protrack/packages/:id/return`, `package-detail.tsx` (`button-toggle-return`).
- **Proof:** server test "a package marked as a return by hand…".

## MCP tools

All 35 tools, exact names (`server/mcp-tools.ts:83-119`, logic in `server/mcp-operations.ts`).

| Tool name | Scope (read/write) | What it does | Where |
| --- | --- | --- | --- |
| `get_app_overview` | read | Describes ProTrack, permissions and what is excluded | `mcp-operations.ts:122` |
| `list_features` | read | Short feature list | `:128` |
| `get_data_model` | read | Entities and relations (no auth records) | `:129` |
| `list_packages` | read | Page of packages (limit 1–50, offset), filter by status, archived, search name/tracking | `:136` |
| `get_package` | read | One package + labels, photo count only | `:143` |
| `list_tracking_events` | read | Page of a package's events | `:144` |
| `list_unassigned_photos` | read | Page of unassigned photo ids, uploader, date (no URLs) | `:150` |
| `list_package_photos` | read | Opaque SHA-256 references for a package's photos (max 100) | `:155` |
| `delete_package_photo` | write | Detach one photo by reference (confirmId); refuses last required photo | `:159` |
| `assign_unassigned_photo` | write | Move an unassigned photo onto a package (transaction, audited) | `:174` |
| `delete_unassigned_photo` | write | Delete an unassigned photo record (confirmId); file kept | `:189` |
| `create_package` | write | Create package as the issuing admin, fetch tracking, notify | `:196` |
| `update_package` | write | Edit name, description, tracking, carrier, P.O., delivery location | `:205` |
| `set_package_status` | write | Change status with lifecycle/photo/location guards | `:216` |
| `process_package` | write | Process to a location (photo rule applies) | `:217` |
| `archive_package` | write | Mark picked up/archived (photo required) | `:218` |
| `restore_package` | write | Bring back archived/processed/picked-up/canceled (default pending or delivered) | `:219` |
| `delete_package` | write | Delete a package (confirmId) | `:224` |
| `refresh_tracking` | write | Carrier refresh, never touches completed/canceled/archived | `:227` |
| `scan_email` | write | Start the issuing admin's email scan (5-min cooldown), returns "accepted" | `:230` |
| `list_labels` | read | Page of labels | `:248` |
| `create_label` | write | Create a label | `:249` |
| `update_label` | write | Rename/recolor a label | `:253` |
| `delete_label` | write | Delete a label (confirmId) | `:254` |
| `assign_label` | write | Add a label to a package | `:262` |
| `unassign_label` | write | Remove a label from a package | `:263` |
| `get_settings` | read | Notification/photo settings and the admin's scan settings | `:271` |
| `update_settings` | admin | Change notification/photo switches | `:278` |
| `update_email_settings` | admin | Change the admin's scan on/off and interval | `:282` |
| `list_users` | admin | Page of users: id, email, names, role | `:286` |
| `list_audit_logs` | admin | Page of audit metadata (no details/IP), filter by entity | `:287` |
| `get_connection_status` | admin | Stored Gmail/Amazon connection flags and scan times for a user | `:295` |
| `update_user` | admin | Change first/last name | `:305` |
| `set_user_role` | admin | Change role (no self-demotion, no last admin) | `:310` |
| `delete_user` | admin | Delete user only if they own no packages/labels | `:311` |

## Open questions for Ben

1. **Photo requirement for processing.** The setting exists and MCP enforces it (1 photo), but the web app and REST routes never check it, so techs can process without a photo even when it is on. The Settings card says "Packages need at least 2 photos to be processed" and the bulk-process toast says "take at least 2 photos". Should ProTech OS enforce it in the app too, and is the rule 1 photo or 2?
2. **Two different email-import behaviors.** A scan started from the app (TRK-086) checks UPS/FedEx at once, auto-archives delivered packages, adds events, ADI labels and a "New Package Added" Slack message. The 15-minute background scan (TRK-087) does none of these. Which one is the intended behavior for the new scheduled job?
3. **Hosting of the scheduler.** replit.md says ProTrack must run on a Reserved VM so the timer keeps running, but `.replit` deploys to `cloudrun` (autoscale). Is the keep-alive cron still pinging it today, and is the live app actually scanning every 15 minutes?
4. **Gmail access.** replit.md and `.replit` say "Replit Gmail connector", but the code uses ProTech's own Google OAuth client (`GOOGLE_CLIENT_ID`) and stores tokens on the admin's user row. Which Google account is connected now (only that admin's mailbox is scanned)?
5. **replit.md vs code on Amazon.** replit.md lists 5 Amazon senders (incl. `ship-confirm@` and `delivery@`) and an "Amazon Shipment" label; the code uses 3 senders and the label "Amazon". Keep the code's behavior?
6. **Canceled-order detection.** The scanner has a "cancelled orders" path (and a test), but nothing fills it, so canceled Amazon orders are never detected from email. Build it, or drop the dead path?
7. **Amazon cookie scraping and web push** have server code but no screen uses them (TRK-103, TRK-106). Drop both in ProTech OS?
8. **Bulk "mark picked up"** (`/api/packages/bulk-archive`) exists but the dashboard has no button for it. Keep as an API only?
9. **Deleting a user** from Settings also deletes every package, label and audit row that user created (DB cascade). MCP refuses this. Should the app refuse it too (recommended)?
10. **Naming and delivery-location rules** (Notion: name = item only; P.O. = client/company/"Business Expenses"; delivery location "Staples" or "{FirstName}'s House"; carrier packages only) are bot rules today. Should ProTech OS validate or suggest them in the form?
11. **Storage location presets** are Locker, On-Site, Van, Ben's House; delivery-location presets are Staples, On Site, Ben's House. Keep both lists as they are?
12. **Photo privacy.** Photos are served without login so Slack can show them. In ProTech OS (private Blob), should Slack get signed expiring links instead?
   - **Ben, 2026-12-09:** Slack is dropped in every module; package messages become in-app and phone notifications (D-16). Photos stay private behind login.


## ProTech OS status

Lives at `/protrack`. Client: `client/src/pages/protrack-app/` (the app's own pages and components, with their own
QueryClient that sends the app's `/api/...` paths to `/api/protrack/...`). Server: `server/protrack/`, where the app's
Express 4 routes run in a sub-app behind ProTech OS sign-in and the ProTrack level (`server/protrack/index.ts`, the same
bridge as Projects, Inventory and Timeclock). Tables: pg schema `protrack` (`shared/schema/protrack.ts`, with the app's
table and column names; migration `0018_protrack.sql`). Eastern-time helpers: `shared/protrack/eastern.ts`.

Tests:
- "app": the app's own server tests, ported to vitest (`tests/server/protrack/gmail.test.ts`, `home-depot-email.test.ts`,
  `key-match.test.ts`, `request-timeout.test.ts`, `package-reconciliation.test.ts`, `gmail-transport.test.ts`,
  `mcp.test.ts`, `unifi-removal.test.ts`; each file's header says what changed). `scheduler-runner.test.ts` now runs
  against the database lock (module "One scan service…"); `mcp.database.test.ts` (ptmcp_ credentials) is dropped.
- "rules": `tests/server/protrack/parsing.test.ts` (carriers, email rules, links, Eastern time).
- "module": `tests/server/protrack-module.test.ts`.
- "browser": `tests/e2e/protrack.spec.ts`, desktop and phone.
No test reaches an outside host: Google is a fake (`setGoogleFetch`), carriers answer from stubbed `fetch`, and the
module tests refuse every request that is not to 127.0.0.1.

### Roles

| ProTech OS ProTrack level | Acts in the app as | Built-in roles at this level |
| --- | --- | --- |
| manage | admin: Gmail connection, scan schedule, notification and photo settings, activity log, the bots' admin tools | Admin |
| edit | the app's normal user (technician): add, edit, photograph, process, label, delete, sync | Project Manager, Technician |
| view | looks only (GET requests) | Virtual Assistant |

### Changed to fit ProTech OS

| Area | In ProTech OS |
| --- | --- |
| TRK-001–004, 008 login, sign-up, seeded admin, sessions, user admin (D-07, A-TRK-01/02/15) | ProTech OS login and Admin → Users. No login, register, logout, seed or user-admin routes. A ProTech OS person is linked to the app's user row on first use (matched by email, ignoring case) or a row is made; the row keeps the scan settings and Gmail connection. ProTrack's own "Sign Out" was removed (D-41): the ProTech OS shell signs out. |
| Module chrome and labels (D-41) | The header shows a plain "ProTrack" title (no logo tile, theme toggle or avatar). The avatar menu is a neutral "ProTrack menu" button with Settings and, for admins, Activity Log. The "Welcome back" greeting is a "Packages" heading ("Incoming packages from vendor and carrier emails"). "Deployed" is shown as "Active" on tabs, buttons and chips (renamed, D-41; the API's `deployed` count keeps its name). Desktop opens in the compact list unless the card grid was chosen before (TRK-015). |
| TRK-005 roles | From the ProTrack level (table above), checked on the server for every request. |
| A-TRK-04 user deletion (Q9) | No row is cascade-deleted with a user any more: the database refuses to delete a user who still owns packages, labels, photos or audit rows (`ON DELETE RESTRICT`); "processed by" is cleared instead. |
| TRK-099–103 Slack and web push (D-16, Q12) | ProTech OS notifications with phone push, same triggers, titles and fields, sent to everyone with ProTrack access. The 30-minute "send once" window is kept, in the database. The Settings switches (stored in the `slack_*` columns) now control these notifications and are labelled "Notifications". Pickup and photo messages say how many photos there are; photos are never sent out. The app's unused web push (no screen subscribed) is replaced by ProTech OS push. |
| TRK-043, 048 photos (A-TRK-03, Q12) | Private ProTech OS storage (Vercel Blob) under `protrack/objects/uploads/<id>`, with the app's `/objects/uploads/<id>` paths kept in the rows. Upload address and photos both need sign-in and the ProTrack level (edit to upload, view to see). Only photos are accepted (checked by the file's first bytes); a photo over about 4 MB is scaled down in the browser first (Vercel's request limit). |
| TRK-061–065 Gmail (Q4) | ProTech's own Google OAuth client (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`), scopes `gmail.readonly` and `userinfo.email` only, redirect `<APP_URL>/api/protrack/gmail/callback`. The one-time state lives in Postgres (5 minutes). Tokens are sealed with `DATA_ENCRYPTION_KEY` (connecting needs it). Google is called over REST through the app's own transport (30 s deadline, no retries, 50 MB cap), with the same three reads (list, get, attachment). A non-GET request to the Gmail API is refused unless `OUTBOUND_ENABLED=true`; the app makes none. Without a connected mailbox the card says "Gmail Not Connected", Scan now answers "Gmail not connected" and the job skips. |
| TRK-065 scan time limit | 4.5 minutes instead of 10 (a Vercel function stops at 5). A scan cut short saves nothing and the next run starts over, as before. |
| TRK-086/087 two import behaviours (A-TRK-06, Q2) | One reconciliation service for Scan now, the dashboard sync, the scheduled job and the bot. New packages are made as the app's Scan now made them (UPS/FedEx checked at once, delivered ones archived, events, the ADI label, a "New Package Added" notification). Existing packages get every update either path made, including the background path's forward-only email status for non-Amazon packages (respecting picked up). |
| TRK-094–097 timers and keep-alive (A-TRK-07/10/11/15) | Job `protrack-email-checks` every minute (Vercel cron with the ProTech OS cron secret in a header). One database lease per mailbox (`protrack.scan_state`), so Scan now, the job and the bot never scan the same mailbox at once (Scan now answers 409 while one runs); start-to-start cadence. The keep-alive URL is gone. Opening the dashboard with an overdue scan, and the bot's `scan_email`, ask the job for a scan; it starts within a minute. |
| TRK-098 database limits | ProTech OS's pool. The scan lock is a lease, so a stuck statement cannot hold it for ever. |
| A-TRK-05 request bodies | Package, label and received-photo edits accept only the fields the screens edit; owner, status, photos and dates are ignored (status goes through `/status`, photos through the photo routes). |
| A-TRK-07/17 duplicates and indexes | One package per tracking number (blank numbers excepted) and one label link per package, enforced by unique indexes; creating a package that already exists returns it. Indexes on status, archived, created, events by package, labels by label, photos by date. Phase 6 must check the copied data for duplicate tracking numbers first. |
| A-TRK-08 photo rule (Q1) | One check for the screens, the API and the bots: processing needs a photo while "Require photos for processing" is on, and "picked up" needs a photo. The rule is 1 photo (the bots' rule); the card and toasts that said 2 now say 1. Bulk process skips packages without a photo and lists them. |
| A-TRK-09 refresh | Refreshing an archived or picked-up package leaves it alone (like refresh-all and the bots). |
| A-TRK-12/20 unused code (Q7, Q8) | Not carried over: Amazon cookie sync and its routes (it would contact Amazon), web push subscribe routes, the bulk "mark picked up" route (TRK-039; no screen used it), the simulated-tracking and Amazon-page helpers, Replit OIDC, ObjectUploader and pull-to-refresh, the unused Slack "archive" sender. The Amazon/UniFi user columns and the `unifi_automation`, `sessions`, `mcp_*` and `push_subscriptions` tables are not in the schema. |
| A-TRK-13 logs | The scanner and carrier lookups log no senders, subjects, body text or carrier responses; warnings keep only their first line. |
| A-TRK-18 CSV | Quotes inside cells are doubled and cells starting with `=`, `+`, `-` or `@` are prefixed with `'`. |
| A-TRK-19 401 | Goes to the ProTech OS sign-in page. |
| A-TRK-21 permissions | Mapped onto the ProTrack levels: edit may delete packages, labels and photos as the app's technicians could (a default for Ben); view cannot change anything. |
| A-TRK-23 photo writes | Adding and removing a photo are single statements; linking a received photo is one locked transaction and is now audited ("Photo linked from received photos"). |
| TRK-024 delivery map | Removed (Ben, Dec 14 2026: cut list A4). It was shown only when events had coordinates, and no carrier gives them. |
| TRK-105 Amazon Orders card | Removed (Ben, Dec 14 2026: cut list A4). Settings keeps Email Integration, Notifications, Package Processing and Labels. The unused `theme-toggle.tsx` copy was deleted too (cut list A9). |
| TRK-108/109 external API | Only the Projects module calls it, over ProTrack's private 127.0.0.1 server with a per-process key (`server/protrack/projects-link.ts`); it is not reachable from outside. One joined label query instead of one per package. |
| Projects ↔ ProTrack (PRJ-089–094) | Projects' package sync calls that private address instead of `protechtracker.replit.app` (`setTrackerEndpoint` in `server/projects/package-sync.ts`). The Projects "Track" button opens `/protrack`. Package sync stays off by default; switched on, opening a project, the truck button, `projects_sync_packages` and the new job `projects-package-sync` (every 30 minutes, the app's timer) all work. |
| TRK-110–114 MCP | The one ProTech OS endpoint: tools `protrack_<name>` with the app's names, inputs, guards and redaction. ProTech OS bot tokens (`protrack:read` / `protrack:write`) replace ptmcp_ credentials; the app's admin-scope tools also need ProTrack manage. User-admin tools are dropped. Unknown extra arguments are dropped instead of refused. |
| TRK-115/117 look | ProTech OS theme, fonts, light/dark switch and home-screen install. The Slack and Google logos are drawn locally (no icon package). Since the D-45 redesign the app's cards, tabs, sheet and phone bottom bar are replaced by the design system (next section). |

### D-45 redesign (Ben, Dec 14 2026)

Packages, a package, Returns and Received photos were rebuilt phone first on the approved design system
(docs/design-system/, `client/src/components/ds`); data, API and behaviour are unchanged (no server change). Each
feature above that changed says "Changed (D-45 redesign)". In short:

| Before | Now |
| --- | --- |
| Module tab strip (Packages, Returns, Received photos, Settings menu) | Active / Processed / Returns under the title of Packages and Returns; the "ProTrack menu" ("…") has Received photos, Settings, Activity log and Export CSV; Settings, the activity log and Received photos have a "Packages" back link |
| Five stat cards | Three headline numbers that filter: Arriving today, In transit, Problems |
| Status tabs; carrier and label dropdowns | Filter sheet (status, carrier, label chips) |
| Cards (phone) / compact list (desktop) and the grid/list toggle | One row design in groups; desktop rows add columns and an inline Process |
| Pencils, copy buttons, status, label and location pickers in cards and rows | Only on the package's own screen |
| Detail sheet (phone) / modal (desktop) | The package's own screen: full screen on phones (back gesture closes it), a dialog on desktop; one state-dependent primary action and "…"; bands |
| Floating Active/Processed/camera pill and its Process / Delete for the open package | + button (Take photo); Processed on the switch; Process and Delete in the package |
| Long-press to select; select-all toolbar on desktop | Select in the header, action bar (Process / Mark active, Add label, Delete, Cancel) |
| `confirm()` and `prompt()` boxes | Confirm and choice sheets that say what is lost |

Screens before and after: `docs/design-system/screens/packages-before-*.png` and `packages-after-*.png`
(`tests/e2e/packages-screens.spec.ts`, `PKG_SHOTS=after`).

### Defaults for open questions (Ben did not answer)

1 (photo rule): enforced everywhere, 1 photo (A-TRK-08). 2: one service, see A-TRK-06 above. 3: replaced by the job.
4: whichever admin connects Gmail in ProTrack Settings; only that mailbox is scanned (per-user, as in the app). 5: the
code's 3 Amazon senders and the "Amazon" label. 6: the dead "cancelled orders" path is kept as-is (never filled). 7:
Amazon cookie sync and web push dropped (unreachable; Amazon would be contacted). 8: dropped with A-TRK-12. 9: refused
by the database (A-TRK-04). 10: no validation added. 11: both preset lists kept.

### Bugs in the Replit app, ported as they are

- After "Connect Gmail" Google returns to the dashboard (`/protrack?gmail_connected=true`), but only the Settings card
  reads that flag, so the "connected" toast never shows.
- The Projects "Track" button adds `?search=<tracking>`, which ProTrack never reads.
- The card's label picker renames an unnamed package to "<Label> Package" and marks it hand-edited, while the label
  manager's rename does not mark it, so later emails can rename one but not the other.
- A full page of `protrack_list_packages` always offers a next offset, even when nothing follows.

**Phase 6 (data move):** `server/datamove/copiers/protrack.ts` (tests `tests/server/datamove/protrack.test.ts`) copies
every table with its ids: users, packages, tracking events, labels, package labels, received photos (the rows; the
image files come from the export bundle), the activity log and the settings row. User rows are linked to the ProTech OS
person with the same email (`core_user_id`); one with no match is still copied and links when that person first opens
ProTrack. Not copied: password hashes, the Gmail connection (tokens, expiry and mailbox: an admin reconnects Gmail),
Amazon and UniFi cookies and switches, profile pictures, and the `sessions`, `mcp_credentials`, `mcp_activity`,
`push_subscriptions` and `unifi_automation` tables. Duplicate tracking numbers (A-TRK-07): the oldest package with the
number is copied, each later one is reported as rejected (a failed check for Ben) with its events and label links
skipped; a repeated package/label link is copied once. A row ProTech OS already made (someone opened ProTrack before the
copy) is never overwritten: the app's row is reported as a conflict.

### Feature → test map

| Feature | Test |
| --- | --- |
| TRK-001 Login (changed: ProTech OS) | module: maps ProTech OS levels… (401 signed out); the app's login, sign-up … routes are gone; `tests/server/auth.test.ts` |
| TRK-002 Self-registration (removed, D-07) | module: the app's login, sign-up … routes are gone |
| TRK-003 Seeded admin (removed, A-TRK-01) | module: the app's login, sign-up … routes are gone |
| TRK-004 Sessions and logout (changed) | browser: settings and the activity log by role (ProTrack's menu has no Sign Out, D-41); `tests/server/auth.test.ts` |
| TRK-005 Two roles | module: maps ProTech OS levels: manage → admin, edit → technician, view → reads only, none → refused |
| TRK-006 Current user without secrets | module: links a row copied from the Replit app by email; the current user carries no tokens |
| TRK-007 User name by id | module: TRK-007 |
| TRK-008 User management (changed: ProTech OS Admin → Users) | module: routes are gone; A-TRK-04 a user who owns packages cannot be deleted; `tests/server/access.test.ts` |
| TRK-009 Shared list | module: TRK-009/010/011; browser: a technician adds a package…; a virtual assistant can look… |
| TRK-010 Status tabs and counts | module: TRK-009/010/011; browser: photos are private… (Processed tab) |
| TRK-011 Processed paging | module: TRK-009/010/011 |
| TRK-012 Search and filters (changed: D-45) | browser: a technician adds a package by hand, finds it by P.O.… (clear filter); dashboard… (filter sheet, headline number filter) |
| TRK-013 Deployed sort order (changed: D-45 groups) | browser: dashboard: grouped order, headline numbers, filters, sync, select, bulk label and bulk delete |
| TRK-014 Stats cards (changed: D-45 headline numbers) | browser: dashboard… (Active count, Problems and In transit numbers, Problems filter) |
| TRK-015 Grid or list view (changed: D-45 one row design) | browser: dashboard… (no grid toggle or cards); a technician adds a package… (row content, nothing edited in a row) |
| TRK-016 Sync button (changed: D-45 Check now) | browser: dashboard… (scan, then refresh-all, in order) |
| TRK-017 Select mode and bulk actions (changed: D-45 Select + action bar) | browser: dashboard… (Select, a tap selects, select all, bulk label, bulk delete); photos are private… (Mark active on Processed); module: TRK-031, TRK-035, TRK-033/040/041 (bulk restore) |
| TRK-018 CSV export (A-TRK-18; changed: D-45 menu) | browser: CSV export escapes quotes and formula starts (desktop and phone) |
| TRK-019 Carrier links | rules: TRK-019 |
| TRK-020 Amazon order link | module: TRK-020 |
| TRK-021 Empty and loading states (changed: D-45) | browser: a technician adds a package… (filtered to nothing, Clear filter); screenshots `packages-after-*` |
| TRK-022 Phone bottom bar and gestures (changed: D-45 + button) | browser (phone): the + button photographs a box into Received photos; the floating pill is gone; dashboard… (no floating bar) |
| TRK-023 Add a package | module: TRK-023; browser: a technician adds a package… |
| TRK-024 Detail sheet (changed: no map, cut list A4; D-45 own screen) | browser: a technician adds a package… (own screen, first event on the timeline, ?package= and back, Mark received → Add photo) |
| TRK-025 Rename and lock (changed: D-45) | module: TRK-025…030; TRK-063/086/089 (hand-edited name kept by a scan); browser: a technician adds a package… (rename on the package locks it) |
| TRK-026 Edit tracking number | module: TRK-025…030 |
| TRK-027 Edit P.O. (changed: D-45) | module: TRK-025…030; the private lookup … filters by P.O.; browser: a technician adds a package… |
| TRK-028 Delivery location (changed: D-45) | module: TRK-025…030; browser: a technician adds a package… (Ship to → Staples) |
| TRK-029 Notes | module: TRK-025…030 |
| TRK-030 Field-level audit | module: TRK-025…030 |
| TRK-031 Delete | module: TRK-031; browser: dashboard… |
| TRK-032 Label renames package (changed: D-45) | browser: labels: add one on a package…; dashboard… (bulk label does not rename) |
| TRK-033 Manual status | module: TRK-033/040/041 |
| TRK-034 Process into a location (changed: D-45 sheet) | module: processing needs a location and…; browser: photos are private… (Add photo, then Process, Locker, processed by) |
| TRK-035 Bulk process | module: TRK-035 |
| TRK-036 Move processed package | module: processing needs a location and… (Storage location changed to Van) |
| TRK-037 Photo before pick-up | module: TRK-037/038 |
| TRK-038 Pick-up message | module: TRK-037/038 |
| TRK-039 Bulk pick up (dropped, A-TRK-12) | module: routes are gone (`/packages/bulk-archive` 404) |
| TRK-040 Restore | module: TRK-033/040/041 |
| TRK-041 Cancel and restore (changed: D-45) | module: TRK-033/040/041; TRK-063/086/089 (canceled unchanged by a scan); browser: a canceled order leaves Active… |
| TRK-042 Photo setting | module: processing needs a location and… (A-TRK-08); app: mcp business guards |
| TRK-043 Upload to storage (changed) | module: upload, serve to signed-in people only…; browser: photos are private… |
| TRK-044 Camera capture (changed: D-45) | browser: photos are private… ("Photo saved" sheet with Process) |
| TRK-045 Remove a photo | module: two uploads at once keep both photos; remove one… |
| TRK-046 Photo message | module: upload, serve… (Package Photo Added) |
| TRK-047 Photos page (changed: D-45) | browser: the received-photos page… (link sheet with search); the + button photographs a box…; module: TRK-047 |
| TRK-048 Serve photos (changed: behind login) | module: upload, serve to signed-in people only… (401 signed out) |
| TRK-049 Full-size viewer | browser: the received-photos page… (enlarged photo loads) |
| TRK-050 Shared labels | module: shared labels…; browser: labels… |
| TRK-051 Tag packages | module: shared labels…; browser: labels… |
| TRK-052 Carrier detection | rules: TRK-052 |
| TRK-053 FedEx | rules: TRK-053; TRK-083 |
| TRK-054 UPS | rules: TRK-054; module: TRK-058/059 |
| TRK-055 USPS | rules: TRK-055 |
| TRK-056 Amazon no live tracking | rules: TRK-056/057 |
| TRK-057 No fake data | rules: TRK-056/057; module: TRK-023 (first event without keys) |
| TRK-058 Refresh one | module: TRK-058/059 (A-TRK-09) |
| TRK-059 Refresh all | module: TRK-058/059 |
| TRK-060 Network deadlines | app: request-timeout |
| TRK-061 Connect Gmail (changed) | module: connect: read-only scope, one-time state, sealed tokens… |
| TRK-062 Scan settings | module: maps ProTech OS levels… (technician 403); the job scans due mailboxes… |
| TRK-063 Manual scan | module: TRK-063/086/089; without Google settings or a mailbox… |
| TRK-064 What mail is searched | module: TRK-063/086/089 (in:anywhere, Spam/Trash); app: gmail (vendor discovery), gmail-transport (Amazon paging) |
| TRK-065 Scan time limits (changed) | app: gmail-transport (stalled headers/body/refresh, no retries, gzip, scan deadline) |
| TRK-066 UniFi retired | app: unifi-removal; module: routes are gone (410); TRK-063/086/089 (ui.com mail skipped) |
| TRK-067 Amazon senders | rules: TRK-067/068 |
| TRK-068 Amazon confirmation | rules: TRK-067/068 (year rollover); module: TRK-063/086/089 |
| TRK-069 Amazon shipped | rules: TRK-069/070; module: TRK-063/086/089 |
| TRK-070 Amazon order-update | rules: TRK-069/070 |
| TRK-071 Amazon item name | rules: TRK-071/072; module: TRK-085 |
| TRK-072 Name ranking | rules: TRK-071/072; module: TRK-085 |
| TRK-073 Amazon Business P.O. | rules: TRK-073/074 |
| TRK-074 Dirty P.O. repair | rules: TRK-073/074; app: home-depot-email |
| TRK-075 Amazon timeline events | module: TRK-063/086/089; TRK-085 |
| TRK-076 B&H | app: gmail (B&H cases); module: TRK-063/086/089 |
| TRK-077 Origin fulfillment | app: gmail (Origin cases) |
| TRK-078 Origin invoice PDF | rules: TRK-078 |
| TRK-079 Home Depot | app: home-depot-email |
| TRK-080 Snap One | rules: TRK-080 |
| TRK-081 ADI | rules: TRK-081 |
| TRK-082 Generic numbers | rules: TRK-082; app: gmail (generic extraction) |
| TRK-083 Carrier validation | rules: TRK-083; TRK-056/057 |
| TRK-084 Generic item name | app: gmail (generic shipment context) |
| TRK-085 One package per number in a scan | module: TRK-085 |
| TRK-086 Create from email | module: TRK-063/086/089 |
| TRK-087 Scheduled create (changed: A-TRK-06) | module: the job scans due mailboxes… (same service) |
| TRK-088 Update existing | module: TRK-063/086/089; app: package-reconciliation |
| TRK-089 Vendor auto-labels | module: TRK-063/086/089 (names and colours) |
| TRK-090 Vendor label backfill | module: TRK-090 |
| TRK-091 Canceled-order path | app: package-reconciliation |
| TRK-092 Last scan time and audit | module: TRK-063/086/089 |
| TRK-093 Token refresh | module: TRK-093 |
| TRK-094 Scheduler (changed: job + DB lock) | module: a manual scan and the job never run at once…; the job scans due mailboxes…; is registered with a matching Vercel cron |
| TRK-095 Scan then carrier refresh | module: the job scans due mailboxes… ("1 new, 1 refreshed") |
| TRK-096 Keep-alive (removed) | module: routes are gone; `tests/server/platform.test.ts` (cron secret in a header) |
| TRK-097 Opening the app asks for an overdue scan | module: the job scans due mailboxes… |
| TRK-098 Database limits (changed) | module: a manual scan and the job never run at once… (lease lock) |
| TRK-099 Out for delivery / delivered | module: notifications go to everyone with ProTrack access… |
| TRK-100 New package message | module: TRK-023; TRK-063/086/089 |
| TRK-101 Processed / picked up messages | module: processing needs a location…; TRK-037/038 |
| TRK-102 Notification switches | module: notifications…; browser: settings and the activity log by role |
| TRK-103 Web push (changed: ProTech OS push) | module: routes are gone (push routes 404); `tests/server/platform.test.ts` (notifications and push) |
| TRK-104 Settings by role | browser: settings and the activity log by role |
| TRK-105 Amazon Orders card (removed: cut list A4) | browser: settings and the activity log by role (no Amazon Orders card) |
| TRK-106 Amazon cookie sync (dropped) | module: routes are gone |
| TRK-107 Audit log | module: admins filter…; browser: settings and the activity log by role |
| TRK-108 Lookup by P.O. (changed: private) | module: the private lookup answers only with the per-process key…; a Projects item picks up a ProTrack package's status in-process… |
| TRK-109 Two-slot keys (changed: per-process key) | app: key-match; module: the private lookup… |
| TRK-110 MCP endpoint (changed: ProTech OS /mcp) | module: the app's tool names under protrack_…; `tests/server/platform.test.ts` |
| TRK-111 MCP credentials screen (replaced: Admin → Bot tokens) | browser: settings… (pointer to ProTech OS Admin); `tests/server/platform.test.ts` |
| TRK-112 MCP auth and scopes | module: the app's tool names under protrack_… (scopes, manage) |
| TRK-113 MCP privacy | app: mcp (recursive redaction); module: outputs are redacted… |
| TRK-114 MCP business guards | app: mcp (guards, archive blocks before writing); module: business guards… |
| TRK-115 Theme (changed: ProTech OS theme; D-45) | screenshots `docs/design-system/screens/packages-{before,after}-*` (light and dark) |
| TRK-116 Eastern time | rules: TRK-116 |
| TRK-117 Phone-friendly | browser: every test runs on the phone project too |
| TRK-118 Return packages (new) | `purchasing-returns.test.ts`: a base64 label…; browser `returns.spec.ts` |
| TRK-119 Returns tab (new; changed: D-45 rows) | `purchasing-returns.test.ts`: a base64 label…; browser `returns.spec.ts` (row is the link, the switch back to Active), `mobile.spec.ts` |
| TRK-120 Kept out of receiving (new) | `purchasing-returns.test.ts`: a base64 label…, a person marks it dropped off…; browser `returns.spec.ts` |
| TRK-121 Followed until the vendor has it (new) | `purchasing-returns.test.ts`: a person marks it dropped off… |
| TRK-122 "This is a return" by hand (new) | `purchasing-returns.test.ts`: a package marked as a return by hand… |
