# Origin Calculator — feature list

Repo `protechaudiovideo/protech-origin-calculator` @ 6dd6ad9 · Replit app "Origin Calculator" (replId 19351701-4649-48ef-9821-bbd0dee3e3c7) · Template B
Status: draft for Ben's review (Phase 0)

Source basis: Replit current code. The engine (`calculator.ts`), every API route, the Project Builder, Database and Settings pages were compared with the GitHub snapshot and are the same. The only code differences are secrets/defaults that were scrubbed in the GitHub copy (see `phase0/diff-origin-calculator.md`). Paths below are relative to the repo root; `api/` means `artifacts/api-server/src/` and `web/` means `artifacts/speaker-calc/src/`.

## Summary

A web calculator that takes a list of zones, each with Origin Acoustics speakers (quantity, Lo-Z or 70V Hi-Z, tap or wattage), and picks the cheapest rack of Origin ProA amplifiers that can drive them, with a channel-by-channel map, utilization, Dante swap options and a branded PDF. Anyone can use the calculator without an account; signed-in users save, duplicate and share projects; admins edit the speaker/amp catalog and manage users and role permissions. It is used by ProTech when designing and quoting distributed audio with Origin speakers and ProA amps.

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/` | `web/App.tsx:45` | Redirect: signed-in users to `/dashboard`, guests to `/project-builder`. |
| `/project-builder` | `web/pages/project-builder.tsx` | Zone/speaker form (left, 7/12) and "System Rack" result panel (right, 5/12, sticky): amp cards, power gauge, details, channel table, Dante/optimal swap buttons, PDF download, save/load/share buttons. |
| `/dashboard` | `web/pages/dashboard.tsx` | Saved project cards (zones, speakers, last modified) with open, duplicate, delete; "+" new project. Guests are sent to `/project-builder`. |
| `/database` | `web/pages/database.tsx` | Two tabs: Speakers (table/cards, search, expand for details) and Amplifiers. Admin add/edit/delete. Route only exists for users with the `database` permission. |
| `/analytics` | `web/pages/analytics.tsx` | Admin stats: users, projects, projects this month, top 10 speakers, top 5 amps, last 10 updated projects. Needs `analytics` permission. |
| `/settings` | `web/pages/settings.tsx` | User Management: account list, create account with role, change a user's password, delete account; Role Permissions toggles per role. Needs `user_management` permission. |
| `/shared/:token` | `web/pages/shared-project.tsx` | Public read-only view of a shared project: owner, last updated, zones, and a freshly recalculated rack. |
| `/login`, `/signup`, `/forgot-password`, `/reset-password` | `web/pages/*.tsx` | Email/password auth screens. |
| `/setup` | `web/pages/setup.tsx` | One-time creation of the first Super Admin (disabled once one exists). |
| `/admin-reset` | `web/pages/admin-reset.tsx` | Password reset using a server secret (break-glass). |
| any other | `web/pages/not-found.tsx` | 404. |
| Layout | `web/components/layout.tsx` | Dark Origin-branded left sidebar (collapsible, mobile drawer), nav filtered by permission, user name and role badge, sign out. |

## Data

| Table | What it holds | Notes |
| --- | --- | --- |
| `speaker_specs` | 134 Origin speakers/subs: name, series, category, power (raw + watts), impedance (raw + ohms), Lo-Z/Hi-Z flags, Hi-Z taps (JSON list of wattage + voltage), sub flag, sensitivity, response, mounting fields, notes | Catalog; admin editable. Seeded from `api/data/speakers_seed.json` only when empty. |
| `amplifier_specs` | 20 ProA amps: model, series, form factor, Lo-Z/Hi-Z channel counts, Dante flag, Dante base model, price, W/ch at 2/4/8 ohm and Hi-Z, BTL W at 4/8 ohm and 70/100V, misc specs | Catalog + prices; admin editable. Seeded from `api/data/amps_seed.json`. |
| `users` | email (unique), first/last name, bcrypt hash, role text, optional username | Roles: superadmin, admin, dealer, manager, designer, engineer. |
| `role_permissions` | role (unique) → JSON list of permission keys | Seeded from `api/data/perms_seed.json`. |
| `saved_configs` | project name, config JSON (zones + last result), owner user id, share token (unique, nullable) | Cascade delete with user. |
| `password_reset_tokens` | email, SHA-256 of token, expiry, used flag ("true"/"false" text) | |
| `datasheets` | uploaded file name, type, status | Metadata only; file bytes are not stored. |
| `session` | express-session rows | Created by connect-pg-simple. |
| `conversations`, `messages` | Replit OpenAI chat template tables | Schema files exist but are not exported from `lib/db/src/schema/index.ts`; unused. |

Files used at runtime: speaker datasheet PDFs in `attached_assets/` (27 usable PDFs, served by `/api/speakers/datasheet/:filename`). Product source files: `attached_assets/Origin_Speaker_Calculator_Updated_(6)_…xlsx` (master spreadsheet), `data/Origin_Amplifinder_Lookup_AppStyle.csv` (Origin Amplifinder guide table, 77 rows, not used by live code).

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| Resend (via Replit connector) | Welcome email, password reset email | `REPLIT_CONNECTORS_HOSTNAME`, `REPL_IDENTITY`, `WEB_REPL_RENEWAL` (connector supplies API key + from address) | Resend with ProTech's own key in Vercel; ProTech OS login likely replaces these app-level emails. |
| Postgres | All data, sessions | `DATABASE_URL` | Neon, module schema `origin`. |
| Sessions | Cookie sessions, 30 days | `SESSION_SECRET` | ProTech OS login. |
| Break-glass reset | `/api/auth/admin-reset` | `ADMIN_RESET_SECRET` | ProTech OS admin tools. |
| Seed admin script | `scripts/src/seed-admin.ts` | `SEED_ADMIN_PASSWORD` (GitHub copy only; Replit copy hardcodes a password) | Drop. |
| Reset link base URL | `REPLIT_DEV_DOMAIN`, `REPLIT_DOMAINS` | | ProTech OS base URL setting. |
| Replit file system | Datasheet PDFs in `attached_assets/`, CSV in `data/`, `REPL_HOME` path | `REPL_HOME` | Vercel Blob (private) for PDFs. |
| OpenAI (Replit AI integration) | Library packages only (`lib/integrations-openai-ai-*`); not called by any route or page | `AI_INTEGRATIONS_OPENAI_API_KEY`, `AI_INTEGRATIONS_OPENAI_BASE_URL` | Nothing to port. |
| Excel (xlsx) | Offline import scripts only (`scripts/src/import-from-xlsx.ts`, `scripts/import-*.ts`) | | One-time catalog import; ongoing edits via Database page. |
| jsPDF (browser) | Rack PDF | | Same library in the module. |

## Features

### Calculation engine — inputs and defaults

#### ORG-001 Project calculation endpoint
- **What:** `POST /api/calculate/project` takes `zones[{name, speakerGroups[{speakerId, quantity, impedanceMode, tapWattage, loZWattage, longWireRun}]}]`, `requireDante`, `optimizeFor` ("price" default, or "consolidation") and returns the amplifier rack, total amps, total cost and per-zone status. Open to guests.
- **Why:** Core purpose of the app (replit.md "Calculator Engine"; CALCULATOR_RULES.md §15).
- **Where:** `api/routes/calculator.ts:58-81`, `api/lib/calculator.ts:395-411`.
- **Proof:** Same-data comparison: run a fixed set of projects against old and new on a copy of the production catalog; JSON must match.

#### ORG-002 Request validation
- **What:** 400 if no zones, a zone lacks a name or speakerGroups array, or a group lacks speakerId, numeric quantity or impedanceMode. `optimizeFor` anything other than "consolidation" becomes "price"; `requireDante` only true when exactly `true`.
- **Why:** Inferred: guard the engine from malformed input.
- **Where:** `api/routes/calculator.ts:58-77`.
- **Proof:** Server test with each bad payload.

#### ORG-003 Missing speakers are skipped silently
- **What:** A speaker group whose speakerId is not in the catalog is dropped with no error or warning.
- **Why:** CALCULATOR_RULES.md §16.3.
- **Where:** `api/lib/calculator.ts:425-426`.
- **Proof:** Server test: unknown id gives the same result as leaving it out.

#### ORG-004 Lo-Z groups with quantity 0 are skipped
- **What:** Lo-Z groups with quantity ≤ 0 create no demand. (Hi-Z groups with 0 are not skipped.)
- **Why:** CALCULATOR_RULES.md §16.1.
- **Where:** `api/lib/calculator.ts:434`.
- **Proof:** Server test.

#### ORG-005 Default speaker power and impedance
- **What:** A speaker with no power rating is treated as 60 W; with no impedance as 8 Ω.
- **Why:** CALCULATOR_RULES.md §14, §16.4.
- **Where:** `api/lib/calculator.ts:274-277, 428-432`.
- **Proof:** Same-data comparison including a catalog speaker with nulls.

#### ORG-006 Lo-Z wattage override per group
- **What:** For Lo-Z groups the user can type a wattage (`loZWattage`); when > 0 it replaces the speaker's rated power for all load maths. The form pre-fills it with the speaker's power and caps the input at that value.
- **Why:** Inferred: lets the designer plan to a lower drive level than the speaker's maximum. Not in CALCULATOR_RULES.md.
- **Where:** `api/lib/calculator.ts:274-276, 428-431`; form `web/pages/project-builder.tsx:1262-1265, 1340-1350`.
- **Proof:** Same-data comparison with and without override.

#### ORG-007 Hi-Z tap default 25 W
- **What:** Hi-Z groups use the chosen tap wattage; if none, 25 W.
- **Why:** CALCULATOR_RULES.md §3.2, §16.5.
- **Where:** `api/lib/calculator.ts:280, 556`.
- **Proof:** CALCULATOR_RULES Test B (4× PC60, no tap → ProA125.1, $914).

### Calculation engine — impedance and power rules

#### ORG-008 Lo-Z speakers per channel limit (impedance floor)
- **What:** Max speakers in parallel on one Lo-Z channel = floor(speaker Ω ÷ 4), clamped to 1–8 (≤4 Ω → 1, 8 Ω → 2, 16 Ω → 4, ≥32 Ω → 8).
- **Why:** Keep the parallel load at or above 4 Ω (CALCULATOR_RULES.md §4).
- **Where:** `api/lib/calculator.ts:94-98`.
- **Proof:** Unit test table; same-data comparison.

#### ORG-009 Long wire run (100 ft+) raises the floor to 8 Ω
- **What:** A per-group "100ft+" toggle makes the floor 8 Ω, so max speakers per channel = floor(Ω ÷ 8) (8 Ω → 1, 16 Ω → 2, 32 Ω → 4). Tooltip: "Wire run over 100ft (8Ω min)".
- **Why:** Inferred: long runs add cable resistance, so the designer keeps a higher load. Not in CALCULATOR_RULES.md.
- **Where:** `api/lib/calculator.ts:94-98, 329`; toggle `web/pages/project-builder.tsx:1351-1365`.
- **Proof:** Same-data comparison with the flag on and off.

#### ORG-010 Parallel load impedance
- **What:** Load Ω = speaker Ω ÷ speakers on the channel (1 speaker = speaker Ω). The last, partly filled channel gets its own load Ω.
- **Why:** CALCULATOR_RULES.md §3.1, §4.
- **Where:** `api/lib/calculator.ts:88-92, 565-569`.
- **Proof:** Unit test.

#### ORG-011 Lo-Z power lookup by load
- **What:** Load ≥ 8 Ω uses the amp's 8 Ω W/ch; 2–8 Ω uses the 4 Ω rating (the 2 Ω rating is never used for watts); < 2 Ω gives 0 W (not viable).
- **Why:** CALCULATOR_RULES.md §13.1.
- **Where:** `api/lib/amplifiers.ts:35-45`.
- **Proof:** Unit test.

#### ORG-012 Hi-Z (70V) power lookup
- **What:** Hi-Z output watts = amp's Hi-Z W/ch if set (1RU: 125/250 W), else its BTL 70 V rating (2RU: 1000/1200 W). 100 V is stored but never selected.
- **Why:** 2RU amps do 70 V only bridged (CALCULATOR_RULES.md §3.2, §13.2).
- **Where:** `api/lib/amplifiers.ts:47-50`.
- **Proof:** Unit test.

#### ORG-013 BTL power lookup
- **What:** Bridged Lo-Z: load ≥ 8 Ω → BTL 8 Ω W; ≥ 4 Ω → BTL 4 Ω W; < 4 Ω → 0. Only amps with a BTL 4 Ω or 8 Ω rating have BTL (ProA1000/1200).
- **Why:** CALCULATOR_RULES.md §6.2-6.3, §13.3.
- **Where:** `api/lib/amplifiers.ts:52-57, 86-87`.
- **Proof:** Unit test.

#### ORG-014 Impedance stability check
- **What:** Each amp's minimum Ω comes from its ratings (has 2 Ω → 2; else has 4 Ω → 4; else 8). Load ≥ min = valid; ≥ 0.75 × min = warning (still allowed, "design caution" note); below = rejected.
- **Why:** CALCULATOR_RULES.md §7.
- **Where:** `api/lib/amplifiers.ts:64-74, 89-91`; caution note `api/lib/calculator.ts:1544`.
- **Proof:** Unit test.

#### ORG-015 Channel load
- **What:** Lo-Z channel load = speakers on the channel × speaker watts (or override). Hi-Z output load = speakers × tap watts.
- **Why:** RMS-based matching (CALCULATOR_RULES.md §3).
- **Where:** `api/lib/calculator.ts:554-559`.
- **Proof:** Same-data comparison.

#### ORG-016 85% utilization ceiling
- **What:** No amp/mode is chosen if a channel would run above 85% of its rating: distribution rejects it, zone fitting rejects it, and single-demand selection sorts > 85% last.
- **Why:** Headroom; "hard ceiling for selection" (CALCULATOR_RULES.md §5.1). Notion 08 also asks for headroom above summed load (https://app.notion.com/p/41bef63881a681a0be56c2066c7b494d).
- **Where:** `api/lib/calculator.ts:225-246, 294, 344, 588-607, 663`.
- **Proof:** Same-data comparison with a load just over 85%.

### Calculation engine — distribution and selection

#### ORG-017 Hi-Z speakers-per-output optimization
- **What:** For a Hi-Z group, try every speakers-per-output from 1 up to (biggest amp 70 V watts ÷ tap), capped at quantity. For each, find amps with ≥ 2 channels, enough watts and ≤ 85%, cost = price × units (units = outputs ÷ (channels/2)). Pick the cheapest; ties go to the larger number per output.
- **Why:** CALCULATOR_RULES.md §11 (worked example: 4× 60 W taps → ProA250.2 $1,774).
- **Where:** `api/lib/calculator.ts:279-323`.
- **Proof:** CALCULATOR_RULES Test A.

#### ORG-018 Hi-Z always uses a bridged pair
- **What:** Each Hi-Z output takes two adjacent channels (1+2, 3+4…), so channels needed = outputs × 2.
- **Why:** CALCULATOR_RULES.md §3.2, §8.1.
- **Where:** `api/lib/calculator.ts:312-313, 499-507`.
- **Proof:** Server test of channel numbers.

#### ORG-019 Lo-Z speakers-per-channel optimization
- **What:** Try 1…max per channel (ORG-008/009, capped at quantity). For each, keep amps that are stable, have enough watts and ≤ 85%; cost = price × ceil(channels ÷ amp channels). Pick the cheapest (ties go to more per channel).
- **Why:** CALCULATOR_RULES.md §12.
- **Where:** `api/lib/calculator.ts:329-391`.
- **Proof:** Same-data comparison.

#### ORG-020 BTL fallback for big Lo-Z loads
- **What:** If no normal channel works at any speakers-per-channel, use BTL with one speaker per bridged pair (2 channels per speaker), if any amp's BTL rating covers the speaker.
- **Why:** CALCULATOR_RULES.md §6.1, §12.5.
- **Where:** `api/lib/calculator.ts:365-380`.
- **Proof:** Same-data comparison with a 300 W+ sub.

#### ORG-021 Dante filter
- **What:** With `requireDante` true only Dante amps are considered; with false only non-Dante amps. The Project Builder and shared view always send false.
- **Why:** CALCULATOR_RULES.md §2.3.
- **Where:** `api/lib/calculator.ts:140, 420, 722, 1079`; `web/pages/project-builder.tsx:553`.
- **Proof:** Server test.

#### ORG-022 "Not available in Dante" warning
- **What:** When Dante is required and nothing Dante fits but a non-Dante amp would, the result carries "A suitable amplifier exists but is not available in a Dante variant".
- **Why:** CALCULATOR_RULES.md §2.3, Test E.
- **Where:** `api/lib/calculator.ts:203-221, 737-745, 262-264`.
- **Proof:** Server test (Test E).

#### ORG-023 Single-demand amp ranking (price mode)
- **What:** Sort viable amps: ≤ 85% first, non-BTL first, lower total cost, fewer units, lower W/ch.
- **Why:** CALCULATOR_RULES.md §9.1.
- **Where:** `api/lib/calculator.ts:238-247`.
- **Proof:** Unit test.

#### ORG-024 Single-demand amp ranking (consolidation mode)
- **What:** ≤ 85% first, non-BTL first, fewer units, more channels, lower cost, lower W/ch.
- **Why:** CALCULATOR_RULES.md §9.2.
- **Where:** `api/lib/calculator.ts:227-236`.
- **Proof:** Unit test.

#### ORG-025 Mixed normal + BTL on one amp
- **What:** When fitting a whole zone onto one amp, each Lo-Z demand tries normal mode first, then BTL on that amp; Hi-Z and BTL demands use pairs. The amp fits if total channels ≤ its channels and pairs ≤ channels ÷ 2.
- **Why:** Avoid upgrading to a bigger amp when one bridged pair would do (CALCULATOR_RULES.md §6.5 example: 2× LSH60 + 10BP sub on ProA1000.2).
- **Where:** `api/lib/calculator.ts:618-700`.
- **Proof:** Same-data comparison with the §6.5 example.

#### ORG-026 Whole-zone amp choice
- **What:** For a zone, list every amp that can take all its demands (ORG-025). Price mode: cheapest single amp, then fewer channels. Consolidation: most channels, then cheapest.
- **Why:** Zone integrity (CALCULATOR_RULES.md §10.1).
- **Where:** `api/lib/calculator.ts:713-763`.
- **Proof:** Same-data comparison.

#### ORG-027 Zone processing order
- **What:** Zones are handled highest per-channel watts first, then most channels.
- **Why:** Most demanding zones get first pick (CALCULATOR_RULES.md §10.2).
- **Where:** `api/lib/calculator.ts:778-785`.
- **Proof:** Same-data comparison with zone order shuffled.

#### ORG-028 Reuse spare channels on amps already chosen
- **What:** Before buying a new amp, a zone is placed on an existing amp that can hold all its demands. Price mode prefers the fullest such amp.
- **Why:** CALCULATOR_RULES.md §10.1 step 1.
- **Where:** `api/lib/calculator.ts:805-863`.
- **Proof:** Same-data comparison.

#### ORG-029 Zone split fallback chain
- **What:** If no one amp fits a zone: (1) pick modes per demand (may switch to BTL), retry one amp; (2) split into Lo-Z group and Hi-Z/BTL group, one amp each; (3) per demand, buy as many units of the best amp as needed; (4) if nothing works mark the demand failed "No amplifier can meet the power/impedance requirements".
- **Why:** CALCULATOR_RULES.md §10.1 steps 2-4, §16.2.
- **Where:** `api/lib/calculator.ts:864-957`.
- **Proof:** Same-data comparison with a zone too big for one amp.

#### ORG-030 Channel allocation on an amp
- **What:** Bridged outputs take the first free odd/even pair; single Lo-Z outputs take the first free channel whose pair is not bridged. The last output of a group carries the remainder.
- **Why:** CALCULATOR_RULES.md §8.
- **Where:** `api/lib/calculator.ts:489-586`.
- **Proof:** Server test of `channelNumber` values.

#### ORG-031 Consolidation pass (merge amps)
- **What:** Repeatedly: if all of amp A's loads fit on amp B, remove A. Otherwise, if a single amp can take both and costs less than $200 more than A + B, replace both with it. Never makes a zone span more amps.
- **Why:** Fewer boxes, less rack space, simpler wiring when the premium is small (CALCULATOR_RULES.md §10.3).
- **Where:** `api/lib/calculator.ts:14, 969-1076`.
- **Proof:** Same-data comparison with two small zones.

#### ORG-032 Downsize pass
- **What:** For each amp with unused channels, switch to the smallest (then cheapest) same-Dante-class amp that still has enough channels and can serve every load; recompute watts and utilization.
- **Why:** CALCULATOR_RULES.md §10.4.
- **Where:** `api/lib/calculator.ts:1079-1114`.
- **Proof:** Same-data comparison.

#### ORG-033 Dual strategy for multi-zone projects
- **What:** In price mode with 2+ zones, run both price and consolidation and return the cheaper total (price wins ties). Single zone runs only the requested mode.
- **Why:** Consolidation is sometimes cheaper (CALCULATOR_RULES.md §9.3, §16.7-8).
- **Where:** `api/lib/calculator.ts:395-411`.
- **Proof:** Same-data comparison.

#### ORG-034 Amps without price
- **What:** An amp with no price sorts as infinite cost; the project total is null (not shown) if any chosen amp has no price.
- **Why:** CALCULATOR_RULES.md §16.6.
- **Where:** `api/lib/calculator.ts:302, 752, 1434-1436`.
- **Proof:** Server test with a price removed.

### Calculation engine — results

#### ORG-035 Rack result per physical amp
- **What:** One rack entry per unit (quantity 1): name, Dante flag, channels, channel assignments (zone, speaker, count, mode, BTL, load W, amp W, util %, speaker Ω, load Ω), overall utilization (sum load ÷ sum capacity of used channels, 1 decimal), status, cost, Dante warning.
- **Why:** CALCULATOR_RULES.md §15.2.
- **Where:** `api/lib/calculator.ts:1214-1365`.
- **Proof:** Same-data comparison.

#### ORG-036 Amp status thresholds (engine)
- **What:** Utilization ≥ 90 risk, ≥ 85 high, ≥ 80 aboveTarget, ≥ 30 optimal, else oversized. Same scale for each zone speaker group (averaged over its channels) and for check-matching.
- **Why:** Code is the live rule. CALCULATOR_RULES.md §5 describes a different scale (see Open questions).
- **Where:** `api/lib/calculator.ts:1226-1231, 1407-1412, 1489-1494`; gauge `web/components/ui/power-gauge.tsx:14-26`.
- **Proof:** Unit test at 29.9/30/79.9/80/85/90.

#### ORG-037 Zone status
- **What:** Zone = error if any group failed or is "risk"; warning if any is "oversized"; else optimal.
- **Why:** Inferred: quick per-zone health flag.
- **Where:** `api/lib/calculator.ts:1423-1425`.
- **Proof:** Server test.

#### ORG-038 Calculation breakdown
- **What:** Per amp: system type ("70V", "Low-Z", "BTL" or "Mixed (…)"), zones served, speaker summary by mode, capacity per mode, channels used/available.
- **Why:** Shows the designer how the amp is loaded (replit.md "detailed amplifier card results").
- **Where:** `api/lib/calculator.ts:1233-1284`.
- **Proof:** Same-data comparison.

#### ORG-039 Dante variant pairing
- **What:** For a non-Dante amp, find the Dante model whose `danteBaseModel` is this amp (and vice versa) and return its name and price.
- **Why:** Lets the user swap to Dante on the card (CALCULATOR_RULES.md §2.3: "D" suffix, +$268).
- **Where:** `api/lib/calculator.ts:1286-1298`.
- **Proof:** Server test.

#### ORG-040 Dante alternative for amps with no Dante model
- **What:** For .4 models (no Dante version), compute the cheapest mix of up to two Dante models (with prices) that covers the same outputs at ≤ 85%, by channel count. Returns replacements and total cost.
- **Why:** .4 models have no Dante variant (CALCULATOR_RULES.md §2.3).
- **Where:** `api/lib/calculator.ts:1116-1212, 1293`.
- **Proof:** Same-data comparison with an 8-channel result.

#### ORG-041 Optimal alternative for "above target" amps
- **What:** When an amp is 80–85% ("aboveTarget"), suggest the cheapest other same-Dante-class amp with enough channels where every channel stays under 80%; return its price, utilization and per-channel watts.
- **Why:** Inferred: offer more headroom for a known price premium.
- **Where:** `api/lib/calculator.ts:1300-1346`.
- **Proof:** Same-data comparison.

#### ORG-042 Find-amplifier endpoint
- **What:** `POST /api/calculate/find-amplifier` runs one speaker group as a one-zone price project and returns the rack (trimmed fields). Not used by the UI.
- **Why:** Inferred: API helper.
- **Where:** `api/routes/calculator.ts:6-29`, `api/lib/calculator.ts:1441-1451`.
- **Proof:** Server test.

#### ORG-043 Check-matching endpoint
- **What:** `POST /api/calculate/check-matching` with speaker, amp, mode, tap: Hi-Z → max speakers per output = floor(70 V W ÷ tap); Lo-Z → speakers per channel by ORG-008, stability, utilization and status. Not used by the UI.
- **Why:** Inferred: API helper.
- **Where:** `api/routes/calculator.ts:32-56`, `api/lib/calculator.ts:1453-1565`.
- **Proof:** Server test.

### Catalog

#### ORG-044 Speaker list for the builder
- **What:** `GET /api/speakers` returns id, name, category (= series, else category), power, Lo-Z/Hi-Z flags and taps. Cached 10 s in memory.
- **Why:** Feeds the speaker picker (replit.md "in-memory caching").
- **Where:** `api/routes/speakers.ts:11-28`, `api/lib/speakers.ts:139-155, 267-287`.
- **Proof:** Server test.

#### ORG-045 Speaker spec popover and datasheet link
- **What:** An info button next to each chosen speaker opens a popover with full specs (`GET /api/speakers/:id/specs`) and a "datasheet" link when a matching PDF is found.
- **Why:** replit.md "Speaker Datasheets" permission description.
- **Where:** `web/components/speaker-specs-popover.tsx`, `api/routes/speakers.ts:44-92`.
- **Proof:** Browser test.

#### ORG-046 Datasheet matching and serving
- **What:** Datasheet PDFs in `attached_assets` (excluding names starting `0_`) are matched to a speaker by name tokens (+2 each) and series tokens (+1); score ≥ 2 wins. `GET /api/speakers/datasheet/:filename` serves the PDF, rejecting `..` and non-.pdf names.
- **Why:** Inferred: link Origin spec sheets without a manual mapping.
- **Where:** `api/lib/datasheetMapping.ts`, `api/routes/speakers.ts:30-42`.
- **Proof:** Server test on the copied PDF set.

#### ORG-047 Amplifier list
- **What:** `GET /api/amplifiers` returns id, name, Dante flag, form factor, series. Cached 10 s.
- **Why:** OpenAPI `listAmplifiers`.
- **Where:** `api/routes/amplifiers.ts`, `api/lib/amplifiers.ts:124-137`.
- **Proof:** Server test.

#### ORG-048 Precomputed speaker→amp pairings
- **What:** Each speaker carries Lo-Z and Hi-Z pairing lists (amps with enough watts and max speakers). Computed but not returned by any route.
- **Why:** Inferred: earlier design; kept in the data model.
- **Where:** `api/lib/speakers.ts:187-265`.
- **Proof:** None needed unless kept (see Open questions).

#### ORG-049 Database page: browse and search
- **What:** Speakers tab (model, series, category, power, impedance, Lo-Z, Hi-Z, sub; counts of speakers/subs; search by name/series/category; expand for sensitivity, response, taps, notes). Amplifiers tab (model, series, form factor, channels, Dante, price, 8 Ω/4 Ω W; count of Dante; search; expand for all power ratings). Mobile shows cards.
- **Why:** replit.md "Database".
- **Where:** `web/pages/database.tsx`, `GET /api/specs/speakers`, `GET /api/specs/amplifiers` (`api/routes/speakerSpecs.ts:10`, `api/routes/ampSpecs.ts:9`).
- **Proof:** Browser test.

#### ORG-050 Admin edit of speakers
- **What:** Admin/superadmin add, edit and delete speakers, including Hi-Z taps (70 V/100 V, sorted high to low, blank taps dropped). Server requires a name; clears the speaker cache.
- **Why:** replit.md "API Access Policy".
- **Where:** `api/routes/speakerSpecs.ts:15-88`; form `web/pages/database.tsx:533-700`.
- **Proof:** Server test (admin 201/200, dealer 403, guest 401) and browser test.

#### ORG-051 Admin edit of amplifiers
- **What:** Admin/superadmin add, edit, delete amps. The form edits model, series, form factor, channels, Dante, price, 4/8 Ω and Hi-Z ratings; the API also accepts 2 Ω, BTL and Dante base model fields.
- **Why:** replit.md "API Access Policy". Prices drive the cost optimization.
- **Where:** `api/routes/ampSpecs.ts:14-177`; form `web/pages/database.tsx:1018-1100`.
- **Proof:** Server test (role matrix).

#### ORG-052 Admin check reads the live role
- **What:** Admin-only routes re-read the user's role from the database on every call, so a demoted or deleted admin loses access at once.
- **Why:** replit.md "Admin authorization checks the account's current database role".
- **Where:** `api/middlewares/auth.ts:52-73`.
- **Proof:** Server test (`scripts/verify-catalog-access.ts` covers this today).

#### ORG-053 Catalog seed on empty database
- **What:** At startup, if `speaker_specs` is empty, insert the seed speakers, amps and role permissions. Server still starts if seeding fails.
- **Why:** Catalog comes from the master spreadsheet (CALCULATOR_RULES.md §1).
- **Where:** `api/index.ts:18-29`, `api/lib/seedData.ts`.
- **Proof:** Server test on an empty DB.

#### ORG-054 Datasheet upload records
- **What:** Admin can POST up to 20 files (PDF/PNG/JPEG/WebP, 20 MB each) to `/api/datasheets/upload`; only a metadata row is stored. `GET /api/datasheets` lists rows (public); `DELETE /api/datasheets/:id` (admin).
- **Why:** Inferred: placeholder for datasheet extraction (pdf-parse is a dependency). No UI uses it.
- **Where:** `api/routes/datasheets.ts`.
- **Proof:** Server test, or drop (see Open questions).

### Projects

#### ORG-055 Project Builder form
- **What:** Zones with an editable name; per zone, speaker groups with search-all picker or series→model picker, quantity (1–500), Lo-Z/Hi-Z toggle (disabled when the speaker lacks that mode; auto-set when it supports only one), tap picker (Hi-Z), watts + 100ft+ toggle (Lo-Z), specs popover, remove. Add zone, duplicate zone ("(Copy)"), remove zone, add speakers. Default first zone "Main Area" with 2 speakers.
- **Why:** replit.md "Project Builder".
- **Where:** `web/pages/project-builder.tsx:488-850, 1219-1444`.
- **Proof:** Browser test.

#### ORG-056 Generate amplifier rack
- **What:** "Generate Amplifier Rack" posts the form (drops empty groups and zones) and shows the rack. Error text on failure. Swaps reset on each run.
- **Why:** Core flow.
- **Where:** `web/pages/project-builder.tsx:545-578`.
- **Proof:** Browser test.

#### ORG-057 Rack panel display
- **What:** Header with amp count and total price; red "Unassigned Speakers" box for failed groups; per amp: name, unit n of N, price, status badge, Dante warning, power gauge, Details box, channel table (Ch, zone/speaker, mode badge, impedance "8Ω ea → 4Ω load" or 70V, load/cap W, util % colored > 95 red, > 85 orange, else green), bridged second channels shown as "Bridged with CHn (Hi-Z pair/BTL pair)".
- **Why:** replit.md "detailed amplifier card results".
- **Where:** `web/pages/project-builder.tsx:852-1210`.
- **Proof:** Browser screenshot comparison.

#### ORG-058 Dante swap toggle
- **What:** A "Dante" chip on each card swaps the shown amp to its Dante variant (or Dante replacement set) and updates the card price, amp count and rack total. Toggle back to revert.
- **Why:** Builder always calculates non-Dante; Dante is a per-amp choice (CALCULATOR_RULES.md §2.3).
- **Where:** `web/pages/project-builder.tsx:879-910, 955-975`.
- **Proof:** Browser test.

#### ORG-059 Optimal alternative swap
- **What:** "↑ Use <amp>" button on above-target amps swaps to the suggested amp (badge shows optimal, gauge and channel caps update, green note with price difference); "↓ Revert" undoes it.
- **Why:** Offer headroom option (ORG-041).
- **Where:** `web/pages/project-builder.tsx:1005-1040, 1162-1166`.
- **Proof:** Browser test.

#### ORG-060 PDF export
- **What:** "Download PDF" makes a branded A4 PDF: Origin logo header, project name, date, system summary, unassigned speakers, each amp with utilization bar, details, channel table (continues across pages), zone breakdown, page footers. File name `<project>_rack.pdf` or `speaker_rack_design.pdf`. PDF labels use > 95 Risk, > 85 High, ≥ 60 Optimal, ≥ 30 Safe, else Oversized.
- **Why:** replit.md "PDF export via jsPDF for downloading branded rack design documents".
- **Where:** `web/lib/pdf-export.ts`, button `web/pages/project-builder.tsx:860-877`.
- **Proof:** Browser test: download and check text.

#### ORG-061 Save project (signed in)
- **What:** Save modal: new name, or pick an existing project to overwrite. Saves form values plus the last result. Guests see "Sign in to save projects".
- **Why:** replit.md "Login required to save projects".
- **Where:** `web/pages/project-builder.tsx:299-377, 580-598`; `POST /api/configs`, `PUT /api/configs/:id` (`api/routes/configs.ts:49-98`).
- **Proof:** Server test (owner scope) + browser test.

#### ORG-062 Load, duplicate, delete projects in the builder
- **What:** Folder button (with count badge) opens Load modal: list with zones/speakers/saved date; click to load; duplicate ("(Copy)"); delete with inline confirm.
- **Why:** replit.md "save and load configurations".
- **Where:** `web/pages/project-builder.tsx:379-486`; `GET /api/configs`, `POST /api/configs/:id/duplicate`, `DELETE /api/configs/:id`.
- **Proof:** Browser test.

#### ORG-063 Dashboard
- **What:** Lists the user's projects (newest first) with zone and speaker counts; Open (passes the project to the builder through sessionStorage key `loadConfig`), Duplicate, Delete with confirm; "+" new project.
- **Why:** replit.md "Dashboard".
- **Where:** `web/pages/dashboard.tsx`; builder pick-up `web/pages/project-builder.tsx:524-536`.
- **Proof:** Browser test.

#### ORG-064 Project summary counts
- **What:** The list API adds `zoneCount` and `speakerCount` (sum of quantities) to each project.
- **Why:** Dashboard cards.
- **Where:** `api/routes/configs.ts:9-47`.
- **Proof:** Server test.

#### ORG-065 Projects are private to their owner
- **What:** Every config read/update/duplicate/share/delete filters by the session user id; others get 404.
- **Why:** replit.md "Personal project mutations remain authenticated and owner-scoped".
- **Where:** `api/routes/configs.ts`, mounted after `requireAuth` in `api/routes/index.ts:28-30`.
- **Proof:** Server test with two users.

#### ORG-066 Share link
- **What:** When a saved project has a result, a share button creates (or reuses) a 32-hex token and copies `<origin>/shared/<token>` to the clipboard; once shared, copy-link and revoke buttons show.
- **Why:** replit.md "Share links can be revoked".
- **Where:** `api/routes/configs.ts:131-188`; `web/pages/project-builder.tsx:616-660, 701-745`.
- **Proof:** Server test + browser test.

#### ORG-067 Public shared project view
- **What:** `GET /api/shared/:token` (token ≥ 10 chars) returns name, config, owner name and dates. The page re-runs the calculation (price, non-Dante) and shows zones and the rack; "not found or revoked" message on 404.
- **Why:** replit.md "Shared Project View".
- **Where:** `api/routes/shared.ts`, `web/pages/shared-project.tsx`.
- **Proof:** Browser test as a guest.

### Accounts, roles and admin

#### ORG-068 Sign up
- **What:** First, last, email, password (≥ 6, confirm). Email lowercased and checked; duplicate email 409. New users are "dealer" and are signed in. Welcome email sent in the background.
- **Why:** replit.md "Email-based auth with signup".
- **Where:** `api/routes/auth.ts:12-75`, `web/pages/signup.tsx`.
- **Proof:** Server test (email faked).

#### ORG-069 Sign in / sign out / current user
- **What:** Login by email (lowercased) or legacy username; 30-day httpOnly cookie session stored in Postgres. `/auth/me` and login return the user and the role's permission list. Logout destroys the session.
- **Why:** replit.md "Session-based login".
- **Where:** `api/routes/auth.ts:77-165`, `api/app.ts:24-53`, `web/contexts/auth.tsx`.
- **Proof:** Server test.

#### ORG-070 Forgot / reset password
- **What:** Always answers "If an account… a reset link has been sent". For a real user: old tokens marked used, new random token stored as SHA-256, 1-hour expiry, email with link `<base>/reset-password?token=…`. Reset checks token exists, not used, not expired; sets new password (≥ 6); marks used.
- **Why:** replit.md "Password reset tokens are SHA-256 hashed".
- **Where:** `api/routes/auth.ts:167-257`, `api/lib/email.ts:447-489`, `web/pages/forgot-password.tsx`, `web/pages/reset-password.tsx`.
- **Proof:** Server test (email faked).

#### ORG-071 First Super Admin setup
- **What:** `/setup` checks `GET /auth/setup-status`; while no superadmin exists, `POST /auth/setup` creates one (or promotes an existing email) and signs in. Disabled once one exists.
- **Why:** Inferred: bootstrap without a seed script.
- **Where:** `api/routes/auth.ts:296-379`, `web/pages/setup.tsx`.
- **Proof:** Server test.

#### ORG-072 Break-glass admin password reset
- **What:** `POST /auth/admin-reset` with email, new password and `ADMIN_RESET_SECRET` sets any user's password; 503 if the secret is not set. Page `/admin-reset?email=`.
- **Why:** Inferred: recovery when email reset is unavailable.
- **Where:** `api/routes/auth.ts:259-294`, `web/pages/admin-reset.tsx`.
- **Proof:** Server test (or drop; see audit).

#### ORG-073 Roles and default permissions
- **What:** Six roles. Defaults: superadmin all 9 permissions; admin all but `database`; manager builder, save/load, PDF, sharing, datasheets, dashboard, analytics; dealer same minus analytics; engineer minus sharing and analytics; designer builder, save/load, datasheets, dashboard. Unknown roles get none.
- **Why:** replit.md "Authentication & Roles".
- **Where:** `lib/db/src/schema/users.ts:3-38`, `api/data/perms_seed.json`.
- **Proof:** Server test of `/auth/me` per role.

#### ORG-074 Role permission editor
- **What:** Settings → Role Permissions: pick a role, toggle each permission (saved at once). Super Admin cannot be changed. Server keeps only known permission keys, upserts the row and clears the 60-second permission cache.
- **Why:** replit.md "configurable permissions … toggle switches".
- **Where:** `api/routes/admin.ts:243-304`, `api/middlewares/auth.ts:14-41`, `web/pages/settings.tsx:149-256`.
- **Proof:** Server test + browser test.

#### ORG-075 Permission-gated menu and pages
- **What:** Sidebar shows Dashboard (`dashboard`), Project Builder (all), Database (`database`), Analytics (`analytics`), Settings (`user_management`). Routes `/database`, `/analytics`, `/settings` exist only with the permission; superadmin always passes. Other permissions (builder, save/load, PDF, sharing, datasheets) are not checked anywhere.
- **Why:** replit.md permissions list. Server-side checks are only for admin routes (see audit).
- **Where:** `web/components/layout.tsx:33-39, 92-96`, `web/App.tsx:57-65`, `web/contexts/auth.tsx:201-205`.
- **Proof:** Role test in browser and server.

#### ORG-076 User management
- **What:** Admin/superadmin list users (name, role badge, email, created), create a user with any role (unknown → dealer), change any user's password (≥ 6), delete a user with confirm (their projects are deleted too). The account `admin@admin.local` with role admin cannot be deleted.
- **Why:** replit.md "user management require an authenticated Admin or Superadmin".
- **Where:** `api/routes/admin.ts:126-241`, `web/pages/settings.tsx:258-703`.
- **Proof:** Server test + browser test.

#### ORG-077 Analytics
- **Status:** Removed (Ben, Dec 14 2026: cut list A7). Usage numbers for a one-company tool; the calculator, saved projects and Database page stay.
- **What:** Admin/superadmin see total users, total projects, projects created this month (server local time), top 10 speakers by quantity across saved projects, top 5 amps by count in saved results, and the 10 most recently updated projects with owner name and email.
- **Why:** replit.md "Analytics".
- **Where:** `api/routes/admin.ts:35-118`, `web/pages/analytics.tsx`.
- **Proof:** Server test on fixed data.

#### ORG-078 Welcome email
- **What:** Dark Origin-styled welcome email via Resend after sign-up; failures only logged.
- **Why:** replit.md "Welcome and reset emails sent via Resend".
- **Where:** `api/lib/email.ts:413-445`.
- **Proof:** Server test with fake mailer.

### Platform

#### ORG-079 Security headers and CORS
- **What:** Helmet (CSP and COEP off), no x-powered-by, CORS reflects any origin with credentials, trust proxy, JSON 500 handler.
- **Why:** replit.md "App Setup".
- **Where:** `api/app.ts`.
- **Proof:** Server test of headers.

#### ORG-080 Health check
- **What:** `GET /api/healthz` → `{status:"ok"}`.
- **Why:** Replit deployment health.
- **Where:** `api/routes/health.ts`.
- **Proof:** Server test.

#### ORG-081 Catalog import and test scripts (offline)
- **What:** `import-xlsx` loads speakers/amps from the master spreadsheet; `scripts/import-speakers.ts`, `scripts/import-amplifiers.ts`, `scripts/verify-import.ts` (older CSV/XLSX importers); `stress-test` runs hundreds of generated projects through the engine and checks rules; `test:catalog-access` checks role access on a dev server; `seed-admin` creates a superadmin.
- **Why:** replit.md "XLSX Data Import", "Access Verification".
- **Where:** `scripts/src/*.ts`, `scripts/*.ts`, `artifacts/api-server/scripts/verify-catalog-access.ts`.
- **Proof:** Reuse the stress-test cases as same-data comparison inputs; port the access test as role tests.

#### ORG-082 Amplifinder guide lookup (not wired)
- **What:** Code that reads `data/Origin_Amplifinder_Lookup_AppStyle.csv` (Origin's published Amplifinder table: recommended amp per speaker count bucket 1…52) and matches a speaker by series, model, family or suffix. Nothing imports it.
- **Why:** Attached prompt files show it was meant to check recommendations against Origin's guide. Inferred.
- **Where:** `api/lib/amplifinder.ts`.
- **Proof:** None unless Ben wants it (Open questions).

## MCP tools

None. The app has no MCP endpoint.

## Open questions for Ben

1. Status scale: the engine and gauge use ≥ 90 risk / ≥ 85 high / ≥ 80 above target / ≥ 30 optimal; CALCULATOR_RULES.md §5 and the PDF use > 95 risk / > 85 high / ≥ 60 optimal / ≥ 30 safe. Which is correct? (Port keeps both as they are unless told.)
   - **Ben, 2026-12-09:** Use one load scale everywhere, so screen and PDF agree. We use the calculator's own cutoffs, which match how it picks amps (D-13).
2. Permissions `project_builder`, `save_load_projects`, `pdf_export`, `project_sharing`, `speaker_datasheets` are shown in Settings but never enforced. In ProTech OS should these become real per-role checks, or be dropped in favor of OS roles?
   - **Ben, 2026-12-09:** Drop the switches. ProTech OS roles decide who can open Origin (D-14).
3. `/database` needs the `database` permission, which only Super Admin has by default (not Admin), while replit.md says the Database page is open to everyone. Which is intended?
4. The Project Builder never sends `requireDante: true` or `optimizeFor: "consolidation"`; Dante is only a per-amp swap. Keep that, or expose the switches?
5. Shared links recalculate without the Lo-Z wattage override and the 100ft+ flag, so a shared rack can differ from the owner's. Fix in the new module?
6. Dead or unfinished pieces: datasheet upload (stores no file), Amplifinder lookup, speaker pairings, OpenAI libraries, `conversations`/`messages` tables, find-amplifier and check-matching endpoints. Port or drop?
7. In ProTech OS, do outside dealers still sign up (self sign-up as "dealer")? Plan §2 has only 4–5 internal users.
   - **Ben, 2026-12-09:** No. ProTech OS login replaces self sign-up, so no outside dealer accounts (D-07).
8. Delete protection targets role "admin" + `admin@admin.local`, but the seed script creates that account as "superadmin", so it is not actually protected. Which account should be protected?

## ProTech OS status

Module key `origin` (Project Manager edit, Technician view, Virtual Assistant none; admins manage). Native rebuild like Sign:
- Server: `server/origin/engine.ts` (the calculator, ported line for line), `server/origin/catalog.ts` (catalog load, start-up seed, datasheet matching), `server/origin/routes.ts` (API under `/api/origin`, public shared view under `/api/public/origin`), `server/origin/xlsx-import.ts` + `scripts/origin-import-xlsx.ts` (master-spreadsheet import). Seed data: `server/origin/data/*.json` (the app's 134 speakers and 20 amps).
- Database: Postgres schema `origin` (`shared/schema/origin.ts`, migration `0011_origin.sql`) with the app's table and column names: `speaker_specs`, `amplifier_specs`, `saved_configs` (owner is a ProTech OS user), `datasheets`. The catalog is seeded at start-up when empty (`ensureOriginCatalog`, next to the built-in roles in `server/index.ts` and `server/vercel.ts`).
- Client: `client/src/pages/origin/*` at `/calculator/origin` (Dashboard), `/calculator/origin/project-builder`, `/calculator/origin/database` (the Analytics page was removed, cut list A7) (the Origin side of the one "Speaker & amp calculator", see below; the old `/origin/...` addresses redirect there), and the public `/origin/shared/<token>` (unchanged, so links already sent keep working). Section tabs replace the app's sidebar. The pages are the app's own files; the dark Origin palette is mapped onto ProTech OS theme tokens (`origin.css`), so they follow light and dark mode.
- Rules document: `docs/origin/CALCULATOR_RULES.md` (the app's, with §5 changed to the D-13 scale).
- Engine proof: `tests/server/fixtures/origin/golden.json` holds 138 projects (the §17 rule cases, edge cases and 120 seeded random projects with Lo-Z overrides, 100ft+ runs, Dante and consolidation) plus find-amplifier and check-matching inputs, each with the output of the **app's own engine code**, run unchanged against its own seed catalog in Postgres. The port reproduces all of them exactly.

### Changed to fit ProTech OS

| Area | In ProTech OS |
| --- | --- |
| ORG-068 sign-up, ORG-069 sign-in, ORG-070 password reset, ORG-071 first Super Admin setup, ORG-072 break-glass reset, ORG-078 welcome email | Replaced by ProTech OS login (D-07: no self sign-up, no dealer accounts). No Origin emails remain, so nothing goes through Resend; A-ORG-19 (unescaped name in emails) is moot. |
| ORG-073 roles, ORG-074 role permission editor, ORG-075 gated menu, ORG-076 user management | Replaced by ProTech OS roles and admin (D-14). view = calculator, specs, datasheets, PDF, own projects read-only; edit = also save, overwrite, duplicate, delete, share (the app's normal user); manage = also the Database page, catalog edits and datasheet uploads (and Analytics until it was removed, cut list A7) (the app's Admin and Super Admin, incl. the Database page only Super Admin had). Checked on the server per request (ORG-052 holds: a changed level applies at once). |
| Guests | The app's calculator was open to guests. In ProTech OS it needs a login with Origin access; only the shared-project view is public. |
| ORG-067 shared view | Public page `/origin/shared/<token>` outside the shell. It recalculates through the share link (`POST /api/public/origin/shared/:token/calculate`, rate limited) because the calculator API needs a login. A-ORG-11: it sends the builder's fields (Lo-Z wattage, 100ft+) and reads the saved text values as numbers, so it shows the owner's rack (the app dropped those fields, and with typed quantities its calculate call was refused and no rack showed). |
| ORG-079 security headers / CORS, ORG-080 health | ProTech OS same-origin API, its headers and `/api/health` (A-ORG-05). |
| ORG-044, ORG-047 caches | No in-memory cache: the catalog is read once per request (A-ORG-14, A-ORG-15), so Database edits apply at once. |
| ORG-046 datasheets | The PDFs live in private file storage as `files` rows (module `origin`, entity `datasheet`, the Replit file names); the same fuzzy name matching picks one (A-ORG-16 not picked). Phase 6 copies the 27 PDFs from `attached_assets` (they are not in the snapshot), e.g. with `POST /api/files?module=origin&entity=datasheet`. |
| ORG-053 seed | Speakers and amplifiers are seeded independently, under an advisory lock (A-ORG-20). The role-permission seed is dropped (D-14). |
| ORG-060 PDF | Same jsPDF document and Origin logo. Labels and colours use the D-13 scale. A-ORG-12: the PDF, the header count and the total all use the rack as swapped on the cards (Dante and optimal swaps). |
| ORG-036, ORG-057 status scale | D-13: one scale everywhere (≥ 90 Risk, ≥ 85 High, ≥ 80 Above Target, ≥ 30 Optimal, else Oversized). The gauge's "Low" became "Oversized"; channel utilisation colours (builder > 95 / > 85, shared page ≥ 70 / ≥ 40) follow the same scale. |
| ORG-004 (A-ORG-09) | Groups with quantity ≤ 0 are skipped in Hi-Z too (the app bought an empty ProA125.1). |
| A-ORG-10 | Demands are keyed by zone position + group position: two zones with the same name stay separate, and the same speaker twice in a zone reports each group. Results for every other project are unchanged (golden test). |
| ORG-077 analytics | Removed (Ben, Dec 14 2026: cut list A7): the page, its tab and `GET /api/origin/admin/analytics` are gone. |
| ORG-081 scripts | `import-xlsx` ported (`scripts/origin-import-xlsx.ts`; tested with a generated workbook). The stress test became the golden same-data test. `seed-admin` and `test:catalog-access` are replaced by ProTech OS login and the role tests. |
| ORG-063 open from Dashboard | Same sessionStorage hand-off; the load effect runs after the zone list is set up (as first ported, only the first zone of an opened project showed). |
| Amplifier with an existing model | 409 "An amplifier with this model already exists" instead of the app's 500. |
| Left out (Q6 default: unreachable code) | `api/lib/amplifinder.ts` (ORG-082, nothing imports it) and the Amplifinder CSV; speaker→amp pairings (ORG-048, computed but never returned); `countAvailableSlots`, `getBtlWattsHiZ`, `requirePermission`, the `debugMode` argument; the `conversations` / `messages` schema files and the OpenAI integration packages (no route uses them, so the module makes no OpenAI call and needs no key); `pdf-parse`; the older CSV importers `scripts/import-speakers.ts`, `scripts/import-amplifiers.ts`, `scripts/verify-import.ts` (superseded by `import-xlsx`); `mockup-sandbox`. |
| Kept although the UI never calls them (Q6 default: reachable) | `POST /calculate/find-amplifier`, `POST /calculate/check-matching`, datasheet upload records (`/datasheets*`, metadata only as in the app). |

### Feature → test map

Server: `tests/server/origin-engine.test.ts` ("engine") and `tests/server/origin.test.ts` ("api"). Browser: `tests/e2e/origin.spec.ts` ("browser", desktop and phone).

| Feature | Test |
| --- | --- |
| ORG-001 Project calculation endpoint | engine: same-data comparison (138 golden projects); api: returns the original engine result through the API |
| ORG-002 Request validation | api: rejects malformed requests with the app messages; anything but "consolidation" is price mode… |
| ORG-003 Missing speakers skipped | engine: unknown speakers and Lo-Z quantity 0 are skipped; golden "Unknown speaker skipped" |
| ORG-004 Lo-Z quantity 0 skipped | engine: unknown speakers and Lo-Z quantity 0…; A-ORG-09 (Hi-Z too) |
| ORG-005 Default power / impedance | engine: same-data comparison (70V speakers with no impedance, e.g. 10BP-IG-70V) |
| ORG-006 Lo-Z wattage override | engine: golden "Lo-Z wattage override" and random cases; browser: speaker specs popover and Lo-Z controls |
| ORG-007 Hi-Z tap default 25 W | engine: Test B |
| ORG-008 Speakers per channel | engine: speakers per Lo-Z channel… |
| ORG-009 100ft+ long wire run | engine: speakers per Lo-Z channel… (100ft+); golden "Long wire run"; browser: Lo-Z controls |
| ORG-010 Parallel load impedance | engine: parallel load impedance |
| ORG-011 Lo-Z power lookup | engine: power lookups by load |
| ORG-012 Hi-Z power lookup | engine: power lookups by load |
| ORG-013 BTL power lookup | engine: power lookups by load |
| ORG-014 Impedance stability | engine: impedance stability… |
| ORG-015 Channel load | engine: same-data comparison |
| ORG-016 85% ceiling | engine: same-data comparison; price and consolidation ranking |
| ORG-017 Hi-Z speakers per output | engine: Test A |
| ORG-018 Hi-Z bridged pair | engine: Test A (channels 1 and 3) |
| ORG-019 Lo-Z speakers per channel | engine: same-data comparison |
| ORG-020 BTL fallback | engine: same-data comparison (25 racks with BTL) |
| ORG-021 Dante filter | engine: Dante filter…; api: requireDante only when exactly true |
| ORG-022 Dante warning | engine: Test E |
| ORG-023 Price ranking | engine: price and consolidation ranking |
| ORG-024 Consolidation ranking | engine: price and consolidation ranking; golden "Consolidation mode" |
| ORG-025 Mixed normal + BTL | engine: §6.5 |
| ORG-026 Whole-zone amp choice | engine: Test D |
| ORG-027 Zone order | engine: same-data comparison (multi-zone random cases) |
| ORG-028 Reuse spare channels | engine: golden "Two small zones consolidate" and random cases |
| ORG-029 Zone split fallback | engine: golden "100 speakers one zone", "No amp can drive 2000W" |
| ORG-030 Channel allocation | engine: Test A, §6.5 (channel numbers) |
| ORG-031 Consolidation pass | engine: same-data comparison |
| ORG-032 Downsize pass | engine: same-data comparison |
| ORG-033 Dual strategy | engine: same-data comparison (multi-zone price cases) |
| ORG-034 Amps without price | engine: an amp with no price makes the project total null |
| ORG-035 Rack result per amp | engine: same-data comparison |
| ORG-036 Status thresholds | engine: D-13 one load scale; browser: above-target rack… |
| ORG-037 Zone status | engine: same-data comparison (error, warning and optimal zones) |
| ORG-038 Calculation breakdown | engine: Test D (Mixed); same-data comparison |
| ORG-039 Dante variant pairing | engine: Dante filter… and Dante pairing |
| ORG-040 Dante alternative for .4 | engine: .4 models get a Dante replacement set |
| ORG-041 Optimal alternative | engine: above-target amps offer an optimal alternative; browser: above-target rack… |
| ORG-042 Find-amplifier | engine: find-amplifier gives the original racks; api: find-amplifier and check-matching |
| ORG-043 Check-matching | engine: check-matching gives the original answers; api: find-amplifier and check-matching |
| ORG-044 Speaker list | api: lists speakers with the picker fields |
| ORG-045 Specs popover | api: speaker specs with a datasheet link…; browser: speaker specs popover |
| ORG-046 Datasheet matching and serving | api: speaker specs with a datasheet link…; matches datasheets by name and series tokens |
| ORG-047 Amplifier list | api: lists amplifiers |
| ORG-048 Pairings | Left out (dead code, Q6) |
| ORG-049 Database browse and search | browser: Database page: browse, search, add, edit and delete |
| ORG-050 Speaker edits | api: admin adds, edits and deletes speakers…; browser: Database page… |
| ORG-051 Amplifier edits | api: admin edits amplifier prices…; admin adds and deletes amplifiers |
| ORG-052 Live role check | api: a lowered per-user level takes effect on the next request |
| ORG-053 Catalog seed | api: seeds 134 speakers and 20 amplifiers once…; fills amplifiers even when speakers already exist |
| ORG-054 Datasheet upload records | api: stores metadata for each uploaded file; lists and deletes |
| ORG-055 Builder form | browser: build, generate, swap, PDF, save, share… (zones, picker, modes, taps); Lo-Z controls |
| ORG-056 Generate rack | browser: build, generate… |
| ORG-057 Rack panel | browser: build, generate…; above-target rack… |
| ORG-058 Dante swap | browser: build, generate, swap… |
| ORG-059 Optimal swap | browser: above-target rack offers the optimal amp… |
| ORG-060 PDF export | browser: build… (file name, PDF content); above-target rack… (swapped amp and price in the PDF, no "Safe") |
| ORG-061 Save | api: saves, lists newest first…; browser: build… (save) |
| ORG-062 Load, duplicate, delete | api: saves, lists, updates, duplicates and deletes; browser: build… (dashboard open loads the project) |
| ORG-063 Dashboard | browser: build… (dashboard duplicate, delete, open) |
| ORG-064 Summary counts | api: saves, lists newest first with counts; the shared rack… (text quantities joined, as in the app) |
| ORG-065 Private projects | api: projects are private to their owner; a view-level user can list own projects but not change them |
| ORG-066 Share link | api: share link: 32-hex token…; browser: build… (share, copy, revoke) |
| ORG-067 Public shared view | api: share link…; the shared rack is calculated with the owner's wattage override…; browser: build… (opened with no account, then revoked) |
| ORG-068–072 Accounts | Replaced by ProTech OS login (D-07); api: needs a login |
| ORG-073–076 Roles, permissions, users | Replaced by ProTech OS roles (D-14); api: access by ProTech OS role (6 tests); browser: Lo-Z controls (technician), Analytics is gone… (VA has no Origin) |
| ORG-077 Analytics (removed: cut list A7) | api: the analytics route is gone, even for manage; browser: Analytics is gone, even for manage… |
| ORG-078 Welcome email | Replaced (no sign-up, D-07) |
| ORG-079 Headers / CORS | Replaced by the ProTech OS platform (same-origin check in its platform tests) |
| ORG-080 Health check | Replaced by `/api/health` |
| ORG-081 Import and test scripts | api: parses the master spreadsheet columns…; replaces the catalog from an .xlsx file; engine: same-data comparison (in place of the stress test) |
| ORG-082 Amplifinder lookup | Left out (not wired, Q6) |

### Open questions: defaults used

- Q3 (Database page): as the app behaves — only the top tier (ProTech OS manage) sees the Database page; the catalog read APIs stay open to view.
- Q4 (Dante / consolidation switches): as is — the builder always sends price mode, no Dante; Dante stays a per-amp swap.
- Q5 (shared links): resolved by Ben's pick A-ORG-11 (D-20) — the shared view uses the builder's fields.
- Q6 (dead pieces): reachable endpoints kept, unreachable code left out (list above).
- Q8 (protected account): moot — ProTech OS user admin replaces it (A-ORG-07).

### Bugs in the app, ported as they are (for Ben)

- The saved-project speaker count joins the form's text values: a project with 2 and 4 speakers in two zones shows "00204 speakers" on the Dashboard and in the Load list (Analytics, removed by cut list A7, also counted each text quantity as 1).
- The PDF uses "⚠", "✓" and "✗", which jsPDF's built-in font cannot draw.
- CALCULATOR_RULES.md Test A describes a 2 + 2 split; the code gives 3 + 1 (same amp and price). Noted in the ProTech OS copy.
- Seed data: ProA1200.1 has no BTL 100 V value while the other 2RU amps do (A-ORG-20, data for Ben).
</content>
</invoke>

## One speaker & amp calculator (plan 5.11)

Plan §5.11: *"One speaker/amp calculator with a brand switch (Origin or KGEAR) that saves to the job."* Both engines run unchanged (`server/origin/engine.ts`, `server/kgear/engine.ts`; the golden same-data tests still pass); only the page around them, the menu and the job link changed. IDs `DES-xxx` are shared with [kgear-calculator.md](kgear-calculator.md). `S` = `tests/server/design-links.test.ts`, `B` = `tests/e2e/calculator.spec.ts` (desktop and phone).

| Route | File | What it shows |
| --- | --- | --- |
| `/calculator` | `client/src/pages/calculator/CalculatorApp.tsx` | Opens the engine used last in this browser, else the first one the person can open. With `?job=<id>` it goes straight to that engine's builder. |
| `/calculator/origin/...` | same + `client/src/pages/origin/*` | Origin's section tabs (Dashboard, Project builder, and Database for manage), then the page title "Speaker & amp calculator" with the **Origin \| KGEAR** switch, then the Origin page. |
| `/calculator/kgear` | same + `client/src/pages/kgear/calculator.tsx` | The page title with the switch, then KGEAR's Project builder. |
| `/origin`, `/origin/<section>`, `/kgear`, `/m/origin`, `/m/kgear` | `client/src/App.tsx` `calculatorRedirect` | Redirect to the same place on the new page, query kept (only for people with that engine). |

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| DES-001 | One page with an Origin \| KGEAR switch (segmented control in the page title); the engine used last is remembered per browser; old addresses redirect | "One calculator", Ben's two unrelated UIs | `CalculatorApp.tsx`, `App.tsx` | B "one calculator entry, the Origin \| KGEAR switch, and the old addresses redirect" |
| DES-002 | Each engine keeps its own permission (module keys `origin` and `kgear`, unchanged in `shared/modules.ts`): the switch offers only the engines the person can open, an engine they cannot open is "not found", and its API still answers 403. The sidebar (Design tools) and the home grid show one **Speaker & amp calculator** entry when either engine is open to the person | Keep the role rules (technician: Origin view, KGEAR edit) | `client/src/lib/module-nav.ts` `navModules`, `AppShell.tsx`, `main.tsx` | B "each engine keeps its permission…", B `shell.spec.ts` (modules per role, calculator merged) |
| DES-003 | A design is saved to a job: before the first save the builder shows "No job yet · Pick job" (Origin also in the Save dialog), opening the calculator with `?job=<id>` presets it, and the job is attached right after saving; a saved design shows "Job: name · customer" with Change. The saved-design lists (Origin Dashboard and Load, KGEAR Load) show each design's job (`job` on `GET /api/origin/configs` and `/api/kgear/projects`). KGEAR "Save As" of a linked design keeps its job | "Saves to the job"; designs were not tied to a customer or job | `client/src/components/design-job.tsx`, `project-builder.tsx`, `kgear/calculator.tsx`, `server/spine/links.ts` `jobRefs` | S "the owner of an Origin design…", B "a design is saved to a job and opens from the job hub" |
| DES-004 | Who may set a design's job (`PUT /api/jobs/links/origin\|kgear/:id`): its owner signed in with that calculator's "edit", plus admins and Customers managers as for every module (SPN-005). Others and bot tokens get 403. The job link's "Change" shows by the same rule | The designer attaches their own design | `server/spine/routes.ts` `canEditRecordLink` | S "the owner of an Origin design…", S "KGEAR: a technician (KGEAR edit) links their own design…" |
| DES-005 | Origin's inner UI uses the shared look: label-above 36 px fields with the input border (was the app's dense 13 px boxes with labels inside), shared buttons (Open, Save, Share, Add zone, Generate amplifier rack), the shared dialog for Save, cards with the theme border and radius, sentence-case section headings under the one page title. KGEAR already used the shared components; its old "Project Builder" page title became a section heading | Origin was the outlier (UI review) | `origin.css`, `project-builder.tsx`, `dashboard.tsx`, `database.tsx` (and `analytics.tsx` until cut list A7) | B `origin.spec.ts`, `kgear.spec.ts` (unchanged test ids) |
| DES-006 | From a job: the job hub's "Attached to this job" opens a design in the calculator (`?design=<id>` loads it; only the owner's own designs open, as before), and **Design speakers** on the job opens the calculator with the job chosen | Designs live with the job | `crm/job.tsx` `moduleHref`, `CalculatorApp.tsx` | B "a design is saved to a job and opens from the job hub" |

Tests changed on purpose: `tests/e2e/shell.spec.ts` (Origin and KGEAR count as one "calculator" entry in the grid and sidebar) and `tests/e2e/kgear.spec.ts` (opened from the calculator card, then the KGEAR switch; `/kgear` checked as a redirect). `tests/e2e/origin.spec.ts` is unchanged and now also proves the `/origin/...` redirects.
