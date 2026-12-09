# Audit: items still to pick

As of 2026-12-09 · For Ben

You picked all of section 3 (52 items). These are the other **233** audit items. Anything you don't pick is ported exactly as it behaves today, bugs included. Full details for every row (file and line, proposed change) are in `docs/audit.md` under "Full audit per app".

**Effort:** S = under half a day, M = 1–3 days, L = more than 3 days. **Risk:** how likely the change is to disturb something that works today. **Bug:** the app does something wrong today. **Rec. ✓** = my recommendation: every bug plus every small, low-risk fix (189 items).

**Easiest way to answer:** reply with one of these.

- **A. My recommendation:** the 189 items marked ✓.
- **B. Everything:** all 233.
- **C. Bugs only:** the 87 marked Bug.
- **D. Your own list:** IDs to add or remove, for example "A, minus A-PRJ-20".

## ProTech Projects (22)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-PRJ-05 | No session regeneration on login (session fixation), no login or register rate limit, and password minimum is 8. | S | Med | Yes | ✓ |
| A-PRJ-06 | Manual "Get Client Info from Calendar" overwrites `clientPhone`/`clientEmail` whenever the event has one. replit.md and the import-time lookup say "only fills empty". | S | Med | Yes | ✓ |
| A-PRJ-07 | Client-supplied rows are handled differently. CSV sets staging "Yes"; D-Tools sets "N/A". Excel ignores client-supplied and never adds unknown systems. CSV and Excel duplicate the mapping code. | M | Med | Yes | ✓ |
| A-PRJ-08 | URL rules differ. REST `add-link` allows `http:`; MCP requires https with no query or credentials. | S | Low | Yes | ✓ |
| A-PRJ-09 | A long transaction. `runDToolsImport` opens `db.transaction` and takes `pg_advisory_xact_lock`. It then makes network calls inside it: list, detail per project and change orders. | M | Med |  |  |
| A-PRJ-10 | N+1 queries and heavy loops. `autoMatchManualsForItems` calls `getItemManuals` per item and loops over every manual; match and ai-match re-run across all projects. `fetchDToolsProductLibrary` fetches every project detail. | M | Low |  |  |
| A-PRJ-13 | Startup DDL guards create tables and columns at boot, outside Drizzle migrations. The `migrations/` folder is empty. | S | Med |  |  |
| A-PRJ-14 | `package_item_links` has no primary key and no FK to `items`, so it orphans on item delete. `inventory_deduction_outbox` intentionally has no FK. `package_sync_log`, `mcp_audit` and `item_activity_log` have no retention. | S | Low | Yes | ✓ |
| A-PRJ-15 | WiFi passwords are stored in plain text and readable by every signed-in user. Contact details are in `projects`. | M | Med |  |  |
| A-PRJ-16 | Export `Content-Disposition` uses the raw project name. Quotes or non-ASCII characters break the header (documents already use RFC 5987 at `:985`). | S | Low | Yes | ✓ |
| A-PRJ-17 | "Taken" staging counts as Unstaged in the reports pie and in the server Unstaged counter, but it is a distinct state in the table menu. | S | Low |  | ✓ |
| A-PRJ-18 | There are two CSV exports. The project page builds an 11-column CSV client-side that includes dropped rows. The server CSV and Excel exports have 30 columns. | S | Low |  | ✓ |
| A-PRJ-19 | The Active tab shows everything that is not "Complete", including Archived and On Hold. | S | Low |  | ✓ |
| A-PRJ-20 | Unused items: Replit chat, audio, image and batch boilerplate; the object_storage upload routes; `client/src/components/ObjectUploader.tsx` and `hooks/use-upload.ts`; the unrouted `client/src/pages/import.tsx`; | S | Low |  | ✓ |
| A-PRJ-21 | The `ai_scope_formatting` description still says "Use AI to format…". The formatter is deterministic. | S | Low | Yes | ✓ |
| A-PRJ-22 | `duplicateProject` copies the scope of a D-Tools-linked project but not the D-Tools link. The copy's scope becomes freely editable. Contact, WiFi and CompanyCam are not copied. | S | Low |  | ✓ |
| A-PRJ-23 | Status automation is spread across the server, `updateItemWithDeduction` and the client. The rules differ by entry point: MCP or REST "Returned" does not clear installed. | M | Med | Yes | ✓ |
| A-PRJ-24 | Setting status to Ordered always sets qtyOrdered = qtyRequired, even when only part was ordered. The Notion training page flags this as risky. | S | Low |  | ✓ |
| A-PRJ-25 | Rows from a manual "From Template" create are placeholders. They are hidden in the UI but appear in exports, MCP results and the outbox logic. | S | Low |  | ✓ |
| A-PRJ-26 | CSV and Excel imports always create new projects (no merge or dedupe). The Notion SOP warns this produces duplicates of D-Tools projects. | S | Low |  | ✓ |
| A-PRJ-27 | MCP credentials are valid only while their issuer is an active admin. There are 76 tools with route-level authority. Output allowlists are maintained by hand. | M | Med |  |  |
| A-PRJ-28 | Tests are good (22 test files: unit, integration and one browser test). Many integration tests need a real Postgres. There is no CI config in the repo. | M | Low |  |  |

## ProTrack (18)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-TRK-06 | Email reconciliation exists twice with different behavior: `POST /api/email/scan` vs scheduler `runScanForUser`. Manual path validates UPS/FedEx, auto-archives delivered, creates events, applies ADI label, sends new-package… | M | Med | Yes | ✓ |
| A-TRK-07 | Manual scan does not take the scheduler's per-user lock, so a manual scan and a scheduled scan can run at once. Dedupe is read-then-insert; | M | Med | Yes | ✓ |
| A-TRK-08 | Photo requirement for processing is enforced only by MCP; REST `PATCH /api/packages/:id/status` and `POST /api/packages/bulk-process` ignore it. UI toast still says "take at least 2 photos". | S | Med | Yes | ✓ |
| A-TRK-09 | Single refresh `POST /api/packages/:id/refresh` skips only processed/canceled, so refreshing an archived picked_up package overwrites its status with the carrier's "delivered". | S | Low | Yes | ✓ |
| A-TRK-10 | In-memory state that breaks on Vercel or multiple instances: Gmail OAuth `state` map, Slack 30-min dedupe map, scan lock and cadence, `setInterval` scheduler, MCP IP and admin limiters. | M | Med |  |  |
| A-TRK-11 | `.replit` deploys `deploymentTarget = "cloudrun"` (autoscale) while replit.md says the scheduler needs a Reserved VM and "No external keep-alive service is required". | S | Low |  | ✓ |
| A-TRK-12 | Never called: `server/replitAuth.ts` (whole file); `fetchSimulatedTrackingData`, `generateTrackingEvents`, `fetchAmazonTrackingData`, `getCarrierTrackingUrl`, `isUPSConfigured`, `isFedExConfigured`; | S | Low |  | ✓ |
| A-TRK-13 | Logs carry personal data: login logs email and user id and the bcrypt result, registration logs email; USPS logs the full API response incl. addresses; | S | Low |  | ✓ |
| A-TRK-14 | Gmail access/refresh tokens and Amazon session cookies stored in plain text in `users` although a code comment calls them "encrypted vendor sessions". | M | Low |  |  |
| A-TRK-15 | No rate limit or lockout on `POST /api/login`; 1-year sessions; GET `/api/logout` (CSRF-able logout). Cron secret travels in the query string `?secret=`. | S | Low |  | ✓ |
| A-TRK-16 | `GET /api/external/packages` loads all packages then one label query per package; bulk routes call `getPackage` per id; every scan re-applies vendor labels to all packages and startup does the same; | M | Low |  |  |
| A-TRK-17 | No index on `packages.tracking_number` (looked up for every email candidate), `packages.status`/`is_archived`, `tracking_events.package_id`, `package_labels.package_id`/`label_id`, `unassigned_photos.created_at`. | S | Low |  | ✓ |
| A-TRK-18 | CSV export wraps cells in quotes without escaping embedded quotes, so a name like `12" sub` breaks the row; cells starting with `=`/`+` are not neutralized. | S | Low | Yes | ✓ |
| A-TRK-19 | On 401 the client redirects to `GET /api/login`, but only `POST /api/login` exists now; the SPA shows the 404 page. | S | Low | Yes | ✓ |
| A-TRK-20 | Amazon cookie sync would create packages as `AMZN-<order>` while email parsing keys Amazon packages by the bare order number, so both paths would duplicate the same order. Dead today (A-TRK-12). | S | Low | Yes | ✓ |
| A-TRK-21 | Technicians can delete any package, bulk delete, delete shared labels and other users' photos; `GET /api/users/:userId` gives any user's email to any logged-in user. | S | Low |  | ✓ |
| A-TRK-22 | replit.md says Gmail uses the Replit connector, lists 5 Amazon senders and an "Amazon Shipment" label, and says the external API key and Reserved VM; | S | Low |  | ✓ |
| A-TRK-23 | REST assign is not atomic (read-modify-write of `photos`, then delete) and writes no audit row; concurrent photo uploads on the same package can drop a photo (array overwrite, also in `POST /api/packages/:id/photos`… | S | Low | Yes | ✓ |

## ProTech Inventory (26)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-INV-04 | Unvalidated request bodies go straight to the database: `PATCH /api/items/:id`, `PATCH /api/locations/:id`, `PATCH /api/folder-groups/:id`, `PATCH /api/folder-sections/:id`, `PATCH /api/users/:id`. | S | Low | Yes | ✓ |
| A-INV-07 | Audit list and "full" export are capped at the latest 500 rows; the export and MCP `export_audit_logs_csv` claim full history. | S | Low | Yes | ✓ |
| A-INV-08 | Audit CSV wraps values in quotes without escaping inner quotes; inventory CSV does not escape tags; neither neutralizes spreadsheet formulas. | S | Low | Yes | ✓ |
| A-INV-09 | GET requests write data: `GET /api/items` and page-data create missing `folder_groups` from `items.group_name`, even for viewers. | M | Med | Yes | ✓ |
| A-INV-10 | The saved lock timeout is never loaded: `EditModeProvider` starts at 90 s and only the admin's open tab gets the new value via `setLockTimeout`; `/api/settings` is admin-only so technicians could not read it anyway. | S | Low | Yes | ✓ |
| A-INV-11 | The user filter on `/logs` loads `/api/users`, which is admin-only, so it is empty for technicians/viewers. | S | Low | Yes | ✓ |
| A-INV-12 | Two definitions of "low": the list, stats and page treat device/equipment as low only at quantity 0, while Slack alerts use `lowStockThreshold`. | S | Low |  | ✓ |
| A-INV-13 | Voice, SMS, batch and Projects deductions change quantities/status without the Slack low-stock / ordered alerts that `PATCH /api/items/:id` sends. | M | Med |  |  |
| A-INV-14 | The SMS pipeline copies the voice parse prompt and matching; the SMS auto-create block appears twice; the legacy webhook repeats folder creation for Locker/Inventory. | M | Med |  |  |
| A-INV-15 | Read-modify-write quantity changes without transactions or atomic SQL: voice confirm, SMS, batch delta, split move, legacy webhook combine. Two technicians tapping at once can lose an update; | M | Med | Yes | ✓ |
| A-INV-16 | Slack webhook URL and ClickSend API key are stored in `app_settings` and returned raw to admins by `GET /api/settings`. | S | Low |  | ✓ |
| A-INV-17 | `x-api-key` compared with `!==`. | S | Low |  | ✓ |
| A-INV-18 | Things that need a long-running process: 60 s `setInterval` outbox sender, fire-and-forget SMS reply after the response, in-memory SMS dedupe set with `setTimeout`, in-memory MCP/OAuth rate limiter and test-alert cooldown. | M | Med |  |  |
| A-INV-19 | Transcription shells out to `ffmpeg` (Replit nix package) and writes temp files under `./tmp`. | M | Med |  |  |
| A-INV-20 | `/api/stats` loads items folder by folder for every location; `getBreadcrumbPath` walks folders one query at a time inside batch/import/move loops; reorders run one UPDATE per ID. | M | Low |  |  |
| A-INV-21 | No indexes on `items.folder_id`, `items.barcode`, `lower(items.name)`, `folders.location_id`, `folders.parent_folder_id`, `audit_logs.created_at`, `audit_logs.user_id`. | S | Low |  | ✓ |
| A-INV-22 | `getLocationByName("Projects")` is exact and case-sensitive, while every other check uses `LOWER(TRIM(name)) = 'projects'`. Renaming the location's case would make the legacy webhook create a second "Projects" location. | S | Low | Yes | ✓ |
| A-INV-23 | An admin can demote themselves or remove the last admin. | S | Low | Yes | ✓ |
| A-INV-24 | The Express error handler sends a response and then re-throws, producing unhandled errors in logs. | S | Low | Yes | ✓ |
| A-INV-25 | `server/replit_integrations/{chat,image,batch}` are never registered; `shared/models/chat.ts` tables are unused; `passport`, `passport-local`, `memorystore` dependencies are unused; | S | Low |  | ✓ |
| A-INV-26 | OAuth issuer/resource are hard-coded to `https://protechinventory.replit.app`; "published" is detected by `REPLIT_DEPLOYMENT`; tests guard on DB name `heliumdb`. | S | Low |  | ✓ |
| A-INV-27 | Group and section create/rename/delete and all reorders are not audited; SMS approved-number and voice-alias changes are not audited. | S | Low |  | ✓ |
| A-INV-28 | Inbound SMS logs the sender number, reply logs the recipient and message preview, and GPT raw replies are logged. | S | Low |  | ✓ |
| A-INV-29 | The reply "from" number always gets a `+1` prefix, breaking non-US or already-prefixed numbers. | S | Low | Yes | ✓ |
| A-INV-31 | On Replit, `server/session-config.ts:9` returns a hard-coded literal session secret when `SESSION_SECRET` is missing outside production (GitHub copy shows it redacted). | S | Low |  | ✓ |
| A-INV-30 | Sessions last 1 year and roll on every request; there is no way to sign out other devices. | S | Low |  | ✓ |

## Timeclock Pro (22)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-TCK-05 | `DELETE /api/time-entries/:id` lets any signed-in technician permanently delete their own entries (including payroll-period entries) with no approval, even when "Require approval for time changes" is on. | S | Low | Yes | ✓ |
| A-TCK-06 | Clock-out change requests never check that the new clock-out is after clock-in. When approval is off or the requester is an admin, it is applied at once. | S | Low | Yes | ✓ |
| A-TCK-07 | Three write paths validate time entries differently: MCP blocks overlaps and any change inside a period that already has a paycheck; the web admin edit and request approvals (:979, :1205) check neither; | M | Med |  |  |
| A-TCK-08 | Web approve/reject of clock-in/out requests reads `status === "pending"` then updates without a guard, so a double click or two admins can apply the same request twice (two entries created). MCP already uses a `processing` claim. | S | Low | Yes | ✓ |
| A-TCK-11 | Several server calculations use the server's local time zone and only work because Replit sets `TZ=America/New_York`: manual entry times, drive-alert "today" window (:2556-2559), reminder clock (:2435), digest "today", week math… | M | Med |  |  |
| A-TCK-12 | `enrichTimeEntries` / request enrichment use `getAllUsers()` which returns active users only, so entries of archived workers show "Unknown" in project hours and lose their name in reports — although docs/subcontractors.md says… | S | Low | Yes | ✓ |
| A-TCK-13 | N+1 / full-table reads: every enrichment loads all users and all projects; `enrichClockOutRequests` loads every time entry ever; `getAllTimeEntries()` with no date reads the whole table; | M | Low |  |  |
| A-TCK-14 | Time-change audit outbox, paycheck OT provenance and overtime-alert markers are all stored as JSON strings in the generic `app_settings` key/value table. Deleting a paycheck leaves its `paycheck-calculation:<id>` row behind. | M | Low |  |  |
| A-TCK-15 | Overtime/hours are computed in at least six places with different rules: paycheck (Sun–Sat, drive exclusions, clock-in-day; shared/weekly-hours.ts:186), `get_payroll_hours_summary` (Mon–Sun, no exclusions, midnight split; | M | Med |  |  |
| A-TCK-17 | MCP `create_user`/`update_user` accept `password`, `initialPassword` and `role`, so a write-scoped bot token can create an admin or reset any password. docs/grokbot-mcp.md says credential management is unavailable to MCP. | S | Low |  | ✓ |
| A-TCK-18 | Snooze/day-off/drive-clock-out links are GET requests that change data, signed with a 16-hex HMAC of `userId + date`. The same token works for all four actions all day, and link previews (Slack unfurl) can trigger them. | S | Low |  | ✓ |
| A-TCK-19 | `POST /api/admin/wise/recipients` stores raw bank `accountDetails` JSON in `wise_recipients.account_details` and `GET /api/admin/wise/recipients` returns it to the browser (:1891). | S | Low |  | ✓ |
| A-TCK-20 | Unused server pieces: `POST /api/admin/paychecks/:id/send-wise` and `GET .../wise-status`, `createQuoteByTarget` and `getAccountRequirements`, `sendReportsSlackNotification` (imported, never called), `AppSidebar`, invalidation of… | S | Low |  | ✓ |
| A-TCK-21 | Reports CSV wraps cells in quotes but does not escape quotes inside notes/addresses, so a note containing `"` breaks the row; cells starting with `=`/`+` are not neutralized (spreadsheet formula injection). | S | Low | Yes | ✓ |
| A-TCK-22 | Manual-entry dialog defaults the date to the UTC date (`new Date().toISOString()`), so after ~7–8 PM Eastern it pre-fills tomorrow. | S | Low | Yes | ✓ |
| A-TCK-23 | The Google OAuth flow asks only for `calendar.readonly` but then calls `oauth2.userinfo.get()` (:273), which needs an email scope; if it fails `googleEmail` stays null and the digest skips the "internal meeting" filter. | S | Low |  | ✓ |
| A-TCK-24 | The Requests page says a rejection reason "will be shared with the technician" and the toast says "The technician has been notified", but nothing is sent and My Requests only lists pending items, so the technician never sees the… | S | Low | Yes | ✓ |
| A-TCK-25 | Session cookie lives 10 years; open self-signup for any `@protechaudiovideo.com` address creates a technician immediately; | S | Low |  | ✓ |
| A-TCK-26 | client/index.html loads ~25 Google Font families although only Open Sans is used (client/src/index.css `--font-sans`). | S | Low |  | ✓ |
| A-TCK-27 | The "Record a Day" mutation is copy-pasted in client/src/pages/dashboard.tsx and client/src/components/clock-out-card.tsx; GPS capture code is duplicated in clock-in-form.tsx and late-clock-in-dialog.tsx; | S | Low |  | ✓ |
| A-TCK-29 | Paycheck auto-generation creates at most one period per employee per 24 h run and only for employees who already have a paycheck; "admin" used as creator is whichever admin the DB returns first. | S | Low |  | ✓ |
| A-TCK-30 | The global Express error handler re-throws after responding, which can crash the process on any unhandled route error. | S | Low | Yes | ✓ |

## Auto SMS (25)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-SMS-04 | ClickSend username/API key/from number and Slack webhook URL live in the `settings` table in plain text. | S | Low |  | ✓ |
| A-SMS-05 | Manually added opt-outs are stored exactly as typed, but the scheduler looks them up by the normalized `+1XXXXXXXXXX` form. A number typed with brackets or dashes never blocks anything. | S | Low | Yes | ✓ |
| A-SMS-06 | A second STOP from the same phone hits the UNIQUE constraint on `opt_outs.phone` at `server/routes.ts:552`: the webhook returns 500 after the inbound rows are already written, and the matched event is not set to opted_out. | S | Low | Yes | ✓ |
| A-SMS-07 | Send Now and Test SMS skip the opt-out list and quiet hours. The scheduler marks opted-out events within 10 minutes, so the gap is small, but manual events outside the sync window are never checked. | S | Low | Yes | ✓ |
| A-SMS-08 | If one calendar's fetch fails, the per-calendar `try/catch` leaves its events out of `seenCalendarEventIds`, and the cleanup loop then deletes every unsent event from that calendar with its message history. | S | Med | Yes | ✓ |
| A-SMS-09 | Sync only asks Google for events from *now* on, so once an appointment starts it is "not seen" and is deleted with its messages unless sent/confirmed. | S | Med | Yes | ✓ |
| A-SMS-10 | All-day events use `start.date` ("2026-12-10") parsed with `new Date()` = midnight UTC = 7 PM ET the day before. The text shows the wrong day/time and the send time shifts by a day. | S | Low | Yes | ✓ |
| A-SMS-11 | Scheduler checks the dedupe key, then sends, then inserts the message. Two overlapping runs (cron + `POST /api/scheduler/run`, a slow run, or two Vercel invocations) can both send; | M | Med | Yes | ✓ |
| A-SMS-12 | Send Now and Preview choose the template differently from the scheduler: they take the first active non-reply template of the event's type, else any active non-reply template, ignoring the event override, the rule's template and… | S | Low | Yes | ✓ |
| A-SMS-13 | Settings text promises "If a reminder falls in quiet hours, it will be sent at the next allowed time", but the scheduler only retries inside the 1-hour late window. | S | Low | Yes | ✓ |
| A-SMS-14 | In Manual Approval mode the scheduler saves a "queued" message and sets the event to "scheduled". There is no approve action: Send Now builds and sends a *new* message with key `...:manual`, and the queued row stays "queued"… | M | Low | Yes | ✓ |
| A-SMS-15 | A second rule for the same type can never fire once the first has sent: the scheduler skips events in "sent" status, added 2026-04-24 to stop duplicates. The seeded 2 h consultation rule is dead. | S | Low |  | ✓ |
| A-SMS-16 | "Background Job Interval" (5/10/15 min, `client/src/pages/settings.tsx:396-410`) only widens the early-send tolerance; the cron is hard-coded to every 10 minutes. | S | Low | Yes | ✓ |
| A-SMS-17 | The `{timezone}` tag renders the IANA id ("America/New_York") because callers always pass `settings.defaultTimezone`, while the editor preview shows "EST". | S | Low | Yes | ✓ |
| A-SMS-18 | UI dates are hard-coded to America/New_York, but texts use the `default_timezone` setting. Changing the setting makes the UI and the texts disagree. | S | Low |  | ✓ |
| A-SMS-19 | No schema validation on `PATCH /api/settings` (any field, bad enum → 500, `routes.ts:36-49`), `POST /api/events` (bad date → 500, `routes.ts:167-197`) or `POST /api/opt-outs`. 500 responses return raw error text. | S | Low |  | ✓ |
| A-SMS-20 | An inbound reply is matched to the event of the last outbound text to that exact phone string, of any age, including test texts and auto-replies. A late "YES" can confirm an old appointment. | S | Low |  | ✓ |
| A-SMS-21 | Live `.replit` says `deploymentTarget = "autoscale"`, but replit.md (2026-02-27) says the app was switched to an always-on VM so cron keeps running, and a stray temp file `sed77cBV3` on Replit holds a `.replit` with… | S | Low |  | ✓ |
| A-SMS-22 | In any non-production start the server runs `npm run db:push --force` against `DATABASE_URL`. | S | Low |  | ✓ |
| A-SMS-23 | node-cron plus a 5-second startup run inside the web process will not run on Vercel. | S | Low |  | ✓ |
| A-SMS-24 | Unrouted pages `client/src/pages/events.tsx`, `client/src/pages/rules.tsx`; unused packages passport, passport-local, express-session, connect-pg-simple, memorystore; | S | Low |  | ✓ |
| A-SMS-25 | Per-row queries: opt-out and dedupe lookups per event, `getEventByCalendarId` per Google event, one UPDATE per message in `deleteEvent`. `/api/events`, `/api/stats`, `/api/messages` load whole tables and filter in JS. | S | Low |  | ✓ |
| A-SMS-26 | Render-argument block copied 4 times, phone formatting duplicated client/server, status-from-parse logic copied 3 times. | S | Low |  | ✓ |
| A-SMS-27 | YES/NO auto-replies go out immediately in Manual Approval mode, unlike confirmations, which queue. | S | Low |  | ✓ |
| A-SMS-28 | On a fresh database the Replit seed inserts 5 demonstration events with fictional 555 numbers. If they still exist in production they will be copied as real events. | S | Low |  | ✓ |

## Rack Builder (19)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-RCK-03 | Every authenticated API request calls Clerk and opens a transaction that takes the global advisory lock 7291826. This serializes all requests from all users through one lock and adds a network call to each request. | M | Low |  |  |
| A-RCK-04 | Half-width devices and devices with unknown width can never pass saved validation: saved docs have no `side`, `inspectCapturedDoc` passes no side, so `validateRack` raises `side_required` / `unknown_size`. | M | Med | Yes | ✓ |
| A-RCK-05 | Three "heavy" rules disagree: `validation.ts:62` (≥40 lb and `uBottom > height/2`, warning), `rack-layout.ts:68-70` (≥30 lb and top U > `ceil(height/2)`, warning), `proposal-planner.ts:24` (≥30 lb sorts low). | M | S |  |  |
| A-RCK-06 | Rack size limits differ by path: editor 4–48U and 4–48", proposal planner 1–60U and 1–60", saved doc/template 1–100U and ≤100", new-rack server save accepts 1–100U. | S | Low |  | ✓ |
| A-RCK-07 | Admins can set `verified` directly in the device form. This bypasses `device_evidence`, which replit.md calls the verification audit record. | S | Low |  | ✓ |
| A-RCK-08 | N+1 queries: `GET /api/projects` loads up to 200 projects, then for each project one racks query and one head-version query per rack. | M | Low |  |  |
| A-RCK-09 | Long work inside DB transactions: proposal import runs the 90 s OpenAI PDF extraction and object-storage reads inside `db.transaction` while holding an advisory lock; | M | Med |  |  |
| A-RCK-10 | Per-process state that does nothing across instances: `pdfBusy` flag and the 3-second lookup limiter `Map`. | S | Low |  | ✓ |
| A-RCK-11 | Head version used without a null check: `PUT /racks/:id` reads `head.deviceSnapshots`, approve reads `head.unverifiedDraft`, proposal tray place reads `head.doc`. A missing head gives a 500 instead of 409. | S | Low | Yes | ✓ |
| A-RCK-12 | Library list is capped at 500 rows with no paging. The editor registers only the returned devices, so once the library passes 500 active devices, placed items beyond the cap render as "Not in ProTech library" and are excluded… | M | Med | Yes | ✓ |
| A-RCK-13 | Only unique indexes exist. Frequent filters have no index: `project_racks.project_id`, `proposal_imports.project_id`, `rack_layout_plans.rack_id`, `device_evidence.device_id`, `change_notifications.created_at`,… | S | Low |  | ✓ |
| A-RCK-14 | `productUrl` is any string on the server and is rendered as a link; only the browser form checks http/https. An admin API call could store a `javascript:` URL. | S | Low |  | ✓ |
| A-RCK-15 | `cors({ credentials: true, origin: true })` reflects any origin with credentials. | S | Low |  | ✓ |
| A-RCK-16 | `/assets/:id/complete` copies the uploaded object to a new `verified/<uuid>` object and never deletes the original upload; uploads never completed stay `pending` forever. | S | Low |  | ✓ |
| A-RCK-17 | Starter devices are seeded on every server start before listening; the OpenAI client throws at import time if its env vars are missing, so the whole API cannot boot without AI keys. On Vercel this runs on every cold start. | S | Low |  | ✓ |
| A-RCK-18 | Unused or legacy code: duplicate `/standards` and `/arrange` routes in the Clerk router; `createSampleDoc` never called; `parseSpreadsheet` only used by tests; `initializeArtworkWorker` is a no-op; | S | Low |  | ✓ |
| A-RCK-19 | Tray placement differs between the two trays: proposal tray lets the user choose any eligible device (not checked against the row's matched device) and sets `unverifiedDraft = !inspected.valid` automatically; | S | Low |  | ✓ |
| A-RCK-20 | `inspectDoc` reads the device catalog with the global `db`, not the transaction, inside save/restore/place transactions. | S | Low |  | ✓ |
| A-RCK-21 | A browser draft that is not valid JSON hits the `catch` in `loadDraft`: a blank rack opens and no `.unreadable` copy is kept (only JSON that fails the shape check is copied, line 26). | S | Low | Yes | ✓ |

## Origin Calculator (16)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-ORG-06 | Admins can escalate: `POST /admin/users` accepts role `superadmin`, admins can reset or delete Super Admin accounts and edit the Admin role's own permissions (only superadmin is blocked, `admin.ts:270`). | S | Low | Yes | ✓ |
| A-ORG-07 | "Master admin" delete guard checks role `admin` + `admin@admin.local`, but the seed creates that account as `superadmin`, so it is not protected. | S | Low | Yes | ✓ |
| A-ORG-08 | No rate limiting or lockout on login, sign-up, forgot-password, setup or admin-reset; minimum password length 6. | S | Low |  | ✓ |
| A-ORG-09 | API-only bug: a Hi-Z group with quantity 0 (or negative) is not skipped and produces a demand with 0 channels, which makes the engine buy an empty amp (e.g. ProA125.1, $914) with no channels assigned. | S | Low | Yes | ✓ |
| A-ORG-10 | Results are matched back to groups by zone name + speakerId + mode and zones are grouped by name. Two groups of the same speaker and mode in one zone both show the first group's data; two zones with the same name are merged. | M | Med | Yes | ✓ |
| A-ORG-11 | Shared projects recalculate without `loZWattage` and `longWireRun`, so the public rack can differ from what the owner saw and saved. | S | Low | Yes | ✓ |
| A-ORG-12 | Header amp count and total price use only Dante swaps; after "Use <optimal amp>" the card price changes but the total does not. PDF export also ignores both swaps (gets the raw `result`). | S | Low | Yes | ✓ |
| A-ORG-13 | Three status scales: engine/gauge ≥90 risk, ≥85 high, ≥80 above target, ≥30 optimal; CALCULATOR_RULES.md §5 and PDF >95/>85/≥60/≥30 with "Safe"; channel colors >95/>85. | S | Low | Yes | ✓ |
| A-ORG-14 | Amp create/update/delete never clears the amp cache, and the speaker cache embeds amp data. Price edits show up only after the 10 s TTL, per server instance. | S | Low | Yes | ✓ |
| A-ORG-15 | N+1 queries: `getSpeakerById` per speaker group, each with its own DB query, and the multi-zone price mode runs the whole engine twice. | S | Low |  | ✓ |
| A-ORG-16 | Datasheets come from the local folder `attached_assets` under `process.cwd()` matched by fuzzy word scoring (score ≥ 2 can pick the wrong PDF); Amplifinder CSV uses `REPL_HOME`. No local disk on Vercel. | M | Low |  |  |
| A-ORG-17 | Never used: `api/lib/amplifinder.ts` (no imports), speaker pairings, `countAvailableSlots`, `getBtlWattsHiZ`, `invalidateAmpCache`, `requirePermission`, `debugMode` argument, `conversations`/`messages` schema files, OpenAI… | S | Low |  | ✓ |
| A-ORG-18 | Status thresholds copied 3× in the engine; channel-slot logic copied 3×; partial-demand mapping copied; Dante filter copied 4×. | M | Low |  |  |
| A-ORG-19 | First name is inserted into email HTML without escaping. | S | Low | Yes | ✓ |
| A-ORG-20 | Seeding checks only the speaker count; a DB with speakers but no amps never gets amps. Seed data is also inconsistent: ProA1200.1 has no BTL 100 V value while the others do. | S | Low |  | ✓ |
| A-ORG-21 | `/admin/analytics` loads every saved project's JSON into memory on each call. Fine at today's size. | S | Low |  | ✓ |

## KGEAR Calculator (11)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-KGR-03 | Reset tokens are stored in plain text; anyone with DB read access can use open reset links. (Origin hashes its tokens.) | S | Low |  | ✓ |
| A-KGR-05 | Sign-up lowercases the email but login does not, so a user who types capital letters at login is rejected. | S | Low | Yes | ✓ |
| A-KGR-07 | The public `POST /api/kgear/project` runs an exhaustive search of up to 500,000 combinations, each scored with a loop over all groups, synchronously on the event loop, with no cap on zones or rows. | M | Med |  |  |
| A-KGR-08 | Above 500,000 combinations the engine silently switches to a per-group greedy pick, which can need more amps than the true minimum; the user is not told. | S | Low |  | ✓ |
| A-KGR-09 | Result zones are keyed by name + application type and cards by name: two zones with the same name (and type) are merged into one card; same name with different types gives duplicate React keys. | S | Low | Yes | ✓ |
| A-KGR-10 | Unused: statuses `overpowered` and `distributed` and each application's `range.max` (never produced by `getStatus`, `api/lib/kgear-engine.ts:486-490`); `optionalAuth`; `getProject`; | S | Low |  | ✓ |
| A-KGR-11 | The status rank map is copied 4×; client `web/lib/kgear-data.ts` re-declares all engine types by hand. | S | Low |  | ✓ |
| A-KGR-12 | Saved projects store speaker counts as text, while the API uses numbers. | S | Low |  | ✓ |
| A-KGR-13 | Tables are created by raw SQL at startup with ad-hoc column patching; `initDb()` runs fire-and-forget at import, so the server can take requests before tables exist. | S | Low |  | ✓ |
| A-KGR-14 | First name is put into email HTML without escaping. | S | Low | Yes | ✓ |
| A-KGR-15 | Product data (4 amps, 21 speakers) is hardcoded in code from the 2024-05-24 matching table; updating a speaker needs a code change. | M | Low |  |  |

## Project Intake Form (10)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-INT-03 | A select answered "Other (specify)" copies as just `Other`; the typed specification is dropped, because `a.value` is the truthy string `"Other"` so the `other:` branch never runs. | S | Low | Yes | ✓ |
| A-INT-04 | Notes are only printed when their box is open on screen; closed notes are not rendered at all, so printed copies silently miss notes. The print CSS shows every section but cannot show unrendered notes. | S | Low | Yes | ✓ |
| A-INT-05 | Debounced save loses the last edits if the user switches intake, creates/deletes one, or closes/reloads the tab within 400 ms of the last keystroke: the effect cleanup clears the pending timer and the next effect saves the newly… | S | Low | Yes | ✓ |
| A-INT-06 | The "saved" tag shows even when the write failed (quota full, private mode), because `saveJSON` swallows the error and the flash is set unconditionally. | S | Low | Yes | ✓ |
| A-INT-07 | Two tabs (or two windows) editing at once overwrite each other: each tab writes its own in-memory `projectList` to `intake:projects:list` and its own copy of a project. | S | Low | Yes | ✓ |
| A-INT-08 | Clipboard success reuses the "saved" tag (no "copied" message) and failure is silent; on plain-HTTP or blocked clipboard nothing happens and the user is not told. | S | Low |  | ✓ |
| A-INT-09 | No abuse controls exist; `cors()` allows every origin and `express.urlencoded`/`express.json` are mounted on a server that has no write routes. Harmless today. | S | Low |  | ✓ |
| A-INT-10 | Unused scaffolding: 55 shadcn `components/ui/*`, `hooks/*`, `pages/not-found.tsx` (no router), Tailwind/React Query/Wouter/api-client deps in `artifacts/elevate-intake/package.json`, the whole API server and `lib/db` (throws… | S | Low |  | ✓ |
| A-INT-11 | Question config and answer shape are only TypeScript in the client; answer keys are question ids, so renaming an id in future orphans old answers. | S | Low |  | ✓ |
| A-INT-12 | Same fact asked twice: Wi-Fi password; pre-1978 / lead paint; shoes-off; newborn. | S | Low |  | ✓ |

## ProTech Sign (20)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-SGN-03 | Every "Signing link issued" event uses the recipient's email as actor and records no IP/browser, even when a staff member created a copyable bearer link or sent a reminder. | S | Low | Yes | ✓ |
| A-SGN-04 | The completion certificate has no stored hash: `certificate_path` only; its download is not hash-checked although every PDF download is, and Verify integrity ignores it. | S | Low |  | ✓ |
| A-SGN-05 | Signature/initial PNGs are stored as separate objects referenced from `sign_fields.value` with no hash, and are read into the final PDF without a check. Draw vs type is not recorded. | S | Low |  | ✓ |
| A-SGN-06 | `GET /api/export` builds one ZIP in a single request, downloading every original, prepared, final and certificate file sequentially into memory. This will hit Vercel function time/memory limits as documents grow; | M | Low |  |  |
| A-SGN-07 | Drafts cannot be deleted from the UI: the draft editor has no Delete, while the Delete menu item appears only on non-draft documents, where the server always refuses with 409 "Only drafts can be deleted.". | S | Low | Yes | ✓ |
| A-SGN-08 | "Draft deleted" is audited and then the document row is deleted in the same transaction. The UI says the audit history is removed with it, so the deletion event itself is lost; files are never deleted either. | S | Low |  | ✓ |
| A-SGN-10 | Long transactions around external calls: the queue worker keeps a transaction and row lock open while downloading attachments and calling Resend; | M | Med |  |  |
| A-SGN-11 | Polling picks the 5 oldest `Sent` jobs; when the provider GET is not OK it `continue`s without touching `updated_at`, so the same 5 jobs are re-polled every 15 s forever and newer jobs never get Delivered/Bounced. | S | Low | Yes | ✓ |
| A-SGN-12 | N+1: `/dashboard` and `/documents` run 2 queries per document and the UI polls them every 15–20 s. Every staff request also calls Clerk `users.getUser` and every API request writes a rate-limit row. | M | Low |  |  |
| A-SGN-13 | The document page shows that document's emails by fetching the latest 200 jobs for all documents and filtering in the browser. Older documents lose their email history from view once 200 newer jobs exist. | S | Low | Yes | ✓ |
| A-SGN-14 | The raw browser upload in `uploads/<uuid>` is never deleted after it is copied to `agreements/`; unused upload sessions and deleted drafts also leave files. | S | Low |  | ✓ |
| A-SGN-15 | Queued email payloads are AES-GCM encrypted with SHA-256 and no key id. Jobs still `Queued` at cutover can only be read with the Replit secret. | S | Med |  |  |
| A-SGN-16 | After completion a signer's link never expires, so anyone holding an old invitation email can download the signed agreement via `GET /api/signing/:token/pdf` indefinitely. | S | Med |  |  |
| A-SGN-17 | Links are built from the `Origin` header of the staff request that sent the document and that origin is reused for every later reminder/next-signer link. Sending from a preview/dev URL makes all later links point there; | S | Med | Yes | ✓ |
| A-SGN-18 | `index.html` has both `noindex, nofollow` (line 4) and `index, follow` (line 10) robots meta, plus template description "built on Replit. Update this description…"; `public/robots.txt` allows everything. | S | Low | Yes | ✓ |
| A-SGN-19 | When a sequential group finishes, the next group is invited but `last_reminder_at` is not reset, so the automatic reminder can fire within hours of that group's first invitation. | S | Low | Yes | ✓ |
| A-SGN-20 | A malformed `Origin` header makes `new URL(origin)` throw in `sameOrigin` → generic 500 instead of 403. A missing storage object throws `ObjectNotFoundError` (not an `HttpError`) → 500. | S | Low | Yes | ✓ |
| A-SGN-21 | Recipient/field copying is written twice; "cancel queued invitation/verification jobs" SQL is repeated 5 times; the active-status list `['Sent','Viewed','Partially Signed']` appears in 7 places. | S | Low |  | ✓ |
| A-SGN-22 | The public signing page is mounted inside `ClerkProvider`, so signers load Clerk's script plus Google Fonts on a page whose URL contains their bearer token (mitigated by `no-referrer`). | S | Low |  | ✓ |
| A-SGN-23 | The checklist's 11-point test matrix was never run"); there are no test files. | M | Low |  |  |

## Mission Control (12)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-MC-03 | Two processes: the web gate calls the API over loopback for every page request. If that fails in production the whole app shows "Not configured" (503). | M | Low | Possibly | ✓ |
| A-MC-04 | If Grok re-pushes a list without a question while Ben is answering it, `POST /api/answer` returns 404 "Question not found", the card shows "Not sent, tap to retry", and every retry 404s. | S | Low | Yes | ✓ |
| A-MC-05 | If the question was already marked answered (e.g. answered in Grok chat), a tap returns `{ok:true}` without sending; the card says "Sent" although Grok never got this answer. | S | Low | Yes | ✓ |
| A-MC-06 | Each answer holds a pooled connection and an advisory lock for the whole webhook exchange, up to about 31.5 s (3 × 10 s timeouts + 1.5 s backoff; `lib/delivery.ts:6-49`, `lib/webhook.ts:25-55`). The pool is the pg default of 10; | M | Med |  |  |
| A-MC-07 | Every inbox poll (every 10 s per open screen, `src/pages/inbox.tsx:19`) runs an UPDATE on `answer_attempts` to expire stale pending rows. | S | Low |  | ✓ |
| A-MC-08 | Expired sessions are never deleted (only on logout/revoke: `lib/identity.ts:68-74`, `lib/session.ts:30-35`). `sessions.expire` is `timestamp` without time zone compared with `NOW()`. | S | Low |  | ✓ |
| A-MC-09 | Row-by-row inserts while holding an EXCLUSIVE table lock: up to 1,000 questions and 500 tasks; answered-in-chat does up to 3 queries per ID for 200 IDs. | S | Low |  | ✓ |
| A-MC-10 | Push bodies are validated with hand-written Zod although Orval already generates `PushQuestionsBody`, `PushTasksBody`, `MarkQuestionsAnsweredFromChatBody` from the OpenAPI spec. The two can drift. | S | Low |  | ✓ |
| A-MC-11 | Unmounted `routes/index.ts` and `routes/health.ts`; `scripts/src/hello.ts`; unused deps `cors` (api-server) and `@replit/connectors-sdk` (root); unused `insertTaskSchema`; `users` table written at login but never read; | S | Low |  | ✓ |
| A-MC-12 | Hiding of internal codes (PRO-, INV-, CO-, P-, Q- numbers) runs in the browser and is case-insensitive, so ordinary text like "co-2" or a product "P-5" is also hidden. Keep as is; add tests. | S | Low |  | ✓ |
| A-MC-13 | Webhook success followed by a failed DB write shows "failed" although Grok got the answer; a retry sends it again. replit.md: "The receiver should deduplicate on `question_id`." | S | Low |  | ✓ |
| A-MC-14 | 82 existing Vitest/Supertest tests cover most features, using an isolated Postgres schema and a local capture webhook. | M | Low |  |  |

## Account Balances (20)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-BAL-04 | Working-directory mismatch: comments say "process.cwd() is always `artifacts/api-server/`" but production runs `node artifacts/api-server/dist/index.mjs` from the repo root, so production reads/writes `<root>/data` and… | S | Low | Yes | ✓ |
| A-BAL-05 | Any scrape or payment failure on a warm session deletes that site's saved session, unversioned — including timeouts and vendor outages. | S | Low | Yes | ✓ |
| A-BAL-07 | Snap One balance stops at the first $0.00 invoice. An older unpaid invoice listed after a newer paid one is never counted → balance, Rocket Money total and Slack report understated. Rule came from the user. | S | Low |  | ✓ |
| A-BAL-08 | When a distributor fails, the Rocket Money total silently drops it, so the Rocket Money liability is understated without any flag. `centsToBalanceString` uses `Math.abs`, so a net credit is pushed as debt. | S | Low | Yes | ✓ |
| A-BAL-09 | A failed refresh replaces a distributor's last good balance and invoices with an empty error result. The home page comment promises "the last-known invoice list" in the error state but there is none. | S | Low | Yes | ✓ |
| A-BAL-10 | Money parsing written 9 times with different edge-case behavior: `api/scrapers/runner.ts:418-436`, `api/scrapers/snapav.ts:321-329` (copy of `normalizeMoney`), `api/scrapers/snapone.ts:315-320`, `api/lib/refreshService.ts:14-18`,… | S | Low |  | ✓ |
| A-BAL-11 | Money regex `\d{1,3}(?:,\d{3})*` reads "$1234.56" (no comma) as "$123". Snap One's page renders un-separated copies of each amount; the code only survives because it picks the 1st and 3rd match. | S | Low | Yes | ✓ |
| A-BAL-12 | Copied helpers: `dismissCookieBanner`, `toIsoDate`, `jitterSleep`, `collectVisibleButtons`, `collectOverlayText`, `redactCvv`, post-submit success/error regexes in both `api/scrapers/snapavPayment.ts` and… | S | Low |  | ✓ |
| A-BAL-13 | `pruneHistoryKeys` never called so disconnected banks stay in history; `findFirstVisible` unused; `lib/db` + `DATABASE_URL` + `pnpm --filter db push` with an empty schema; `cookie-parser` dependency unused; | S | Low |  | ✓ |
| A-BAL-14 | Header of `api/scrapers/originPayment.ts:6-9` says the driver unchecks every credit memo; the code deliberately does not. A porter following the header would break "credits first". | S | Low |  | ✓ |
| A-BAL-15 | Requests `auth` and `transactions` products but only reads balances. `accountsBalanceGet` is Plaid's paid real-time balance call, made every refresh for every bank. | S | Med |  |  |
| A-BAL-16 | Every refresh (every 3 h) ticks every Origin invoice and opens "Make a Payment" just to read credit memos. | M | Med |  |  |
| A-BAL-17 | Payment drivers log up to 3,000 characters of the post-submit page and 1,500 of overlays — may include account and card details (only CVV is scrubbed). Code comments still contain card last-4s and real customer PO names (e.g. | S | Low |  | ✓ |
| A-BAL-18 | Fixed Plaid `client_user_id` "protech-dashboard-local". | S | Low |  | ✓ |
| A-BAL-19 | `/plaid/exchange` body not validated with a schema unlike the pay routes; institution name trusted from the browser. | S | Low |  | ✓ |
| A-BAL-20 | `setCachedSnapshot` writes to disk outside the update queue, so its fire-and-forget write can finish after a later queued write and leave an older snapshot on disk. | S | Low | Yes | ✓ |
| A-BAL-21 | Rocket Money push launches its own Chromium outside the refresh lock, and payments launch theirs too, so 2–3 browsers can run at once on a small instance. | S | Low |  | ✓ |
| A-BAL-22 | Fallback selectors can edit the wrong thing: any button matching /edit/i and "the last visible text/number input"; if the account link is not found it creates a new "ProTech Vendor Accounts" account, so a selector miss creates… | S | Med | Yes | ✓ |
| A-BAL-23 | Login fills `/shop/LogonForm` after the redirect. Notion SOP "SnapAV (ADI) Dealer Ordering: How We Do It" (https://app.notion.com/p/3f7ef63881a681509da5cc3d89210bca): "Never use /shop/LogonForm. | M | Med |  |  |
| A-BAL-24 | Invoice ids from the request are put into a CSS selector unescaped; the Origin driver escapes. | S | Low | Yes | ✓ |

## Fieldline (12)

| ID | Finding | Effort | Risk | Bug | Rec. |
| --- | --- | --- | --- | --- | --- |
| A-FLD-04 | Login rate limiter is an in-memory `Map` per process. On Vercel each instance and each cold start has its own counter, so the 10-per-15-minutes limit is weaker than documented. | S | Low | Yes | ✓ |
| A-FLD-05 | Uploaded images stored as `BYTEA` in Postgres. Plan uses Vercel Blob for files; images in Neon grow the database and its backups. | M | Low |  |  |
| A-FLD-06 | `localDiskStorage` and `ASSET_STORAGE_DIR` unused since storage moved to the DB; `RENDER_EXTERNAL_URL` fallback for an old Render deploy. | S | Low |  | ✓ |
| A-FLD-07 | The "keep last 100 activity rows" delete is copied in 4 places. ProTech OS's customer timeline will want activity kept, not trimmed. | S | Low |  | ✓ |
| A-FLD-08 | Tables that only grow: `idempotency` rows are never deleted; expired `sessions` are deleted only when that token is presented again; `qbo_oauth_states` pruned only when a new connect starts. | S | Low |  | ✓ |
| A-FLD-09 | `countRows(db, table, tenantId)` interpolates `table` into SQL. All callers pass constants today, so not exploitable, but the type allows any string. | S | Low |  | ✓ |
| A-FLD-10 | Default labor rate/cost are defined twice: `QUOTE_DEFAULTS.laborRateCents 12_500 / laborCostCents 6_500` and again as Zod defaults. Both conflict with the SOP rate ($295/h, CO $150/h; Notion S65, handoff §2). | S | Low |  | ✓ |
| A-FLD-11 | Payment schedule validation accepts any 1–24 milestones summing to 100%, including a single 100% deposit; SOP S67 says no 100% upfront project terms (design fees excepted) and 30/30/30/10 for phased whole-home jobs. | S | Low |  | ✓ |
| A-FLD-12 | TEST payment limit is $80,000 per request. A $160k+ job's 50% deposit cannot be requested. Fine for TEST; must be revisited before live payments. | S | Low |  | ✓ |
| A-FLD-13 | Duplicated domain with other modules: Fieldline projects/tasks/BOM, catalog, clients overlap ProTech Projects, D-Tools products and CRM customers. | L | Med |  |  |
| A-FLD-14 | Offline approval and ProTech Sign signatures are two separate "accepted" paths. | M | Med |  |  |
| A-FLD-15 | Service-plan billing code and an older Fieldline deployment exist outside this repo (Notion "SOP: Fieldline / ProVision Service Plan Billing"); see `diff-fieldline.md`. | S | Med |  |  |
