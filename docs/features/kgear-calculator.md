# KGEAR Calculator — feature list

Repo `protechaudiovideo/protech-kgear-calculator` @ be66bd4 · Replit app "KGEAR Calculator" (replId c17ca430-ca63-4470-91b5-3b3a1c38e0f2) · Template B
Status: **built in ProTech OS (Phase 4).** See "ProTech OS status" below.

Source basis: Replit current code. The engine, all routes and the calculator page match the GitHub snapshot. The one code difference is the default admin seeding in `lib/db.ts` (Replit hardcodes a password; GitHub reads `ADMIN_SEED_PASSWORD`), see `phase0/diff-kgear-calculator.md`. Replit wins: on Replit the default admin is created with a fixed password. Paths: `api/` = `artifacts/api-server/src/`, `web/` = `artifacts/speaker-calc/src/`.

## Summary

A one-page planner for KGEAR (K-Array's install line) speakers: the user builds zones, picks an application type (speech, background music, bar, DJ, live band, outdoor) and adds speakers with quantities; the server returns the minimum number of KGEAR GA-series amplifiers, how many speakers go on each channel, the power each speaker gets versus its rating, an amp rack, a shopping list and CSV export. Anyone can calculate; signed-in users save and load projects; the admin manages accounts. Product data and the matching rules are hardcoded from the "KGEAR Amplifier to Speaker Matching Table Rev. 20240524".

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/` | `web/pages/calculator.tsx` | "Project Builder": project name + Save / Save As / New Project / Load Projects (signed in) or a sign-in hint; zone cards (name, application type, speaker rows with qty); Add Zone; "Calculate Minimum Amplifiers"; results (warnings, Minimum Configuration, 4 summary tiles, Zone Breakdown, Amplifier Rack, Shopping List, Export CSV); legend and source note. Single centered column (max-w-2xl). |
| `/settings` | `web/pages/settings.tsx` | Admin only: create account, list accounts with role, reset a user's password, delete non-admin accounts. |
| `/login`, `/signup`, `/forgot-password`, `/reset-password?token=` | `web/pages/*.tsx` | Auth screens. |
| any other | `web/pages/not-found.tsx` | 404. |
| Header | `web/App.tsx:18-80` | KGEAR logo (click → `/`), Settings link for admin, user name + Sign Out, or Sign In / Sign Up. |

## Data

| Table | What it holds | Notes |
| --- | --- | --- |
| `users` | username (unique), email (unique), first/last name, bcrypt hash, role `admin`/`dealer` (CHECK), created | Created by raw SQL at startup, not Drizzle. |
| `projects` | user id, name, data JSON (`{zones:[{name, appType, speakers:[{speakerId, count}]}]}` with count stored as text), created, updated | Index on user_id; cascade delete with user. |
| `password_reset_tokens` | user id, token (plain text), expiry, used | Index on token. |

Catalog data lives in code, not in the database: 4 amplifiers and 21 speakers in `api/lib/kgear-engine.ts:104-471`. Reference files on Replit only (`attached_assets/`): the matching-table PDF and 17 KGEAR datasheets; `.canvas/assets/kgear-equipment.csv`. Sessions are in server memory (lost on restart).

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| Resend (Replit connector) | Welcome and password-reset emails | `REPLIT_CONNECTORS_HOSTNAME`, `REPL_IDENTITY`, `WEB_REPL_RENEWAL` | Resend with ProTech's key; ProTech OS login likely replaces app emails. |
| Postgres | users, projects, reset tokens | `DATABASE_URL` | Neon, module schema `kgear`. |
| In-memory sessions | Login cookie `session` (24 h) or `Authorization: Bearer` | `SESSION_SECRET` (read but unused) | ProTech OS login. |
| Reset link base URL | `REPLIT_DEV_DOMAIN`, else request Origin/Host | | ProTech OS base URL. |
| Default admin seed | `admin` / `admin@kgear.local` | `ADMIN_SEED_PASSWORD` (GitHub only) | Drop; OS admin. |

## Features

### Catalog and reference data

#### KGR-001 Amplifier catalog
- **What:** Four KGEAR amps with channels, watts per channel at 4 Ω (peak) and 4 Ω minimum load: GA201 2×125 W, GA41 4×150 W, GA43 4×750 W, GA46 4×1500 W, plus spec text, features and use cases. `GET /api/kgear/amplifiers` returns them.
- **Why:** "KGEAR Amplifier to Speaker Matching Table Rev. 20240524" (source note on the page, `web/pages/calculator.tsx:892`; PDF in Replit `attached_assets`).
- **Where:** `api/lib/kgear-engine.ts:104-149`, `api/routes/kgear.ts:345-347`.
- **Proof:** Server test snapshot of the list.

#### KGR-002 Speaker catalog
- **What:** 21 speakers in five categories (full-range GH4/GH8/GH12/GH412; subwoofers GS6/GU210/GS12/GS18/GS218; columns GF22/GF42/GF82/GF162; ceiling GC3/GC6/GC6T/GC8/GC8T/GC8S; wall-mount GF4-GF6/GG6) with impedance, selectable impedance options (GH4 4/16, GF42 8/32, GF82 16/64, GF162 8/32), rated watts, driver, response, SPL, coverage, IP rating.
- **Why:** KGEAR datasheets (Replit `attached_assets/KGEAR_*_DS_*.pdf`).
- **Where:** `api/lib/kgear-engine.ts:151-471`.
- **Proof:** Server test snapshot.

#### KGR-003 Public speaker list hides impedance numbers
- **What:** `GET /api/kgear/speakers` returns every field except `impedanceOhms` and `impedanceOptions` (the display text `impedance` stays).
- **Why:** "All calculation logic is server-side to protect proprietary matching algorithms" (replit.md).
- **Where:** `api/routes/kgear.ts:340-343`.
- **Proof:** Server test: fields absent.

#### KGR-004 Application types and power targets
- **What:** Six types with a target range of amp power per speaker as a share of speaker rating: Speech/Paging 40–60%, Background Music 50–70%, Bar/Restaurant 60–90% (default), DJ/Dance 80–120%, Live Band 100–150%, Outdoor/Boat/High Noise 90–130%. `GET /api/kgear/application-types` returns types and display order. Unknown types fall back to bar-restaurant.
- **Why:** Louder uses need more power per speaker (labels/descriptions in code). Notion 08 "Calculate and document audio load" asks the design to match load to the application (https://app.notion.com/p/41bef63881a681a0be56c2066c7b494d).
- **Where:** `api/lib/kgear-engine.ts:16-59`, `api/routes/kgear.ts:14-22, 349-351`.
- **Proof:** Server test.

### Matching rules (each is proven by same-data comparison)

#### KGR-005 Max speakers per channel by impedance
- **What:** maxByImpedance = floor(speaker Ω ÷ amp minimum Ω). With all amps at 4 Ω: 4 Ω → 1, 8 Ω → 2, 16 Ω → 4, 32 Ω → 8, 64 Ω → 16. If 0, the amp is not a match.
- **Why:** Keep the parallel load at or above the amp's 4 Ω minimum (amp spec "Min. load 4Ω").
- **Where:** `api/lib/kgear-engine.ts:481-482`.
- **Proof:** Same-data comparison of `/match` for every amp × speaker × impedance.

#### KGR-006 Power per speaker
- **What:** Power per speaker = amp watts per channel ÷ speakers on the channel (at max and at recommended count). Ratio = that ÷ speaker rated watts. Watts are rounded for display.
- **Why:** Matching table method (power split across the channel).
- **Where:** `api/lib/kgear-engine.ts:492-500, 506-509`.
- **Proof:** Same-data comparison.

#### KGR-007 Recommended speakers per channel
- **What:** rec = floor(amp W ÷ (range.min × speaker W)), only if ≥ 1 and amp W ≥ range.min × speaker W; capped at maxByImpedance. If not possible, no recommendation (null) and max is used.
- **Why:** The most speakers that still get at least the application's minimum share of power.
- **Where:** `api/lib/kgear-engine.ts:495-497`.
- **Proof:** Same-data comparison.

#### KGR-008 Match status
- **What:** Ratio ≥ range.min → "optimal"; ≥ half of range.min → "not-full-power"; below → "not-recommended". Range.max is not used, so "overpowered" and "distributed" are never produced by the engine (only defined).
- **Why:** In code; legend labels "In Target Range / Below Target / Not Recommended".
- **Where:** `api/lib/kgear-engine.ts:486-490`; legend `web/pages/calculator.tsx:838-855`; labels `web/lib/kgear-data.ts:65-79`.
- **Proof:** Unit test at boundary ratios.

#### KGR-009 Selectable-impedance speakers
- **What:** Speakers with impedance options are evaluated at each setting; results sorted best status first (by recommended status, else max).
- **Why:** GH4, GF42, GF82, GF162 have switchable impedance (datasheets).
- **Where:** `api/lib/kgear-engine.ts:517-545`.
- **Proof:** Same-data comparison.

#### KGR-010 70V/100V speakers are not matched
- **What:** GC6T and GC8T (impedance 0) are skipped with warning "70V/100V speaker — not supported for direct amp matching". (GF4/GF6 and GG6 are matched at 8 Ω only.)
- **Why:** The matching table covers low-impedance use only. Inferred.
- **Where:** `api/lib/kgear-engine.ts:479, 745-754`.
- **Proof:** Server test.

#### KGR-011 Single match endpoint
- **What:** `GET /api/kgear/match?ampId&speakerId&appType` returns the match list for one amp and speaker; 400 if ids missing, 404 if unknown. Not used by the UI.
- **Why:** API helper (replit.md).
- **Where:** `api/routes/kgear.ts:353-372`.
- **Proof:** Server test.

#### KGR-012 Recommend endpoint
- **What:** `GET /api/kgear/recommend?speakerId&count&appType` lists every amp with its best impedance setting (best status, then fewest amps), channels needed = ceil(count ÷ per channel), amps needed = ceil(channels ÷ amp channels); sorted by status then channels. 400 if count is not a positive number. Not used by the UI.
- **Why:** API helper (replit.md).
- **Where:** `api/lib/kgear-engine.ts:555-619`, `api/routes/kgear.ts:374-395`.
- **Proof:** Same-data comparison.

### Project optimizer

#### KGR-013 Project calculation endpoint and input cleaning
- **What:** `POST /api/kgear/project` with `zones[{name, appType, speakers[{speakerId, count}]}]`. Zones without a name or speakers are dropped; speaker rows need a speakerId and numeric count > 0; bad appType → bar-restaurant. 400 if nothing valid. Open to guests.
- **Why:** Core purpose ("find the minimum amplifier configuration").
- **Where:** `api/routes/kgear.ts:397-424`.
- **Proof:** Server test with bad inputs.

#### KGR-014 Candidate options per speaker group
- **What:** For each zone speaker row, every amp/impedance combination whose status is optimal or not-full-power becomes an option, with per-channel count (recommended, else max) and channels needed = ceil(count ÷ per channel); duplicates (same amp and channel count) removed. Unknown speakers warn "Unknown speaker model"; rows with no option warn "No compatible amplifier found for this application type".
- **Why:** Only acceptable matches can be used.
- **Where:** `api/lib/kgear-engine.ts:725-812`.
- **Proof:** Same-data comparison.

#### KGR-015 Minimum total amplifiers (exhaustive search)
- **What:** Try every combination of options across all groups (if ≤ 500,000 combinations). Score = sum over amp models of ceil(total channels on that model ÷ its channels). Pick the lowest amp count; tie-break by best total status (optimal 0, not-full-power 1).
- **Why:** "find the minimum amplifier configuration" (page subtitle). Groups of the same amp model share units.
- **Where:** `api/lib/kgear-engine.ts:814-871`.
- **Proof:** Same-data comparison on a set of multi-zone projects.

#### KGR-016 Greedy fallback for very large projects
- **What:** Above 500,000 combinations, each group independently takes its best-status option, then fewest channels.
- **Why:** Keep response time bounded. Inferred.
- **Where:** `api/lib/kgear-engine.ts:837-841, 873-885`.
- **Proof:** Same-data comparison with a 10+ group project.

#### KGR-017 Packing channels into amp units
- **What:** Groups on the same amp model are packed in order into units; a group can spill across units. Each unit has index (per model), channels used/total and assignments (zone, speaker, speaker count, channels used).
- **Why:** Show the physical rack.
- **Where:** `api/lib/kgear-engine.ts:888-964`.
- **Proof:** Same-data comparison.

#### KGR-018 Result: zones, summary, shopping list
- **What:** Zones (grouped by name + application type) list each group's amp, W/ch, channels, speakers per channel, impedance setting, status, W per speaker and ratio vs rating. Shopping list = quantity per amp model. Summary: total speakers, amps, channels used/available, channel utilization % (rounded), total system power (W/ch × channels of every unit), zones. Warnings list unresolved speakers. Empty result when no group can be matched.
- **Why:** Page sections (replit.md).
- **Where:** `api/lib/kgear-engine.ts:966-1068`.
- **Proof:** Same-data comparison.

### Project Builder page

#### KGR-019 Zone and speaker editing
- **What:** Start with "Zone 1" (Bar/Restaurant, one empty row). Edit zone name; pick application type (shows % range); add/remove zones (remove hidden when only one); speaker picker grouped by category (full-range, column, wall-mount, ceiling, subwoofer) showing impedance text; qty box; add/remove speaker rows. Any edit clears the previous result.
- **Why:** replit.md "multi-zone planner".
- **Where:** `web/pages/calculator.tsx:168-279, 437-492, 590-669`.
- **Proof:** Browser test.

#### KGR-020 Calculate
- **What:** Button enabled when any row has a speaker and qty > 0; sends only valid rows/zones ("Unnamed Zone" if blank). Shows "Calculating…"; error if the call fails; "No compatible amplifier configurations found…" when 0 amps and warnings.
- **Why:** Core flow.
- **Where:** `web/pages/calculator.tsx:490-522, 671-683`.
- **Proof:** Browser test.

#### KGR-021 Results display
- **What:** Yellow warnings box; green "Minimum Configuration" (N amps + badges per model); tiles (Speakers, Zones, System Power in kW 1 decimal, Ch. Utilization); Zone Breakdown cards colored by status (count × speaker at Ω, amp, W/ch, channels and spk/ch, W per speaker and % of rating); Amplifier Rack cards (name #n, W/ch, total W, channels used and %, assignments, free channels); Shopping List table.
- **Why:** replit.md "system summary, zone breakdown, amp rack, shopping list".
- **Where:** `web/pages/calculator.tsx:281-315, 685-825`.
- **Proof:** Browser screenshot comparison.

#### KGR-022 CSV export
- **What:** "Export Configuration (CSV)" downloads `kgear-config-YYYY-MM-DD.csv` with sections SYSTEM SUMMARY, ZONE BREAKDOWN (13 columns), AMPLIFIER RACK (10 columns), SHOPPING LIST, WARNINGS; values with commas/quotes/newlines are quoted.
- **Why:** replit.md "CSV export".
- **Where:** `web/pages/calculator.tsx:70-166, 826-831`.
- **Proof:** Browser test: compare CSV text for a fixed project.

#### KGR-023 Save, Save As, New, Load, Delete projects
- **What:** Signed-in users see a project name box, Save (creates the first time, then updates; button shows "Saved"/"Failed to save"), Save As (prompt for name, always new), New Project, and "Load Projects (n)" list (name, updated date; click to load; ✕ deletes after confirm). Saves only the inputs, not results. Guests see "Sign in or create an account to save and load projects."
- **Why:** replit.md "save/load/delete projects (auth required)".
- **Where:** `web/pages/calculator.tsx:339-435, 524-587`; `web/lib/api.ts:59-105`; `GET/POST/PUT/DELETE /api/projects` (`api/routes/projects.ts`).
- **Proof:** Server test + browser test.

#### KGR-024 Projects are private
- **What:** All project queries filter by the signed-in user; name required (400); unknown or other user's id → 404.
- **Why:** Inferred: per-dealer projects.
- **Where:** `api/routes/projects.ts`, `api/lib/db.ts:345-385`.
- **Proof:** Server test with two users.

### Accounts and admin

#### KGR-025 Sign up
- **What:** First, last, email, password (≥ 6, confirm on page). Email lowercased and format-checked; duplicate → 409. New user is "dealer" (username = email), signed in at once, welcome email sent.
- **Why:** replit.md "Self-service signup".
- **Where:** `api/routes/auth.ts:32-78`, `web/pages/signup.tsx`.
- **Proof:** Server test (fake email).

#### KGR-026 Sign in, sign out, current user
- **What:** Login by email or username (exact text, not lowercased) + password; sets httpOnly `session` cookie (24 h, SameSite Lax) holding a random token kept in server memory; Bearer token also accepted. `/auth/me` returns the user; logout deletes the token. Signed-in users visiting /login or /signup go to `/`.
- **Why:** replit.md "in-memory sessions (24h TTL)".
- **Where:** `api/routes/auth.ts:8-30, 153-163`, `api/lib/auth.ts`, `web/lib/auth.tsx`, `web/App.tsx:111-130`.
- **Proof:** Server test.

#### KGR-027 Forgot / reset password
- **What:** Forgot always answers the same message; for a real user, older unused tokens are marked used, a new 64-hex token (1 h) is stored and emailed as `<base>/reset-password?token=…`. The reset page first calls `GET /auth/verify-reset-token`; reset needs password ≥ 6, consumes the token once and sets the password.
- **Why:** replit.md "Forgot/reset password flow".
- **Where:** `api/routes/auth.ts:80-151`, `api/lib/db.ts:311-343`, `web/pages/forgot-password.tsx`, `web/pages/reset-password.tsx`.
- **Proof:** Server test (fake email).

#### KGR-028 Two roles
- **What:** `admin` and `dealer` only (DB CHECK). Admin sees Settings link and route; dealers do not.
- **Why:** replit.md "Settings for admin".
- **Where:** `api/lib/db.ts:171`, `web/App.tsx:32-43, 84`.
- **Proof:** Role test.

#### KGR-029 Default admin account
- **What:** At startup, if no user with username `admin` exists, create admin `admin` / `admin@kgear.local` with a fixed password (Replit) or `ADMIN_SEED_PASSWORD` (GitHub). Older user tables get email/first/last columns added and the admin row filled.
- **Why:** replit.md "Default admin". Bootstrap.
- **Where:** `api/lib/db.ts:162-233`.
- **Proof:** Not ported as is (see audit A-KGR-01); replaced by OS admin.

#### KGR-030 User management (admin)
- **What:** Settings: list accounts (email, name, role), create account (email, password ≥ 6, optional names; always dealer), reset a user's password, delete a non-admin account after confirm ("All their saved projects will be permanently removed"). Server refuses deleting any admin.
- **Why:** replit.md "Admin-only: create/delete user accounts, reset passwords".
- **Where:** `api/routes/admin.ts`, `api/lib/db.ts:275-309`, `web/pages/settings.tsx`.
- **Proof:** Server test (admin 200, dealer 403, guest 401) + browser test.

#### KGR-031 Welcome and reset emails
- **What:** KGEAR-branded HTML emails via Resend from "KGEAR Speaker Calculator <from>" (fallback from address `onboarding@resend.dev`); failures are logged only.
- **Why:** replit.md.
- **Where:** `api/lib/email.ts`.
- **Proof:** Server test with fake mailer.

### Platform

#### KGR-032 Health check
- **What:** `GET /api/healthz` → `{status:"ok"}`.
- **Why:** Replit deployment health.
- **Where:** `api/routes/health.ts`.
- **Proof:** Server test.

#### KGR-033 CORS and startup table creation
- **What:** CORS reflects any origin with credentials; tables created with `CREATE TABLE IF NOT EXISTS` on boot (errors only logged).
- **Why:** Template default.
- **Where:** `api/app.ts`, `api/lib/db.ts:162-194`.
- **Proof:** Replaced by OS migrations; no port test.

## MCP tools

None.

## Open questions for Ben

1. The engine never returns "overpowered" or uses each application's upper limit (e.g. Bar 90%). Should a match above the range be flagged, as the labels suggest?
2. 70V/100V speakers (GC6T, GC8T, and the 70V modes of GF4/GF6 and GG6) are rejected, and GA43/GA46 70V/100V outputs are ignored. Is distributed-line support wanted in ProTech OS, or keep as is?
3. The catalog is hardcoded from the 2024-05-24 matching table. Kai's Notion page lists a KGEAR 2026 REV1 price sheet (https://app.notion.com/p/3f8ef63881a681639164e94a6ced8275). Move the catalog into editable data (like Origin) or keep it in code? Prices are not shown today; add them?
4. Is self sign-up (anyone becomes a "dealer") still wanted once this is inside ProTech OS?
   - **Ben, 2026-12-09:** No. ProTech OS login replaces self sign-up (D-07).
5. `/match` and `/recommend` endpoints are unused by the UI. Keep for GrokBot, or drop?
6. Amp watts are "peak" figures (125 W peak @ 4 Ω etc.) compared against speaker power handling. Confirm this is the matching-table method and not RMS.
</content>
</invoke>

## ProTech OS status

Built as a native module (like Sign and Intake). Where it lives:
- Server: `server/kgear/engine.ts` (the app's `kgear-engine.ts`, **byte for byte**: same SHA-256), `server/kgear/routes.ts` (`/api/kgear/...`), `server/kgear/tools.ts` (agent tools).
- Data: `shared/schema/kgear.ts`, Postgres schema `kgear`, table `projects` with the app's column names (`id`, `user_id`, `name`, `data`, `created_at`, `updated_at`); migration `migrations/0011_kgear.sql`.
- Page: `client/src/pages/kgear/calculator.tsx` at `/calculator/kgear` (the KGEAR side of the one "Speaker & amp calculator"; `/kgear` redirects there; one page, so no section tabs), with `kgear-data.ts`, `api.ts` and `csv.ts` beside it. The page is the app's own file with the changes below; it can be diffed against `artifacts/speaker-calc/src/pages/calculator.tsx`.
- Same-data comparison: `scripts/kgear-golden.ts` ran the Replit app's own engine (repo @ be66bd4) on 1,312 cases and saved the answers in `tests/server/fixtures/kgear-golden.json`: every amplifier × speaker × application type (504), every speaker × 6 counts × application type (756, full answers checked by digest), and 52 projects (12 hand-made, including two above 500,000 combinations that take the greedy fallback, plus 40 seeded random ones). ProTech OS gives the same answers, through the engine and through the API.

Access (ProTech OS roles): admin manage, project manager edit, technician view, virtual assistant none. "View" can use the calculator; saving, renaming and deleting saved projects need "edit".

| Area | In ProTech OS |
| --- | --- |
| KGR-001–018 | Same engine file, same catalog, same endpoints under `/api/kgear` with the same query names, input cleaning and error messages. They now need a ProTech OS login and KGEAR access (the app let guests calculate). |
| KGR-011, KGR-012 | Kept for GrokBot (open question 5, default): also the agent tools `kgear_match` and `kgear_recommend` on the ProTech OS MCP endpoint (read-only; scope `kgear:read` and a user with KGEAR access). |
| KGR-019–022 | Same Project Builder page, layout and wording. The app's header (KGEAR logo, Settings link, user name, Sign In/Out) is replaced by the ProTech OS shell. Colours follow the ProTech theme; the status colours (green/amber/red) keep the app's dark-mode look and gain a light-mode version. The CSV text is built by `csv.ts`, unchanged. |
| KGR-023 | Same Save / Save As / New / Load / Delete, now at `/api/kgear/projects`. People with KGEAR "view" (technicians) see "Your KGEAR access lets you calculate but not save or load projects." where guests saw "Sign in or create an account to save and load projects." Saves are recorded in the ProTech OS audit log. |
| KGR-024 | Same: each person sees and changes only their own saved projects (now tied to their ProTech OS user). |
| KGR-025, KGR-026, KGR-027 | Replaced by ProTech OS login (D-07: no self sign-up, no app password reset). |
| KGR-028 | Replaced by ProTech OS roles (admin/dealer are gone). |
| KGR-029 | Dropped: no seeded default admin (A-KGR-01). |
| KGR-030 | Replaced by ProTech OS user admin (`/admin/users`). |
| KGR-031 | Not ported: the welcome and reset emails belonged to sign-up and password reset, which ProTech OS replaces. Nothing is emailed. |
| KGR-032 | Replaced by ProTech OS's `/api/health`. |
| KGR-033 | Replaced: same-origin ProTech OS API (no open CORS) and a Drizzle migration instead of start-up `CREATE TABLE`. |

Ported as-is (Ben hasn't answered; the app's behaviour today): open question 1 (no "overpowered" flag, range maximum unused), 2 (70V/100V speakers not matched), 3 (catalog stays in code, no prices), 5 (`/match` and `/recommend` kept, as GrokBot tools), 6 (peak watts compared with speaker power handling). Audit items not picked are ported unchanged, including A-KGR-08 (greedy fallback is silent), A-KGR-09 (zones with the same name and type merge into one result card), A-KGR-12 (counts saved as text).

Bugs in the app, ported unchanged for Ben to decide:
- A-KGR-09, as above.
- On a phone, a speaker row holding a long name such as "GC6T 70V / 100V transformer" is wider than the screen, so its ✕ (remove row) button sits off the right edge. The Replit app's page has the same layout and does the same.
- `POST /api/kgear/project` with a zone that is `null` (not something the page sends) answers 500 instead of 400.

### Feature → test map

Server tests: `tests/server/kgear.test.ts` ("server"). Browser tests: `tests/e2e/kgear.spec.ts` ("browser", desktop and phone). Every feature has a passing test or is listed as replaced.

| Feature | Test |
| --- | --- |
| KGR-001 Amplifier catalog | server: is the Replit app's kgear-engine.ts byte for byte; the same catalog…; catalog endpoints… (`/amplifiers` equals the app's list) |
| KGR-002 Speaker catalog | server: the same catalog (21 speakers by category, switchable impedances); catalog endpoints… |
| KGR-003 Public speaker list hides impedance numbers | server: catalog endpoints; the speaker list hides impedance numbers |
| KGR-004 Application types and power targets | server: the same catalog (ranges and order); catalog endpoints…; /match … falls back to bar-restaurant; POST /project cleans its input (unknown type → bar) |
| KGR-005 Max speakers per channel | server: every amplifier × speaker × application type matches (504 cases); speakers per channel = speaker Ω ÷ 4 Ω |
| KGR-006 Power per speaker | server: 504 cases; power per speaker and the recommended count (GA43 + GH8) |
| KGR-007 Recommended speakers per channel | server: 504 cases; power per speaker and the recommended count (incl. no recommendation) |
| KGR-008 Match status | server: status at the boundaries; 504 cases (only optimal / not-full-power / not-recommended appear) |
| KGR-009 Selectable-impedance speakers | server: switchable speakers are tried at each setting, best status first; 504 cases |
| KGR-010 70V/100V speakers are not matched | server: 70V/100V speakers are not matched; browser: 70V speakers are warned and nothing can be matched |
| KGR-011 Single match endpoint | server: /match checks its inputs…; agent tools: kgear_match… |
| KGR-012 Recommend endpoint | server: every speaker × count × application type recommends the same (756 cases); /recommend checks the count; agent tools: kgear_recommend… |
| KGR-013 Project calculation endpoint and input cleaning | server: POST /project cleans its input the app's way |
| KGR-014 Candidate options per speaker group | server: the same projects (52); the API gives the golden answer for every project case |
| KGR-015 Minimum total amplifiers | server: the same projects (52, exhaustive search) + API |
| KGR-016 Greedy fallback | server: the same projects (two cases above 500,000 combinations) + API |
| KGR-017 Packing channels into amp units | server: the same projects (spill across units, shared units) + API; browser: build zones… (Amplifier Rack) |
| KGR-018 Result: zones, summary, shopping list | server: the same projects + API; browser: build zones… (tiles, zone breakdown, shopping list) |
| KGR-019 Zone and speaker editing | browser: build zones, calculate… (defaults, add/remove zone and rows, grouped speaker list, edits clear the result) |
| KGR-020 Calculate | browser: build zones, calculate… (disabled until a row is complete); 70V speakers are warned… (no-match message) |
| KGR-021 Results display | browser: build zones, calculate… (desktop + phone) |
| KGR-022 CSV export | server: CSV export text (exact text, quoting); browser: build zones… (download name and content) |
| KGR-023 Save, Save As, New, Load, Delete | server: save, update, list (newest first), delete; checks the name and id like the app; browser: save, save as, load, new and delete projects |
| KGR-024 Projects are private | server: each person sees and changes only their own projects |
| KGR-025 Sign up (replaced: no self sign-up, D-07) | server: needs a login and KGEAR access… (the app's auth routes are 404) |
| KGR-026 Sign in, sign out (replaced: ProTech OS login) | server: needs a login and KGEAR access (401 signed out) |
| KGR-027 Forgot / reset password (replaced: ProTech OS login) | server: needs a login… (the app's auth routes are 404) |
| KGR-028 Two roles (replaced: ProTech OS roles) | server: needs a login and KGEAR access; saving needs edit; agent tools need the kgear:read scope and a user with KGEAR access; browser: technicians calculate but cannot save; virtual assistants have no KGEAR |
| KGR-029 Default admin (dropped, A-KGR-01) | — (nothing seeded) |
| KGR-030 User management (replaced: ProTech OS user admin) | server: needs a login… (`/api/kgear/admin/users` is 404); ProTech OS user admin has its own tests |
| KGR-031 Welcome and reset emails (not ported: their flows are replaced) | — |
| KGR-032 Health check (replaced: `/api/health`) | server: health check |
| KGR-033 CORS and start-up tables (replaced) | server: cross-site writes are refused; the migration runs in every test run |

## One speaker & amp calculator (plan 5.11)

KGEAR is now the KGEAR side of the one **Speaker & amp calculator** page (`/calculator/kgear`, Origin | KGEAR switch in the page title; the sidebar and home grid have one entry under Design tools). The engine, endpoints and saved-project rules are unchanged (KGR-001..033 still pass). New here, with the IDs shared with Origin (full table in [origin-calculator.md](origin-calculator.md#one-speaker--amp-calculator-plan-511)):

- DES-001/002: the switch shows only the engines the person can open; KGEAR keeps its own module key and levels (technicians: edit, virtual assistants: none). `/kgear` and `/m/kgear` redirect.
- DES-003/004: before the first save the builder shows "No job yet · Pick job" (or the job from `?job=<id>`), and the new design is attached to it right after saving; a saved design shows "Job: name · customer" with Change for its owner; the Load list shows each project's job (`job` and `core_project_id` on `GET /api/kgear/projects`); "Save As" keeps the job. A technician (KGEAR edit) can attach their own design; bot tokens cannot.
- DES-005: the page's own "Project Builder" title is now a section heading under "Speaker & amp calculator".
- DES-006: `?design=<id>` opens a saved project (from the job hub's "Attached to this job").

Tests: `tests/server/design-links.test.ts`, `tests/e2e/calculator.spec.ts`; `tests/e2e/kgear.spec.ts` now opens KGEAR through the calculator card and the switch (navigation change, intended).
