# Auto SMS — feature list

Repo `protechaudiovideo/protech-auto-sms` @ 20ccd52 · Replit app "Auto SMS" (replId d743bdce-83b5-43c4-9ea0-edeb9d80e9f5) · Template A
Status: **built in ProTech OS (Phase 4).** See "ProTech OS status" below.

Source note: written from the Replit current code. The GitHub snapshot matches it except for export-time redactions (see `phase0/diff-auto-sms.md`); where they differ, Replit wins.

## Summary

Auto SMS reads appointments from Ben's Google Calendar every 10 minutes, pulls the client's name, phone and appointment type out of each event, and texts the client a confirmation through ClickSend a set time before the appointment (24 hours by default). Clients reply YES, NO or STOP; the app marks the event confirmed, reschedule requested or opted out, posts a Slack alert and can send an automatic reply. Ben (the only user) manages templates, timing rules, the opt-out list and send mode from a small web app. There is no login.

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/` | `client/src/pages/dashboard.tsx` | Dashboard: 4 clickable stat tiles (Upcoming, Sent, Confirmed, Not Sent), search box, event list with status and type badges, 3-dot menu per event (View Details, Preview Message, Send Now, Skip, Delete), Refresh (calendar sync) and Add Event buttons, Event Detail dialog with message history, Message Preview dialog |
| `/templates` | `client/src/pages/templates.tsx` | Template list split into confirmation templates and reply templates; New/Edit dialog with tag inserter and sample-data preview; delete |
| `/messages` | `client/src/pages/messages.tsx` | "Message Logs": every outbound and inbound message, search by phone or text, filter by direction and status |
| `/conversations` | `client/src/pages/conversations.tsx` | Messages grouped into one thread per phone number (left list, right chat-bubble view); read-only |
| `/settings` | `client/src/pages/settings.tsx` | Tabs: General, SMS (ClickSend), Schedule (quiet hours, job interval), Rules (scheduling rules), Calendar (connection, calendar picker, keyword filters, sync window), Opt-Outs; one Save button for the settings form |
| any other | `client/src/pages/not-found.tsx` | 404 card |
| (not routed) | `client/src/pages/events.tsx`, `client/src/pages/rules.tsx` | Old Events page (list + "Test Parser" tab) and old Rules page. Not reachable since 2026-02-20 (replit.md). Dead code. |

Shell: left sidebar (`client/src/components/app-sidebar.tsx`) with groups Operations (Dashboard, Templates), Messaging (Messages, Conversations), System (Settings); footer shows send state (green/red dot, "Auto Send / Manual / Dry Run", Active/Paused badge). Header has sidebar toggle and light/dark toggle (`client/src/components/theme-toggle.tsx`). PWA meta tags and paper-plane favicon in `client/index.html`.

## Data

| Table | What it holds | Notes |
| --- | --- | --- |
| `settings` | One row: company name, sender name, timezone, ClickSend username / API key / from number, global send switch, send mode, quiet hours, calendar sync switch, selected calendar IDs, keyword filters + filter mode, sync window days, job interval, last sync time, Slack webhook URL | Credentials live in this table, not env vars. Single-row table (`storage.getSettings` takes the first row). |
| `templates` | SMS templates: name, event type, body with tags, active, is-reply flag, reply type (yes/no/stop/unknown), priority | Referenced by rules, events (override) and messages |
| `scheduling_rules` | When to text: event type (or "unknown" = all types), hours + minutes before the event, active, optional template | |
| `events` | One row per calendar event (or manual event): raw title/description/location, parsed first/last/full name, raw + normalized phone, type, start/end, status (11 values), template override, notes, address | `calendar_event_id` links to Google Calendar. Customer personal data. |
| `messages` | Every SMS in or out: event, template, phone, direction, body, status (queued/sent/delivered/failed/dry_run), ClickSend message ID, error, send offset label, unique dedupe key, scheduled/sent time | Audit trail of texts. `dedupe_key` is UNIQUE. |
| `inbound_messages` | Raw inbound replies with classified reply type and matched event/message | Written by the ClickSend webhook |
| `opt_outs` | Phone numbers that must never get automated texts, with reason | `phone` is UNIQUE |

Enums: `event_type` (consultation, meeting, project, service_call, unknown), `event_status` (pending, ready, scheduled, sent, confirmed, reschedule_requested, missing_phone, unknown_type, opted_out, skipped, error), `message_status`, `message_direction`, `reply_type`, `send_mode` (auto, manual_approval, dry_run). Schema: `shared/schema.ts`. No migrations folder; schema is applied with `drizzle-kit push` (in dev, on every server start: `server/index.ts:67-76`).

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| Google Calendar (Replit connector `google-calendar:1.0.0`) | List calendars, read events for the next N days | `REPLIT_CONNECTORS_HOSTNAME`, `REPL_IDENTITY`, `WEB_REPL_RENEWAL` (Replit-provided) | The one admin Google Calendar connection in Admin → Integrations (D-44) |
| ClickSend REST API v3 | Send SMS (`/v3/sms/send`), check credentials (`/v3/account`), inbound SMS webhook | None: username, API key and from number are stored in the `settings` table | ClickSend, key moved to a Vercel env var |
| Slack Incoming Webhook | Alert when a client confirms or asks to reschedule | None: URL stored in `settings.slack_webhook_url` | Slack webhook env var |
| node-cron in the web process | Calendar sync + scheduler every 10 minutes, plus one run 5 s after start | none | Vercel Schedule every 10 minutes |
| Replit Postgres | Database | `DATABASE_URL` | Neon (`SRC_AUTOSMS_DATABASE_URL` for the data copy) |
| Replit deployment | replit.md (2026-02-27) says always-on VM so cron keeps running, but the live `.replit` says `autoscale`; a stray Replit temp file `sed77cBV3` holds a `vm` version (see diff) | `PORT` | Vercel |
| Google Fonts | UI fonts | none | ProTech theme |

## Features

### Calendar sync

#### SMS-001 Pull events from selected Google Calendars
- **What:** Every sync reads all events from each selected calendar from now until N days ahead (expanding recurring events), 250 per page with paging, and creates or updates a local event row for each.
- **Why:** Ben books appointments in Google Calendar; the app texts from that source. replit.md "Google Calendar integration (auto-sync events via Replit connector)".
- **Where:** `server/google-calendar.ts:62-228` (`syncCalendarEvents`), called by `POST /api/calendar/sync` (`server/routes.ts:505`) and the cron (`server/index.ts:117`).
- **Proof:** Server test with a fake Calendar API: events in the window become rows; paging is followed.

#### SMS-002 Sync only when auto-sync is on (manual sync always works)
- **What:** The 10-minute job skips the calendar unless "Auto-Sync" is switched on and at least one calendar is selected. "Sync Now" / "Refresh" forces a sync even when auto-sync is off (still needs a selected calendar).
- **Why:** Lets Ben pause pulling without losing settings. Inferred from `force` flag.
- **Where:** `server/google-calendar.ts:64-69`; `server/routes.ts:507` passes `force=true`.
- **Proof:** Server test: cron path with switch off makes no Calendar calls; forced path does.

#### SMS-003 Sync window length
- **What:** Events are pulled for the next 7, 14 (default), 21 or 30 days. The same window limits which events the scheduler looks at.
- **Why:** Confirmations go out at most a day or two ahead; a short window keeps the list small. Inferred.
- **Where:** `settings.sync_window_days`; `server/google-calendar.ts:76`; `server/storage.ts:159-165`; Settings > Calendar "Sync Window".
- **Proof:** Server test: an event 20 days out is skipped with window 14 and imported with 21.

#### SMS-004 Keyword filter on the event description (include or exclude)
- **What:** Ben keeps a keyword list. In "include" mode only events whose description contains a keyword are imported; in "exclude" mode matching events are skipped. Matching is case-insensitive and looks only at the description, not the title. An empty list imports everything.
- **Why:** The calendar holds personal and internal events; only client appointments should be texted. replit.md 2026-02-27: "Event type detection and calendar sync filters now only check description, not title".
- **Where:** `server/google-calendar.ts:71-72,109-123`; `FilterKeywordManager` in `client/src/pages/settings.tsx` (duplicate keywords ignored case-insensitively).
- **Proof:** Server test with include and exclude lists.

#### SMS-005 "Service call" always counts as a filter match
- **What:** Any description containing "service call" counts as a keyword match even if that keyword is not in the list (only applies when the list is non-empty).
- **Why:** Service calls must always get confirmations. Inferred from the hard-coded check next to the seeded "Service Call" defaults (SMS-061).
- **Where:** `server/google-calendar.ts:111-113`.
- **Proof:** Server test: list ["consultation"], description "Service call - TV" is imported in include mode.

#### SMS-006 Update changed events
- **What:** If an existing event's title, description, location, start or end changed in Google, the row is re-parsed and updated.
- **Why:** Keeps names, phones and times current. Inferred.
- **Where:** `server/google-calendar.ts:138-181`.
- **Proof:** Server test: change the description phone; row phone changes.

#### SMS-007 Rescheduled events get a new confirmation
- **What:** If the start time changed and the event was sent, confirmed or scheduled, its status goes back to "ready" so a new text goes out for the new time.
- **Why:** replit.md 2026-03-23 "Rescheduled events (time changed in Google Calendar) reset to 'ready' so a new SMS goes out". The dedupe key includes the start time (SMS-031), so the new time is not blocked.
- **Where:** `server/google-calendar.ts:152-157`.
- **Proof:** Server test: sent event moved one day; status becomes ready; scheduler sends again at the new time.

#### SMS-008 Status is recomputed for events not yet handled
- **What:** For pending/ready/missing_phone/unknown_type events (new or changed), status becomes missing_phone if no phone, unknown_type if no type, else ready. Other statuses (skipped, opted_out, error, reschedule_requested) are kept.
- **Why:** Fixing the calendar entry (adding a phone) should make the event sendable without manual steps. Inferred.
- **Where:** `server/google-calendar.ts:158-162,183-186`.
- **Proof:** Server test per status.

#### SMS-009 Events removed from the calendar are deleted (unless texted)
- **What:** After a sync, any calendar-linked event not seen in this sync is deleted with its message history, unless its status is sent or confirmed. Events filtered out by keyword still count as "seen".
- **Why:** Cancelled appointments must not be texted. Inferred. Keeping sent/confirmed rows preserves the record of what was texted.
- **Where:** `server/google-calendar.ts:214-222`; `server/storage.ts:146-157` (`deleteEvent` also deletes the event's messages and unlinks inbound rows).
- **Proof:** Server test: event dropped from fake calendar is gone; a sent one stays. (See audit A-SMS for side effects on past events and failed calendars.)

#### SMS-010 Last sync time and sync result
- **What:** Each sync records `last_sync_at` and returns created/updated/deleted/filtered/total counts; the UI shows "Last synced" (Eastern time) and a toast like "2 new, 1 updated / 1 removed / 3 filtered out / 12 total". The status card refreshes every 30 seconds.
- **Why:** Lets Ben see the sync is alive. Inferred.
- **Where:** `server/google-calendar.ts:224-227`; `CalendarSettings` in `client/src/pages/settings.tsx` (sync mutation and status card).
- **Proof:** Browser test: Sync Now shows the toast and updates the time.

#### SMS-011 Calendar connection status and calendar picker
- **What:** Settings > Calendar shows Connected / Not Connected, lists Ben's calendars (Primary badge) and lets him tick which ones to import. Changes need Save.
- **Why:** replit.md 2026-02-18 "calendar picker in settings".
- **Where:** `GET /api/calendar/status` (`server/routes.ts:481`), `GET /api/calendar/list` (`server/routes.ts:496`), `server/google-calendar.ts:43-60`; `CalendarSettings` in `client/src/pages/settings.tsx`.
- **Proof:** Browser test with a fake calendar list.

### Event parsing

#### SMS-012 Phone number from description, then title
- **What:** The first US-style phone number in the description (or else the title) is taken. 10 digits become `+1XXXXXXXXXX`; 11 digits starting with 1 become `+1...`; longer numbers get a `+`. Shorter numbers are ignored.
- **Why:** Ben types the client's phone into the event. Inferred.
- **Where:** `server/parser.ts:12-35,130`.
- **Proof:** Unit tests on sample strings; same-data comparison on copied events.

#### SMS-013 Event type from description keywords
- **What:** Type is found only in the description, in this order: "service call" → service_call, "project" → project, "consult"/"consultation" → consultation, "meeting" → meeting, else unknown.
- **Why:** replit.md 2026-02-27 "Event type detection ... now only check description, not title".
- **Where:** `server/parser.ts:37-44`.
- **Proof:** Unit tests for each keyword and the priority order.

#### SMS-014 Client name from description lines, then title
- **What:** Each description line (HTML stripped) is checked for a person-like name; the first found wins; else the title is checked. A text part split by dashes counts as a name if it is 2–4 capitalized words with no job words (service, install, meeting, TV, camera, etc.). The last dash part is preferred. "Last, First" is flipped.
- **Why:** replit.md 2026-03-23 "Parser checks description first for client name, falls back to title only if not found in description".
- **Where:** `server/parser.ts:46-114`.
- **Proof:** Unit tests; same-data comparison of parsed names on copied events.

#### SMS-015 Address and notes from description
- **What:** Address is taken from an "address/location/at:" line or a street-address pattern. Notes are taken from a "notes/memo/details:" line.
- **Why:** Available as template tags {address} and {notes}. Inferred.
- **Where:** `server/parser.ts:116-127,133-137`.
- **Proof:** Unit tests.

#### SMS-016 Re-parse all events (API only)
- **What:** `POST /api/events/reparse-all` re-runs the parser on every stored event, keeping the old phone if the new parse finds none.
- **Why:** Used after parser changes. Inferred; no UI button calls it.
- **Where:** `server/routes.ts:269-291`.
- **Proof:** Server test.

#### SMS-017 Parser test endpoint (API only)
- **What:** `POST /api/parse-test` returns the parse result for a title + description without saving.
- **Why:** Debug aid; its "Test Parser" tab lived on the old Events page, which is no longer routed.
- **Where:** `server/routes.ts:370-378`; caller only in dead `client/src/pages/events.tsx:118`.
- **Proof:** Server test.

### Dashboard and events

#### SMS-018 Stat tiles
- **What:** Upcoming (start in future), Sent (sent or confirmed), Confirmed, Not Sent (start in past and not sent/confirmed/skipped). Tapping a tile filters the list (Sent/Confirmed show all time; Not Sent shows past); tapping again clears it. 2 columns on phones, 4 on wider screens.
- **Why:** replit.md 2026-02-20 "Mobile stat tiles use 2-col grid".
- **Where:** `GET /api/stats` (`server/routes.ts:434-450`); `StatCard` and tile handlers in `client/src/pages/dashboard.tsx:74-93,419-475`.
- **Proof:** Server test of counts; browser test of tile filters.

#### SMS-019 Event list with search
- **What:** Lists events (upcoming by default; `?timeframe=upcoming|past|all`), sorted by start time, with search across title, parsed name and phone (raw or formatted). Each row shows display title (title with trailing " - Name" removed), name, start time in Eastern, phone or "No phone" warning, status badge and type badge.
- **Why:** replit.md 2026-02-20 "Merged Events page into Dashboard with search, filter, 3-dot menu, add event".
- **Where:** `GET /api/events` (`server/routes.ts:148-165`); `client/src/pages/dashboard.tsx:95-103,304-307,363-381,478-605`.
- **Proof:** Browser test of search and timeframes.

#### SMS-020 Event detail dialog
- **What:** Shows raw title, parsed name, phone, type, date/time, status, raw description and the event's message history (direction, status, body, time), with a Delete button.
- **Why:** Lets Ben check what was parsed and sent. Inferred.
- **Where:** `EventDetail` in `client/src/pages/dashboard.tsx:185-280`; `GET /api/messages/event/:eventId` (`server/routes.ts:360`).
- **Proof:** Browser test.

#### SMS-021 Message preview
- **What:** "Preview Message" shows the To number, From number, template name and the exact rendered text that would be sent.
- **Why:** replit.md 2026-02-27 "Added message preview in dashboard 3-dot menu".
- **Where:** `GET /api/events/:id/preview` (`server/routes.ts:293-329`); preview dialog in `client/src/pages/dashboard.tsx:619+`.
- **Proof:** Server test of rendered text.

#### SMS-022 Send Now (manual send)
- **What:** For ready, pending or scheduled events, "Send Now" renders the event-type template (or any active non-reply template) and sends it at once. In dry run or with the global switch off it only logs a dry-run message. Either way the event becomes "sent" (or "error" on failure). Dedupe key is `<calendarId or id>:<start ISO>:manual`.
- **Why:** Lets Ben approve queued texts or send early. replit.md 2026-04-24 "manual send dedupe key aligned with scheduler format".
- **Where:** `POST /api/events/:id/send-now` (`server/routes.ts:199-267`); menu item `client/src/pages/dashboard.tsx:548-556`.
- **Proof:** Server test with fake ClickSend in each send mode.

#### SMS-023 Skip an event
- **What:** Sets status "skipped"; the scheduler never texts skipped events. Menu shows Skip unless already sent or skipped.
- **Why:** Some appointments should not get a text. Inferred.
- **Where:** `POST /api/events/:id/skip` (`server/routes.ts:340-348`); `client/src/pages/dashboard.tsx:557-565`.
- **Proof:** Server test.

#### SMS-024 Delete an event
- **What:** Deletes the event and its messages (inbound rows are kept but unlinked). Available from the menu and the detail dialog.
- **Why:** Remove junk events. Inferred.
- **Where:** `DELETE /api/events/:id` (`server/routes.ts:331-338`); `server/storage.ts:146-157`.
- **Proof:** Server test.

#### SMS-025 Add an event by hand
- **What:** Dialog with title, description, date/time and optional location; the server parses it like a calendar event and sets status ready / missing_phone / unknown_type. Manual events have no calendar ID and are never auto-deleted by sync.
- **Why:** replit.md 2026-02-20 "add event dialog".
- **Where:** `POST /api/events` (`server/routes.ts:167-197`); `AddEventForm` in `client/src/pages/dashboard.tsx:105-182`.
- **Proof:** Browser test.

#### SMS-026 Status badges and type colors
- **What:** Each of the 11 statuses has a label, icon and color (Confirmed green, Reschedule/No Phone/Error red, etc.); each type has its own color.
- **Why:** Quick scan of what needs attention. Inferred.
- **Where:** `client/src/pages/dashboard.tsx:35-72`.
- **Proof:** Screenshot comparison.

### Scheduler (automatic texts)

#### SMS-027 Runs every 10 minutes and at startup
- **What:** A cron job runs calendar sync and then the scheduler every 10 minutes; one extra run happens 5 seconds after the server starts. Errors in one step do not stop the other.
- **Why:** replit.md 2026-02-27 "Scheduler runs immediately on startup (doesn't wait for first 10-min cron tick)" and "Deployment switched to always-on VM (was autoscale which sleeps and stops cron)".
- **Where:** `server/index.ts:114-144`.
- **Proof:** Vercel Schedule config test; server test of the job handler order.

#### SMS-028 Manual scheduler run (API only)
- **What:** `POST /api/scheduler/run` runs the scheduler once and returns processed/sent/errors counts.
- **Why:** Testing aid. Inferred; no UI button.
- **Where:** `server/routes.ts:424-431`.
- **Proof:** Server test.

#### SMS-029 Which events are considered
- **What:** Only events starting between now and the sync-window end. Events with status skipped, opted_out, sent or confirmed are skipped. Events without a phone become missing_phone; unknown type becomes unknown_type; phones on the opt-out list become opted_out. Nothing runs if there are no active rules or no settings row.
- **Why:** replit.md 2026-04-24 "Fixed duplicate SMS bug — scheduler now skips events with status 'sent' or 'confirmed'".
- **Where:** `server/scheduler.ts:7-54`.
- **Proof:** Server test per status.

#### SMS-030 Send timing window (rule offset, early tolerance, 1-hour late limit)
- **What:** For each matching rule the send time is event start minus the rule's hours+minutes. A text may go out from one job interval (default 10 min) before the send time until 1 hour after it. Outside that window nothing is sent (logged as "Not yet" or "Missed").
- **Why:** replit.md 2026-02-27 "Fixed scheduler send window — max 1 hour late catch-up (was sending right up to event start)".
- **Where:** `server/scheduler.ts:65-82`.
- **Proof:** Server tests with a fixed clock at the window edges.

#### SMS-031 Dedupe: one text per event, start time and rule
- **What:** Before sending, the scheduler looks for a message with key `<calendar event ID or event ID>:<start ISO>:<rule ID>`; if found, it does not send. The key is UNIQUE in the database.
- **Why:** replit.md "Multi-day event deduplication via dedupe keys"; 2026-02-18 "Removed Project Day 1 detection; multi-day events use dedupe keys only". Google gives each day of a recurring/multi-day event its own instance, and the key stops repeats.
- **Where:** `server/scheduler.ts:89-91`; `shared/schema.ts:89`.
- **Proof:** Server test: two runs inside the window send once.

#### SMS-032 Rules by event type, "All Types" rules
- **What:** A rule applies to events of its type; a rule with type "unknown" (shown as "All Types") applies to every type. Each applicable rule is checked separately.
- **Why:** Inferred from code and UI label "All Types".
- **Where:** `server/scheduler.ts:56-63`; Rule form in `client/src/pages/settings.tsx` (`RuleForm`).
- **Proof:** Server test.

#### SMS-033 Template choice order
- **What:** Event's template override (if active) → rule's template (if active) → highest-priority active non-reply template for the event type → highest-priority active non-reply "Any Type" template. No template = no send (logged).
- **Why:** Inferred from code; priority field labelled "higher = preferred".
- **Where:** `server/scheduler.ts:193-219`.
- **Proof:** Server tests for each fallback.

#### SMS-034 Quiet hours
- **What:** No automatic text is sent when the current hour in the app timezone is inside quiet hours (default 9 PM to 8 AM; overnight ranges supported; pickers offer 12 PM–11 PM for the start and 1–12 AM for the end). The text is retried on later runs while still inside the send window. The Settings help text says it "will be sent at the next allowed time", which is only true inside that window (audit A-SMS-13).
- **Why:** Do not text clients at night. replit.md "Quiet hours support".
- **Where:** `server/scheduler.ts:84-87,180-191`; Settings > Schedule ("Don't Send After (PM)", "Don't Send Before (AM)").
- **Proof:** Server test with a fixed clock at 9:30 PM ET.

#### SMS-035 Three send modes plus a master switch
- **What:** Global SMS Sending switch (master kill switch, default off) and Send Mode: Auto (send through ClickSend), Manual Approval (save the text as "queued" and set the event to "scheduled"; Ben then uses Send Now), Dry Run (log the text as "dry_run" and mark the event sent, no SMS). Switch off behaves like Dry Run. Defaults: switch off, Dry Run.
- **Why:** Safety while testing. replit.md "Dry run / manual approval / auto send modes"; Settings copy "Master kill switch for all outbound SMS".
- **Where:** `server/scheduler.ts:113-147`; `shared/schema.ts:21-22`; Settings > SMS card in `client/src/pages/settings.tsx:216-252`.
- **Proof:** Server test per mode with fake ClickSend (no real sends).

#### SMS-036 Record and status after an automatic send
- **What:** Each attempt saves a message (template, phone, body, status sent/failed, ClickSend ID, error, offset label like "24h0m", scheduled and sent time). Success sets the event to "sent"; failure sets "error".
- **Why:** Audit trail. Inferred.
- **Where:** `server/scheduler.ts:149-172`.
- **Proof:** Server test.

### Templates and message wording

#### SMS-037 Template tags
- **What:** Tags replaced in every template: {first_name} (or "there"), {last_name}, {full_name} (or first name, or "there"), {event_type} (or "appointment"), {date} (e.g. "Tue, Dec 8"), {time} (e.g. "2:30 PM"), {time_window} (start to start + 30 min), {datetime} ("<date> at <time>"), {timezone}, {company_name}, {sender_name}, {location}, {address}, {notes}. Dates and times use the app timezone (America/New_York).
- **Why:** replit.md "Template system with tag replacement"; 2026-02-27 "All dates display in EST (America/New_York) across frontend and SMS templates".
- **Where:** `server/parser.ts:149-208` (`renderTemplate`); tag list `client/src/pages/templates.tsx:24-39`.
- **Proof:** Unit test per tag (same-data comparison against Replit output).

#### SMS-038 Template editor
- **What:** Create/edit/delete templates: name, event type (or Any Type), body, insert-tag buttons, active switch, reply-template switch with reply type (YES, NO, STOP, Unknown), priority. Live character count and SMS-segment count (160 chars per SMS) while typing and on each list card. Preview renders the body with sample data (John Smith, Tue Feb 18 2:30 PM, etc.). List shows confirmation and reply templates separately. Save needs a name and a body.
- **Why:** replit.md "Templates (/templates) - SMS template CRUD with preview".
- **Where:** `client/src/pages/templates.tsx`; `GET/POST /api/templates`, `PATCH/DELETE /api/templates/:id` (`server/routes.ts:52-95`).
- **Proof:** Browser test.

#### SMS-039 Default confirmation texts (exact seeded wording)
- **What:** On first start the app creates these templates (priority 10):
  - Consultation Confirmation: "Hi {first_name}, this is {sender_name} from {company_name}. Just confirming your consultation on {date} at {time}. Please reply YES to confirm or NO if you need to reschedule. Thanks!"
  - Meeting Confirmation: "Hi {first_name}, {sender_name} here from {company_name}. Confirming our meeting on {date} at {time}. Reply YES to confirm or NO to reschedule. See you soon!"
  - Project Confirmation: "Hi {first_name}, this is {sender_name} from {company_name}. We're scheduled to begin your project on {date} at {time}. Please reply YES to confirm or NO if you need to reschedule. Looking forward to it!"
  - Service Call Confirmation: "Hi {first_name}, this is {sender_name} from {company_name}. We're scheduled for your service call tomorrow, {date}, between {time_window}. Please reply YES to confirm or NO if you need to reschedule."
- **Why:** Seed data (`server/seed.ts`). Live wording may have been edited by Ben since; the production `templates` table is the source of truth for the data move.
- **Where:** `server/seed.ts:27-52` and `ensureServiceCallDefaults()` (`server/seed.ts:131-138` on GitHub; about 93 lines lower on Replit because of the demo-event block).
- **Proof:** Same-data comparison: templates copied from production render identically.

#### SMS-040 Default reply texts (exact seeded wording)
- **What:** Reply templates (priority 5): YES → "Thanks {first_name}! Your appointment is confirmed. See you on {date} at {time}. - {sender_name}, {company_name}"; NO → "Hi {first_name}, thanks for letting us know. We'll reach out shortly to reschedule your appointment. - {sender_name}, {company_name}".
- **Why:** Seed data.
- **Where:** `server/seed.ts:54-72`.
- **Proof:** Same-data comparison.

#### SMS-041 Default timing rules
- **What:** Seeded rules: consultation 24 h and 2 h before; meeting 24 h; project 24 h; service call 24 h. Company "ProTech Audio & Video", sender "Ben", timezone America/New_York, quiet hours 21–8, window 14 days, interval 10 min.
- **Why:** Seed data. Note the 2 h consultation rule never fires after the 24 h text (open question 2).
- **Where:** `server/seed.ts:15-25,74-104` and `ensureServiceCallDefaults()`.
- **Proof:** Same-data comparison of rules copied from production.

#### SMS-042 Default company and sender names
- **What:** Settings > General holds Company Name, Sender Name and Default Timezone (8 US zones + UTC), used in tags and the test text.
- **Why:** Inferred.
- **Where:** `client/src/pages/settings.tsx:40-49,166-212`.
- **Proof:** Browser test.

### Replies, opt-outs and alerts

#### SMS-043 Inbound SMS webhook
- **What:** ClickSend posts inbound texts to `POST /api/webhooks/clicksend/inbound` with `from` and `body`. The app stores the raw inbound row, adds an inbound message to the log, and links it to the event of the most recent outbound text to that phone.
- **Why:** replit.md "Inbound SMS reply handling (YES/NO/STOP classification)".
- **Where:** `server/routes.ts:515-549`.
- **Proof:** Server test posting fake ClickSend payloads.

#### SMS-044 Reply classification (exact words)
- **What:** The whole reply (trimmed, upper-cased) must equal one of: YES, Y, CONFIRM, CONFIRMED, OK, OKAY → yes; NO, N, RESCHEDULE, CANCEL → no; STOP, UNSUBSCRIBE, OPTOUT, OPT-OUT, OPT OUT → stop; anything else → unknown.
- **Why:** Inferred from code; matches the template wording "reply YES ... or NO".
- **Where:** `server/routes.ts:520-529`.
- **Proof:** Unit test per word.

#### SMS-045 YES confirms, NO requests reschedule
- **What:** YES sets the matched event to "confirmed"; NO sets it to "reschedule_requested". Unknown replies change nothing.
- **Why:** Inferred.
- **Where:** `server/routes.ts:556-561`.
- **Proof:** Server test.

#### SMS-046 STOP opts the phone out
- **What:** STOP adds the phone to the opt-out list (reason "STOP reply") and marks the matched event "opted_out". The scheduler then never texts that phone again.
- **Why:** Opt-out compliance. Settings copy: "Phone numbers on this list will never receive automated SMS. Replies with 'STOP' automatically add to this list."
- **Where:** `server/routes.ts:551-555`; `server/scheduler.ts:47-54`.
- **Proof:** Server test.

#### SMS-047 Automatic reply to YES / NO
- **What:** After a YES or NO, the first active reply template with that reply type is rendered for the event and sent back (or logged as dry_run when the switch is off or mode is Dry Run). In Manual Approval mode the reply is sent at once. No reply is sent for STOP or unknown.
- **Why:** Close the loop with the client. Inferred.
- **Where:** `server/routes.ts:575-610`.
- **Proof:** Server test with fake ClickSend.

#### SMS-048 Slack alert on confirm or reschedule
- **What:** When a YES or NO is matched to an event, a Slack message "Appointment Confirmed" (green) or "Appointment Reschedule Requested" (amber) is posted with client name (or phone), phone, event title, date/time and the reply text. Skipped if no webhook URL. Failures are logged and ignored.
- **Why:** replit.md 2026-02-22 "Added Slack notifications for appointment confirmations and reschedule requests via Incoming Webhook".
- **Where:** `server/slack.ts`; call at `server/routes.ts:563-573`; URL field Settings > General "Slack Webhook URL".
- **Proof:** Server test with a fake webhook.

#### SMS-049 Opt-out list management
- **What:** Settings > Opt-Outs lists blocked phones (formatted) with reason; Ben can add a number or remove one.
- **Why:** replit.md "Opt-out list management".
- **Where:** `GET/POST /api/opt-outs`, `DELETE /api/opt-outs/:id` (`server/routes.ts:453-478`); Opt-Outs tab in `client/src/pages/settings.tsx:427-482`.
- **Proof:** Browser test.

### Message logs

#### SMS-050 Message Logs page
- **What:** All messages newest first with direction, status, phone, body and time (Eastern); search by phone (raw or formatted) or text; filters for direction (All/Outbound/Inbound) and status (Queued/Sent/Delivered/Failed/Dry Run).
- **Why:** replit.md "Messages (/messages) - Message logs with filters".
- **Where:** `client/src/pages/messages.tsx`; `GET /api/messages` (`server/routes.ts:351-358`).
- **Proof:** Browser test.

#### SMS-051 Conversations page
- **What:** Messages grouped by phone into threads, newest thread first, with message count and an inbound marker; selecting a thread shows chat bubbles (outbound right, inbound left) with time. Read-only; no reply box.
- **Why:** replit.md "Conversation thread view per phone number".
- **Where:** `client/src/pages/conversations.tsx:28-169`.
- **Proof:** Browser test.

### ClickSend and test tools

#### SMS-052 ClickSend credentials
- **What:** Settings > SMS holds ClickSend username, API key and From number. The API key is shown masked ("••••••••") and is not overwritten when the mask is saved back. Messages are sent with source "ProTech SMS" and the From number if set.
- **Why:** Inferred; secrets kept out of the browser view.
- **Where:** `server/routes.ts:23-49`; `server/clicksend.ts:10-56`; `client/src/pages/settings.tsx:282-345`.
- **Proof:** Server test: GET masks the key; PATCH with the mask keeps the old key.

#### SMS-053 Send a test SMS (always real)
- **What:** "Send Test SMS" sends "Test SMS from <company>. Your SMS system is working!" to the typed number. It sends for real even when the global switch is off or mode is Dry Run, and logs the message (dedupe `test:<phone>:<ms>`). Needs username and key.
- **Why:** Code comment: "Test SMS - always sends a real SMS to verify credentials".
- **Where:** `POST /api/test-sms` (`server/routes.ts:380-411`).
- **Proof:** Server test with fake ClickSend.

#### SMS-054 Validate ClickSend credentials (API only)
- **What:** `POST /api/clicksend/validate` calls ClickSend `/v3/account` and returns valid or the error.
- **Why:** Inferred; no UI caller.
- **Where:** `server/routes.ts:414-421`; `server/clicksend.ts:58-80`.
- **Proof:** Server test.

### Settings

#### SMS-055 Settings form and save
- **What:** One form across tabs, saved with a single Save button (`PATCH /api/settings`). The settings row is created with defaults if missing. `last_sync_at` and `id` cannot be changed through the API.
- **Why:** Inferred.
- **Where:** `server/routes.ts:22-49`; `client/src/pages/settings.tsx:51-157`.
- **Proof:** Browser test.

#### SMS-056 Scheduling rules editor
- **What:** Settings > Rules lists rules grouped by type ("All Types" for unknown), longest offset first, showing "24h before event", "Uses specific/default template" and an Inactive badge. Add/Edit dialog: event type, hours and minutes before (digits only, can be cleared on mobile), optional template (only non-reply templates of that type or Any Type; "Use default for event type" stores null), active switch. Delete button.
- **Why:** replit.md 2026-02-20 "Moved Rules page into Settings as 'Rules' tab"; 2026-02-27 "Fixed number inputs on mobile (rules form)".
- **Where:** `RuleForm` and `SchedulingRulesSection` in `client/src/pages/settings.tsx:728-930`; `GET/POST /api/rules`, `PATCH/DELETE /api/rules/:id` (`server/routes.ts:98-145`, "default" → null).
- **Proof:** Browser test.

#### SMS-057 Background job interval setting
- **What:** Settings > Schedule offers 5, 10 or 15 minutes. It only widens the early-send tolerance (SMS-030); the cron itself always runs every 10 minutes.
- **Why:** Inferred. See audit.
- **Where:** `client/src/pages/settings.tsx:396-410`; `server/scheduler.ts:69`; `server/index.ts:117`.
- **Proof:** Server test of tolerance.

#### SMS-058 Sidebar send-state indicator
- **What:** Sidebar footer shows a green or red dot for the global switch, the send mode name, and Active/Paused.
- **Why:** Always-visible safety state. Inferred.
- **Where:** `client/src/components/app-sidebar.tsx:126,186-198`.
- **Proof:** Screenshot comparison.

### Display and platform

#### SMS-059 Phone display format
- **What:** Phones show as (XXX) XXX-XXXX everywhere (dashboard, messages, conversations, opt-outs, Slack); +1 is dropped.
- **Why:** replit.md "Phone Formatting ... Strips +1 prefix" (2026-02-20).
- **Where:** `client/src/lib/format-phone.ts`; `server/slack.ts:10-17`.
- **Proof:** Unit test.

#### SMS-060 All times shown in Eastern
- **What:** UI dates use America/New_York regardless of the browser; server logs print "EST" times.
- **Why:** replit.md 2026-02-27 "All dates display in EST (America/New_York)".
- **Where:** `client/src/lib/format-date.ts`; `server/index.ts:25-35`.
- **Proof:** Browser test with a non-Eastern browser timezone.

#### SMS-061 Service Call defaults are re-created on every start
- **What:** On each server start, if missing, the app adds the "Service Call" calendar keyword, a Service Call Confirmation template and a 24 h service-call rule. Removing them in the UI only lasts until the next restart.
- **Why:** Seed function `ensureServiceCallDefaults` runs even when the database is already seeded. Inferred: service calls were added later and had to reach the live database.
- **Where:** `server/seed.ts:6-10` and `ensureServiceCallDefaults()` (`server/seed.ts:116-151` on GitHub).
- **Proof:** Server test: delete the rule, run seed, rule is back.

#### SMS-062 Light and dark mode
- **What:** Theme toggle in the header, remembered by the theme provider.
- **Why:** Template default.
- **Where:** `client/src/lib/theme-provider.tsx`, `client/src/components/theme-toggle.tsx`.
- **Proof:** Browser test.

#### SMS-063 Phone-friendly layout and home-screen app
- **What:** Collapsible sidebar that closes after navigation on phones, scrollable tab bar, 2-column tiles, Apple home-screen meta tags and icons.
- **Why:** replit.md 2026-02-27 "Sidebar navigation fixed"; Ben uses it from his phone (inferred from PWA tags).
- **Where:** `client/src/components/app-sidebar.tsx:133`; `client/index.html`.
- **Proof:** Phone-width screenshot comparison.

#### SMS-064 Health check
- **What:** `GET /api/health` returns `{status:"ok"}`.
- **Why:** Deployment health check. Inferred.
- **Where:** `server/routes.ts:18-20`.
- **Proof:** Server test.

#### SMS-065 Request logging
- **What:** Every `/api` request is logged with method, path, status, time and the full JSON response body.
- **Why:** Template default. See audit (logs contain phones, names and secrets).
- **Where:** `server/index.ts:37-61`.
- **Proof:** Not kept as-is (audit A-SMS-03); replacement logging tested instead.

#### SMS-066 No login
- **What:** Every page and API route is open to anyone who has the URL. Passport and session packages are installed but unused.
- **Why:** Inferred (single-user internal tool). ProTech OS will put the module behind its login and role checks.
- **Where:** `server/index.ts`, `server/routes.ts` (no auth middleware); `package.json`.
- **Proof:** Role test in ProTech OS: only allowed roles can open the module; the inbound webhook stays reachable by ClickSend only (see audit).

#### SMS-067 Demo events on a brand-new database (Replit only)
- **What:** When the database has no settings row yet, the Replit seed also inserts five demonstration events (John Smith consultation, Sarah Johnson meeting, Williams Residence project, Mike Davis consultation without phone, Thompson Home Theater of unknown type) with fictional 555 numbers, 1 to 10 days ahead. The GitHub export removed this block.
- **Why:** Demo data for the first build (replit.md 2026-02-18 "Initial MVP build"). Replit wins: it is still in the running code, but it only runs on an empty database.
- **Where:** `server/seed.ts` on Replit, after `await ensureServiceCallDefaults()` in `seedData()`; GitHub has the comment "Demonstration event records are omitted from this export." at `server/seed.ts:108`.
- **Proof:** Not carried into ProTech OS as behavior (Ben to confirm); data-move check that no demo rows are copied (audit A-SMS-28).

## MCP tools

None. The app has no MCP endpoint.

## Open questions for Ben

1. **Is Auto SMS live today, and should it stay automatic?** Notion S81 says no automated client SMS except S132 scheduling confirmations, and S132 describes Ellis sending confirmations over the business iMessage line with Reese's copy and the "- Ben (w/Grok)" signature. This app sends through ClickSend from its own number with its own templates and no signature. Which is the approved path, and should the module's send switch start off in ProTech OS? (Communications - owner instructions, https://app.notion.com/p/419ef63881a68175acb3d3f7b5c26820; Standing Rules: Ellis, https://app.notion.com/p/407ef63881a681f5bfb7c2bd141ac5a5)
2. **2-hour consultation reminder never fires.** The seeded 2 h consultation rule cannot send once the 24 h text has set the event to "sent" (scheduler skips sent events since the 2026-04-24 duplicate fix). Keep one text per appointment, or allow one text per rule?
3. **Date format in texts.** Templates render "Tue, Dec 8"; Notion S47 asks for "Thursday (12/10)" style in all outgoing texts. Change the {date} format or leave it?
   - **Ben, 2026-12-09:** Leave the date format as it is (D-09).
4. **Service Call wording says "tomorrow".** It is only right for a 24 h rule. Fine as is?
5. **Manual Approval queue.** In Manual Approval mode texts are saved as "queued" but there is no approve button; Ben must use Send Now, which creates a second message and leaves the queued row "queued" forever. Is Manual Approval used? Should ProTech OS add a real approve action or keep it as is?
6. **Re-created Service Call defaults.** The "Service Call" keyword, template and rule come back on every restart even if removed. Intended?
7. **Auto replies in Manual Approval mode.** YES/NO auto-replies go out immediately in Manual Approval mode. Intended?
8. **Events in "error" status** cannot be retried from the UI (Send Now is hidden for them). Should they be?
9. **Old pages.** `events.tsx` (with the parser tester) and `rules.tsx` are unreachable. Drop them, or bring the parser tester back into Settings?
10. **Customer timeline.** Plan §3 wants texts in the customer timeline. Auto SMS events are matched to customers only by phone in free text. Should the module match events to ProTech OS customers by phone?
11. **Is the Replit app on an always-on VM?** replit.md says it was switched to a VM on 2026-02-27, but the live `.replit` says `autoscale` (which sleeps and stops the 10-minute job). A leftover Replit file `sed77cBV3` holds the VM version. Please check the Replit Deployments page; it decides whether today's texts go out on time and what the same-data comparison should expect.
12. **Quiet hours help text** promises late texts go out "at the next allowed time", but texts more than 1 hour late are dropped. Which behavior do you want in ProTech OS?

## ProTech OS status

### Appointment and message evidence

The rules below supersede the original app behavior for SMS-018, 022, 028, 035, 036 and 043–048. Simulations stay in history without a send timestamp. A simulation, an approval or a held message reserves the existing occurrence so a mode change cannot automatically submit it or add a false missed reminder. Only an explicit, eligible approval may use an existing queued or held row. Existing data stays intact.

The Dashboard shows **Submitted** for provider acceptance, **Delivered** only with outbound delivery evidence and **Confirmed** for a processed YES linked to the accepted reminder for this appointment time and recipient. Rescheduling requires the corresponding NO. A historical sent flag alone shows **Check history**. If the latest processed response conflicts, predates the submission, or lacks an exact match, a saved confirmation or rescheduling request shows **Check reply**. The past **To check** list excludes skipped visits. Counts and filters use the same tests. The scheduler counts simulations, pending approvals, accepted messages, holds, uncertain results, rejections and missed windows separately.

A YES or NO can change an appointment only if exactly one upcoming keyed reminder matches the sender, with provider reference and timestamp, the current appointment start, an eligible status and a verified calendar entry when linked. Calendar lookup failures, conflicting versions or appointments, opt-outs and local changes leave the message unlinked and produce no confirmation alert or automatic reply. STOP records the opt-out even without a match. No historical repair, new job or change to delivery switches is involved.

Built as a native module (like Sign and KGEAR); the app's server is small, and 20 of the 25 picked audit items change it, so a rebuild was safer than running the old Express routes in a bridge. Where it lives:
- Server: `server/autosms/` — `parser.ts` (the app's `server/parser.ts`, two marked changes), `scheduler.ts`, `calendar.ts` (sync, reading the Google Calendar connected in Admin → Integrations through the shared calendar service `server/integrations/calendar`), `clicksend.ts`, `outbound.ts` (claim-then-send), `core.ts` (settings and seed, template choice, rendering, timeline, notifications), `routes.ts` (`/api/autosms/...` and the reply webhook), `jobs.ts` (the 10-minute job).
- Data: `shared/schema/autosms.ts`, Postgres schema `autosms`, the app's seven tables with their table and column names; migration `migrations/0015_autosms.sql`.
- Pages: `client/src/pages/autosms/` at `/auto-sms` — the app's `dashboard.tsx`, `templates.tsx`, `messages.tsx`, `conversations.tsx`, `settings.tsx` and `not-found.tsx` with the changes listed at the top of each file; `AutoSmsApp.tsx` turns the app's sidebar into section tabs with the send-state indicator at their end. The pages can be diffed against `client/src/pages/` in protech-auto-sms.
- Job: `autosms-scheduler`, Vercel cron `*/10 * * * *` (`/api/jobs/autosms-scheduler`): calendar sync, then the scheduler.
- Settings (Vercel, Ben only): `CLICKSEND_USERNAME`, `CLICKSEND_API_KEY`, `CLICKSEND_FROM`, `AUTOSMS_WEBHOOK_SECRET`, and `OUTBOUND_ENABLED=true` to let texts go out.

Access (ProTech OS roles): admin manage, project manager edit, virtual assistant edit, technician none. View looks only. Edit is normal use: add / Send Now / Skip / Delete events, Refresh, templates, adding an opt-out. Manage is the app's settings powers: Settings, Rules, removing an opt-out, the test text and the API-only admin routes (re-parse all, validate keys, run the scheduler).

### Changed to fit ProTech OS

| Area | In ProTech OS |
| --- | --- |
| SMS-066 | Replaced by ProTech OS login and the Auto SMS permission on every request (A-SMS-01, D-07). |
| SMS-035, SMS-052, SMS-053 | Nothing goes to ClickSend unless `OUTBOUND_ENABLED=true` **and** the ClickSend keys are set. A text that would have gone out (Auto mode, Send Now, a YES/NO auto-reply, the test text) is saved with status **Held** and its reason, the event waits as Scheduled, and Send Now sends that same text once texting is on. A banner on every Auto SMS page and the SMS tab say when texting is off. Dry Run and Manual Approval behave as before. |
| SMS-052 | The ClickSend username, API key and from number are Vercel settings (A-SMS-04), not database columns. The SMS tab shows whether each is set (never the key) and whether client replies are received. The `settings` table no longer has `clicksend_*` or `slack_webhook_url`; Phase 6 drops those columns when it copies the row. |
| SMS-048 | Slack is replaced by ProTech OS notifications (D-16): "Appointment Confirmed" / "Appointment Reschedule Requested" with the same client, phone, event, date and reply text, sent to everyone with Auto SMS edit or manage, in the app and as phone push. The General tab's Slack card is now a Notifications card. |
| SMS-043 | The reply webhook is `POST /api/webhooks/autosms/clicksend/<AUTOSMS_WEBHOOK_SECRET>` (A-SMS-02): no login, the secret compared in constant time, JSON or form posts. Without the secret set the route does not exist. Ben points ClickSend's inbound rule at that URL. |
| SMS-001, SMS-002, SMS-011 | Auto SMS reads the **one Google Calendar connected in Admin → Integrations** (D-44; integrations.md INTG-045..INTG-054), through the shared calendar service; it has no Google setup of its own. Settings > Calendar says "Uses the calendar connected in Admin → Integrations" (a link) with the connected account, Connected / Not Connected, the last sync and Sync Now. Its calendar picker lists the calendars ticked in Admin → Integrations; Auto SMS imports the ones ticked on its own tab, or all of them when none of those is ticked (a calendar not ticked in Admin → Integrations is never read and is logged as skipped). Not connected: "Google Calendar is not connected. An admin connects it in Admin → Integrations.", Refresh / Sync Now answer 409 "Google Calendar is not connected", and the 10-minute job skips the sync and still runs the scheduler. Reading the calendar only fills the event list: texting still needs Auto SMS's own switches and `OUTBOUND_ENABLED=true` (SMS-035), unchanged. |
| SMS-027 | The node-cron timer and the run 5 seconds after start-up are the `autosms-scheduler` job every 10 minutes (A-SMS-23); the job lease stops overlapping runs. |
| SMS-061 | "On every start" is now once per server instance, on the first Auto SMS request or job run. |
| SMS-062, SMS-063 | The ProTech OS shell provides the light/dark switch, the phone menu and the home-screen app; the app's sidebar is the section tabs. |
| SMS-064 | Kept at `/api/autosms/health` (ProTech OS also has `/api/health`). |
| SMS-065 | Replaced: ProTech OS does not log request or response bodies, and the module's log lines carry event ids, not phones or names (A-SMS-03). |
| SMS-067 | The demonstration events are not created (A-SMS-28); Phase 6 must not copy them if they still exist in production. |
| Customer timeline (plan §3, Q10) | A text that reached the client (status sent) or a reply from them goes on a customer's timeline when the event's phone (or name + address) clearly matches one ProTech OS customer (`matchCustomer`); otherwise it is left unmatched. Dry-run, held and queued texts do not. |
| Audit fixes built (D-20) | A-SMS-03 (no keys in any response), A-SMS-04 (keys in Vercel), A-SMS-05 (opt-outs stored and looked up as +1XXXXXXXXXX; a short number is refused), A-SMS-06 (second STOP is fine; a ClickSend retry with the same `message_id` is handled once), A-SMS-07 (Send Now, the test text and auto-replies refuse opted-out phones; quiet hours still don't apply to Send Now), A-SMS-08 (a calendar that fails to load keeps its events), A-SMS-09 (events that have started are not deleted as "not seen"), A-SMS-10 (all-day events start at midnight in the app's time zone), A-SMS-11 (each text's row is claimed before sending, so overlapping runs and double taps send once; a second tap gets "already sent"), A-SMS-12 (one template choice for scheduler, Send Now and Preview: override → rule → type → Any Type; Send Now and Preview use the event's first active rule), A-SMS-13 (help text now says what happens; a passed window is recorded once as a **Missed** message, seen in Message Logs and the event's history), A-SMS-14 (Send Now on a queued or held text sends that row), A-SMS-15 (one text per appointment as today; the seed no longer adds the dead 2-hour consultation rule), A-SMS-16 (the setting is labelled "Early-Send Window" with the 10-minute job explained), A-SMS-17 ({timezone} renders EST/EDT), A-SMS-18 (page dates follow the Default Timezone setting, Eastern by default), A-SMS-19 (every write route checks its body; generic errors), A-SMS-20 (replies match only the latest appointment text — not test texts, auto-replies or missed records — for an event that has not started), A-SMS-21 (moot on Vercel), A-SMS-22 (versioned migration), A-SMS-23 (job), A-SMS-24 (dead pages and packages not ported; API-only routes kept as manage-only admin routes), A-SMS-25 (indexes on `events.calendar_event_id`, `events.event_start`, `messages.phone`, `messages.event_id`; one lookup per sync or run; counts and timeframes in SQL), A-SMS-26 (one render, status and phone helper), A-SMS-27 (kept: auto-replies go at once in Manual Approval, open question 7), A-SMS-28 (no demo events). |

Ported as-is (Ben hasn't answered; the app's behaviour today): open question 1 (the send switch starts off and the mode Dry Run, as the app's defaults; texting also stays off in ProTech OS until `OUTBOUND_ENABLED`), 2 (one text per appointment, see A-SMS-15), 4 (Service Call wording says "tomorrow"), 5 (Manual Approval kept; Send Now now approves the queued text, A-SMS-14), 6 (Service Call defaults come back), 7 (auto-replies immediate in Manual Approval), 8 (Send Now stays hidden for events in error), 9 (old pages dropped; parse-test kept as an API route), 11 (moot after Vercel), 12 (the 1-hour late limit stays; the help text is corrected, A-SMS-13). D-09: wording and the date format are unchanged.

Two issues remain for review.
- A template used by a rule, an event or any past message cannot be deleted (the database refuses); the Templates page shows nothing when that happens. ProTech OS answers 409 with a clear message, but the page, like the app, has no error toast for delete. In practice the seeded templates can never be deleted once a text has used them.
- Calendar events with an empty description or location count as "updated" on every sync (an empty value is stored as null and compared with ""); harmless apart from the count.

**Phase 6 (data move):** `server/datamove/copiers/autosms.ts` copies the settings row, templates, scheduling rules, appointments, messages, replies and opt-outs with their ids. The app's `timestamp without time zone` values are copied as UTC. Not copied: `clicksend_username`, `clicksend_api_key`, `clicksend_from_number` and `slack_webhook_url` (never even read, A-SMS-03/04, D-16); the Replit seed's demonstration events (SMS-067: hand-made events named John Smith, Sarah Johnson, Williams Residence, Mike Davis or Thompson Home Theater made within an hour of the first templates) and their texts and replies, shown as planned exclusions. Opt-outs are normalized to +1XXXXXXXXXX (A-SMS-05) and two rows for one number become one. ProTech OS's seeded settings row is replaced by production's; its seeded templates and rules are switched off once production's are copied (kept, not deleted; still listed by the "extra" check), so only production's wording and rules are used. Tests: `tests/server/datamove/autosms.test.ts`.

### Appointment reminders and uncertain delivery

Send Now and the scheduler reserve one reminder per appointment and start time. A changed rule
or repeated tap cannot reserve a second reminder. A rebooked time has its own reservation.
Approving a held or queued reminder updates the saved message after the current appointment,
recipient, opt-out and delivery settings are checked again.

A submission needs a nonblank ClickSend reference. On a timeout or missing reference, the
dashboard and history show **Check delivery**. Verify the outcome in ClickSend. The app blocks
another submission and preserves the unresolved history. A provider rejection shows **SMS failed**.
Submission alone does not confirm delivery.

The read-only tools `autosms_events`, `autosms_event_status`, `autosms_history` and
`autosms_delivery_check` expose `deliveryStatus` without message text, phone numbers or provider IDs.
Use `autosms_history` with `status: "unknown"` for uncertain attempts. The stored status stays
`failed` for compatibility. A blocker of `delivery_unknown` or `in_progress` means to check the
existing attempt. These tools cannot authorize, send or retry a message.

### Feature → test map

Server tests: `tests/server/autosms.test.ts` ("server"). Browser tests: `tests/e2e/autosms.spec.ts` ("browser", desktop and phone, browser clock in Los Angeles). Every feature has a passing test or is listed as replaced.

| Feature | Test |
| --- | --- |
| SMS-001 Pull events from selected calendars | server: pulls selected calendars within the window, follows paging, records the sync time |
| SMS-002 Auto-sync switch; manual sync always | server: pulls selected calendars… (job makes no Calendar call with auto-sync off; Sync Now does); not connected: …Sync Now answers 409 |
| SMS-003 Sync window length | server: pulls selected calendars… (21-day window brings in the far event); statuses… (event outside the 14-day window untouched) |
| SMS-004 Keyword filter, include / exclude | server: include and exclude keyword filters on the description |
| SMS-005 "Service call" always matches | server: include and exclude keyword filters… ("Service call - TV" imported with only CONSULTATION listed) |
| SMS-006 Update changed events | server: changes update the row… |
| SMS-007 Rescheduled events get a new text | server: changes update the row; a moved event that was texted gets a new text |
| SMS-008 Status recomputed | server: changes update the row… (missing_phone → ready) |
| SMS-009 Removed events deleted unless texted | server: removed events are deleted unless texted, started, or their calendar failed to load |
| SMS-010 Last sync time and result | server: pulls selected calendars… (counts, lastSyncAt); scheduled job detail line |
| SMS-011 Connection status and picker | server: not connected…; pulls selected calendars… (calendar list, Primary); calendar-connection.test.ts "Auto SMS: the 10-minute job reads the connected calendars…" (through the service, its ticks among Admin → Integrations' ticks, no text sent); browser: admin… (Calendar tab "Not Connected", the message and the Admin → Integrations link) |
| SMS-012 Phone from description, then title | server: phone from the description, then the title; normalized to +1 |
| SMS-013 Event type keywords | server: event type from the description only, in priority order |
| SMS-014 Client name | server: name from description lines, then the title… |
| SMS-015 Address and notes | server: address and notes lines; browser: add an event… (notes in the detail) |
| SMS-016 Re-parse all | server: reparse-all re-runs the parser… |
| SMS-017 Parser test endpoint | server: POST /parse-test returns the parse without saving |
| SMS-018 Stat tiles | server: list by timeframe and the four stat counts; browser: add an event… (Sent tile filter) |
| SMS-019 Event list with search | server: list by timeframe…; browser: add an event… (display title, name, Eastern time, phone, search) |
| SMS-020 Event detail | browser: add an event… (Message History, description); server: skip and delete (messages by event) |
| SMS-021 Message preview | server: preview uses the scheduler’s template choice; browser: add an event… (preview text) |
| SMS-022 Send Now | Server and browser tests cover dry runs, holds, rejected texts, uncertain delivery and queued approvals. |
| SMS-023 Skip | server: skip and delete; browser: add an event… (Skip) |
| SMS-024 Delete | server: skip and delete (inbound rows unlinked); browser: add an event… (Delete) |
| SMS-025 Add an event by hand | server: adding an event parses it and sets ready / missing_phone / unknown_type; browser: add an event… |
| SMS-026 Status badges and type colours | browser: add an event… (Ready, No Phone, Sent, Skipped); admin… (Scheduled) |
| SMS-027 Every 10 minutes | server: the 10-minute job runs the sync… then the scheduler; autosms-scheduler has the Vercel cron |
| SMS-028 Manual scheduler run | server: POST /scheduler/run runs it once |
| SMS-029 Which events are considered | server: statuses — skipped, sent, confirmed and opted_out are left… |
| SMS-030 Send window | server: sends inside the window only; late by more than an hour… |
| SMS-031 Dedupe | Concurrent scheduler runs and Send Now share an appointment claim. Legacy rule keys, overlapping rules and a changed start time are covered. |
| SMS-032 "All Types" rules | server: "All Types" rules apply to every type; no active rules = nothing runs |
| SMS-033 Template choice | server: preview uses the scheduler’s template choice; no template = no text |
| SMS-034 Quiet hours | server: quiet hours hold texts |
| SMS-035 Send modes and master switch | server: each send mode…; Manual Approval queues…; browser: admin… (Auto Send / Active, held) |
| SMS-036 Record after a send | server: each send mode… (template, body, offset, provider id, scheduled and sent time, event status) |
| SMS-037 Template tags | server: every tag, in the app time zone… |
| SMS-038 Template editor | browser: admin… (create with tag button, counts, sample preview, edit, delete); server: template create / edit / delete with checks |
| SMS-039 Default confirmation texts | server: a new database gets the app’s settings, templates (exact wording) and rules… |
| SMS-040 Default reply texts | server: a new database gets…; YES confirms… (rendered YES reply) |
| SMS-041 Default rules | server: a new database gets… (without the 2 h rule, A-SMS-15) |
| SMS-042 Company and sender names | server: a new database gets…; settings: … (companyName saved); browser: admin… (General tab) |
| SMS-043 Inbound webhook | server: the webhook needs the secret…; YES confirms…; ClickSend retry…/form posts |
| SMS-044 Reply words | server: the exact reply words |
| SMS-045 YES confirms, NO reschedules | server: YES confirms…; NO asks to reschedule… |
| SMS-046 STOP opts out | server: STOP opts the phone out; a second STOP is fine |
| SMS-047 Auto reply | server: YES confirms… (dry run reply); NO asks to reschedule… (held in Manual Approval) |
| SMS-048 Alert on confirm / reschedule | server: YES confirms, notifies everyone who works in Auto SMS…; NO … (Reschedule Requested) — replaced Slack |
| SMS-049 Opt-out list | server: opt-outs are stored normalized…; browser: admin… (add and remove) |
| SMS-050 Message Logs | server: messages newest first; browser: add an event… (search and status filter); admin… (Held filter) |
| SMS-051 Conversations | browser: add an event… (thread and bubble) |
| SMS-052 ClickSend credentials | server: settings: no ClickSend key anywhere…; Send Now… (payload: source "ProTech SMS", from number); browser: admin… (SMS tab "Not set") |
| SMS-053 Test SMS | server: the test text needs the keys, is held while texting is off, is sent when on… |
| SMS-054 Validate credentials | server: validate checks /v3/account with the keys |
| SMS-055 Settings form and save | server: settings: … bad values are a 400; id and lastSyncAt cannot be set; browser: admin… (Save) |
| SMS-056 Rules editor | server: rules: "default" stores no template…; browser: admin… (Add Rule, "3h 15m before event") |
| SMS-057 Job interval setting | server: the job interval setting only widens how early a text may go; browser: admin… (Schedule tab) |
| SMS-058 Send-state indicator | browser: add an event… (Dry Run / Paused); admin… (Auto Send / Active) |
| SMS-059 Phone display format | server: phones show as (XXX) XXX-XXXX; browser: rows, preview, opt-outs |
| SMS-060 Times in Eastern | browser: add an event… (browser in Los Angeles, page shows Eastern); server: every tag… |
| SMS-061 Service Call defaults re-created | server: the Service Call keyword, template and rule come back at the next start |
| SMS-062 Light and dark mode | replaced by the ProTech OS shell (tests/e2e/shell.spec.ts) |
| SMS-063 Phone layout | browser: every test on the phone project; ProTech OS shell |
| SMS-064 Health check | server: health check |
| SMS-065 Request logging | replaced (no body logging, A-SMS-03) |
| SMS-066 No login | replaced; server: needs a login; technicians have no Auto SMS…; browser: role access… |
| SMS-067 Demo events | not created; server: a new database gets… (no events) |
| Q10 customer timeline | server: texts to and from a phone that clearly matches one customer go on that customer’s timeline |

### Production appointment handoff

With shared delivery off, the production schedule can refresh selected calendars without creating messages. Keep the prior sender until its last submissions, pending replies and opt-outs are reconciled. Never carry over the exposed legacy key. Provision a fresh ClickSend login, international sender number and a private callback secret in production. Validate the account and verify the inbound rule and opt-outs before launch. A supplied original_message_id must match the only eligible outbound reference. A mismatched reply remains unlinked. STOP still blocks the phone.

For the owner-approved appointment release only, keep OUTBOUND_ENABLED off. Verify selected calendars, inclusion filters, templates, sender and rules. Pause the old sender, let any in-flight send finish and check the last receipts. Set AUTOSMS_APPOINTMENTS_FROM to that verified handoff instant in UTC (YYYY-MM-DDTHH:mm:ssZ) and AUTOSMS_APPROVED_CONFIG to the current autosms_check_setup fingerprint. Redeploy and check the active schedule and first result. Edits to reviewed settings, templates, rules or sender require a new review. The fingerprint is a change detector. It does not prove client consent or inbound readiness.

Only timed calendar visits whose earliest reminder window opens after handoff and their matched replies qualify. Manual entries, Send Now, test numbers, lifecycle notices and portal messages cannot use this release. All-day markers stay visible. Review any held visit before retrying. Pause the schedule first to roll back, wait for outstanding work, compare receipts and STOPs, remove the two release settings, then restore a single sender and its matching callback.
