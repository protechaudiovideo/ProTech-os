# Integrations (communications) — feature list

Status: **new** (platform review plan section 5.12, decision D-42). ID prefix **INTG** (the Intake form already uses INT-).

ProTech OS connects to JustCall (calls, voicemails and separately opted-in inbound texts), Fireflies (meeting transcripts), Google Calendar (jobs, service calls, consultations), Slack (team notifications) and, since wave 4B, the Plaud recorder (recordings → notes or reviewed drafts; [consultations.md](consultations.md), CNS-001..CNS-006). Each connection has its own setup and delivery rules. Calendar access does not enable outbound jobs.

## Shared Google Calendar

Each environment has one encrypted admin connection. In **Settings → Integrations → Google Calendar**, connect the company Google account and grant read access. Select the work calendars, save and press **Test access**. A new account starts with no calendars selected. Google authorizes reading calendars on the account. The server restricts event requests to the saved selection. App permissions still apply.

Use the existing sign-in OAuth client and its registered callback for each environment. Enable Google Calendar API for that Cloud project. The separate Calendar flow requests only `https://www.googleapis.com/auth/calendar.readonly`. Connect demo and production independently. Never copy tokens between them. Disconnect removes only the current environment’s stored grant.

Test access checks every selected calendar without retrieving event details. Integration Health reports saved evidence. Rerun the test after changes. Check the Time Clock admin schedule and a conflict check for the same time range. Projects can look up client details on demand. Consultation names are suggestions. Local bookings remain in ProTech OS. Automatic texts, external delivery and scheduled jobs require separate approval and configuration.

## Settings (environment)

| Setting | Used for |
| --- | --- |
| `JUSTCALL_API_KEY` and `JUSTCALL_API_SECRET` | Optional server credentials for on-demand [call metadata](https://developer.justcall.io/reference/call_get_v21) and [transcription](https://developer.justcall.io/reference/call_ai_get_v21) on existing webhook calls when JustCall is enabled. |
| `JUSTCALL_WEBHOOK_SECRET` (16+ characters) | The secret part of the JustCall webhook address. |
| `FIREFLIES_WEBHOOK_SECRET` (16+ characters) | The secret in the Fireflies webhook address, or the key Fireflies signs the body with (`x-hub-signature`). |
| `FIREFLIES_API_KEY` | Reads authorized meeting details. [ProTech Connect](protech-connect.md) can also request or pause the designated recorder for a pilot session. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | The Google sign-in app ProTech OS already has for "Sign in with Google". **Connect Google Calendar** reuses it and its registered redirect address `/api/auth/google/callback`; nothing new to add. |
| `DATA_ENCRYPTION_KEY` | Seals the Google Calendar sign-in (refresh token) at rest, as for QuickBooks. |
| `GOOGLE_CALENDAR_CREDENTIALS` | Optional for local service-account tests only. Ignored on Vercel and in production. |
| `GOOGLE_CALENDAR_IDS` | Optional for local service-account tests only. Ignored on Vercel and in production. |
| `SLACK_BOT_TOKEN` | Slack bot token (`xoxb-…`, scope `chat:write`; invite the bot to each channel). |

Admins can also generate a private JustCall address once and store both Fireflies keys in Settings → Integrations. The server seals these values with `DATA_ENCRYPTION_KEY`. Environment keys take precedence. Keep private webhook addresses out of logs and screenshots. Configure demo and production separately. A saved key and an enabled switch do not confirm provider delivery. Check the event log and the destination record.

Use Fireflies V2 with Meeting Summarized only, signed with the matching secret. Leave resend on edits off. Keep the existing bot routes until a real call, voicemail, meeting and recording have each reached the right destination. The Slack switch controls OS notifications independently of return intake and GrokBot.

The optional [private working session](protech-connect.md) pilot routes signed summaries before CRM filing. A separate bot arrival event can signal presence only. Keep normal customer calls on their existing route. Delivery receipts omit private details.

## Screens

| Route | File | What it shows |
| --- | --- | --- |
| `/admin/integrations` (Admin → Integrations, admins only) | `client/src/pages/admin/integrations.tsx` | One card per connection: name, **Connected** / **Off** badge, the status line ("Off — add `JUSTCALL_WEBHOOK_SECRET` in settings to turn on", "Off — switch it on to start", "Connected"), the on/off switch, a note when sending is held, the webhook address to paste (shown once for JustCall), the last event and the recent ones. Slack: a channel per notification kind, **Save channels**, **Send a test**. Google Calendar: **Connect Google Calendar**, or once connected "Connected as …", last read, last error, the calendar picker (tick, **Make default**, **Save calendars**, **Refresh list**) and **Disconnect**; then **Check an event against the rules**. Returning from Google shows "Google Calendar connected" or why not. |
| `/crm/d-tools` (existing review list) | `client/src/pages/crm/dtools.tsx` (unchanged) | Calls, texts and meetings that matched no customer wait here as "From justcall" / "From fireflies" items; **Add to this customer** files them. |

## Features

| ID | What | Why | Where | Test |
| --- | --- | --- | --- | --- |
| INTG-001 | Each connection shows its own setup status. Calendar setup uses the admin picker. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-002 | Per-connection on/off switch, stored in `core.integration_settings`, default **off**; changes are audited. | Hard rule: every outside connection defaults off. | `PATCH /api/admin/integrations/:key` | server "lists each connection…", e2e |
| INTG-003 | Admins manage shared Calendar access in a signed-in session. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-004 | "Sending is held" note when a sending connection is on but `OUTBOUND_ENABLED` is off. | Ben sees why nothing went out. | `statusFor().sendingHeld`, page | server, e2e |
| INTG-005 | Last event and recent events per connection (`core.integration_events`): one plain line each, no message bodies, no secrets. | "Is it working?" at a glance. | `recordEvent`, `recentEvents` | server integrations and inquiry feeds, e2e |
| INTG-006 | Webhooks are authenticated (shared secret compared in constant time, or Fireflies' HMAC signature), rate-limited per address (300 a minute), and 404 when their secret is not set. A webhook that arrives while switched off is answered `ignored` and logged, nothing filed. | Same pattern as the Auto SMS ClickSend webhook (A-SMS-02), plus a rate limit. | `integrationWebhookRoutes` | server JustCall "needs the secret…", Fireflies signature test |
| INTG-010 | JustCall posts completed calls, missed calls, voicemails and AI reports to the private address. The timeline ignores texts and unfinished calls. [Sales inquiries](inquiry-intake.md) can separately receive incoming texts on a selected line. | Match follow-up reports by call ID and phone. | `normalizeJustCall` | server integrations |
| INTG-011 | A unique matching phone files the call with its client. Append late notes, voicemail text or summary once. | Protect shared numbers. | `handleJustCall` | server integrations |
| INTG-012 | Each call id is filed once (`integration_events` unique per provider id, and the timeline's own source key). | Webhooks can repeat. | `claimExternal` | server "adds a call… once" |
| INTG-013 | Unknown or shared numbers go to the CRM review list, one item per number ("Calls with (610) 555-0199"); once Ben picks the customer, those and later calls go to that customer; "Not a customer, skip it" stops them. | Plan §3 matching: one clear match links, otherwise Ben decides. | `importTimeline` (source `justcall`) | server "sends unknown numbers…" |
| INTG-014 | Business texts are **not** sent from here: they go out only through Auto SMS (ClickSend, `OUTBOUND_ENABLED`). | No second sending path. | — | — |
| INTG-015 | Open a JustCall entry to read provider speaker turns or voicemail and play its recording. The summary stays separate. Subscribe to [call.completed, call.missed, call.voicemail, call.updated and jc.call_ai_generated](https://developer.justcall.io/docs/call-events). Updates only enrich known calls. | Store full call transcripts and new recording links privately in the provider event. Check the customer and CRM access for each request. | `crm_timeline` → `crm_call_detail` returns text and recording availability. Audio streams through the authenticated app. | integrations and CRM privacy tests |
| INTG-020 | Fireflies signs `POST /api/webhooks/fireflies` with `x-hub-signature` for `meeting.summarized`. | Legacy URL authentication requires a deployment secret. | `handleFireflies` | server Fireflies V2 tests |
| INTG-021 | Reads the meeting from the Fireflies GraphQL API (title, date, duration, attendees, overview, action items, transcript link) with `FIREFLIES_API_KEY`. | The webhook carries only the meeting id. | `fetchTranscript` | server (fake fetch checks the request) |
| INTG-022 | Files a meeting note on the customer whose email (customer, secondary or contact email) matches an outside attendee; ProTech people (users, `@protechaudiovideo.com`) are never the match. Timeline entry "Meeting notes: <title>" with overview, action items, attendees and transcript link; stored in `core.meeting_notes`. Several or no matching customers → review list. | Plan 5.12. | `handleFireflies`, `meeting_notes` | server "files the meeting note…" |
| INTG-023 | Action items are parsed per person ("Ben: Send the revised proposal") and kept on the note. `onMeetingActionItems(db, note)` hands them to the approvals inbox (plan 5.2, TOD-024): one inbox action item per item (deduplicated per meeting), then `meeting_notes.action_items_handed_at` is set. | Plan: action items go to the inbox. | `parseActionItems`, `onMeetingActionItems` | server |
| INTG-024 | Each meeting id is filed once, however often the webhook fires. | Zapier used to re-fire and duplicate notes. | `meeting_notes.meeting_id` unique + `claimExternal` | server "…once per meeting" |
| INTG-025 | A failed Fireflies read answers 500 and is retried by the next webhook. | Fireflies retries failed deliveries. | `claimExternal` (error rows can be re-claimed) | server "a failed Fireflies read…" |
| INTG-030 | Calendar rules, without Google: title "Purpose (Topic In Title Case) - Name" (never a generic "Project - Name"); description exactly 3 lines: type / contact name / phone, no email; on-site events use the full address with ZIP; no Google Meet on on-site events. | Skyler's scheduling SOP (Notion "SOP: Scheduling", Ben 2026-10/11). | `shared/integrations/calendar-rules.ts` `validateCalendarEvent()` | server "calendar rules…" |
| INTG-031 | Projects (installs) Monday–Thursday only (an error if any day is Fri–Sun), 10-hour days (a warning otherwise). | Ben 11/18: "book projects during the Monday through Thursday, make them four ten-hour days". | same | server |
| INTG-032 | Service calls on Fridays (a warning on Mon–Thu, an error on weekends). | Fridays are Mike's service day. | same | server |
| INTG-033 | Consultations are 1 hour and preferably 10 AM or later (warnings). | SOP Rule 36 and consultation pattern. | same | server |
| INTG-034 | Overlap with any event on any listed calendar is an error, listing the clashing events. | "Check all calendars" (S169). | same | server |
| INTG-035 | Google colour per type: Project 5, Service Call/Setup 10, Meeting/Review 1, Consultation default. | SOP colours. | `colorId` | server |
| INTG-036 | The slot checker uses selected work calendars and OS bookings. A failed or incomplete Google check cannot confirm availability. Non-admin and agent checks mask Google event titles. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-037 | MCP tool `calendar_check_slot` (read-only; token needs `crm:read`, user Customers view): slot free/conflicts plus the rule check when title/description/location are given. Never books. | Plan 5.13: Skyler's validation moves into ProTech OS. | `server/integrations/tools.ts` | server (REST mirror) |
| INTG-038 | Clients editors can save local bookings that pass the rules and overlap checks. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-039 | Bookings stay local even if legacy delivery switches are on. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-040 | `notifySlack(db, kind, payload)` for `order_shipped`, `payment_received`, `change_order_waiting`, `package_exception`; other modules call it. Never throws. | Plan 5.12 Slack notifications. | `server/integrations/slack.ts` | server Slack tests |
| INTG-041 | Each kind goes to the channel set on the Integrations page; no channel = not sent. | Ben picks where each goes. | `integration_settings.config.channels` | server, e2e |
| INTG-042 | Posted only with the token, the switch on, a channel and `OUTBOUND_ENABLED=true`; otherwise "held" (logged, not sent). | Hard rule. | `notifySlack` | server, e2e (test message held) |
| INTG-043 | Optional `dedupeKey`: the same notification is posted once. | Events can repeat. | `notifySlack` | server |
| INTG-044 | Slack errors (e.g. `channel_not_found`) are logged on the Integrations page; the token never appears in events or logs. | Visible failures, no leaks. | `notifySlack` | server "records Slack errors…" |
| INTG-045 | Admin OAuth uses the existing callback with a separate purpose, PKCE and read-only scope. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-046 | The tokens (`{ accessToken, refreshToken, accessExpiresAt }`) are sealed with `DATA_ENCRYPTION_KEY` in `core.google_calendar_connection` and never returned or logged. The access token is refreshed within a minute of expiry (or after a 401, once) under a row lock; a refused refresh ("invalid_grant") becomes the card's last error: "connect Google Calendar again". | Like `core.qbo_connection`. | `connectionAccessToken` | server "seals the tokens…", "refreshes an expired access token…" |
| INTG-047 | Select work calendars explicitly and test access. A reconnect retains only valid choices for the same account. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-048 | Disconnect removes the local grant without revoking access in other environments. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-049 | The status shows selected calendars, the last read and any error. Changing selection resets the previous read. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-051 | Use server/integrations/calendar for all Google Calendar reads. It validates selections and handles refresh and pagination. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-052 | A service account is available only in isolated development and test environments without an admin grant. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-053 | Auto SMS, Time Clock, Projects, consultation matching, booking checks and the agent slot tool share the same selection. Auto SMS can narrow it further. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-054 | Calendar writes are blocked for all callers. | Shared read-only scheduling | `server/integrations` | Calendar and integration tests |
| INTG-050 | **Plaud recorder** card (wave 4B): its keys are made or pasted on the card (webhook address shown once; Deepgram and Claude keys sealed with DATA_ENCRYPTION_KEY), not environment settings; status "Off — make the webhook address below to turn on" / "Off — switch it on to start" / "Connected". Webhooks `POST /api/webhooks/plaud/<secret>` (Zapier) and `POST /api/webhooks/plaud` (Plaud, X-Signature). Details: consultations.md CNS-001..CNS-013. | Ben does not touch Vercel. | `server/proposals/consultations/settings.ts`, `routes.ts`; `client/src/pages/admin/integrations.tsx` | `tests/server/consultations.test.ts`, `tests/e2e/consultations.spec.ts` |

## Data

Migration `migrations/0025_integrations.sql` adds four tables in the `core` schema (`shared/schema/integrations.ts`): `integration_settings`, `integration_events`, `meeting_notes`, `calendar_bookings`. Nothing existing changed.

Migration `migrations/0043_google_calendar_connection.sql` (D-44) adds `core.google_calendar_connection` (one row: Google account email, sealed tokens, granted scopes, ticked calendars, default calendar, the stored calendar list, who connected and when, last read, last error) and two columns on `core.oauth_states`: `purpose` (default `'login'`) and `user_id`. Nothing is dropped. The old per-person `timeclock.user_calendar_credentials` table is kept, unused.

## Not built yet (next)

- Calling `notifySlack` from Purchasing / ProTrack / invoicing (those modules are being built in parallel; each adds one call).
- Writing bookings back to Google requires a separate release and permission review.
- Linking a meeting note to a job (today: customer only); updating `meeting_notes.customer_id` when a review-list item is resolved (the timeline entry is filed correctly either way).
- JustCall's own signature header: the address carries a shared secret instead (works with any JustCall plan).

## Open questions for Ben

1. Should service calls on Monday–Thursday be blocked instead of warned?
2. Which Slack channel for each kind (e.g. `#orders`, `#payments`, `#project-<client>`)?
3. Which Google calendars should ProTech OS read (tick them in Admin → Integrations: work calendar, Mike's, Jules's)? Should technicians see the connected calendar on Time Clock's Calendar page (today: Time Clock admins only)?
