# Mission Control — feature list

Repo `protechaudiovideo/protech-mission-control` @ 4e91164 · Replit app "Mission Control" (replId aed9730f-f6c6-4659-91d7-c4e7d1ecc3a4) · Template B
Status: draft for Ben's review (Phase 0)

Source note: written from the Replit current code. The GitHub snapshot matches it for all hand-written code (see `phase0/diff-mission-control.md`); the only real difference is that Replit's `.replit` sets `ALLOWED_REPLIT_USER`, which the export removed. Replit wins.

> **Current ProTech OS question pushes** follow the [merge and closure contract](#current-question-push-contract). The initial inventory describes the original Replit app. See the current [answer delivery](#saved-replies-and-delivery) and [task board](#current-task-push-contract) contracts for ProTech OS.

## Summary

Mission Control is Ben's private inbox for questions from his assistant bots. Grok (the lead bot) pushes the full list of open questions and Ben's top tasks to the app; Ben answers each question with one tap (or types his own answer) on his phone or on a TV wall display, and the server posts the answer back to Grok through a webhook. It has a phone layout (one column, scrolling) and a TV layout (2 or 3 columns, paged, live clock). Only allow-listed Replit accounts can open it.

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/` (signed out) | `artifacts/mission-control/web-server.mjs` (`accessPage`) | Server-rendered access page: "Your next answer starts here." with "Log in to Mission Control" button (401); "Not allowed" (403); "Not configured" (503) |
| `/` (signed in) | `artifacts/mission-control/src/pages/inbox.tsx` → `src/components/tv-dashboard.tsx` | Header (ProTech wordmark, "Mission Control / <first name>", live Eastern clock and date, Sync with Grok, Full screen, Log out, "Last update from Grok", sync status line); "Your top tasks" (up to 7); "Needs your answer" question cards grouped by client; "Older questions" toggle. Phone: one scrolling column. TV (≥1024 px): pinned header and tasks, paged card grid with page controls. |
| `/` (in-app states) | `src/components/tv-dashboard.tsx` (`Gate`) | Loading, "Sign in to continue", "Not allowed" (Switch account), "Couldn't load questions" (Try again) |
| any other | `src/pages/not-found.tsx` | 404 |
| `/dev-preview/tv` (development only) | `artifacts/mission-control/dev-preview-server.mjs`, `src/dev/tv-preview.tsx` | TV layout with seven "Example:" tasks and fake questions, no login, no real API; 404 in production |
| `/__mockup` (dev only) | `artifacts/mockup-sandbox/` | Replit design canvas artifact; not part of the product |

## Data

| Table | What it holds | Notes |
| --- | --- | --- |
| `questions` | Current pushed question list: question_id (unique), section (open/older), client, name (short title), q (question text), opts (JSON array of answer options), sort order, created time | Fully replaced on every push. CHECK section in ('open','older'). |
| `answered` | One row per answered question ID: answer text, answered time | Permanent. Hides the ID from all later pushes. Chat-answered rows store "Answered in Grok chat". |
| `answer_attempts` | Every webhook delivery attempt: question, client, name, answer, routing text, attempt number, status (sent/failed/pending), HTTP status, short error | Audit trail. Index on (question_id, id). |
| `tasks` | Current top-task list: id, title, client, priority 1–99, due (date or time), note, sort order, created time | Fully replaced on every task push. CHECK priority 1–99. Added by additive DDL in dev (replit.md). |
| `sessions` | Login sessions: SHA-256 hash of the session ID, user claims JSON, expiry | 400-day rolling sessions. |
| `users` | Replit user profile claims (id, username, first/last name, email, picture) | Upserted at login only; not read elsewhere. |

Schema: `lib/db/src/schema/mission-control.ts`, `lib/db/src/schema/tasks.ts`. The plan lists 7 tables; the code defines these 6 (open question 4).

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| Replit OIDC login (`https://replit.com/oidc`, PKCE) | Who is signed in | `REPL_ID` (platform), `ALLOWED_REPLIT_USER` (set on Replit in `.replit` `[userenv.shared]` to one user ID and one username; removed from the GitHub export) | ProTech OS login + role/user permission for the Mission Control module |
| Grok webhook (outbound HTTPS POST) | Deliver answers and sync requests to Grok | `GROK_WEBHOOK_URL`, `GROK_WEBHOOK_KEY` | Same webhook, env vars in Vercel |
| Machine push API (inbound bearer key) | Grok pushes questions/tasks and marks chat-answered questions | `MC_PUSH_KEY` | GrokBot token with a Mission Control scope (plan §5 "GrokBot") |
| Optional token link | Fallback login by secret link `/k/<token>` | `MC_ACCESS_TOKEN`, `MC_TOKEN_LINK_ENABLED` | Ben decides (open question 2) |
| Web access gate (second Express process) | Serves the SPA only after `/api/me` says 200 | `API_INTERNAL_PORT`, `PORT`, `BASE_PATH` | Not needed: one app with server-side auth |
| Replit Postgres | Database | `DATABASE_URL` | Neon (`SRC_MISSIONCONTROL_DATABASE_URL` for the data copy) |
| Dev seed flag | Seven example tasks in development | `MC_SEED_EXAMPLE_TASKS`, `NODE_ENV` | Test fixtures |
| Google Fonts | Bricolage Grotesque, DM Sans, JetBrains Mono | none | ProTech theme |

## Features

### Access and login

#### MC-001 Replit sign-in with PKCE, state and nonce
- **What:** "Log in" goes to `/api/login`, which sets short-lived (10 min) verifier/state/nonce cookies and redirects to Replit OIDC; `/api/callback` checks them, exchanges the code and reads the ID-token claims. Failures show "Sign-in expired/failed. Please log in again."
- **Why:** replit.md "Authentication uses verified Replit OIDC with PKCE, nonce, state, secure cookies".
- **Where:** `artifacts/api-server/src/lib/identity.ts:16-66`; routes in `artifacts/api-server/src/app.ts:30-31`.
- **Proof:** Replaced by ProTech OS login; role test that only permitted users open the module.

#### MC-002 Allow-list of users
- **What:** Only Replit user IDs or usernames listed in `ALLOWED_REPLIT_USER` (comma-separated) get in. Others see "Not allowed" (403). If the list is empty or missing, everything returns 503 "not configured" (fails closed).
- **Why:** replit.md "Missing configuration denies access"; the inbox is private to Ben.
- **Where:** `artifacts/api-server/src/lib/access.ts:26-29,47-63`; callback check `identity.ts:58`.
- **Proof:** Server test: unlisted user 403, missing list 503 (existing tests `mission-control.test.ts:642-660`).

#### MC-003 Live allow-list re-check revokes sessions
- **What:** On every request the session's user is checked against the current allow-list; a removed user's session is deleted at once and the cookie cleared.
- **Why:** replit.md "The live allowlist is checked before renewal; removal immediately revokes the session." Code comment: "including for cached TV sessions".
- **Where:** `artifacts/api-server/src/lib/session.ts:30-36`.
- **Proof:** Server test (existing `mission-control.test.ts:279`).

#### MC-004 400-day rolling session, hashed in the database
- **What:** A random 64-hex session ID is set as a Secure, HttpOnly, SameSite=Lax cookie for 400 days. Only its SHA-256 hash and the user claims are stored. Each request re-issues the cookie; the database expiry is extended at most once an hour (atomic update). Expired sessions are rejected. No Replit access/refresh tokens are kept.
- **Why:** The TV and phone should stay signed in. replit.md "rolling server-side sessions lasting 400 days ... Session identifiers are hashed ... provider token expiry does not [require login]".
- **Where:** `artifacts/api-server/src/lib/session.ts:7-49`.
- **Proof:** Server tests (existing `mission-control.test.ts:248-294`); ProTech OS session length is a Phase 1 decision (open question 3).

#### MC-005 Log out
- **What:** `/api/logout` deletes the server session, clears the session and fallback cookies, and goes back to `/`.
- **Why:** Inferred.
- **Where:** `artifacts/api-server/src/lib/identity.ts:68-74`; logout button in `tv-dashboard.tsx:305`.
- **Proof:** Browser test.

#### MC-006 Current user
- **What:** `GET /api/me` and `GET /api/auth/user` return the signed-in user (id, username, names, email, picture); the header shows "Mission Control / <first name>".
- **Why:** Inferred.
- **Where:** `artifacts/api-server/src/app.ts:37`; `lib/replit-auth-web/src/index.ts`; `tv-dashboard.tsx:273-275`.
- **Proof:** Server test.

#### MC-007 Optional secret-link fallback login (off by default)
- **What:** If `MC_TOKEN_LINK_ENABLED` is exactly "true", visiting `/k/<token>` with the right `MC_ACCESS_TOKEN` sets an HMAC-signed, 365-day, HttpOnly cookie and redirects home; that cookie then counts as a signed-in user ("Private access"). Disabled = 404. Wrong token = 401. The token is redacted from request logs.
- **Why:** replit.md "Optional token redemption uses the owner-requested `/k/:token` route" (for the TV, inferred). Even with it on, the allow-list must be configured.
- **Where:** `artifacts/api-server/src/lib/access.ts:31-45,49-53,65-81`; `app.ts:18,28-29`.
- **Proof:** Server tests (existing `mission-control.test.ts:664-686`).

#### MC-008 Everything is gated, including health and static files
- **What:** All pages, JS/CSS assets and API routes (even `/api/healthz`) require an allowed user. The web server asks the API's `/api/me` over loopback (forwarding only the cookie) before serving anything, passes renewed cookies back, and shows the access page on 401/403/503. If the API is unreachable it denies. Pages are `noindex`, `no-referrer`, `no-store`.
- **Why:** replit.md "it must never be published as an ungated static site ... Do not add public health or demo bypass routes."
- **Where:** `artifacts/mission-control/web-server.mjs:22-46`; `artifacts/api-server/src/app.ts:33-40`.
- **Proof:** Browser/server test: signed-out request for `/assets/*.js` gets 401 (existing `web-gate.test.mjs`).

#### MC-009 Same-origin JSON check on Ben's actions
- **What:** Answer and sync requests must be JSON with an Origin header equal to the site's own origin, and Sec-Fetch-Site same-origin (or none); otherwise 403 "Request must use same-origin JSON".
- **Why:** CSRF protection for cookie-authenticated writes. Inferred from `csrf` in access.ts.
- **Where:** `artifacts/api-server/src/lib/access.ts:83-92`; used at `routes/questions.ts:131,136`.
- **Proof:** Server test (existing `mission-control.test.ts:454,618`).

#### MC-010 Security headers and private logging
- **What:** Every API response has `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`. Request logs keep method, path (no query) and status only; errors are logged as "details withheld"; bad or oversized JSON gets 400.
- **Why:** Code comment: "Never log arbitrary exception objects: database and network errors can embed secrets or answers."
- **Where:** `artifacts/api-server/src/app.ts:15-27,41-51`.
- **Proof:** Server test of headers and log output.

#### MC-011 Missing settings return 503 "not configured"
- **What:** Any route whose required env vars are missing answers 503 `{"error":"not configured"}` and logs only the variable name.
- **Why:** replit.md "Missing required endpoint settings return `503 {"error":"not configured"}`".
- **Where:** `artifacts/api-server/src/lib/access.ts:16-24`.
- **Proof:** Server test.

### Question push from Grok (machine API)

#### MC-012 Push the full question list (historical Replit behavior)
- **What:** `POST /api/questions` with `Authorization: Bearer <MC_PUSH_KEY>` and body `{open:[{client, qs:[{question_id?, name, q, opts[]}]}], older:[{client, question_id?, name, q, opts[]}]}` replaces the whole list in one transaction (table locked). Returns `{ok, open, older, hidden_answered}`. No user login needed.
- **Why:** replit.md "Questions are replaced in a single transaction." Grok owns the list; the app mirrors it.
- **Where:** `artifacts/api-server/src/routes/questions.ts:12-20,105-122`; `lib/question-store.ts:14-37`.
- **Proof:** Server test (existing `mission-control.test.ts:305`).

#### MC-013 Push key check (constant time)
- **What:** Missing or wrong bearer key → 401; key not set on the server → 503. Keys are compared as SHA-256 digests with `timingSafeEqual`.
- **Why:** replit.md "requires the machine bearer key, not a user session"; "constant-time keys".
- **Where:** `routes/questions.ts:22-29`; `lib/access.ts:12-14`.
- **Proof:** Server tests (existing `mission-control.test.ts:316-327`).

#### MC-014 Strict push validation (all-or-nothing)
- **What:** Unknown fields, blank strings, or oversize fields reject the whole push with 400 and leave the current list untouched. Limits: client 200 chars, name 200, question 5,000, option 300, 1–12 options, ≤100 questions per client group, ≤50 groups, ≤500 older, ≤1,000 total, question_id ≤300 chars.
- **Why:** replit.md "Push validation rejects unknown fields, blank strings, oversized fields, more than 12 options, and more than 1,000 total questions."
- **Where:** `routes/questions.ts:12-20,106-120`.
- **Proof:** Server test (existing `mission-control.test.ts:329`).

#### MC-015 Question IDs: given or derived, must be unique
- **What:** If a question has no `question_id`, it becomes a slug of "client name" (lowercase, non-alphanumerics to "-"). Duplicate or empty IDs (including a derived ID colliding with a given one) reject the whole push.
- **Why:** replit.md "A missing question ID is derived from `client + " " + name`; duplicate or empty IDs reject the entire push."
- **Where:** `lib/question-store.ts:9-10`; `routes/questions.ts:111-120`.
- **Proof:** Server tests (existing `mission-control.test.ts:343-349`).

#### MC-016 Answered questions never come back
- **What:** On every push, any question whose ID is in `answered` is skipped (counted as `hidden_answered`). Answered IDs are never cleared.
- **Why:** replit.md "Answered IDs are permanent and are never cleared by a push." Notion S154: never re-ask Ben anything he already answered (Standing Rules: Grok, https://app.notion.com/p/407ef63881a681d08f1de532576a2390).
- **Where:** `lib/question-store.ts:21-29`.
- **Proof:** Server test: answer, re-push the same ID, it stays hidden.

#### MC-017 Mark questions answered in Grok chat
- **What:** `POST /api/questions/answered` (push key) with exactly one of `{question_id}` or `{question_ids:[1–200]}` marks known questions answered ("Answered in Grok chat") so they disappear. Per-ID result: marked / already_answered / not_found; 404 when none were found or already answered. Idempotent. Never calls the webhook.
- **Why:** replit.md route description: Ben may answer a question in the Grok chat instead; Mission Control must then hide it.
- **Where:** `routes/questions.ts:48-103`.
- **Proof:** Server tests (existing `mission-control.test.ts:361-452`).

#### MC-018 "Last update from Grok" time
- **What:** `GET /api/questions` returns `last_push_at` = the later of the newest question's created time and this server process's last successful push (so an empty or all-answered push still updates it until restart). Header shows "Last update from Grok: Mon 4:50 PM" or "No update from Grok yet".
- **Why:** replit.md "`last_push_at`: the later of the existing questions' maximum creation time and this process's last successful push ... no schema change is used."
- **Where:** `lib/question-store.ts:12,31,60-64`; `tv-dashboard.tsx:314-318`; `src/lib/time-format.ts:56-63`.
- **Proof:** Server test (existing `mission-control.test.ts:536-559`).

### Tasks push from Grok

#### MC-019 Push the top-task list
- **What:** `POST /api/tasks` (push key) with `{tasks:[{id, title, client?, priority 1–99, due?, note?}]}` (≤500, unique IDs, ISO date or date-time with offset, title ≤1,000, note ≤5,000) replaces all tasks in one transaction. Bad input → 400 with reasons, list unchanged.
- **Why:** replit.md "`POST /api/tasks`: machine full replacement ... Transactional replacement changes only tasks."
- **Where:** `routes/questions.ts:31-38`; `lib/tasks.ts:5-36`.
- **Proof:** Server tests (existing `mission-control.test.ts:107-179`).

#### MC-020 Read tasks (user or Grok)
- **What:** `GET /api/tasks` returns `{tasks, last_tasks_push_at}` sorted by priority, then due (no due last), then push order. A request with a Bearer header is treated as Grok (push key required); without one it needs a signed-in allowed user.
- **Why:** replit.md; test "allows read-only GET tasks with push-key bearer auth".
- **Where:** `routes/questions.ts:40-46,125-127`; `lib/tasks.ts:65-72`.
- **Proof:** Server tests (existing `mission-control.test.ts:149,181-210`).

#### MC-021 Example tasks in development only
- **What:** If not production, `MC_SEED_EXAMPLE_TASKS` is exactly "true", and tasks is empty, reading tasks inserts seven "Example:" tasks. Never in production.
- **Why:** replit.md "`MC_SEED_EXAMPLE_TASKS` defaults off ... production never seeds, even with the flag."
- **Where:** `lib/tasks.ts:38-62`.
- **Proof:** Test fixture only in ProTech OS; existing tests `mission-control.test.ts:212-240`.

### Answering

#### MC-022 One-tap answer buttons
- **What:** Each card shows the pushed options as buttons. Tapping one sends that exact option text as the answer.
- **Why:** The app's purpose: "one-tap answers delivered by the server" (replit.md).
- **Where:** `src/components/question-card.tsx:196-206`; `POST /api/answer` (`routes/questions.ts:136-144`).
- **Proof:** Browser test with a fake webhook.

#### MC-023 "I have a question" button
- **What:** Every card has an extra "I have a question" button that sends the fixed answer "I have a question, explain more".
- **Why:** Lets Ben ask the bot to clarify without typing. Inferred; test "sends arbitrary answers and clarification text unchanged".
- **Where:** `question-card.tsx:7,207-214`.
- **Proof:** Browser test: payload answer equals the exact string.

#### MC-024 Type my own answer
- **What:** "Type my own answer" opens a text box (max 5,000 chars, 16 px font so phones don't zoom) with Cancel and Send; Send is disabled until there is text.
- **Why:** Inferred; Notion S136 cards need "a typed-answer option" (Standing Rules: Grok).
- **Where:** `question-card.tsx:215-262`.
- **Proof:** Browser test.

#### MC-025 Answer delivery to Grok (server-built payload)
- **What:** The server (never the browser) builds and POSTs to `GROK_WEBHOOK_URL` with `Authorization: Bearer GROK_WEBHOOK_KEY`: `{client, question, answer, question_id, answered_at, text}` where `text` is exactly `Mission Control: <client>: <name> — <answer>`. On success the answer is saved in `answered` and the card shows "Sent" then disappears after 1.4 s. Answers that are already answered return ok without sending again.
- **Why:** replit.md "The server, never the browser, constructs and sends the webhook JSON. The text routing format is exactly `Mission Control: <client>: <name> — <answer>`."
- **Where:** `lib/delivery.ts:5-51`; `question-card.tsx:83-96`.
- **Proof:** Server test with a capture server (existing `mission-control.test.ts:560-596`).

#### MC-026 Retry rules for delivery
- **What:** Up to 3 attempts per tap, 10-second timeout each, waiting 500 ms then 1,000 ms; retries only on network error/timeout, 429 or 5xx (other 4xx stop at once). Redirects are refused. All failed → 502 and the card shows "Not sent, tap to retry: <answer>".
- **Why:** replit.md "Each delivery has at most three total attempts, with 500 ms / 1,000 ms backoff on network errors, 429, and 5xx; every HTTP request has a 10-second timeout."
- **Where:** `lib/webhook.ts:25-55`; `question-card.tsx:177-189`.
- **Proof:** Server tests (existing `mission-control.test.ts:598-616`).

#### MC-027 Attempt history (no response bodies)
- **What:** Before each HTTP attempt an `answer_attempts` row is written as "pending"; it becomes "sent" (with HTTP status, together with the `answered` insert in one transaction) or "failed" with a short fixed error ("Webhook returned HTTP 500" / "Webhook network error or timeout"). Response bodies and exception text are never stored. Attempt numbers continue across retries.
- **Why:** replit.md "Each attempted send creates an attempt row before transmission. Responses and arbitrary exception messages are not retained."
- **Where:** `lib/delivery.ts:19-43`; `lib/webhook.ts:41-50`.
- **Proof:** Server test.

#### MC-028 One send at a time per question (advisory lock)
- **What:** A Postgres advisory lock keyed on the question ID stops two simultaneous sends (two devices, double tap); the second gets 409 "Answer is already sending".
- **Why:** replit.md "A PostgreSQL advisory lock prevents simultaneous sends of the same question across server instances."
- **Where:** `lib/question-store.ts:67-70`; `lib/delivery.ts:9-10,45-49`.
- **Proof:** Server test (existing `mission-control.test.ts:630`).

#### MC-029 Stuck "pending" deliveries become retryable
- **What:** On every inbox load, attempts still "pending" after 2 minutes are marked failed ("Delivery interrupted; please retry"). A card whose last attempt is pending shows "Delivery pending: <answer>" with buttons locked; a failed one shows the retry bar with the previous answer.
- **Why:** Code comment: "A process may have stopped while a request was in flight. Do not leave the inbox locked forever."
- **Where:** `lib/question-store.ts:41-47`; `question-card.tsx:42-61,165-176`.
- **Proof:** Server test with an old pending row.

#### MC-030 Raw answer and options are sent unchanged
- **What:** Display text is cleaned (MC-036), but the option text, typed text and IDs sent to the server are the originals.
- **Why:** Code comment "Raw option/answer strings are sent untouched; only display text is cleaned." (`question-card.tsx:14`).
- **Where:** `question-card.tsx:11-15,201`; `src/lib/plain-language.ts:1`.
- **Proof:** Browser test: option "Approve (P-12)" displays "Approve" but sends "Approve (P-12)".

### Sync with Grok

#### MC-031 Ask Grok to re-push
- **What:** The refresh button refetches questions and tasks at once and posts a `sync_request` webhook `{type:"sync_request", requested_at, source:"mission-control", text:"Sync request from the Mission Control app: please rebuild the question list and push it"}` (no answer data). Status line: "Requesting sync…", "Sync requested at 4:50 PM, the list updates when Grok pushes", or "Sync not sent, tap to retry".
- **Why:** replit.md "`POST /api/sync-request` ... sends a `sync_request` webhook without answer history ... The refresh button also refetches immediately."
- **Where:** `lib/sync.ts`; `routes/questions.ts:131-135`; `src/pages/inbox.tsx:35-56`; `tv-dashboard.tsx:280-330`.
- **Proof:** Server test (existing `mission-control.test.ts:480`).

#### MC-032 Sync rate limit (once a minute)
- **What:** One sync request per server process per 60 seconds, counting failed sends; a second gets 429 with `retry_after_seconds`, and the UI counts down "try again in Ns". Missing webhook config (503) does not use up the minute. Concurrent clicks are blocked.
- **Why:** replit.md "One send request per process per 60 seconds, including failed sends; configuration failures do not consume the window."
- **Where:** `lib/sync.ts:3-28`; `inbox.tsx:25-33,47-50`.
- **Proof:** Server tests (existing `mission-control.test.ts:494-526`).

### Inbox display

#### MC-033 Auto refresh every 10 seconds
- **What:** Questions and tasks refetch every 10 s and when the window regains focus.
- **Why:** replit.md "The inbox refreshes questions every 10 seconds." / "Both task and question queries poll every 10 seconds."
- **Where:** `src/pages/inbox.tsx:19-20`.
- **Proof:** Browser test with a fake clock.

#### MC-034 Questions grouped by client, in push order
- **What:** Open questions are shown under a client heading (with count on TV), in the order Grok pushed them. Older questions are a separate flat list.
- **Why:** Notion S161: everything Ben sees on Mission Control must be "grouped by client" (Standing Rules: Grok).
- **Where:** `lib/question-store.ts:43-59`; `tv-dashboard.tsx` (phone groups ~520-545, TV `FlatCardItem` ~154-167,625-640).
- **Proof:** Browser test.

#### MC-035 Older questions section
- **What:** Phone: a collapsible "Older questions (n)" block under the open questions. TV: an "Older questions (n)" toggle in the section bar switches the grid to older questions ("Back to open"); it returns to open automatically when the older list empties.
- **Why:** Inferred; keeps the main view to current questions.
- **Where:** `tv-dashboard.tsx:150-152,453-466,552-575`.
- **Proof:** Browser test.

#### MC-036 Plain-language cleanup of displayed text
- **What:** Displayed client names, question names, question text, options, answers, task titles, clients and notes have internal codes removed: P-##, PRO-##, Q-##, CO-##, INV-## codes, UUIDs, hex IDs of 16+ characters and bracketed times like [14:05]; empty brackets and dangling separators are tidied. Vendor numbers (RMA, Snap One SO) stay. If cleaning empties an option or name, the original is shown.
- **Why:** Notion S161 (Ben 12/3: "a lot of P-## and PRO-XXX which i have no clue what it means"): Mission Control must be plain language with no internal codes (Standing Rules: Grok, https://app.notion.com/p/407ef63881a681d08f1de532576a2390). replit.md "All pushed display text is cleaned by one shared helper".
- **Where:** `artifacts/mission-control/src/lib/plain-language.ts`.
- **Proof:** Unit tests (existing `plain-language.test.mjs`); same-data comparison on copied questions.

#### MC-037 Question card layout
- **What:** Card shows (client on TV), bold name, question text clamped to 3 lines with a More/Less toggle when it overflows, then the buttons. Colored left bar: blue normal, green sent, red failed. Empty state: "No open questions — You're all caught up. New ones appear here automatically."
- **Why:** replit.md TV notes "3-line clamped text with user-initiated More toggle, compact wrapping pill buttons".
- **Where:** `question-card.tsx:104-162`; `tv-dashboard.tsx:470-520`.
- **Proof:** Side-by-side screenshots.

#### MC-038 Top tasks strip (max 7)
- **What:** "Your top tasks" shows up to 7 tasks sorted by priority, due date, push order: priority badge (P1 filled blue, P2 outlined blue, others grey), title, client / note, and due label. Loading skeletons, "Couldn't load tasks. Try again", or "No tasks pushed yet. Your priorities land here when Grok sends them."
- **Why:** replit.md "TV targets are 1920×1080 (seven top tasks ...)".
- **Where:** `tv-dashboard.tsx:56-59,147,357-397,659-715`.
- **Proof:** Browser test; screenshot comparison.

#### MC-039 Due-date labels in Eastern time
- **What:** Due shows "Overdue" (red, bold) if before today in New York, else "Due Wednesday (12/9)". Date-only values are treated as calendar days (never shifted by time zone).
- **Why:** Notion S47 date style "Wednesday (12/2)"; code comment "Date-only values are calendar dates: never shift through a timezone."
- **Where:** `src/lib/time-format.ts:14-33`.
- **Proof:** Unit tests (existing `tv-layout.test.mjs:88-98`).

#### MC-040 Live clock and date
- **What:** Header shows the time and the long date in America/New_York, updating every second.
- **Why:** replit.md "The live clock uses America/New_York."
- **Where:** `tv-dashboard.tsx:66-73,265-280`; `time-format.ts:35-54`.
- **Proof:** Unit test with fixed instant (existing `tv-layout.test.mjs:88`).

#### MC-041 Phone layout
- **What:** Below 1024 px: one column, normal page scroll, all cards shown (no paging), older questions in a collapsible block, 40 px minimum tap targets.
- **Why:** replit.md "Narrow phones keep a normal vertical scroll layout." Phone-first by design.
- **Where:** `src/lib/paginate-cards.ts:2-6`; `tv-dashboard.tsx:109-112,505-580`.
- **Proof:** Phone-width screenshot comparison.

#### MC-042 TV layout with whole-card pages
- **What:** At ≥1024 px (2 columns) and ≥1536 px (3 columns) the header and tasks are pinned and the questions fill the rest of the screen. Card heights are measured off-screen and packed into pages of whole rows so no card is cut off. "Page X of Y" with previous/next buttons.
- **Why:** replit.md "TV targets are 1920×1080 (seven top tasks, 3 question columns) and 1280×720 (five top tasks, 2 question columns), with pinned header/tasks and a measurement-based paginated whole-card grid".
- **Where:** `src/lib/paginate-cards.ts`; `tv-dashboard.tsx:168-217,422-452,585-640`.
- **Proof:** Unit tests (existing `tv-layout.test.mjs:62-86`); screenshots at 1920×1080 and 1280×720.

#### MC-043 TV auto-advance every 20 seconds
- **What:** Pages advance every 20 s, but not while the tab is hidden, the user prefers reduced motion, the pointer is over the questions area, focus is inside it, or any card is being typed in, expanded or sending.
- **Why:** replit.md "20-second auto-advance that pauses on interaction/focus/hover/reduced motion/hidden tabs".
- **Where:** `tv-dashboard.tsx:22,127-136,228-247,402-409`.
- **Proof:** Browser test with fake timers.

#### MC-044 Full-screen button
- **What:** On wider screens (md+), a button toggles browser full screen when supported.
- **Why:** TV wall display. Inferred.
- **Where:** `tv-dashboard.tsx:75-88,291-303`.
- **Proof:** Browser test.

#### MC-045 Sign-in, forbidden and error states in the app
- **What:** If the API says 401 the app shows "Sign in to continue" (button to `/api/login`); 403 shows "Not allowed" with "Switch account" (logs out); other errors show "Couldn't load questions" with "Try again".
- **Why:** Inferred.
- **Where:** `src/pages/inbox.tsx:61-68`; `tv-dashboard.tsx:334-354,712-740`.
- **Proof:** Browser test.

#### MC-046 Brand look
- **What:** Dark theme (#050505 background, #F2F1EC text, ProTech blues #4362AC and #2BA5F7), grain texture, Bricolage Grotesque display font, DM Sans body, JetBrains Mono labels, rise/pulse animations. Brand colors are CSS variables.
- **Why:** replit.md "Brand colors are defined as CSS variables."
- **Where:** `artifacts/mission-control/src/index.css`; `index.html`.
- **Proof:** Screenshot comparison (colors move to the ProTech theme per plan §1).

#### MC-047 Crash safety
- **What:** An error boundary around the app and around each route shows a fallback instead of a blank screen and resets on navigation.
- **Why:** Template code comment "Keep a shared shell ... outside the boundary so it survives a page crash."
- **Where:** `src/components/error-boundary.tsx`; `src/App.tsx:20-33`; `src/main.tsx`.
- **Proof:** Browser test with a thrown error.

### Development tools

#### MC-048 TV example preview (development only)
- **What:** `/dev-preview/tv` builds a separate bundle on the fly and renders the real TV dashboard with seven Example tasks, synthetic questions and local fake answers/sync; no login, no API, no webhook. Production returns 404 for every `/dev-preview/*` path; other paths/methods 404 too.
- **Why:** replit.md "The sole development-only preview exception is `/dev-preview/tv` ... never imported into the production application".
- **Where:** `artifacts/mission-control/dev-preview-server.mjs`; `src/dev/tv-preview.tsx`; tests `dev-preview.test.mjs`.
- **Proof:** Replaced by Storybook-style fixtures or browser tests with fake data (Ben decides; not user-facing).

#### MC-049 OpenAPI contract and generated client
- **What:** `lib/api-spec/openapi.yaml` defines all routes (getTasks, pushTasks, requestGrokSync, markQuestionsAnsweredFromChat, getQuestions, pushQuestions, sendAnswer, getMe, getCurrentAuthUser, login, authCallback, logout, healthCheck); Orval generates the React Query client and Zod schemas used by both sides.
- **Why:** Template B standard; replit.md "regenerate clients after changes".
- **Where:** `lib/api-spec/openapi.yaml`, `lib/api-spec/orval.config.ts`, `lib/api-client-react/`, `lib/api-zod/`.
- **Proof:** The GrokBot-facing push API keeps the same request/response shapes (contract test against this spec).

## MCP tools

None. Grok talks to Mission Control through the REST push API (MC-012, MC-017, MC-019, MC-020) and receives answers through the webhook (MC-025, MC-031).

| Machine endpoint (not MCP) | read/write | What it does | Where |
| --- | --- | --- | --- |
| `POST /api/questions` | write | Replace the question list | `routes/questions.ts:105` |
| `POST /api/questions/answered` | write | Mark questions answered in chat | `routes/questions.ts:54` |
| `POST /api/tasks` | write | Replace the task list | `routes/questions.ts:31` |
| `GET /api/tasks` (Bearer) | read | Read tasks | `routes/questions.ts:40` |
| Outbound webhook | write (to Grok) | Answer payload or sync_request | `lib/delivery.ts`, `lib/sync.ts` |

## Open questions for Ben

1. **Who pushes and receives in ProTech OS?** Plan §2 says "GrokBot can read and update ProTech OS; no other bot". Mission Control's push key and webhook are exactly that link. Keep the same push routes and payloads (so Grok's routine only changes URL and token), and keep the webhook URL as is?
2. **Secret-link login (`/k/<token>`).** Is it enabled on Replit today (for the TV)? ProTech OS has its own login; should the TV get a long-lived device login instead, or drop this?
3. **400-day sessions.** Mission Control keeps Ben signed in for 400 days (TV use). Should ProTech OS sessions for this module (or for a TV device) last that long?
4. **Table count.** The plan lists 7 tables; the code has 6 (`questions`, `answered`, `answer_attempts`, `tasks`, `sessions`, `users`). Is there a seventh table in the production database (please confirm when the database address is added)?
5. **Mission Control file vs app.** Notion rules send bot status lines to `mission-control-updates.md` (a file on the bot Mac), not to this app. Is that file meant to feed this app, or are they separate things that share a name?
6. **S124 (texts after 12 hours) and S161 (plain language, grouped by client)** are enforced by Grok before pushing; the app only cleans codes for display. Should ProTech OS keep it that way (bot decides what to push) or check anything itself?
7. **Mockup sandbox and dev TV preview.** Drop the `mockup-sandbox` artifact and the `/dev-preview/tv` route in ProTech OS (replace with test fixtures)?
8. **Replit Agent notes.** Replit has three agent memory notes (`.agents/memory/MEMORY.md`, `external-answer-routing.md`, `preview-build-modes.md`) that are not in GitHub. They may explain how Grok routes answers. Should the build read them?

## ProTech OS status

Built as a native module (like Sign, KGEAR and Auto SMS). The app's server is about 500 lines and its login stack is replaced entirely (D-30), so a rebuild was simpler than running its Express routes in a bridge. Where it lives:
- Server: `server/missioncontrol/`: `store.ts` (the app's `question-store.ts`, `tasks.ts`, `delivery.ts`, `sync.ts` and the answered-in-chat route), `webhook.ts` (the app's `webhook.ts`), `routes.ts` (`/api/missioncontrol/...` and the public device-link routes), `devices.ts` (TV / wall-screen device links, D-30b), `jobs.ts` (the outbox job).
- Contract: `shared/missioncontrol/api.ts`. It holds the request checks (the app's Zod rules, unchanged) and the response shapes, and both the server and the pages use it (A-MC-10).
- Data: `shared/schema/missioncontrol.ts`, Postgres schema `missioncontrol`. It has the app's tables `questions`, `answered`, `answer_attempts` and `tasks` with their column names, plus `state`, `sending` and `device_links`. Migration `migrations/0017_missioncontrol.sql` (number to be set at merge).
- Pages: `client/src/pages/missioncontrol/` at `/mission-control`. The inbox inside the ProTech OS shell was removed (Ben, Dec 14 2026: cut list A5): every GrokBot question is mirrored into the main Inbox (`server/inbox/missioncontrol.ts`, TOD-020..TOD-023) and answered there. Inside the shell `/mission-control` (and the old `/mission-control/settings`) is the Screens page for Mission Control managers; anyone else with Mission Control is sent to `/inbox`, and the sidebar lists Mission Control for managers only. The dashboard below is what a linked TV or wall screen shows. They are the app's `tv-dashboard.tsx`, `question-card.tsx`, `inbox.tsx`, `error-boundary.tsx` and `lib/` (`plain-language.ts`, `time-format.ts` and `paginate-cards.ts` copied unchanged), with the changes listed at the top of each file. New: `settings.tsx` (Screens, manage only) and `device-link.tsx` (the page a screen opens). The theme is the app's, scoped to the module (`missioncontrol.css`). Phone and TV layouts are the app's. Screenshots at 412 px, 1280×720 and 1920×1080 were checked by hand.
- The existing `missioncontrol-outbox` job handles held sync requests and device-link cleanup. It cannot send saved answers.
- Settings (Vercel, Ben only): `GROK_WEBHOOK_URL` and `GROK_WEBHOOK_KEY` (same values as on Replit), and `OUTBOUND_ENABLED=true` to let answers go to Grok. GrokBot needs a ProTech OS bot token (Admin > Bot tokens) that acts as an admin and has the `missioncontrol:write` scope. Bot tokens expire after a year.

Access (ProTech OS roles, unchanged defaults): only Admin has Mission Control (manage). View can read the Inbox. Edit can also answer there. Manage also gets the Screens page. A screen (device link) gets the TV dashboard with edit: it answers and asks Grok to sync. GrokBot's token needs `missioncontrol:write` to push, or `missioncontrol:read` to read tasks.

### Changed to fit ProTech OS

| Area | In ProTech OS |
| --- | --- |
| Mission Control's own inbox in the shell, its Inbox / Settings tabs, and its Sign in / Log out / Switch account controls there | Removed (Ben, Dec 14 2026: cut list A5). The main Inbox answers the same questions (TOD-020..TOD-023) and the shell signs people in and out. The TV dashboard and its controls stay on linked screens. The pushed top tasks and "Sync with Grok" are on the screen only. See the current question push contract below for the later merge behavior. |
| MC-001 – MC-006 | Replaced by ProTech OS login (D-30a) and the Mission Control permission, checked on every request. The header shows "Mission Control / <screen name>" on a screen (it showed the person's first name in the removed in-shell inbox). Deactivating a person or removing their access takes effect at once (MC-003). Normal sessions keep ProTech OS's length (30 days, rolling). The app's `sessions` and `users` tables are not ported (A-MC-02, A-MC-08, A-MC-11). Log out signs out of ProTech OS. "Sign in" in the 401 state goes to the ProTech OS login, and "Switch account" (403) signs out. |
| MC-004, MC-007 | The secret `/k/<token>` link and 400-day TV sessions become **device links** (D-30b). In Mission Control > Settings > Screens, an admin (Mission Control manage, signed in as a person) adds a screen by name and gets a link that is shown once: `/mission-control/device#<token>`. The token is in the URL fragment, so it never reaches a server log. The link must be opened within 7 days and works for one screen. The screen confirms, gets its own cookie (`pt_device`) and stays signed in for 400 days, rolling (renewed at most once an hour). Only SHA-256 hashes of the link and session tokens are stored, and they are compared in constant time. The list shows the name, when and by whom it was created, last use, the browser and the status (Not opened yet / Signed in / Revoked / Expired). Revoke signs the screen out on its next request. A screen sees Mission Control only, full window, with no ProTech OS shell, and every other page leads back to it. Its principal is `via: 'device'` with access `{ missioncontrol: 'edit' }` and nothing else. `deviceGuard` (on `/api` and `/mcp`) refuses every other API path, and admin routes, bot-token routes and MCP also require a person or a bot. Log out on a screen ends that screen's login, so it needs a new link. Opening a link in a browser where a person is signed in signs that person out. |
| MC-008, MC-010, A-MC-03 | One app: ProTech OS serves the pages and API behind its login. The web-gate process and `/api/healthz` are gone; ProTech OS has `/api/health`, which reveals nothing. Mission Control's API answers keep `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Frame-Options: SAMEORIGIN` and `nosniff`. Unexpected errors answer `{"error":"Request failed"}` and are logged without details. Request bodies are not logged. Oversized JSON is refused by ProTech OS's 4 MB limit (413) instead of the app's 2 MB (400). |
| MC-009 | Same rule (same-origin JSON, Sec-Fetch-Site), on top of ProTech OS's own Origin check. |
| MC-011 | Missing or unsafe webhook settings block a sync request with 503. A genuine reply still saves locally and returns the delivery state. Only the missing setting name is logged. |
| MC-012 – MC-020 | Under `/api/missioncontrol/`, bot pushes require `missioncontrol:write` with edit access. Missing or invalid credentials return 401. Insufficient scope or a human session returns 403. Questions now merge by stable ID. See the [current contract](#current-question-push-contract). Task pushes merge by ID and date-only due dates use UTC midnight. |
| MC-018, MC-032, A-MC-01 | "Last update from Grok" and the once-a-minute sync limit are kept in `missioncontrol.state`. They now hold across Vercel instances and restarts (the app forgot them on restart). |
| MC-021, MC-048, open question 7 | The development seed of seven "Example:" tasks and the `/dev-preview/tv` page are not ported. The browser tests push their own fixtures through the API instead. The mockup sandbox is dropped. |
| MC-025, MC-031 | The server saves a reply before one permitted webhook attempt. It honors the outbound and channel controls. A sync request contains no answer and retains its separate retry policy. See [saved replies](#saved-replies-and-delivery). |
| MC-028, A-MC-06 | One send at a time per question, through a `sending` row (409 "Answer is already sending") instead of a session advisory lock. That lock needs one database connection held for the whole webhook call, which does not work through Neon's pooler. A claim left by a stopped process expires after 2 minutes. |
| MC-029, A-MC-07 | Linked screens and non-admin viewers see only the status of an interrupted attempt. Only an admin session receives the earlier attempt text. New replies with a missing receipt remain answered and display an uncertain delivery state in Inbox. |
| A-MC-04 | An unknown question returns 404. An omission in a new push leaves the card answerable. |
| A-MC-05 | An answer to a question that is already answered (e.g. in the Grok chat) returns `{ok:true, already_answered:true}` and the card says "Already answered", not "Sent". Nothing is sent. |
| A-MC-12 | Code hiding kept as in the app (case-insensitive). Tests now pin that "co-2" and a product "P-5" are hidden too. |
| A-MC-13 | A failed local transaction sends nothing. Losing the receipt after a successful local save cannot trigger a second delivery. |
| MC-044 | Full screen shows the dashboard itself; on a screen it is the whole page, as before. |
| MC-046 | The app's dark TV look and ProTech blues are kept, scoped to the module and independent of ProTech OS's light/dark switch. Fonts are ProTech OS's (Poppins and the system monospace) instead of Google Fonts. The in-shell light/dark variant went with the in-shell inbox (cut list A5), and the sidebar no longer folds on Mission Control. |
| MC-049 | `shared/missioncontrol/api.ts` replaces the OpenAPI file and the Orval clients as the single source (A-MC-10). Server tests pin the supported request and response shapes, including optional source timestamps. |
| A-MC-11 | Dead code, unused packages, the `users` table and the 55 shadcn components are not ported. |

Open-question defaults (not answered by Ben, ported as the app behaves):
- Q1: same push routes, payloads and webhook. D-30c settles the token.
- Q3: answered by D-30b for screens. People keep ProTech OS's session length.
- Q4: the code has six tables and four are ported. If a seventh exists in production, the Phase 6 data copy checks it.
- Q5: `mission-control-updates.md` on the bot Mac is treated as a separate thing; nothing reads it.
- Q6: Grok keeps deciding what to push (S124, S161). Mission Control only hides codes for display.
- Q8: the Replit agent notes were not read; they are not in the snapshot.

**Phase 6 (data move):** `server/datamove/copiers/missioncontrol.ts` copies every `answered` row (permanent: it keeps answered questions hidden when Grok pushes them again), the latest `questions` and `tasks` pushes and the `answer_attempts` log, with their ids. An id answered in ProTech OS before the copy is kept and reported. Not copied: `sessions` and `users` (ProTech OS login and device links replace them). The data copy's tables check lists any seventh table production has (open question 4). Tests: `tests/server/datamove/missioncontrol.test.ts`.

### Feature → test map

Server tests: `tests/server/missioncontrol.test.ts` ("server": the app's 82 tests ported group by group, plus device links and held sending) and `tests/server/missioncontrol-client.test.ts` ("unit": the app's `plain-language.test.mjs` and `tv-layout.test.mjs`). Browser tests: `tests/e2e/missioncontrol.spec.ts` ("browser", desktop and phone unless noted). Since the in-shell inbox was removed (cut list A5), every dashboard test first signs its page in as a screen through a device link.

| Feature | Test |
| --- | --- |
| MC-001 Replit sign-in (replaced: ProTech OS login) | server: only Admin has Mission Control by default…; browser: only Admin has Mission Control by default… |
| MC-002 Allow-list (replaced: Mission Control permission) | server: only Admin has Mission Control by default; everyone else gets 403, signed out gets 401 |
| MC-003 Live revocation | server: a deactivated person loses access at once; revoking ends the screen’s login on its next request |
| MC-004 400-day rolling session (devices) | server: an admin creates a link… 400-day rolling cookie; rolls the 400-day expiry forward at most once an hour, and refuses an expired screen |
| MC-005 Log out | server: Log out on the screen ends its login for good; browser: in-app states… (Switch account) |
| MC-006 Current user | server: the header shows Ben’s ProTech OS name; browser: the screen… ("Mission Control / <screen>"); a TV gets a device link… ("Mission Control / <screen>") |
| MC-007 Secret link (replaced: device links) | server: device links for a TV or wall screen (10 tests); browser: a TV gets a device link… |
| MC-008 Everything gated | server: GET tasks: 401 without a login…; only Admin has Mission Control…; cannot reach any other module… |
| MC-009 Same-origin JSON | server: requires Mission Control edit and rejects cross-origin or non-JSON requests; rejects extra payload fields, unknown ids, and cross-origin or non-JSON requests |
| MC-010 Headers and private logging | server: answers are private: no-store, no-referrer…; rolls back a replacement when a database insert fails, and does not log the details |
| MC-011 Configuration | Tests cover safe handling of absent webhook settings for replies and sync requests. |
| MC-012 Merge questions | Server tests cover partial and empty pushes, stable identity, replay, conflicting versions, concurrent delivery, rollback and explicit resolution. |
| MC-013 Push auth (changed: bot token) | server: requires a valid bearer token, and refuses the old push-key style and a person’s session; takes GrokBot’s token… |
| MC-014 Strict validation | server: rejects invalid/unknown/blank/oversized content…; refuses more than 1,000 questions in total |
| MC-015 Question ids | server: rejects collisions…; derives stable slugs |
| MC-016 Answered never return | server: is idempotent, stays hidden after full-list re-push…; sends the exact server-built payload… hides answered ids after repush; browser: the screen… (re-push keeps them hidden) |
| MC-017 Answered in Grok chat | server: machine chat acknowledgements (6 tests) |
| MC-018 Last update from Grok | server: reports last_push_at after pushes…; uses the database maximum creation time…; browser: the screen… |
| MC-019 Push tasks | Tests cover partial feeds, idempotent replay, protected local scheduling, version-checked edits and completion. |
| MC-020 Read tasks | server: GET tasks: 401 without a login, 403 without access, 200 for Ben, a screen, and a read token; orders by priority… |
| MC-021 Example tasks (replaced: test fixtures) | browser: every test pushes its own fixtures |
| MC-022 One-tap answer | browser: the screen… (one tap sends the original option text); card and header states… (Sent) |
| MC-023 I have a question | server: sends arbitrary answers and clarification text unchanged; browser: the screen… |
| MC-024 Type my own answer | browser: the screen… (Send disabled until there is text, Cancel, 16 px) |
| MC-025 Delivery payload | Server tests verify the original webhook payload, local persistence before transport and the independent sync job. |
| MC-026 Retry rules | Server tests verify a single attempt on timeouts and HTTP failures. No job replays a saved answer. |
| MC-027 Attempt history | Server tests cover an interrupted receipt write and private error handling. |
| MC-028 One send at a time | Server tests cover a concurrent duplicate while the first request is in flight. |
| MC-029 Stuck pending | Server tests verify legacy history and the uncertain state after a lost receipt. |
| MC-030 Raw text sent | server: sends arbitrary answers… (codes kept in the payload); browser: the screen… ("Approve" shown, "Approve (P-12)" sent) |
| MC-031 Sync request | server: sends exactly the sync payload…; holds a sync request…; browser: card and header states… (sync sent, saved, failed) |
| MC-032 Sync rate limit | server: rate limits a second request app-wide…; blocks concurrent requests…; returns 502 after three HTTP 500 attempts and rate limits even a failed send; browser: card and header states… (countdown) |
| MC-033 Auto refresh | browser: the screen… (a push shows up on its own within the 10-second refresh) |
| MC-034 Grouped by client | server: keeps push order inside and across client groups; browser: the screen… |
| MC-035 Older questions | browser: the screen… (phone: collapsible block; TV: grid switch, Back to open, returns when empty) |
| MC-036 Plain language | unit: display-only plain language (6 tests); browser: the screen… (task title, note, client heading, option) |
| MC-037 Card layout | browser: the screen…, card and header states…; screenshots checked by hand |
| MC-038 Top tasks (max 7) | browser: the screen… (7 of 8 listed, 5 visible at 720 px high, all 7 on a phone, P1 badge) |
| MC-039 Due labels | unit: computes due-date labels by the America/New_York calendar day; browser: the screen… (Overdue, Due Wednesday (1/16)) |
| MC-040 Live clock | unit: formats… 4:50 PM in America/New_York; browser: the screen… (clock shown) |
| MC-041 Phone layout | unit: picks 3 columns at 1920, 2 at 1280, and 1 on narrow phones; browser (phone): the inbox… |
| MC-042 TV pages | unit: packs only whole rows…; fits every visible card…; browser (desktop): TV layout: whole-card pages, page buttons… |
| MC-043 Auto-advance | browser (desktop): TV layout… the 20-second auto-advance that pauses on hover (and on focus) |
| MC-044 Full screen | browser: the screen… (button on desktop, hidden on phone) |
| MC-045 In-app states | browser: in-app states: loading errors, signed out, not allowed… |
| MC-046 Brand look | screenshots at 412 px, 1280×720 and 1920×1080 checked by hand |
| MC-047 Crash safety | browser: in-app states… and a crash fallback |
| MC-048 Dev TV preview (replaced: fixtures) | browser: TV layout… and a TV gets a device link… (1920×1080) |
| MC-049 OpenAPI contract (replaced: shared contract) | server: the push, answered-in-chat, task and answer tests check the app's exact request rules and response bodies |

## ProTech OS: the approvals inbox (plan 5.2)

### Current question push contract

Use the same authenticated bot integration for both endpoints below. The bot needs a ProTech OS token with `missioncontrol:write` and Mission Control edit access. Bot tokens cannot read the private screen feed. Keep owner-only notes and raw source records out of these pushes. Linked displays can show submitted questions.

1. **Publish questions** with `POST /api/missioncontrol/questions`. Keep both arrays, `open` and `older`, even when one is empty. Include the original ISO timestamp with offset as top-level `issued_at`. Use an explicit stable `question_id` up to 300 characters for every question. The legacy client-and-name slug still works. Changing a name without preserving the original ID can create another card. Avoid leading or trailing whitespace and the reserved `inbox:` prefix. Duplicate IDs reject the entire batch.
2. **Refresh a subset** with just the rows that changed. A missing question stays open in both places. Sending two empty arrays closes nothing. The response fields `open`, `older` and `hidden_answered` count the submitted rows only. The receipt time `last_push_at` cannot prove that every source was current.
3. **Edit a decision** using the same ID, same client and a strictly newer `issued_at`. The server compares source time per question, using the original creation time for legacy rows. This also applies when moving an open question to the older section. Legacy requests without a timestamp can still add questions or replay unchanged rows. A retry must preserve the original timestamp. A conflicting edit returns 409 and saves none of the batch. Check the original source before resubmitting. Never invent a new timestamp to force through an old decision.
4. **Close a confirmed chat answer** with `POST /api/missioncontrol/questions/answered` and either `question_id` or a list of up to 200 `question_ids`. Send the chat answer's original `issued_at`. An open question published with a timestamp requires an answer timestamp at or after its latest revision. Legacy unversioned questions still accept the ID alone. Never infer an answer from absence, a failed source read or an empty result. Unknown IDs return `not_found`. Repeating a closure preserves the original answer and sends no webhook.
5. **Verify recovery** after a failed push by retrying the same payload. Writes to questions and their Inbox mirrors commit together. Only newly created mirrors generate a notification after commit. Already settled questions, including items expired under the old rules, stay hidden. A historical correction requires separate review.

The Inbox and linked displays use the same local save and delivery rules. A display answer or explicit chat resolution settles the corresponding Inbox item. Other open decisions and action items can appear as `inbox:<id>`. Approvals require a signed-in person. See [today-inbox.md](today-inbox.md), TOD-020 through TOD-023.


### Saved replies and delivery

Open Mission Control questions and their Inbox items include an opaque `questionVersion`. Submit that exact value with the reply through `POST /api/missioncontrol/answer`, `POST /api/inbox/:id/answer` or `inbox_answer`. Read it from the card, `inbox_list` or `inbox_get`. An edit to the displayed decision or its choices invalidates the old version even if the original wording is restored. Refreshing the feed or moving an unchanged card into Older preserves it.

The server checks the version while holding the question lock. For an old version or an omitted version after an edit, the API returns HTTP 409 with `stale_question`. The MCP client receives a tool error asking for a fresh review. No decision is saved and no webhook runs. Reload the card and have the user review it again. Never automatically apply the old answer to the new version. Older clients may omit the version while the question remains unchanged. A previously settled decision stays settled on retry.

A person replying on a linked screen or in the Inbox saves the answer and its mirror before any webhook attempt. A failure to save leaves the question open and sends nothing. On a saved answer, HTTP 200 means the local write succeeded. The optional `delivery` value appears in the Mission Control answer response and in genuine answered Mission Control items returned by Inbox get, list and answer operations. Chat acknowledgements and unrelated approvals have no delivery indicator.

| Value | Evidence |
| --- | --- |
| `held` | Sending was paused. The saved reply stays local even if switches change later. |
| `acknowledged` | The webhook returned HTTP 2xx. Downstream work remains unverified. |
| `uncertain` | No definitive receipt is available. This includes a pending receipt, timeout, interrupted save of the result or server error. Check the receiving system before deciding what to do. |
| `not_sent` | Webhook configuration was unavailable or the receiver explicitly declined the request. |

Retries of the local answer, refreshes, a job restart or enabling delivery never resend that reply. The separate sync request contains no answers. For existing Grok chat answers, use the explicit acknowledgement endpoint. The general `inbox_answer` tool submits a real answer and can contact Grok. Check `inbox_get` to review its result.

### Current task push contract

Use `POST /api/missioncontrol/tasks` with the same scoped bot token and `tasks` array. New task IDs and exact replays work without a version. An empty or partial array keeps all omitted tasks. The board supports up to 500 active tasks. The response counts submitted active tasks.

- To change a task, read its current `version` with `missioncontrol_list_tasks` and include it as `expectedVersion` on that task. Preserve the original ID and client. Leaving out a note or due date preserves it. Send null to clear one. A stale edit returns 409 and changes nothing. Retrieve the current task and reconcile the source before another submission.
- For a targeted priority or due date change use `missioncontrol_update_task` with the same version check.
- To complete one reviewed task, send `{"tasks":[],"completed":[{"id":"example","expectedVersion":"<current version>"}]}`. Every completion needs the exact active version. Completed tasks leave the board and stay in the database. An old feed cannot restore a completed ID. `completed` counts new completions and `hidden_completed` counts attempted reintroductions. A genuinely new task needs a new stable ID.
