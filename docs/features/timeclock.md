# Timeclock Pro (ProTech Time Track) — feature list

Repo `protechaudiovideo/protech-timeclock` @ fec3f9d · Replit app "Timeclock Pro" (replId 523defc7-d73a-4f56-84cc-713f38425342) · Template A
Status: draft for Ben's review (Phase 0)

Source note: this list is based on the Replit code. The GitHub snapshot matches it, except that the snapshot replaced a few
hard-coded secrets with environment variables (see `diff-timeclock.md`). `server/routes.ts` (110 KB) is too large for the
Replit reader, so its features come from the GitHub copy. Line numbers below are GitHub line numbers.
The app calls itself "TimeTrack Pro" on screen. The live MCP endpoint is `protechtimetrack.replit.app/mcp`.

## Reviewed iPhone shifts

Open Timeclock and select **Drive with GPS** before driving. Select today's jobs when dispatch is empty. Starting the drive creates one official Drive punch. Confirmed assignments and manually chosen jobs expire daily. A job can match within a quarter mile. The phone checks NextFab and individual Home Depot stores within 100 metres. The technician can set a private reminder at home. Home never appears in a work entry.

Review the suggested timeline, correct missed stops and answer the paid lunch question. The clock runs until **Confirm and clock out** succeeds. The server validates the employee and active project links, keeps the original start and writes the contiguous entries, paid lunch and receipt together. NextFab and Home Depot are identified in the notes of warehouse entries. Review the first few days for missed short stops and check the commute allowance in Reports.

Confirmation requires the original, unchanged iPhone Drive. Switching activity, clocking out or changing a break in another client ends eligibility. Use normal Timeclock corrections if that happens. A lost receipt can be retried on the original phone. The same submission returns the saved result. After restarting the app, open Timeclock and choose **GPS timeline** to review and resume. GPS stays off until explicitly resumed. Older practice days can never be submitted as work.


## Summary

Time Track is ProTech's field time clock. Technicians clock in and out from their phones with a location type
(warehouse, remote, on-site, service call, consultation, drive), a project for job work, and GPS/address. They can take
breaks, switch activity, ask for time corrections and request PTO or report being sick today. Admins (Ben) review requests, edit
entries, run reports with overtime and CSV export, manage projects, users and tracking-only subcontractors, build
biweekly paychecks (QuickBooks-aligned, with drive-time and overtime rules) and pay one worker through Wise. Slack gets
clock events, reminders, alerts and an audit of every time change. GrokBot (and the payroll/labor bots) use a
bearer-token MCP endpoint with 32 tools.

## Screens

Layout must be kept in ProTech OS. Header (logo "TimeTrack Pro", theme toggle, user menu) on every signed-in page, plus a
floating bottom tab bar (Clock-In, Timesheets, and Calendar for technicians/managers or Reports for admins/project managers).

| Route | Page file | What it shows |
| --- | --- | --- |
| (signed out) any path | `client/src/pages/login.tsx` | Email + password sign-in, link to sign up |
| `/signup` (signed out) | `client/src/pages/signup.tsx` | Self sign-up form (first/last name, company email, password ×2) |
| `/` | `client/src/pages/dashboard.tsx` | Welcome line; pending time-change banner; Clock-In card (location grid, PTO/Sick button, project picker, notes, GPS/address status, "Time Change" menu) or, when clocked in, status banner + Current Shift card (switch activity, PTO/Sick, note, break, clock out, Time Change menu) |
| `/timesheet` | `client/src/pages/timesheet.tsx` | Week navigation (Mon–Sun), summary cards (work hours after drive exclusion, hours by type), day-by-day table/cards with addresses linked to Google Maps; admin "Manual Entry" button |
| `/calendar` | `client/src/pages/calendar.tsx` | The user's own Google Calendar week/day view, or a "connect in Settings" prompt |
| `/settings` | `client/src/pages/settings.tsx` | Admin: reminder times, time-change approval switch, paid leave admin, GrokBot MCP access (tokens + audit), Slack notification switches, drive time allowance, Slack calendar digest + guest exclusions. Everyone: Google Calendar connect/disconnect |
| `/my-requests` | `client/src/pages/my-requests.tsx` | The user's pending clock-in/clock-out requests |
| `/admin/reports` | `client/src/pages/admin/reports.tsx` | Admin + project manager. Two-week period picker, filters (worker type, worker, location type, project), stat cards incl. overtime, entries grouped by week and day with edit/delete, hours by technician, hours by project, technician locations, CSV export, manual entry for any worker |
| `/admin/projects` | `client/src/pages/admin/projects.tsx` | Admin. Project list (search, All/Active/Archived), add/edit, archive, delete, "Hours" dialog per project |
| `/admin/users` | `client/src/pages/admin/users.tsx` | Admin. Employees and subcontractors, counts by role, add user, add subcontractor, edit, archive/reactivate, follow-up reminder switch, Day Off (mute today) switch, per-employee Leave dialog |
| `/admin/requests` | `client/src/pages/admin/requests.tsx` | Admin. Tabs for pending clock-in and clock-out requests with approve/reject (reason) |
| `/admin/paychecks` | `client/src/pages/admin/paychecks.tsx` | Admin. Wise status/recipients, create paycheck (employee, period, rate, manual OT), paycheck history with edit/delete/recalculate/Pay via Wise, Payroll Cost Calculator |
| any other | `client/src/pages/not-found.tsx` | 404 card |
| `GET /api/snooze-clock-in/:userId/:token`, `/api/snooze-clock-out/...`, `/api/day-off/...`, `/api/drive-clock-out/...` | `server/routes.ts:2135-2397` | Small server-rendered HTML confirmation pages opened from Slack buttons (no login) |

## Data

All tables are in `shared/schema.ts`. Times are stored as `timestamp` without zone (UTC instants from JS Dates).

| Table | What it holds | Notes |
| --- | --- | --- |
| `users` | Employees and subcontractors: username, email, bcrypt password, names, display name, role, employment type, login enabled, vendor company, end date, hourly rate, drive time allowance, reminder times/snoozes/mute, notification switches, digest excluded emails, active flag | DB checks: employment type is employee/subcontractor; subcontractor ⇒ no login, no password, no role. Matched to D-Tools/core users later |
| `projects` | Jobs: name, client name, address, status active/archived | Name is set to the client name by the UI. Links to core projects/customers in ProTech OS |
| `time_entries` | Clock entries: user, clock in/out, location type, project, notes, break minutes, open break start, manual flag, lat/long, address | Core payroll data. Open entry = no clock-out |
| `clock_in_requests` | Late clock-in / adjust clock-in / record-a-day requests with status, reviewer, rejection reason | `requestedClockOutTime` set = "Record a Day" |
| `clock_out_requests` | Clock-out change requests with original and requested time | |
| `paychecks` | Pay records: period, rate, regular minutes (`total_minutes`), OT minutes, paid-leave minutes, total pay, auto-generated flag, Wise transfer id/status/currency | Saved amounts are authoritative; never auto-rewritten |
| `pto_allowances` | Yearly PTO or sick allowance per employee, in minutes | Unique (user, year, leave type) |
| `pto_requests` | Leave records: date, type pto/sick, minutes, status pending/approved/rejected/cancelled, calendar source id, review note | Unique (user, source event, date) |
| `wise_recipients` | Link between an employee and a Wise recipient (id, name, currency, type; legacy rows may hold bank details) | Sensitive — see audit A-TCK-19 |
| `user_calendar_credentials` | Per-user Google OAuth tokens and Google email | Secrets; re-connect rather than migrate if possible |
| `app_settings` | Key/value: `require_time_change_approval`, `paycheck-calculation:<id>` OT provenance, `overtime-warning:32:<week>:<user>` alert markers, `time-change-audit:<id>` Slack outbox records | Mixed uses — split in ProTech OS |
| `mcp_service_accounts` | MCP bearer credentials (name, token prefix, SHA-256 hash, scopes, expiry, revoked, last used) | Tokens never stored in plain text |
| `mcp_audit_events` | Every MCP tool call: tool, target, reason, input hash, before/after (redacted), outcome | Audit trail |
| `mcp_idempotency_records` | MCP idempotency keys and stored results | Unique (account, key) |
| `quickbooks_tokens`, `quickbooks_employee_map`, `quickbooks_sync_log` | Old QuickBooks time sync data | Feature removed; kept as history only |
| `session` (created by connect-pg-simple) | Login sessions | Not migrated; ProTech OS login replaces it |

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| PostgreSQL (Replit) | All data | `DATABASE_URL` | Neon, `timeclock` schema; data copied via `SRC_TIMECLOCK_DATABASE_URL` |
| express-session + connect-pg-simple, bcrypt | Login sessions | `SESSION_SECRET` (also signs Slack links and MCP delete confirmations) | ProTech OS login and roles |
| Slack incoming webhooks | Clock events and approval requests; reminders, snooze/day-off and drive alerts ("clocktrack"); calendar digest; reports (unused) | `SLACK_WEBHOOK_URL`, `SLACK_CLOCKTRACK_WEBHOOK_URL`, `SLACK_CALENDAR_WEBHOOK_URL`, `SLACK_REPORTS_WEBHOOK_URL` | Same Slack keys in Vercel; fakes in tests |
| Slack bot (chat.postMessage) | Overtime watch; time-change audit feed (channel id hard-coded in `server/time-change-audit.ts:14`) | `SLACK_BOT_TOKEN` (must be `xoxb-`), `SLACK_OVERTIME_CHANNEL_ID` | Same, channel ids as settings |
| Google Calendar (own OAuth app, read-only scope) | Per-user calendar page; 7 AM admin digest | `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET` (.replit also lists the Replit `google-calendar` agent integration, not used by code) | The one admin Google Calendar connection in Admin → Integrations (D-44) |
| Google Places Autocomplete (server proxy) | Address suggestions in all address fields | `GOOGLE_PLACES_API_KEY` | Same key, server-side |
| OpenStreetMap Nominatim (from the browser, no key) | Reverse-geocode GPS to a street address at clock-in and in time-change dialogs | none | Keep or move behind the server |
| Wise API | Business profile, saved recipients, quotes (fee), recipient linking; unused automated transfer send | `WISE_API_TOKEN` | Same key in Vercel (send stays manual) |
| QuickBooks Online | Old time sync — discontinued and removed; tables kept | none now | Nothing (history only). Payroll in QBO is done by the payroll bot from MCP data |
| MCP (Streamable HTTP, `@modelcontextprotocol/sdk`) | GrokBot / payroll / labor-variance bots, header `X-TimeTrack-MCP-Version: 1.3.0` | bearer tokens in DB | ProTech OS MCP, tools kept under a `timeclock` prefix |
| Replit hosting | `deploymentTarget = "autoscale"`, in-process timers, `TZ=America/New_York` in `.replit`, link host from `REPLIT_DOMAINS`/`REPLIT_DEV_DOMAIN`, `PORT` | `TZ`, `REPLIT_DOMAINS`, `REPLIT_DEV_DOMAIN`, `PORT`, `SEED_ADMIN_PASSWORD`/`SEED_TECH_PASSWORD` (GitHub copy only) | Vercel + Vercel Schedules; explicit America/New_York code; app URL setting |
| Google Fonts | Fonts in `client/index.html` | none | ProTech theme fonts |

## Features

### Sign-in, roles and access

#### TCK-001 Email + password sign-in
- **What:** Users sign in with email and password. Wrong email, wrong password, archived users, subcontractors and employees with sign-in disabled all get "Invalid email or password".
- **Why:** Only active employees with login enabled may sign in (`shared/worker-policy.ts` `canWorkerLogin`; docs/subcontractors.md "tracking-only").
- **Where:** `server/routes.ts:187` (`POST /api/auth/login`), `:128` `getCurrentUser`, `:139` (`GET /api/auth/me`), `:216` (`POST /api/auth/logout`), `client/src/pages/login.tsx`.
- **Proof:** server test (each refusal case) + browser test of sign-in/out.

#### TCK-002 Self sign-up with company email
- **What:** Anyone with an `@protechaudiovideo.com` email can create an account (password ≥ 6 chars, typed twice). They become a technician and are signed in at once. Username = part before "@".
- **Why:** Inferred: lets new techs onboard without Ben. Domain rule in `shared/schema.ts:58-70`.
- **Where:** `server/routes.ts:149` (`POST /api/auth/signup`), `client/src/pages/signup.tsx`.
- **Proof:** server test (domain rule, duplicate email, role = technician).

#### TCK-003 Long-lived session
- **What:** Sessions are stored in Postgres and last 10 years (cookie httpOnly, sameSite lax, secure in production).
- **Why:** Code comment "10 years (indefinite)" — techs should not have to sign in again on their phones.
- **Where:** `server/routes.ts:98-122`.
- **Proof:** server test of cookie attributes (ProTech OS login may replace; Ben to confirm duration).

#### TCK-004 Four roles
- **What:** Roles `admin`, `technician`, `manager`, `project_manager`. Admin: everything. Project manager: can view Reports and adjust anyone's times, but no admin pages. Manager: remote-only clocking (TCK-012). Technician: own time only.
- **Why:** `shared/permissions.ts` `canAdjustTimes` (admin or project_manager); replit.md "Role-Based Access Control".
- **Where:** `shared/schema.ts:13`, `shared/permissions.ts`, `client/src/App.tsx` route guards, `client/src/components/user-menu.tsx`.
- **Proof:** role tests (tests/project-manager.spec.ts covers PM vs technician).

#### TCK-005 Page and menu access by role
- **What:** `/admin/reports` only for admin and project manager; `/admin/projects`, `/admin/users`, `/admin/requests`, `/admin/paychecks` only for admin (others are redirected home). User menu shows admin links, a Reports link for project managers, "My Requests" for non-admins, Settings and Sign Out for all. Bottom bar shows Reports instead of Calendar for admins/PMs.
- **Why:** `client/src/App.tsx` and `client/src/components/floating-nav.tsx`.
- **Where:** `client/src/App.tsx`, `client/src/components/user-menu.tsx`, `client/src/components/floating-nav.tsx`.
- **Proof:** role browser tests.

#### TCK-006 Light/dark theme
- **What:** Theme toggle in the header, saved in the browser (`timetrack-theme`), light by default.
- **Why:** Inferred UX preference.
- **Where:** `client/src/components/theme-provider.tsx`, `theme-toggle.tsx`, `client/src/App.tsx`.
- **Proof:** browser test (ProTech theme replaces colors, keep the switch).

#### TCK-007 Installable phone app (PWA basics)
- **What:** Web manifest (standalone, portrait), Apple touch icon and favicons so techs can add it to the home screen.
- **Why:** Mobile-first field use (design_guidelines.md "Mobile-First").
- **Where:** `client/public/manifest.json`, `client/index.html`.
- **Proof:** browser test that manifest and icons are served.

### Clock in, shift and breaks

#### TCK-010 Clock in with location type
- **What:** On the home page the user picks one of six location types (Drive Time, Warehouse, On-Site, Service Call, Remote, Consultation) and taps Clock In. Only one open entry per user is allowed ("Already clocked in").
- **Why:** replit.md "Location Types"; one active shift per person.
- **Where:** `server/routes.ts:303` (`POST /api/time-entries/clock-in`), `client/src/components/clock-in-form.tsx`, `client/src/pages/dashboard.tsx`.
- **Proof:** server test (clock in, double clock-in refused) + browser test.

#### TCK-011 Project required for job types
- **What:** On-Site, Service Call and Consultation need a project; the project picker appears only for these. Other types clear the project. ProTech OS: the requirement is a company setting, on by default (Settings → "Project on job clock-ins", MNY-054 in money-service.md); hours on a job's project feed its labor variance. Open clocks over 12 hours notify the worker and admins (MNY-055).
- **Why:** replit.md: the project-required "job" types are on-site, service-call and consultation (`JOB_LOCATION_TYPES`, `shared/schema.ts:12`).
- **Where:** `server/routes.ts:321`, `client/src/components/clock-in-form.tsx`.
- **Proof:** server test (400 without project).

#### TCK-012 Managers clock in to Remote only
- **What:** A user with role `manager` can only clock in, switch or request time as Remote. The UI shows only the Remote option; the server refuses others with "Managers can only clock in to remote work", also when approving an old request or editing an existing non-remote entry.
- **Why:** `server/manager-clock-in.ts` (comment: check the effective entry too, a remote payload alone is not enough).
- **Where:** `server/manager-clock-in.ts`, `server/routes.ts:311, 374, 827-839, 994`, `server/admin-services.ts:366`.
- **Proof:** server test `server/manager-clock-in.test.ts`; browser test `tests/manager-remote-only.spec.ts`.

#### TCK-013 GPS capture and street address
- **What:** The clock-in form asks the browser for GPS (high accuracy, 5 s timeout fallback, retry button, "Open in new tab for GPS" hint inside iframes) and turns it into a street address ("123 Main St, City, ST 12345") with OpenStreetMap. Coordinates and address are saved on the entry; if GPS fails the entry is saved without them. Lat/long must be sent together and be in range.
- **Why:** Location-based tracking (replit.md overview); `clockInSchema` refinement in `shared/schema.ts:144-159`.
- **Where:** `client/src/components/clock-in-form.tsx`, `client/src/lib/geocoding.ts` `reverseGeocode`, `server/routes.ts:325-337`.
- **Proof:** server test (coordinate validation) + browser test with mocked geolocation.

#### TCK-014 Add a project while clocking in
- **What:** If the searched project does not exist, "Add new project" opens a small form (client name, address with suggestions, pre-filled with the GPS address). The new project is selected right away. Project name = client name.
- **Why:** Techs often arrive at new clients (inferred). The UI always sets name = client name.
- **Where:** `client/src/components/clock-in-form.tsx`, `client/src/components/project-selector.tsx`, `server/routes.ts:231` (`POST /api/projects`).
- **Proof:** browser test `tests/project-experience.spec.ts`.

#### TCK-015 Project picker
- **What:** Searchable list of active projects (search by client, name or address), sorted by client name, shows address; collapses after selection with "Change project"; can include "No project" when optional.
- **Why:** Mobile usability (tests/project-experience.spec.ts "home selection collapses").
- **Where:** `client/src/components/project-selector.tsx`.
- **Proof:** browser test.

#### TCK-016 Optional notes at clock-in
- **What:** "Add notes" checkbox reveals a notes box saved on the entry.
- **Where:** `client/src/components/clock-in-form.tsx`.
- **Proof:** browser test `tests/manual-entry-fit.spec.ts` ("compact clock-in ... optional notes").

#### TCK-017 Clock out
- **What:** "Clock Out" closes the open entry now. If on break, the break is ended first and added to break minutes. An optional note entered on the card replaces the entry's notes only if not empty.
- **Where:** `server/routes.ts:451` (`POST /api/time-entries/clock-out`), `client/src/components/clock-out-card.tsx`.
- **Proof:** server test (break folded in, notes kept).

#### TCK-018 Breaks
- **What:** "Take a Break" stores the break start; "Resume Work" adds the elapsed whole minutes to break minutes. Refused if not clocked in, already on break, or not on break.
- **Why:** Breaks are unpaid and deducted from worked time (docs/mcp-payroll-reports.md).
- **Where:** `server/routes.ts:506` (`POST /api/time-entries/start-break`), `:533` (`POST /api/time-entries/end-break`).
- **Proof:** server test.

#### TCK-019 Live shift banner
- **What:** While clocked in, a banner shows "Clocked In"/"On Break", location badge, start time, live worked time (excluding breaks), break time, and project + address linked to Google Maps. Active shift refreshes every 10 s.
- **Where:** `client/src/components/clock-status-banner.tsx`, `client/src/pages/dashboard.tsx`.
- **Proof:** browser test.

#### TCK-020 Switch activity without clocking out
- **What:** From the Current Shift card the user taps another location type. Non-job types switch at once; job types need a project and a confirm button. The server closes the current entry (folding in any running break and appending the optional note) and opens the new one at the same instant, in one transaction. The new entry's address is the project's address. Switching to the same project is blocked; a stale or already-closed entry returns 409. The target project must be active.
- **Why:** Techs move between drive, warehouse and jobs all day; the switch must be atomic so no time is lost or doubled (server test "repeated concurrent switches close and create exactly once").
- **Where:** `server/routes.ts:366` (`POST /api/time-entries/switch`), `server/storage.ts:116` `orchestrateTimeEntrySwitch`, `client/src/components/switch-activity.tsx`.
- **Proof:** server test `server/time-entry-switch.test.ts`; browser test `tests/switch-activity.spec.ts`.

#### TCK-021 Slack post on clock in / clock out / switch
- **What:** Clock-in posts "<emoji> *Name* clocked in at 9:05 AM - On-Site (Project)" plus the address; clock-out posts hours worked and break; a switch posts both. Sent to `SLACK_WEBHOOK_URL` unless the worker's `notifyClockEvents` is off.
- **Where:** `server/routes.ts:339-355, 405-436, 487-497`, `server/slack.ts:170, 235`.
- **Proof:** server test with a fake Slack.

### Time change requests

#### TCK-030 Request a late clock-in
- **What:** "Time Change → Adjust Clock-In" when not clocked in: pick date (not in the future) and time, location type, project, reason and address (GPS address pre-filled). Creates a clock-in request; when approved it becomes an open entry starting at that time.
- **Why:** Techs forget to clock in; admin approval keeps payroll honest (replit.md "Automated Workflows").
- **Where:** `client/src/components/late-clock-in-dialog.tsx`, `server/routes.ts:819` (`POST /api/clock-in-requests`).
- **Proof:** server test + browser test.

#### TCK-031 Adjust clock-in of the current shift
- **What:** Same dialog from the Current Shift card; the request carries the entry id. On approval only the clock-in time of that entry changes. Only the owner (or an admin) may request it; one pending request per entry.
- **Where:** `server/routes.ts:830-848, 875-878, 1002-1005`, `client/src/components/clock-out-card.tsx`.
- **Proof:** server test (owner check, duplicate refused).

#### TCK-032 Adjust clock-out
- **What:** "Adjust Clock-Out" for the last completed entry (home page) or the open entry (Current Shift card): pick date/time, optional address and reason. On approval the entry's clock-out (and address, if given) is set. Owner only; one pending request per entry.
- **Where:** `client/src/components/clock-out-request-dialog.tsx`, `server/routes.ts:1089` (`POST /api/clock-out-requests`), `:1205` approve.
- **Proof:** server test.

#### TCK-033 Record a Day
- **What:** "Time Change → Record a Day" opens the manual-entry form (date, start, end, location, project, address, break minutes, notes). For non-admins it is sent as a clock-in request with a clock-out time and break; admins' requests apply at once. Approved record-a-day entries are marked manual.
- **Why:** replit.md "Record a Day": non-admin submissions go through approval; `/api/time-entries/manual` is admin-only.
- **Where:** `client/src/pages/dashboard.tsx` and `client/src/components/clock-out-card.tsx` (`recordDayMutation`), `client/src/components/manual-entry-dialog.tsx`.
- **Proof:** browser test + server test (request has clock-out and break).

#### TCK-034 Company switch: require approval for time changes
- **What:** Admin switch in Settings. On (default): technician requests wait for an admin. Off: requests are applied immediately and marked approved by "auto". Admin requests are always applied immediately.
- **Why:** replit.md: a global admin toggle `require_time_change_approval` controls whether technician time changes need approval.
- **Where:** `server/routes.ts:869-926, 1122-1159` (auto-apply), `:1541`/`:1549` (`GET/PUT /api/admin/settings/require-approval`), `client/src/pages/settings.tsx` `ApprovalToggleCard`.
- **Proof:** server test for both settings.

#### TCK-035 Slack alert for time-change requests
- **What:** Pending requests post "*Name* is requesting approval for a late clock-in / clock-out time change" with requested and original time, location/project, address and a "Review and approve" link to `/admin/requests`, if the requester's `notifyApprovals` is on. Auto-applied requests post "(auto-applied)" (this one ignores `notifyApprovals`).
- **Where:** `server/routes.ts:905-923, 934-946, 1145-1157, 1161-1171`, `server/slack.ts:367, 682`.
- **Proof:** server test with fake Slack.

#### TCK-036 Admin request queue
- **What:** Admin page with Clock-In and Clock-Out tabs (counts), each card showing worker, submitted time, "Record a Day" badge, requested times, break, location/project, address, notes; Approve or Reject (optional reason). Lists refresh every 30 s. Approving a clock-in also posts the clock-in to Slack; approving a clock-out posts hours worked.
- **Where:** `client/src/pages/admin/requests.tsx`, `server/routes.ts:969-1086, 1195-1297`.
- **Proof:** browser test + server test (already-processed refused).

#### TCK-037 My Requests page
- **What:** Shows the user's pending clock-in ("Clock-In Request"/"Clock-In Adjustment") and clock-out requests, refreshed every 10 s. Home page shows a "Time Change Pending" banner.
- **Where:** `client/src/pages/my-requests.tsx`, `server/routes.ts:958, 1183`, `client/src/pages/dashboard.tsx`.
- **Proof:** browser test.

#### TCK-038 Every time-entry change is audited (Slack feed)
- **What:** Every create/update/delete of a time entry through the audited paths (manual entry, admin edit, request approval or auto-apply, MCP, user delete) writes an outbox record in the same transaction. A worker (every 15 s, plus right after a change) posts to a fixed Slack channel (#timeclock-changes, id hard-coded) as the bot: action, actor (name, username, role, id), technician, each changed field "old → new" in Eastern time, source, entry id, event id. Delivery is at-least-once with leases, heartbeats and exponential backoff (5 s doubling to 1 h). Actor data is reduced to id/username/displayName/role (never passwords). Text is escaped so names cannot @-mention.
- **Why:** Ben wants a trail of every time change (comments in `server/time-change-audit.ts`; tests "actor persistence explicitly strips passwords").
- **Where:** `server/time-change-audit.ts` (`auditedCreateTimeEntry` :246, `auditedUpdateTimeEntry` :260, `auditedDeleteTimeEntry` :280, `deliverOneTimeChangeAudit` :382, `startTimeChangeAuditWorker` :492), `server/index.ts:66`.
- **Proof:** server test `server/time-change-audit.test.ts` + fake Slack.

### Timesheet and calendar

#### TCK-040 My weekly timesheet
- **What:** Monday–Sunday week with previous/next/today and a date picker. Each day lists entries (location badge with project, clock in/out, address link, hours after break, break, notes) and a day total; open entries show "Active".
- **Where:** `client/src/pages/timesheet.tsx`, `client/src/components/timesheet-table.tsx`, `client/src/components/week-navigation.tsx`, `server/routes.ts:279` (`GET /api/time-entries?weekStart=`).
- **Proof:** browser test `tests/timesheet-order.spec.ts`.

#### TCK-041 Weekly summary cards
- **What:** "Work Hours" = closed hours minus breaks minus the drive-time exclusion (TCK-100) with "X drive excluded"; per-type totals; Drive Time total with "Y counts toward hours".
- **Where:** `client/src/components/summary-cards.tsx`.
- **Proof:** same-data comparison with the drive-time rule.

#### TCK-042 Admin manual entry on the timesheet
- **What:** Admins see a "Manual Entry" button on their own timesheet (entry for themselves).
- **Where:** `client/src/pages/timesheet.tsx`, `server/routes.ts:565`.
- **Proof:** browser test.

#### TCK-043 Timeclock calendar
- **What:** Timeclock admins see approved PTO and sick days as all-day entries in the week and day views, alongside the connected Google Calendar. Leave comes directly from approved records and remains visible with Google disconnected. Cancellations drop off automatically. Employee notes and review notes are private. Google Calendar access is read-only and leave stays out of the Slack digest.
- **Where:** `client/src/pages/timeclock-app/pages/calendar.tsx`, `client/src/pages/timeclock-app/components/calendar-week-view.tsx`, `GET /api/timeclock/calendar/leave?weekStart=YYYY-MM-DD`.
- **Proof:** server test with a fake Google API + browser test.

#### TCK-044 Google Calendar connect / disconnect
- **What:** OAuth with offline access and forced consent; the callback only stores tokens if the signed-in user matches the `state`. Access tokens are refreshed with the refresh token when expired. Disconnect deletes the tokens.
- **Why:** Code comment: "prevents cross-account token attachment attacks".
- **Where:** `server/routes.ts:1352` (connect), `:1368` (callback), `:1419` (disconnect), `:1434` (status), `server/google-calendar.ts:57-96`.
- **Proof:** server test (state mismatch refused).

### Admin reports and time editing

#### TCK-050 Two-week report period
- **What:** Reports show a 14-day period starting on a Monday, counted in 2-week steps from Monday 8 Jan 2024 (browser local time). Previous/next/today and a date picker.
- **Why:** Inferred historical pay-period display (differs from the QBO paycheck period; see open questions).
- **Where:** `client/src/pages/admin/reports.tsx:27-37, 385-410`, `server/routes.ts:736` (`GET /api/admin/time-entries?weekStart&periodDays`).
- **Proof:** browser test.

#### TCK-051 Report filters
- **What:** Filter by worker type (all/employees/subcontractors), worker, location type and project. Drive exclusions still use the full day of entries even when a filter hides some.
- **Why:** Code comment: "Location/project filters can hide the warehouse or job entry that establishes a commute boundary."
- **Where:** `client/src/pages/admin/reports.tsx:429-445`.
- **Proof:** same-data comparison.

#### TCK-052 Report stat cards
- **What:** Total hours (with regular hours), overtime ("over 40 hrs/week (1.5x)"), hours by type, billable drive, entry counts.
- **Where:** `client/src/pages/admin/reports.tsx:440-560, 660-700`.
- **Proof:** same-data comparison.

#### TCK-053 Reports overtime rule (weekly 40, Monday weeks)
- **What:** Per worker per Monday–Sunday week (browser time): billable minutes = each closed entry's minutes (clock-out − clock-in − break, rounded, not below 0) minus its drive exclusion. Minutes above 2,400 in a week are overtime. An entry crossing a week boundary is split: minutes before the boundary (minus all its break) × (billable/total) go to the first week, the rest to the second. Shown per worker, per week and in the CSV.
- **Why:** replit.md "Overtime Tracking": hours over 40 in a week are overtime (time and a half); cross-week shifts are split.
- **Where:** `client/src/pages/admin/reports.tsx:500-553`.
- **Proof:** same-data comparison.

#### TCK-054 Entries by week and day
- **What:** Entries grouped by week (regular, overtime, drive, drive excluded, hours by type) and by day (collapsible), each entry editable.
- **Where:** `client/src/pages/admin/reports.tsx:605-1100`.
- **Proof:** browser test.

#### TCK-055 Hours by technician, by project, technician locations
- **What:** Per-worker totals with weekly OT breakdown; hours per project; per-worker list of distinct addresses visited (entry address or project address) with visit count, minutes and projects.
- **Where:** `client/src/pages/admin/reports.tsx:76-200, 1108-1200`.
- **Proof:** same-data comparison.

#### TCK-056 CSV export
- **What:** Downloads `time-report-<date>.csv` with one row per closed entry (worker, worker type, date, clock in, clock out, hours, location type, project, address, notes) and an "OVERTIME SUMMARY" block (total, regular, overtime hours per worker).
- **Why:** replit.md "CSV export for payroll".
- **Where:** `client/src/pages/admin/reports.tsx:555-598`.
- **Proof:** same-data comparison of the CSV file.

#### TCK-057 Admin/PM edit of any time entry
- **What:** Edit clock in/out (clear clock-out to reopen), break minutes (whole, 0–1440, not more than the entry), location type, project (required for job types; project address follows project changes), address, notes. Dialog says "Saved edits are sent to #timeclock-changes" (TCK-038). Double-save is blocked; errors stay inline. Server checks the same rules and refuses unknown fields. Saved through the audited path.
- **Where:** `server/routes.ts:752` (`PUT /api/admin/time-entries/:id`), `client/src/pages/admin/reports.tsx:316-380`.
- **Proof:** server test + browser test `tests/time-entry-edit.spec.ts`.

#### TCK-058 Delete a time entry
- **What:** From the edit dialog with a confirmation step; the Delete button is shown to admins only (not project managers). Server allows the entry's owner or an admin (audited delete).
- **Where:** `server/routes.ts:623` (`DELETE /api/time-entries/:id`), `client/src/pages/admin/reports.tsx:340-355`.
- **Proof:** server test (owner/admin only).

#### TCK-059 Manual entry for any worker (incl. subcontractors)
- **What:** On Reports, admins (not project managers) get "Manual Entry": pick a worker (subcontractors labelled), date, start/end (server local time = Eastern), location, project, address, break, notes. End must be after start. Archived workers are refused ("Reactivate before adding time"). Entry marked manual. The server route is admin-only too.
- **Why:** docs/subcontractors.md: subcontractor hours are entered by hand.
- **Where:** `server/routes.ts:565-621` (`POST /api/time-entries/manual`), `client/src/components/manual-entry-dialog.tsx`, `client/src/pages/admin/reports.tsx:273, 695`.
- **Proof:** server test + browser test `client/src/tests/subcontractors.spec.ts`.

#### TCK-060 Worker list for time adjustment
- **What:** Admin/PM endpoint returning all workers (incl. archived) with id, names, role, drive allowance, type, active flag — used by Reports.
- **Where:** `server/routes.ts:806` (`GET /api/time-adjustment/users`).
- **Proof:** role test.

### Projects

#### TCK-070 Project list and search
- **What:** Admin list of projects (client, address, status) with search by name/client and All/Active/Archived filters; phone cards and desktop table.
- **Where:** `client/src/pages/admin/projects.tsx`, `server/routes.ts:226` (`GET /api/projects`).
- **Proof:** browser test `tests/projects-mobile-delete.spec.ts`.

#### TCK-071 Add and edit project
- **What:** Client name (required) and address with suggestions; name is set from the client name.
- **Where:** `client/src/pages/admin/projects.tsx`, `server/routes.ts:231, 261`.
- **Proof:** server + browser test.

#### TCK-072 Archive project
- **What:** Archived projects disappear from clock-in pickers but keep their entries.
- **Where:** `client/src/pages/admin/projects.tsx` (`archiveMutation`), `client/src/components/project-selector.tsx` (active filter).
- **Proof:** browser test.

#### TCK-073 Delete project only when unused
- **What:** Admin-only delete. Refused with 409 and "Archive it instead" if any time entry or clock-in request uses the project; 404 if missing. The check is part of the delete statement.
- **Why:** Code comment: "Never cascade deletion into technicians' time history."
- **Where:** `server/project-deletion.ts`, `server/storage.ts:264`, `server/routes.ts:273`.
- **Proof:** server test `server/project-deletion.test.ts`.

#### TCK-074 Project hours dialog
- **What:** Per project: total hours, number of technicians, entries (with active count), hours by technician and all entries (date in Eastern time, type, hours). Admin/manager only on the server.
- **Why:** Labor tracking per job; subcontractor hours feed labor variance (Notion "Replit Apps: Rowan SOP" §5).
- **Where:** `client/src/pages/admin/projects.tsx` `ProjectHoursDialog`, `server/routes.ts:244` (`GET /api/projects/:id/time-entries`).
- **Proof:** same-data comparison.

### Users and subcontractors

#### TCK-080 Employee users
- **What:** Admin adds a user with username (becomes `<username>@protechaudiovideo.com` unless an email is given), display name, password (≥ 6) and role. Edit display name, role, password (blank keeps it) and "Employee sign-in enabled". Emails are unique and lower-cased; employees need an email and a role.
- **Where:** `server/worker-management.ts:38-88`, `server/routes.ts:648-701`, `client/src/pages/admin/users.tsx`.
- **Proof:** server test + browser test.

#### TCK-081 Tracking-only subcontractors
- **What:** "Add Subcontractor": display name, hourly rate (≥ 0, required in UI), optional vendor company, email and end date. Stored with no login, no password, no role, internal username `worker-<uuid>`, drive allowance 0, reminders and digest off. Employment type can never be changed later.
- **Why:** docs/subcontractors.md; Notion "Replit Apps: Rowan SOP" §5 (never use a fake technician account for subcontractor hours; hours used only for labor variance).
- **Where:** `server/worker-management.ts`, `client/src/components/subcontractor-dialog.tsx`, `shared/schema.ts:46-47` (DB checks).
- **Proof:** server test `server/subcontractors.test.ts`; browser test `client/src/tests/subcontractors.spec.ts`.

#### TCK-082 Subcontractors are excluded from payroll, PTO and reminders
- **What:** Paycheck create/generate/recalculate/edit/claim, the calculate preview, PTO allowance/request/review/record and all reminder actions refuse subcontractors. Reports label them and can filter them.
- **Why:** docs/subcontractors.md; `shared/worker-policy.ts`.
- **Where:** `server/payroll.ts:31, 82, 103`, `server/pto.ts:81, 99, 126, 159`, `server/routes.ts:1624, 2148, 2207, 2266, 2336`.
- **Proof:** server test `server/subcontractors.test.ts`.

#### TCK-083 Archive and reactivate workers
- **What:** "Archive" sets the worker inactive (history kept, sign-in off); "Reactivate" turns it back on (subcontractors stay tracking-only). Archived workers remain in historical reports and timesheets. "Show N archived" offers reactivation only. New time entries, leave actions, allowance edits and payroll pickers require an active worker. Existing time corrections remain available.
- **Where:** `server/routes.ts:703, 720`, `server/storage.ts:213-227`, `client/src/pages/admin/users.tsx`.
- **Proof:** server test.

#### TCK-084 Users page filters and counts
- **What:** Search by name, email or vendor; filter by worker type; badges with counts of technicians, subcontractors, managers, project managers, admins.
- **Where:** `client/src/pages/admin/users.tsx`.
- **Proof:** browser test.

### Calculation rules (each must match the old app on the same data)

#### TCK-100 Drive-time commute exclusion
- **What:** Per worker per Eastern calendar day (by clock-in date), using the worker's `driveTimeAllowance` A (default 45 min; 0 disables): entries are sorted by clock-in. **Morning bucket:** drive entries before the first warehouse/on-site/service-call/consultation entry are unpaid up to A minutes in total (taken in order). Once the worker reaches a warehouse or a job, later drives before the first project are paid. Remote does not end the morning bucket. **Evening bucket:** drive entries after the last job entry (on-site/service-call/consultation) are unpaid up to A minutes in total; this needs at least one job that day. Drives between jobs are always paid. Entry minutes = round(max(0, clock-out − clock-in − break)). Overnight entries belong to their start day. Open entries are skipped.
- **Why:** replit.md "Drive Time (Per-Commute Buckets)"; Notion "SOP: Biweekly Payroll": first 45 min of the morning drive and of the drive home are not billable, drive between projects is always billable.
- **Where:** `shared/drive-time.ts:50-141`.
- **Proof:** server test `shared/drive-time.test.ts` + same-data comparison.

#### TCK-101 Current-week billable minutes (overtime watch basis)
- **What:** For the Monday–Sunday New York week: closed entries plus open entries counted up to "now" (running break subtracted). An open drive entry is counted only if, earlier that day, the worker was at a warehouse and not yet at a job (that drive is already known to be paid); other open drives wait. Then drive exclusions (TCK-100) apply.
- **Why:** Code comment in `shared/weekly-hours.ts:133-136`.
- **Where:** `shared/weekly-hours.ts:71-161`.
- **Proof:** server test `shared/weekly-hours.test.ts`.

#### TCK-102 Paycheck period (QuickBooks biweekly schedule)
- **What:** Pay periods are two Sunday–Saturday weeks in America/New_York, anchored Sun 25 Oct 2026 – Sat 7 Nov 2026 and repeating every 14 days in both directions (8–21 Nov, 22 Nov–5 Dec, …). A date range "A to B" means A 00:00 to B 23:59:59.999 Eastern, DST-aware; at most 366 days; dates limited to 2000–2100.
- **Why:** Notion "Finance and payroll - owner instructions" S41 and "SOP: Biweekly Payroll": Time Track must match QBO's Sunday–Saturday biweekly window.
- **Where:** `shared/payroll-period.ts:50-80`.
- **Proof:** server test `shared/payroll-period.test.ts` (host time zone cannot change results).

#### TCK-103 Paycheck regular/overtime split (weekly 40, Sunday weeks)
- **What:** Load full Sunday–Saturday weeks around the period. Compute drive exclusions on that full context. Take closed entries in clock-in order (id breaks ties). For each week, worked = round(max(0, out − in − break)) − exclusion (not below 0). The first 2,400 worked minutes of the week are regular, the rest overtime. Only entries whose Eastern clock-in date is inside the period add to the period totals, but earlier entries of the same week still use up the 2,400. Overnight entries count wholly on the clock-in day. Paid leave never counts toward the 2,400.
- **Why:** docs/mcp-paycheck-overtime.md (example: 39 h before a Thursday-only period + 2 h Thursday = 1 h regular + 1 h OT); Notion S41 (use `get_paycheck_overtime` as-is).
- **Where:** `shared/weekly-hours.ts:171-223`.
- **Proof:** server test `server/paycheck-read-report.test.ts` + same-data comparison on the production copy.

#### TCK-104 Paycheck pay formula
- **What:** totalPay = round to cents of ((regular minutes + paid-leave minutes)/60 × rate) + (overtime minutes/60 × rate × 1.5). Used on create, auto-generate, edit and leave changes.
- **Why:** docs/paid-leave.md (leave paid at regular rate, never overtime).
- **Where:** `server/payroll-calculation.ts:8-23`, `server/payroll.ts:135`, `server/pto.ts:141, 179`.
- **Proof:** server test + same-data comparison.

#### TCK-105 Manual overtime override
- **What:** On create, a blank OT field means "use calculated"; any number (including 0) replaces the calculated OT for the whole period. Regular minutes are not changed by the override. On edit, OT is only sent if the OT field was touched. The override and the calculated values are stored as provenance (`app_settings` `paycheck-calculation:<id>`). Old paychecks without provenance show "legacy_unknown".
- **Why:** docs/mcp-paycheck-overtime.md "Manual overrides and saved records".
- **Where:** `shared/paycheck-override.ts`, `server/payroll.ts:13, 87-94, 137-143`, `client/src/pages/admin/paychecks.tsx:1110-1135`.
- **Proof:** browser test `tests/paycheck-overtime.spec.ts`.

#### TCK-106 Legacy paycheck recalculation rule
- **What:** Only for auto-generated, unsent paychecks with OT = 0 and no provenance record, whose period is complete. The period is re-normalized to the Monday of the week before the saved end's week through +13 days (Eastern). Regular minutes = closed billable minutes (drive exclusions, per-entry rounding), OT stays 0, pay = (regular + approved leave)/60 × rate. A preview returns a SHA-256 snapshot; the save must send the same snapshot or it is refused ("Payroll inputs changed"). Overlaps with other paychecks are refused.
- **Why:** docs/mcp-paycheck-overtime.md: the legacy action keeps its old policy and new-policy checks are blocked from it so it cannot erase OT. Notion SOP item "Auto paycheck bug ... mid-week" is the history behind it.
- **Where:** `server/payroll-calculation.ts:53-95`, `server/payroll.ts:37-72`, `shared/payroll-period.ts:82`, `server/routes.ts:1699, 1709`.
- **Proof:** server test `server/payroll-calculation.test.ts`; browser test `tests/paychecks-recalculate.spec.ts`.

#### TCK-107 Worked-hours summary rule (MCP `get_payroll_hours_summary`)
- **What:** Monday–Sunday weeks in New York. Every location type counts (no drive exclusions). Net minutes = gross − aggregate break, only for closed entries with gross > 0, break ≤ gross and no open break. Entries crossing midnight are split across days in proportion to elapsed time, keeping integer totals. Whole surrounding weeks set the 40 h threshold; per day, minutes above 2,400 for the week so far are overtime. Subcontractors are shown but excluded from employee totals.
- **Why:** docs/mcp-payroll-reports.md ("worked-hours analytics, not paycheck generation"). Notion says payroll must not use this OT.
- **Where:** `server/payroll-read-reports.ts:178-237`.
- **Proof:** server test `server/payroll-read-reports.test.ts`.

#### TCK-108 Overtime watch threshold
- **What:** A technician whose current-week billable minutes (TCK-101) reach 32 hours gets one Slack warning per Monday–Sunday week (see TCK-152).
- **Where:** `server/routes.ts:2599-2686`, `server/slack.ts:643`.
- **Proof:** server test `server/slack.test.ts` (wording) + job test.

#### TCK-109 Drive time alert threshold
- **What:** Today's drive minutes (closed drive entries minus breaks, plus the open drive entry so far) ≥ 180 minutes triggers one alert per worker per day.
- **Where:** `server/routes.ts:2551-2590`.
- **Proof:** job test with fake clock.

#### TCK-110 Paid leave units
- **What:** One full PTO or sick day pays eight hours (480 minutes), including on a ten-hour schedule. Leave counts separately from worked hours and overtime. Coming in later does not reduce the leave day. Previously approved partial records keep their saved minutes. Balances reset each Eastern calendar year. Remaining days exclude approved and pending days.
- **Why:** docs/paid-leave.md.
- **Where:** `server/pto.ts:11-57`, `client/src/hooks/use-pto.ts`, `client/src/components/pto-card.tsx`.
- **Proof:** server test `server/pto.test.ts`.

#### TCK-111 Payroll Cost Calculator (estimate only)
- **What:** Collapsible card on Paychecks. Rows default to employee technicians/managers with their rate; each row hourly (regular hours × rate + OT hours × rate × 1.5) or salary (annual ÷ 52, one week). Employer taxes on gross: Social Security 6.2% (wage cap 176,100), Medicare 1.45%, FUTA 0.6% (cap 7,000), PA SUI 3.69%; caps assume no prior wages this year. Shows totals and total cost.
- **Why:** UI text "Estimate total payroll cost with PA tax rates".
- **Where:** `client/src/pages/admin/paychecks.tsx:709-1010` (`PA_TAX_RATES` :717, `calcPayrollTaxes` :726).
- **Proof:** same-data comparison (unit test of the formula).

#### TCK-112 Hours shown in project hours dialog
- **What:** Per entry minutes = round(elapsed minutes) − break (not below 0); open entries count 0 and are marked active. Person-hours are summed.
- **Where:** `client/src/pages/admin/projects.tsx` `ProjectHoursDialog` `computeMinutes`.
- **Proof:** same-data comparison.

### Paychecks and payroll

#### TCK-120 Calculate preview
- **What:** Pick an employee (technicians/managers, not subcontractors) and a period start (default = current QBO period, end = start + 13 days). The server returns regular minutes, calculated OT, the weekly breakdown, approved paid-leave minutes, drive minutes, excluded drive minutes, entry list and any saved paycheck for the same dates.
- **Where:** `server/routes.ts:1599` (`GET /api/admin/paychecks/calculate`), `server/paycheck-read-report.ts`, `client/src/pages/admin/paychecks.tsx:1095-1120`.
- **Proof:** same-data comparison.

#### TCK-121 Create paycheck
- **What:** Admin saves the paycheck: the server recomputes everything itself (TCK-103/104) inside a transaction that locks the employee and the time-entry table, refuses overlaps with that employee's other paychecks, adds approved leave, applies a manual OT override and stores provenance. Rate 0–10,000; minutes ≤ 527,040.
- **Why:** Comment: "All payroll writes serialize by employee across processes" (`server/payroll.ts:18`).
- **Where:** `server/routes.ts:1661` (`POST /api/admin/paychecks`), `server/payroll.ts:74-96`.
- **Proof:** server test + browser test `tests/paycheck-overtime.spec.ts`.

#### TCK-122 Save hourly rate from the paycheck form
- **What:** "Save rate" stores the entered rate on the employee (used by auto-generation).
- **Where:** `client/src/pages/admin/paychecks.tsx:1335-1350` (`PATCH /api/admin/users/:id`).
- **Proof:** browser test.

#### TCK-123 Automatic next paycheck
- **What:** On start-up (after 10 s) and every 24 h: for each active employee technician/manager with an hourly rate and at least one paycheck, create the next anchored period after their latest paycheck if that period has ended, marked "Auto-generated paycheck". Refuses (skips) when it would overlap a saved paycheck. One period per run.
- **Why:** replit.md "Automated Workflows ... paycheck generation"; docs/mcp-paycheck-overtime.md (legacy off-schedule checks need admin action).
- **Where:** `server/payroll.ts:98-125`, `server/routes.ts:2689-2706`.
- **Proof:** job test.

#### TCK-124 Paycheck history and edit
- **What:** Table: employee, period, worked hours, OT, paid leave (PTO + sick), rate, total pay, Wise status, actions. Edit regular hours, OT hours, rate and notes with a live pay preview and the current calculated OT shown beside the saved/override OT. Pay is recomputed on save; paid leave stays.
- **Where:** `client/src/pages/admin/paychecks.tsx:312-500, 1460-1620`, `server/routes.ts:1719` (`PATCH /api/admin/paychecks/:id`), `server/payroll.ts:127-146`.
- **Proof:** browser test.

#### TCK-125 Delete paycheck
- **What:** Admin can delete an unsent paycheck.
- **Where:** `server/routes.ts:1750`, `server/payroll.ts:148`.
- **Proof:** server test.

#### TCK-126 Sent/claimed paychecks are frozen
- **What:** A paycheck with any Wise transfer id or status cannot be edited, recalculated, deleted, or have leave added/removed. A claimed-but-unconfirmed transfer (`dispatch_pending`) shows "Pending review" and hides the Wise button.
- **Why:** `assertUnsent` (`server/payroll-calculation.ts:47`); docs/paid-leave.md.
- **Where:** `server/payroll-calculation.ts:47`, used in `server/payroll.ts`, `server/pto.ts`.
- **Proof:** server test.

#### TCK-127 Payroll locking
- **What:** Every payroll and leave write takes a Postgres advisory lock per employee, re-reads the paycheck under lock and locks the time-entry table in share mode while calculating, so concurrent edits, recalculations and Wise claims cannot use stale amounts.
- **Where:** `server/payroll.ts:18-35`, `server/pto.ts:34`, `server/payroll-calculation.ts:35`.
- **Proof:** server test (concurrency cases in `server/payroll-calculation.test.ts`).

### Paid leave (PTO and sick)

#### TCK-130 Technician time off
- **What:** Employee technicians can open **PTO / Sick** before or during a shift. **Request PTO** accepts individual workdays at least 14 Eastern calendar days ahead. The employee can add a note and sees a reminder to talk to Ben. One submission reserves all selected dates together, including across New Year. Admins can review each day separately.
- **Sick today** requires confirmation and immediately records one approved day for today. The employee cannot schedule sick days. Neither action changes an active shift. Insufficient balance, an existing pending or approved absence or an already-paid paycheck blocks the submission.
- **Where:** `client/src/pages/timeclock-app/components/pto-card.tsx`, `server/timeclock/pto-routes.ts` (`POST /api/timeclock/leave/requests`), `server/timeclock/pto.ts`, `shared/timeclock/leave.ts`.
- **Proof:** `tests/e2e/timeclock-app/pto.spec.ts`, `tests/server/timeclock/pto.test.ts`.

#### TCK-131 Leave balances and history
- **What:** The dialog opens on the current Eastern year with separate PTO and sick days remaining, upcoming absences, history and review notes. Employees see approved leave on the relevant day of their timesheet. Admins have a shortcut to team leave settings.
- **Where:** `client/src/pages/timeclock-app/components/pto-card.tsx`, `client/src/pages/timeclock-app/components/timesheet-table.tsx`, `GET /api/timeclock/pto?year=`.

#### TCK-132 Admin allowances
- **What:** Under **Timeclock → Settings → Paid leave**, admins expand a summary showing the pending count and select an active employee’s PTO or sick balance to set whole days. The shortcut from PTO / Sick opens this section directly. Each allowance must cover approved and pending leave. An optional checkbox applies the same total to next year. The server verifies both years before saving either.
- **Where:** `client/src/pages/timeclock-app/components/admin-pto-settings.tsx`, `PUT /api/timeclock/pto/allowances`.

#### TCK-133 Admin review
- **What:** Approving a pending day adds straight-time pay to the covering unpaid paycheck. Overlapping paychecks block approval. Admins can reject or cancel pending requests to release reserved days. Legacy partial requests and future sick requests cannot be approved. Cancelling approved leave restores the balance and reverses the leave from unpaid payroll. Paid records stay locked.
- **Where:** `server/timeclock/pto.ts`, `PATCH /api/timeclock/pto/:id`, **History & corrections** in Paid leave settings.

#### TCK-134 Admin records approved leave directly
- **What:** Admins can record a full day for an active employee, including corrections within the usual PTO notice window. Sick leave must be for today or earlier. Duplicate, balance and paid-paycheck safeguards apply.
- **Where:** `POST /api/timeclock/leave`, `server/timeclock/pto.ts`, `client/src/pages/timeclock-app/components/admin-pto-settings.tsx`.

#### TCK-135 Leave from calendar events (bot)
- **What:** `record_leave` with a stable `sourceEventId`: a retry with the same source/date/type/hours returns the existing record; a changed or cancelled source is a conflict; any other pending/approved leave that day blocks it.
- **Why:** docs/paid-leave.md (calendar retries must not double-deduct).
- **Where:** `server/pto.ts:155-170`, `server/mcp.ts` `record_leave`.
- **Proof:** server test.

#### TCK-136 Leave on paychecks
- **What:** New paychecks include approved leave minutes (combined PTO + sick in `pto_minutes`) for dates in the period.
- **Where:** `server/pto.ts:38` `approvedPtoMinutes`, `server/payroll.ts:86, 113`.
- **Proof:** same-data comparison.

#### TCK-137 Leave management entry points
- **What:** Admin leave card in Settings for all employees, and a "Leave" dialog per employee on the Users page (never for subcontractors).
- **Where:** `client/src/pages/settings.tsx`, `client/src/pages/admin/users.tsx`.
- **Proof:** browser test `client/src/tests/pto.spec.ts`.

### Wise payouts

#### TCK-140 Wise connection status
- **What:** Paychecks page shows whether Wise is configured (business profile preferred).
- **Where:** `server/routes.ts:1766`, `server/wise.ts:17`.
- **Proof:** server test with fake Wise.

#### TCK-141 Link an employee to a saved Wise recipient
- **What:** "Add Recipient": choose an employee and one of the active recipients already saved in Wise (only id, name, currency, type are shown — never bank details). Re-linking replaces the old link. Legacy options: create by Wise email or US bank (routing/account) details.
- **Where:** `client/src/pages/admin/paychecks.tsx:80-310`, `server/routes.ts:1841` (saved recipients), `:1859` (link), `:1906` (create, legacy), `:1886` (list), `:1957` (delete).
- **Proof:** server test with fake Wise.

#### TCK-142 Pay via Wise (quote + open Wise)
- **What:** For a paycheck, get a Wise quote (fee, rate, target amount; pay-in preference direct debit → balance → debit → bank transfer), then "Open Wise" copies totalPay + fee to the clipboard and opens wise.com's send page with that source amount, so the employee receives totalPay. The transfer itself is done by a person on wise.com.
- **Why:** Notion "SOP: Biweekly Payroll": "You pay = totalPay + Wise fee", stage and send only with Ben's OK.
- **Where:** `client/src/pages/admin/paychecks.tsx:505-700`, `server/routes.ts:1783` (`POST /api/admin/wise/quote`).
- **Proof:** browser test with fake quote.

#### TCK-143 Automated Wise transfer (API, not used by the UI)
- **What:** `POST /api/admin/paychecks/:id/send-wise` claims the paycheck (`dispatch_pending`) before contacting Wise, then quotes, creates and funds a transfer from balance with reference "Paycheck - Name - start to end"; failures leave the claim in place (never auto-retry). `GET .../wise-status` refreshes the status.
- **Why:** Comment: "Persist before contacting Wise. Ambiguous failures deliberately remain claimed; never auto-retry a payment."
- **Where:** `server/routes.ts:1968, 2018`, `server/payroll.ts:157`, `server/wise.ts:176`.
- **Proof:** server test with fake Wise (only if Ben keeps it; see open questions).

### Notifications and background jobs

#### TCK-150 Daily clock-in / clock-out reminder (channel post)
- **What:** Weekdays, at the admin's configured clock-in time (default 09:00) and clock-out time (default 17:00) Eastern, one message is posted to the clocktrack channel ("Good morning! ... remember to clock in" / "End of day reminder! ... clock out"). Checked every minute within a 2-minute window; once per day.
- **Where:** `server/routes.ts:2432-2489`, `server/slack.ts:568, 585`, Settings `Reminder Times` (`PUT /api/settings/reminder-times`, admin, 30-minute steps 05:00–22:30 in the UI).
- **Proof:** job test with fake clock and fake Slack.

#### TCK-151 Follow-up reminders per worker
- **What:** For active employee technicians/managers with "Follow-up Reminders" on (Users page) and reminders not muted: every 5 minutes from 5 min to 4 h after the global clock-in time, if not clocked in, post "*Name* has still not clocked in" with "Snooze for 1 Hour" and "Day Off" buttons; every 5 minutes from the worker's own clock-out time to 4 h after, if still clocked in, post "still clocked in" with the same buttons. Weekdays only.
- **Where:** `server/routes.ts:2491-2550`, `server/slack.ts:454, 511`, `client/src/pages/admin/users.tsx`.
- **Proof:** job test.

#### TCK-152 Overtime watch alert
- **What:** Hourly (and 15 s after start): for each active technician, when current-week billable minutes ≥ 32 h, post once per week "Overtime Watch: *Name* has worked Xh Ym in billable time this week. Only N remain before reaching 40 hours" (or "reached or exceeded 40 hours") as the Slack bot to the overtime channel. A database claim with a 10-minute lease and heartbeat stops duplicates across restarts; failed sends release the claim to retry next hour.
- **Why:** Comment: "The sent marker is persisted so restarts and deployments do not resend it."
- **Where:** `server/routes.ts:2596-2686`, `server/storage.ts` claim helpers, `server/slack.ts:151, 643`.
- **Proof:** server test `server/slack.test.ts` + job test.

#### TCK-153 Drive time alert
- **What:** Every 15 minutes on weekdays, for active employee technicians/managers with drive alerts on: if today's drive ≥ 3 h (TCK-109), post once per day "Drive Time Alert ... exceeding the 3-hour limit" with a "Clock Out Now" button when the current entry is a drive.
- **Where:** `server/routes.ts:2551-2590`, `server/slack.ts:602`.
- **Proof:** job test.

#### TCK-154 Slack action links (no login)
- **What:** Links signed with an HMAC of user id + today's Eastern date (valid that day only): Snooze clock-in or clock-out reminders 1 hour; Day Off mutes all reminders until 23:59:59 Eastern; Drive "Clock Out Now" closes the open entry now (folding a running break). Each posts a confirmation to the clocktrack channel and shows a simple HTML page.
- **Where:** `server/routes.ts:79-87, 2135-2397`.
- **Proof:** server test (valid, wrong token, next-day token, subcontractor refused).

#### TCK-155 Admin "Day Off" switch per worker
- **What:** Users page switch mutes that worker's reminders until the end of today (browser time); switching off clears it.
- **Where:** `client/src/pages/admin/users.tsx` (`toggleMuteMutation`), `PATCH /api/admin/users/:id` `remindersMutedUntil`.
- **Proof:** browser test.

#### TCK-156 Daily calendar digest to Slack
- **ProTech OS:** the "Slack Calendar Digest" card in Settings (with its Send to Slack button) was removed (Ben, Dec 14 2026: cut list A9). The 7 AM job and the guest exclusions are covered by cut list A8.
- **What:** Weekdays at 7:00 Eastern, the first admin with a connected Google Calendar and digest on gets today's events from calendars whose name contains "ProTech" or "Vital", minus events with any excluded guest email, minus titles containing "install"/"installation", minus internal meetings (2+ guests from the admin's email domain). Posted as "Ben's Schedule & Availability - <date>" with time ranges and locations. Settings has "Send to Slack" (same filters) and a guest-exclusion list.
- **Why:** UI text: hide events shared with technicians since they already know them.
- **Where:** `server/routes.ts:2050-2132`, `server/google-calendar.ts:163-253`, `server/slack.ts:270`, `server/routes.ts:1468, 1476` (excluded emails), `client/src/pages/settings.tsx`.
- **Proof:** job test with fake Google and Slack.

#### TCK-157 Notification switches
- **What:** Admin switches: Clock In/Out, Reminders, Approval Requests, Drive Time Alerts, Calendar Digest. (Stored on the signed-in admin's user record; see open question.)
- **Where:** `server/routes.ts:1562, 1574`, `client/src/pages/settings.tsx:625-665`.
- **Proof:** server test.

#### TCK-158 Drive time allowance setting
- **What:** Admin select 0–120 min in 15-min steps ("Unpaid minutes per commute (each way)", default 45). Workers' own allowances (0–240) can also be set via API/MCP `update_user`.
- **Where:** `server/routes.ts:1523, 1529`, `server/worker-management.ts:31`, `client/src/pages/settings.tsx:668-705`.
- **Proof:** server test.

### MCP for GrokBot and other bots

#### TCK-170 MCP endpoint and credentials
- **What:** `POST /mcp` (stateless Streamable HTTP) needs `Authorization: Bearer ttmcp_…`. Every response sets `X-TimeTrack-MCP-Version: 1.3.0` and no-store; `GET /mcp` returns 405. 120 requests per minute per IP. Admin creates named credentials (read-only `admin:read` or read+write, optional expiry) in Settings; the token is shown once; only its SHA-256 hash is stored; revoke any time; "last used" tracked.
- **Why:** docs/grokbot-mcp.md; Notion "Replit Apps: Rowan SOP" §3 (version header shows what is live).
- **Where:** `server/mcp.ts:220-249`, `server/admin-services.ts:39-87`, `client/src/pages/settings.tsx` `GrokbotMcpAccessCard`, `GET/POST /api/admin/mcp/accounts`, `POST /api/admin/mcp/accounts/:id/revoke`.
- **Proof:** server test `server/mcp-auth.test.ts`.

#### TCK-171 Scopes, reasons and idempotency
- **What:** Read tools need `admin:read`; write tools need `admin:write`, a `reason` (3–1000 chars) and an `idempotencyKey` (8–128). Same key + same input replays the stored result; same key + different input is an error; a key still in progress is refused.
- **Where:** `server/mcp.ts:49-52, 97-135`, `server/admin-services.ts:110-148`.
- **Proof:** server test `server/mcp-schema.test.ts`.

#### TCK-172 MCP audit view
- **What:** Each tool call (except the five read-only report tools) is recorded with outcome success/replayed/error. Settings shows the last 50 events.
- **Where:** `server/admin-services.ts:89-108`, `server/mcp.ts`, `GET /api/admin/mcp/audits`.
- **Proof:** server test.

#### TCK-173 MCP output redaction
- **What:** Passwords, OAuth tokens, token hashes, coordinates, confirmation tokens and bank details are removed from all MCP output and audit data.
- **Where:** `server/admin-services.ts:48-60`.
- **Proof:** server test `server/mcp-auth.test.ts`.

#### TCK-174 Safe time-entry edits by bots
- **What:** `get_time_entry_snapshot` returns an `expectedSnapshot`; `update_time_entry` must send it back (compare-and-swap). Bot writes also refuse overlaps with the worker's other entries, archived workers, unknown projects, and any entry inside a period that already has a paycheck. Deletion needs `preview_delete_time_entry` first: a 10-minute HMAC-signed token tied to the entry's snapshot.
- **Why:** docs/grokbot-mcp.md: prevents a stale GrokBot response from overwriting a newer admin edit.
- **Where:** `server/admin-services.ts:247-351`.
- **Proof:** server test.

#### TCK-175 Bot request approvals are race-safe
- **What:** Bot approve sets the request to `processing` first, applies the change with the same checks as TCK-174, then marks it approved by "grokbot"; on failure it goes back to pending.
- **Where:** `server/admin-services.ts:357-408`.
- **Proof:** server test.

#### TCK-176 Weekly inconsistency review
- **What:** `review_weekly_inconsistencies` for a Monday–Sunday New York week: open shifts, invalid ranges, invalid breaks, missing projects, entries over 16 h, overlaps, and per-worker raw, drive-excluded and billable minutes.
- **Where:** `server/admin-services.ts:208-245`.
- **Proof:** server test.

#### TCK-177 Read-only payroll reports for bots
- **What:** `get_time_entries_detailed`, `get_payroll_hours_summary` (TCK-107), `get_leave_and_off_days`, `get_time_entry_issues` take inclusive Eastern `start`/`end` (≤ 366 days) and optional `userId` and/or partial `userName`. Read-only repeatable-read transactions; include warnings/limitations text. Issues: open, non-positive, > 16 h, invalid break total, break outside entry, unresolved break, duplicate, overlap.
- **Where:** `server/payroll-read-reports.ts`, `server/mcp.ts:80-96`.
- **Proof:** server test `server/payroll-read-reports.test.ts`.

#### TCK-178 Paycheck overtime for the payroll bot
- **What:** `get_paycheck_overtime(userId, periodStart, periodEnd)` returns per-week and period regular/OT/excluded-drive minutes by TCK-103, plus any saved paycheck for the exact dates with its override status and differences. Never writes.
- **Why:** Notion S41: the payroll bot must use this figure as-is for QBO overtime.
- **Where:** `server/paycheck-read-report.ts`, `server/mcp.ts:71-79`.
- **Proof:** server test `server/paycheck-read-report.test.ts` + same-data comparison.

#### TCK-179 QuickBooks sync removed
- **What:** No QuickBooks screen, route or MCP tool remains; the old admin page is gone. Tables stay for history.
- **Why:** replit.md "Discontinued sync".
- **Where:** `server/quickbooks-mcp.test.ts`, `tests/quickbooks-removed.spec.ts`.
- **Proof:** server + browser test (tool list has no QuickBooks tools).

### Platform

#### TCK-190 Address autocomplete everywhere
- **What:** All address fields (projects, new project at clock-in, manual entry, late clock-in, clock-out request) suggest up to 5 US street addresses after 3 characters (300 ms debounce, biased within 50 km of the GPS point when known). Errors are shown; free text is allowed.
- **Why:** replit.md "Address Autocomplete".
- **Where:** `client/src/components/address-autocomplete.tsx`, `client/src/lib/geocoding.ts` `searchAddresses`, `server/routes.ts:1300`, `server/address-geocoding.ts`.
- **Proof:** server test `server/address-geocoding.test.ts`; browser test.

#### TCK-191 Mobile-friendly dialogs
- **What:** Dialogs stay inside the visible area when the phone keyboard opens (visual-viewport tracking) and close cleanly without leaving the page blocked.
- **Where:** `client/src/components/ui/dialog.tsx` (customized), `tests/manual-entry-fit.spec.ts`, `tests/time-entry-edit.spec.ts`.
- **Proof:** browser tests at phone width.

#### TCK-192 Static caching and compression
- **What:** Production serves gzip; built assets cached 1 year immutable; HTML no-cache. Vendor chunks split.
- **Why:** replit.md "Performance Optimizations".
- **Where:** `server/static.ts`, `vite.config.ts`.
- **Proof:** server test of headers (Vercel equivalent).

#### TCK-193 Geolocation permission header
- **What:** Every response sends `Permissions-Policy: geolocation=(self)`.
- **Where:** `server/index.ts:26-29`.
- **Proof:** server test.

## MCP tools

All 32 tools (`server/mcp.ts`), server name `timetrack-pro`, version 1.3.0. "Audit" = recorded in `mcp_audit_events`.

| Tool name | Read/write | What it does | Where |
| --- | --- | --- | --- |
| `get_paycheck_overtime` | read (`admin:read`, not audited) | Paycheck regular/OT minutes per Sun–Sat week for a user and date range, with saved paycheck comparison | `server/mcp.ts:71`, `server/paycheck-read-report.ts` |
| `get_time_entries_detailed` | read (not audited) | Entries overlapping a date range with gross/net minutes, breaks, source, last edit | `server/mcp.ts:81-96`, `server/payroll-read-reports.ts:126` |
| `get_payroll_hours_summary` | read (not audited) | Daily, Mon–Sun weekly and period worked-hour totals with OT over 40 h | `server/payroll-read-reports.ts:178` |
| `get_leave_and_off_days` | read (not audited) | Dated PTO/sick records in a range, all statuses | `server/payroll-read-reports.ts:131` |
| `get_time_entry_issues` | read (not audited) | Overlap, duplicate, open, non-positive, long, break problems | `server/payroll-read-reports.ts:146` |
| `list_users` | read | Employees and subcontractors (optionally include archived) | `server/mcp.ts:137` |
| `list_leave` | read | Yearly PTO and sick balances and leave records, optional user | `server/mcp.ts:138` |
| `set_leave_allowance` | write | Set annual PTO or sick allowance in multiples of eight hours | `server/mcp.ts:152` |
| `record_leave` | write | Record approved leave for a date, with calendar source id | `server/mcp.ts:156` |
| `cancel_leave` | write | Cancel pending or approved leave, restore balance and unpaid pay | `server/mcp.ts:160` |
| `create_user` | write | Create employee login or tracking-only subcontractor | `server/mcp.ts:164` |
| `update_user` | write | Update worker fields (name, email, role, rate, vendor, end date, drive allowance, reminders, password) | `server/mcp.ts:168` |
| `list_projects` | read | All projects with status | `server/mcp.ts:172` |
| `list_time_entries` | read | Entries for ≤ 31 days, optional user, coordinates removed | `server/mcp.ts:173` |
| `review_weekly_inconsistencies` | read | Mon–Sun week checks and billable totals | `server/mcp.ts:181` |
| `get_time_entry_snapshot` | read | Entry plus `expectedSnapshot` for safe updates | `server/mcp.ts:185` |
| `preview_delete_time_entry` | read | Entry plus 10-minute delete confirmation token | `server/mcp.ts:189` |
| `delete_time_entry` | write | Delete the previewed entry with its token | `server/mcp.ts:193` |
| `create_time_entry` | write | Manual entry for an active worker (overlap and paycheck checks) | `server/mcp.ts:197` |
| `update_time_entry` | write | Compare-and-swap entry update | `server/mcp.ts:201` |
| `deactivate_user` | write | Archive a worker | `server/mcp.ts:205` |
| `reactivate_user` | write | Reactivate a worker | `server/mcp.ts:206` |
| `create_project` | write | Create a project | `server/mcp.ts:207` |
| `update_project` | write | Update or archive a project | `server/mcp.ts:208` |
| `list_pending_requests` | read | Pending clock-in and clock-out requests | `server/mcp.ts:209` |
| `approve_clock_in_request` | write | Approve a clock-in request | `server/mcp.ts:210` |
| `reject_clock_in_request` | write | Reject a clock-in request (reason stored) | `server/mcp.ts:211` |
| `approve_clock_out_request` | write | Approve a clock-out request | `server/mcp.ts:212` |
| `reject_clock_out_request` | write | Reject a clock-out request | `server/mcp.ts:213` |
| `list_paychecks` | read | Paycheck summaries with user names, no payment credentials | `server/mcp.ts:214` |
| `get_approval_setting` | read | Whether technician time changes need approval | `server/mcp.ts:215` |
| `update_approval_setting` | write | Turn the approval requirement on/off | `server/mcp.ts:216` |

Known MCP defect kept for parity decisions: Date fields come out as `{}` (audit A-TCK-04).

## Open questions for Ben

1. **Settings that only change the admin's own row.** The Slack switches, drive time allowance and reminder times in Settings are saved on the signed-in admin's user record, but clock events, approvals and payroll use each technician's own values. Should these be company-wide settings (as the screen says), or per-worker settings shown on the Users page? Payroll depends on the answer (drive allowance).
2. **Reports period vs payroll period.** Admin Reports use Monday-anchored two-week periods and Mon–Sun overtime; paychecks and QBO use Sunday–Saturday periods anchored 25 Oct 2026. Keep Reports as they are, or switch them to the QBO period?
   - **Ben, 2026-12-09:** Reports switch to the QuickBooks Sunday–Saturday period (D-06).
3. **Four different overtime numbers.** Paycheck OT (Sun–Sat, after drive exclusions), Reports OT (Mon–Sun, after drive exclusions, browser time), `get_payroll_hours_summary` OT (Mon–Sun, no exclusions) and the 32 h watch (Mon–Sun, includes open shifts). All are kept as listed. Confirm that only paycheck OT is used for pay.
   - **Ben, 2026-12-09:** One rule everywhere: overtime is any time over 40 hours in a Sunday–Saturday week, after the drive-time rule (D-11, D-12). Reports, timesheet, the bots' hours summary and the 32-hour warning all use it.
4. **Automated Wise send.** The API route that sends money through Wise is not used by the screen (which opens wise.com with totalPay + fee). Port it, or drop it? If kept, its amount rule (employee receives totalPay − fee) conflicts with the SOP.
5. **Technicians deleting their own entries.** The server allows a technician to delete their own time entries without approval (no screen offers it). Keep or restrict to admins?
6. **Rejection reasons.** The Requests page says the reason "will be shared with the technician", but techs only ever see pending requests. Should My Requests show recent approved/rejected items?
7. **Bot edits locked by payroll, web edits not.** MCP refuses changes to entries inside any saved paycheck period; the admin web edit does not. Which rule should ProTech OS use?
8. **Self sign-up.** Keep open sign-up for any company email (creates a technician immediately) once ProTech OS login exists?
   - **Ben, 2026-12-09:** No. ProTech OS login replaces self sign-up (D-07).
9. **Daily digest owner.** The 7 AM digest is "Ben's Schedule & Availability" and uses the first admin with a connected calendar and the calendars named "ProTech"/"Vital". Keep tied to Ben's account, and are those calendar names still right? *(D-44: it now reads the calendar connected in Admin → Integrations, with the guest exclusions of the admin who connected it; the "ProTech"/"Vital" names are kept.)*
10. **Payroll Cost Calculator rates.** PA SUI 3.69% and the 2025 Social Security wage base 176,100 are hard-coded. Should they become editable settings?
11. **QuickBooks history tables and legacy Wise bank details.** Migrate the QuickBooks tables as read-only history, or leave them? Legacy `wise_recipients.account_details` may hold bank numbers — confirm they should not be copied.
12. **Managers vs project managers.** "Manager" is remote-only and cannot open Reports; "Project Manager" can edit everyone's time. Confirm both roles map onto ProTech OS roles (plan §2 lists Project Manager and Technician, not Manager).

## ProTech OS status

Lives at `/timeclock`. Client: `client/src/pages/timeclock-app/` (the app's own pages, with their own QueryClient that
sends the app's `/api/...` paths to `/api/timeclock/...`). Server: `server/timeclock/`, where the app's Express 4 routes
run in a sub-app behind ProTech OS sign-in and the Timeclock level (`server/timeclock/index.ts`, the same bridge as
Projects and Inventory). Tables: pg schema `timeclock` (`shared/schema/timeclock.ts`, with the app's table and column
names; migration `0014_timeclock.sql`). Shared rules: `shared/timeclock/` (drive time, weekly hours, payroll period).

Tests:
- "app server": the app's own server tests, ported to vitest (`tests/server/timeclock/*.test.ts`).
- "module" and "features": ProTech OS module tests (`tests/server/timeclock-module.test.ts`, `tests/server/timeclock-features.test.ts`).
- "app browser": the app's own Playwright tests, ported (`tests/e2e/timeclock-app/*.spec.ts`). They run in the desktop project, set their own phone or desktop sizes, and answer the API themselves, as in the app.
- "browser": ProTech OS browser tests against the real server (`tests/e2e/timeclock.spec.ts`), on desktop and phone. They include clocking in with the browser's GPS permission.

### Roles (Q12, a default for Ben)

| ProTech OS Timeclock level | Acts in the app as | Built-in roles at this level |
| --- | --- | --- |
| manage | admin: everyone's time, approvals, projects, workers, settings, payroll and Wise | Admin |
| edit | the worker's own Timeclock role. By default that is technician (own time and requests). An admin can set it on the Timeclock Users page to `manager` (remote-only clock-in, TCK-012) or `project_manager` (Reports, and editing anyone's time, TCK-004). A person with the built-in Project Manager role gets `project_manager` automatically | Project Manager (D-34), Technician, Virtual Assistant |
| view | read only (GET requests) | none |

**Ben, Dec 10 (D-34):** Project Managers have Timeclock **edit**, so only Admin sees payroll, paychecks and Wise, as in
the app. They act as the app's `project_manager` (set automatically for the built-in Project Manager role; migration
0019 moved existing rows). The Virtual Assistant (Timeclock edit) acts as a technician unless set to "Manager"
(remote-only) on the Users page. Bot tokens that use the `timeclock_*` admin tools need a user with Timeclock manage
(Admin).

### Changed to fit ProTech OS

| Area | In ProTech OS |
| --- | --- |
| TCK-001–003 sign-in, sign-up, session (D-07, A-TCK-25) | ProTech OS login. There are no sign-up, login or logout routes. On first use, a ProTech OS person is linked to their Timeclock worker row (matched by email, ignoring case), or a new row is made. Archived workers, and workers whose sign-in is turned off, cannot use Timeclock. |
| TCK-004/005 roles | Set by the ProTech OS Timeclock level (table above), and checked on the server for every request. |
| TCK-006 theme | The app's header switch was removed (D-41): the ProTech OS shell's light/dark setting applies. The unused `theme-toggle.tsx` and `user-menu.tsx` files were deleted (cut list A9). ProTech colours and fonts (A-TCK-26: no Google Fonts). |
| Header, menu and greeting (D-41) | The header reads "Timeclock" (renamed from "TimeTrack Pro", D-41) with no clock logo tile. The avatar menu is a neutral "Timeclock menu" button with the same admin links, Reports, My Requests and Settings; its name block and Sign Out were removed (the shell signs out). The dashboard's "Welcome back" line was removed. "PTO / Sick" is a text link under the location choices rather than a filled tile among them (same dialog). The bottom tab bar floats on phones (pages leave room for it) and is docked in the header from 768 px wide, so it never covers the timesheet. |
| TCK-007 installable app | ProTech OS's own manifest, icons and service worker: all of ProTech OS installs to the home screen. |
| TCK-013 GPS to street address | Browser geolocation as before. The OpenStreetMap lookup now goes through `/api/timeclock/geocode/reverse`, because ProTech OS's page security lets the browser talk only to ProTech OS. |
| TCK-021, 035, 038, 150–153 Slack (D-10, D-16) | ProTech OS notifications, with the same wording and triggers. Clock events, requests, the overtime watch and the time-change audit go to the people with Timeclock manage. Reminders go to the worker, and also to the managers who used to read the clocktrack channel. The Slack buttons now open `/timeclock/reminder`, which acts only when a button is pressed (POST). Each action has its own token, which expires at the end of the Eastern day and is compared in constant time (A-TCK-18). |
| TCK-034/157/158 company settings (A-TCK-09) | The notification switches, reminder times and drive allowance are company settings; in the app they changed only the admin's own row. Until they are first saved, they read the first admin's row, as the app did. Saving the drive allowance sets every employee's allowance, because payroll reads each worker's own; bots can still change one worker's. Follow-up clock-out reminders use the company clock-out time; the app read each technician's own time, which no screen could set. |
| TCK-036/037 requests (A-TCK-06/08/24) | Same screens. Each request is checked like an admin edit: clock-out after clock-in, and the break within the entry. Approve and reject claim the request first, so it is applied once. A rejection notifies the technician, and My Requests lists the last 30 days of decisions with the reason. |
| TCK-040/041/053 weeks and overtime (D-06, D-11, D-12, A-TCK-16) | One rule everywhere, the paycheck rule (`computeOvertimeBreakdown`): overtime is time over 40 hours in a Sunday–Saturday Eastern week, after the drive-time rule, with each entry counted on its clock-in day. The timesheet and calendar weeks run Sunday–Saturday, and the timesheet's Work Hours card shows overtime when there is any. Reports use the QuickBooks two-week period (anchored on Sunday 25 Oct 2026). |
| TCK-043/044/156 Google Calendar (Q9, D-44) | One Google Calendar for the company: the one connected in **Admin → Integrations** (integrations.md INTG-045..INTG-054), read through the shared calendar service. No per-person connect: Settings' Google Calendar card says "Uses the calendar connected in Admin → Integrations" (a link) and shows the connected account, last read and last error; `GET /api/timeclock/calendar/connect` answers 409 with that link. The **Calendar page** shows approved leave and the connected calendar's week to Time Clock admins (it is Ben's calendar; others see "shown to Time Clock admins only"). The **7 AM digest** (and Settings' **Send to Slack**) reads today's events (Eastern) from the ticked calendars whose name contains "ProTech" or "Vital" (all ticked calendars when none does), applies the app's filters (excluded guests of the admin who connected, "install" titles, internal meetings by the connected account's domain), and sends "Ben's Schedule & Availability" as a Time Clock notification (D-16; once a day for the job), when the company "Calendar Digest" switch is on. Not connected: each says "Google Calendar is not connected. An admin connects it in Admin → Integrations." The account email comes from the primary calendar, so no extra email scope is asked (A-TCK-23). The old per-person `user_calendar_credentials` table is kept, unused. |
| TCK-056 CSV (A-TCK-21) | Quotes inside a cell are doubled. Cells that start with `=`, `+`, `-` or `@` get a leading `'`. |
| TCK-058 delete (A-TCK-05) | Admins only; the app also let technicians delete their own entries. |
| TCK-059 manual entry (A-TCK-11, A-TCK-22) | The server reads the times as Eastern time (Vercel runs in UTC). The dialog's default date is the Eastern date. |
| TCK-074 project hours (A-TCK-12) | Archived workers keep their names. |
| TCK-080 employee users (D-07) | Employees are ProTech OS users. Add User explains this, and everyone with Timeclock access in ProTech OS appears on the Users page. The edit dialog keeps display name, role and the sign-in switch; passwords are managed in ProTech OS. |
| TCK-123 automatic paychecks (A-TCK-10, A-TCK-29) | The daily `timeclock-paychecks` job refreshes drafts from confirmed settings. It cannot approve, pay or change an approved snapshot. |
| TCK-140–143 Wise (Q4, A-TCK-19/20/28) | Status, saved recipients, linking and quotes work once `WISE_API_TOKEN` is set. **The send route never sends money:** it answers 501, "not switched on in ProTech OS". The status route reads only the saved status. Bank details are never stored or returned. The legacy form creates a Wise recipient only when outbound sends are switched on. |
| TCK-170–173 MCP | One ProTech OS MCP endpoint, with a REST mirror. The existing tools keep their names as `timeclock_<name>`; no user-admin tools were added, and create/update_user take no password or role (A-TCK-17). Bots use ProTech OS bot tokens with `timeclock:read` or `timeclock:write`, for a user with Timeclock manage. Dates come out as ISO strings (A-TCK-04). Reasons, idempotency keys and the MCP audit list are kept, and admins can expand Recent MCP activity in Settings to load the last 50 events. Token setup lives only in Admin → Bot tokens. |
| TCK-179 QuickBooks | Nothing to call: the sync was removed before the port. The tables are kept as history. |
| TCK-190 address search (A-TCK-02) | Needs sign-in, and allows 60 searches a minute per person. |
| TCK-192 caching | ProTech OS's static server: hashed assets are immutable, HTML is no-cache. |
| Timers (A-TCK-10) | Scheduled jobs in `vercel.json`: `timeclock-minute` (reminders, follow-ups, drive alerts, audit delivery), `timeclock-overtime-watch` (hourly), `timeclock-paychecks` (daily) and `timeclock-calendar-digest` (7 AM Eastern on weekdays; reads the calendar connected in Admin → Integrations). The "already sent" markers are stored in the database. |
| Other audit items Ben picked | A-TCK-01: project routes need sign-in, renaming needs an admin, and only known fields are accepted. A-TCK-03: no seed users or demo data; the signing key is made on first use and kept in the database. A-TCK-20: the unused Wise, Slack and sidebar code is not ported. A-TCK-27: Record a Day, GPS capture and the location lists are shared code. A-TCK-30: errors are logged, never re-thrown. |

### Payroll operations

The current workflow supersedes manual paycheck creation, the cost calculator, editable history, the separate overtime approval and weekly Wise review described in the original app inventory.

1. In **Settings → Payroll**, confirm each active employee’s terms and overtime eligibility. Overtime pays 1.5× the hourly rate. For salary, Timeclock annualizes the entered amount and divides by 2,080 hours (40 hours × 52 weeks), regardless of pay frequency. The displayed rates round to cents. Earnings use the full rate until the overtime total is rounded. The effective date starts a complete pay period. QuickBooks biweekly uses the Sunday cycle anchored October 25, 2026. Existing Wise recipients start with the Monday cycle anchored November 9, 2026. Optional production-only `TIMECLOCK_SALARY_HINTS` contains arrays of unique names under `wise` and `quickbooks`. These only prefill initial form values. No person is enrolled by name. Tracking-only subcontractors and archived workers cannot be enrolled.
2. **Paychecks → Upcoming** calculates from timesheets and approved paid leave. Salary conversions use 52 weeks, 26 biweekly periods or 12 months per year. Paid leave adds eight hours per day to hourly pay and is already included in salary. Check the weekly overtime calculation, drive exclusions and open time issues. Only admins using a signed-in session can approve closed periods.
3. Grok can read `timeclock_list_payroll_handoffs` through the universal MCP connection with Timeclock manage and read access. Use only the current approved ID for the existing payment routine. Verify provider identity, amounts and history first. Stop on an existing or uncertain payment. Approval never sends money, starts a second routine or authorizes QuickBooks submission. A changed source hides its handoff.
4. **Paychecks → Ledger** retains legacy checks as unverified until reconciled. Record provider evidence with a unique per-employee payment reference, gross, deductions and net. Grok can return submitted, paid or failed evidence through `timeclock_record_payroll_receipt` with write scope, reason and an idempotency key. All amounts are integer USD cents. A submitted or failed record leaves the queue. Resolve discrepancies with the provider before appending evidence. Only admins can add a separate signed adjustment to a paid row.

Coverage includes `timeclock-pay-runs.test.ts`, `pay-run-calculation.test.ts`, `pay-settings.spec.ts` and `pay-runs.spec.ts`.

**Phase 6 (data move):** `server/datamove/copiers/timeclock.ts` (tests `tests/server/datamove/timeclock.test.ts`) copies
every table the module uses, with its ids: workers, projects, time entries, clock-in and clock-out requests, paychecks
(total pay checked), paid-leave allowances and requests, Wise recipients, the QuickBooks employee map and sync log
(history), the bot audit list and `app_settings` (approval switch, paycheck provenance, alert markers, the time-change
audit outbox). Workers keep their Replit role (D-34 changes only what a person without Timeclock manage acts as);
employees are linked to the ProTech OS person with the same email (`core_user_id`), an unmatched employee is copied and
links on first use, subcontractors are never matched. Project clients go through the customer matching (listed when
no D-Tools customer matches; no link is stored). Company settings (A-TCK-09): the notification switches, reminder times
and drive allowance are written as the `company:*` settings from the app's admin account, the first active admin in the
app's own table order, which is the row its reminder job read (the app's defaults where that row has none); a company
setting already saved in ProTech OS is kept and reported. Not copied: password hashes, Wise `account_details` (bank
details), and the `session`, `user_calendar_credentials` (Google tokens), `quickbooks_tokens`, `mcp_service_accounts`
and `mcp_idempotency_records` tables.

### Feature → test map

| Feature | Test |
| --- | --- |
| TCK-001 Email + password sign-in (replaced: ProTech OS login) | module: maps ProTech OS levels onto the app roles and links workers by email (401 when signed out or archived); browser: every test signs in |
| TCK-002 Self sign-up (removed, D-07) | module: maps ProTech OS levels… (sign-up and login routes 404) |
| TCK-003 Long-lived session (replaced) | ProTech OS sessions (tests/server/auth.test.ts) |
| TCK-004 Four roles | module: maps ProTech OS levels… (manage → admin, edit → technician, stored manager/project_manager); app server: permissions.test.ts; app browser: project-manager.spec.ts |
| TCK-005 Page and menu access by role | browser: roles: the virtual assistant clocks their own time only…; app browser: project-manager.spec.ts (PM cannot open admin pages; technicians get no Reports); module: view level only reads |
| TCK-006 Light/dark theme (ProTech OS theme) | tests/e2e/shell.spec.ts (light and dark mode); the header toggle on every Timeclock page |
| TCK-007 Installable app (replaced) | browser: installable and cached like the app… |
| TCK-010 Clock in with location type | module: clocks in with GPS and a project… (already clocked in); browser: a technician clocks in on-site with GPS… |
| TCK-011 Project required for job types | module: clocks in with GPS… (400 without a project); app browser: project-experience.spec.ts |
| TCK-012 Managers clock in to Remote only | app server: manager-clock-in.test.ts; app browser: manager-remote-only.spec.ts |
| TCK-013 GPS capture and street address | browser: a technician clocks in on-site with GPS… (browser geolocation permission, address saved on the entry); module: Google Calendar reports not connected; GPS addresses come through ProTech OS; app server: time-entry-switch.test.ts (coordinate pairs) |
| TCK-014 Add a project while clocking in | app browser: project-experience.spec.ts (new project address suggestions populate the field) |
| TCK-015 Project picker | app browser: project-experience.spec.ts (home selection collapses…) |
| TCK-016 Optional notes at clock-in | app browser: project-experience.spec.ts (compact clock-in… optional notes) |
| TCK-017 Clock out | module: clocks in with GPS… (clock-out with notes); browser: a technician clocks in…; app browser: switch-activity.spec.ts |
| TCK-018 Breaks | module: clocks in with GPS… (already on break); browser: a technician clocks in… takes a break |
| TCK-019 Live shift banner | browser: a technician clocks in… (Clocked In / On Break, project); app browser: switch-activity.spec.ts |
| TCK-020 Switch activity | app server: time-entry-switch.test.ts; module: clocks in with GPS… (switch; a stale entry gets 409); app browser: switch-activity.spec.ts |
| TCK-021 Clock event posts (changed: notifications) | module: clocks in with GPS… managers get the clock events (and the company switch turns them off) |
| TCK-030 Request a late clock-in | features: TCK-030/031/032/034/035…; module: time-change requests… |
| TCK-031 Adjust clock-in | features: TCK-030/031/032/034/035… (owner check; one pending request per entry) |
| TCK-032 Adjust clock-out | features: TCK-030/031/032/034/035…; module: time-change requests… (clock-out before clock-in refused) |
| TCK-033 Record a Day | module: time-change requests… (request with clock-out and break; marked manual on approval); features: … (an admin's own applies at once); app browser: project-experience.spec.ts (adjustment dialogs fit mobile) |
| TCK-034 Require-approval switch | features: TCK-030/031/032/034/035… (switched off: applied by "auto") |
| TCK-035 Request alerts (changed: notifications) | module: time-change requests… (managers notified, with the Requests link); features: … "(auto-applied)" |
| TCK-036 Admin request queue | browser: a time-change request is approved by an admin…; module: time-change requests… (applied once) |
| TCK-037 My Requests | browser: a time-change request… (pending banner); module: time-change requests… (recent decisions with the reason) |
| TCK-038 Time-change audit (changed: notifications) | app server: time-change-audit.test.ts; module: time-change requests… (delivered to managers); module: reminders… (drive clock-out audited) |
| TCK-040 Weekly timesheet (changed: Sunday weeks) | app browser: timesheet-order.spec.ts; browser: a technician clocks in… (the timesheet starts on Sunday and lists the entry) |
| TCK-041 Weekly summary cards (changed: one overtime rule) | app server: drive-time.test.ts and payroll-read-reports.test.ts (the shared rule); browser: a technician clocks in… (timesheet) |
| TCK-042 Admin manual entry on the timesheet | module: workers: … manual entry in Eastern time; app browser: manual-entry-fit.spec.ts |
| TCK-043 Google Calendar view (D-44) | module: Google Calendar reports not connected…; calendar-connection.test.ts "Time Clock: the 7 AM digest and the Calendar page…" (week of events, admins); browser: settings offer calendar digest filters and load admin MCP activity on demand |
| TCK-044 Calendar connect/disconnect (Admin → Integrations, D-44) | module: Google Calendar reports not connected… (connect answers 409 with the Admin → Integrations link); calendar-connection.test.ts (Connect / Disconnect) |
| TCK-050 Report period (changed: QuickBooks period, D-06) | browser: a time-change request is approved…; Reports use the QuickBooks period; app server: payroll-period.test.ts |
| TCK-051 Report filters | app browser: project-experience.spec.ts (reports fit mobile widths… selected filters); app browser: project-manager.spec.ts |
| TCK-052 Report stat cards | app browser: project-experience.spec.ts (reports…); the shared rule: payroll-read-reports.test.ts (one overtime rule…) |
| TCK-053 Reports overtime (changed: one rule, D-12) | app server: payroll-read-reports.test.ts (one overtime rule: drive exclusions first… same as paychecks); paycheck-read-report.test.ts |
| TCK-054 Entries by week and day | app browser: time-entry-edit.spec.ts; project-experience.spec.ts |
| TCK-055 Hours by technician, by project, locations | app browser: project-experience.spec.ts (reports fit mobile widths with long job names) |
| TCK-056 CSV export (changed: escaping, A-TCK-21) | `csvCell` in reports.tsx; the app browser report tests open the page that builds it (the download itself is not checked) |
| TCK-057 Admin/PM edit of any entry | features: TCK-057/058/060…; app browser: time-entry-edit.spec.ts; project-manager.spec.ts |
| TCK-058 Delete a time entry (changed: admins only) | features: TCK-057/058/060…; module: time-change requests… (technician gets 403); app browser: time-entry-edit.spec.ts |
| TCK-059 Manual entry for any worker | module: workers: … manual entry in Eastern time; features: TCK-074/083… (archived worker refused); app browser: subcontractors.spec.ts |
| TCK-060 Worker list for time adjustment | features: TCK-057/058/060… |
| TCK-070 Project list and search | app browser: projects-mobile-delete.spec.ts |
| TCK-071 Add and edit project | module: projects need sign-in, renames need an admin…; app browser: projects-mobile-delete.spec.ts |
| TCK-072 Archive project | module: projects need sign-in… (archive) |
| TCK-073 Delete project only when unused | app server: project-deletion.test.ts; module: projects need sign-in… (409) |
| TCK-074 Project hours dialog | features: TCK-074/083…; app browser: projects-mobile-delete.spec.ts (hours dialog) |
| TCK-080 Employee users (changed: ProTech OS users) | module: workers: employees come from ProTech OS…; app browser: subcontractors.spec.ts (employee creation points to ProTech OS); project-manager.spec.ts (edit the role) |
| TCK-081 Tracking-only subcontractors | app server: subcontractors.test.ts; module: workers…; app browser: subcontractors.spec.ts |
| TCK-082 Subcontractors excluded from payroll, PTO and reminders | app server: subcontractors.test.ts; payroll-read-reports.test.ts |
| TCK-083 Archive and reactivate workers | features: TCK-074/083…; app browser: subcontractors.spec.ts |
| TCK-084 Users page filters and counts | app browser: subcontractors.spec.ts (filters…) |
| TCK-100 Drive-time exclusion | app server: drive-time.test.ts; payroll-calculation.test.ts |
| TCK-101 Current-week billable minutes (changed: Sunday week) | app server: weekly-hours.test.ts; module: the 32-hour warning… |
| TCK-102 Paycheck period | app server: payroll-period.test.ts; app browser: paychecks-recalculate.spec.ts (QuickBooks defaults across DST) |
| TCK-103 Paycheck regular/overtime split | app server: paycheck-read-report.test.ts; features: TCK-120/121/124… (45 hours → 5 hours overtime) |
| TCK-104 Paycheck pay formula | app server: paycheck-read-report.test.ts; features: TCK-120/121/124… |
| TCK-105 Manual overtime override retired | paycheck-overtime.spec.ts |
| TCK-106 Legacy recalculation retired | paychecks-recalculate.spec.ts |
| TCK-107 Hours summary (changed: one rule, D-11/D-12) | app server: payroll-read-reports.test.ts (one overtime rule…) |
| TCK-108 Overtime watch threshold (changed: Sunday week) | module: the 32-hour warning…; app server: slack.test.ts |
| TCK-109 Drive time alert threshold | module: reminders: … drive alert |
| TCK-110 Paid leave units | app server: pto.test.ts; app browser: pto.spec.ts |
| TCK-111 Cost calculator retired | pay-runs.spec.ts |
| TCK-112 Minutes in the project hours dialog | app browser: projects-mobile-delete.spec.ts (hours dialog) |
| TCK-120 Timesheet preview | pay-run-calculation.test.ts |
| TCK-121 Approve once | timeclock-pay-runs.test.ts |
| TCK-122 Employee terms and rate history | pay-settings.spec.ts |
| TCK-123 Automatic payroll previews | timeclock-pay-runs.test.ts and timeclock-module.test.ts |
| TCK-124 Read-only ledger | pay-runs.spec.ts |
| TCK-125 Deletion disabled | timeclock-features.test.ts |
| TCK-126 Provider evidence and signed adjustments | timeclock-pay-runs.test.ts |
| TCK-127 Payroll locking | timeclock-pay-runs.test.ts and pto.test.ts |
| TCK-130 Technician leave request | app server: pto.test.ts; app browser: pto.spec.ts |
| TCK-131 Leave balances and history | app browser: pto.spec.ts |
| TCK-132 Admin allowances | app server: pto.test.ts; app browser: pto.spec.ts |
| TCK-133 Admin review | app server: pto.test.ts; app browser: pto.spec.ts |
| TCK-134 Admin records approved leave | app server: pto.test.ts; app browser: pto.spec.ts (scoped employee leave…) |
| TCK-135 Leave from calendar events (bot) | app server: pto.test.ts (the same sourceEventId is recorded once); mcp-schema.test.ts |
| TCK-136 Leave on paychecks | app server: pto.test.ts; payroll-calculation.test.ts |
| TCK-137 Leave management entry points | app browser: pto.spec.ts (desktop Users exposes scoped employee leave…) |
| TCK-140 Wise connection status | features: TCK-140/141/142… (fake Wise); module: paychecks… (not configured) |
| TCK-141 Link a saved Wise recipient (changed: no bank details) | features: TCK-140/141/142…; module: paychecks… (A-TCK-19) |
| TCK-142 Pay via Wise (quote) | features: TCK-140/141/142… (balance preferred; no transfer calls) |
| TCK-143 Automated Wise transfer (switched off, Q4) | module: paychecks… Wise never sends; browser: paychecks… no automatic Wise send |
| TCK-150 Daily reminders (changed: notifications) | module: reminders: daily… |
| TCK-151 Follow-up reminders | module: reminders: … follow-up |
| TCK-152 Overtime watch alert | module: the 32-hour warning… (once per week; the claim is kept) |
| TCK-153 Drive time alert | module: reminders: … drive alert |
| TCK-154 Reminder action links (changed: reminder page + POST, A-TCK-18) | module: reminders: … snooze / day off by signed POST (wrong action, forged and expired tokens refused); browser: a reminder opens the Timeclock reminder page… |
| TCK-155 Admin "Day Off" switch | module: reminders… (a muted worker is skipped; the day-off action); app browser: subcontractors.spec.ts (Users page switches) |
| TCK-156 Calendar digest | module: Google Calendar reports not connected… (digest job and the Send button); calendar-connection.test.ts "Time Clock: the 7 AM digest…" (ProTech/Vital calendars, the app's filters, Send to Slack) |
| TCK-157 Notification switches (changed: company-wide) | module: clocks in with GPS… (switching off stops clock events); browser: settings: notifications replace Slack… |
| TCK-158 Drive time allowance setting (changed: company-wide) | module: company settings: drive time allowance sets every employee… |
| TCK-170 MCP endpoint and credentials (changed: ProTech OS tokens) | module: offers the app’s tools as timeclock_* to bot tokens…; app server: mcp-auth.test.ts |
| TCK-171 Scopes, reasons and idempotency | module: offers the app’s tools… (write needs timeclock:write; a reused key is replayed); app server: mcp-schema.test.ts |
| TCK-172 MCP audit view | module: offers the app’s tools… (the audit list shows "replayed"); browser: settings… |
| TCK-173 Output redaction (changed: ISO dates) | app server: mcp-auth.test.ts; quickbooks-mcp.test.ts; module: offers the app’s tools… (ISO dates) |
| TCK-174 Safe time-entry edits by bots | features: TCK-174/175/176… (compare-and-swap, overlap, preview token) |
| TCK-175 Bot approvals are race-safe | features: TCK-174/175/176… (a second approval is refused) |
| TCK-176 Weekly inconsistency review | features: TCK-174/175/176… |
| TCK-177 Read-only payroll reports | app server: payroll-read-reports.test.ts |
| TCK-178 Paycheck overtime for the payroll bot | app server: paycheck-read-report.test.ts |
| TCK-179 QuickBooks sync removed | app server: quickbooks-mcp.test.ts; app browser: quickbooks-removed.spec.ts |
| TCK-190 Address autocomplete (changed: sign-in, rate limit) | app server: address-geocoding.test.ts; app browser: project-experience.spec.ts (suggestions, provider errors) |
| TCK-191 Mobile-friendly dialogs | app browser: time-entry-edit.spec.ts (keyboard viewport); project-experience.spec.ts (keyboard-reduced viewport; leaving a dialog releases the page); manual-entry-fit.spec.ts |
| TCK-192 Static caching (replaced) | browser: installable and cached like the app… (immutable assets, no-cache HTML) |
| TCK-193 Geolocation permission header | module: Google Calendar reports not connected; GPS addresses… (`Permissions-Policy: geolocation=(self)`) |

Not done yet: the same-data comparisons against the Replit production copy (Phase 6; needs `SRC_TIMECLOCK_DATABASE_URL`)
and side-by-side screenshots.
