# Project Intake Form — feature list

Repo `protechaudiovideo/protech-intake-form` @ 4504d1e · Replit app "Project Intake Form" (replId 4a156a62-3fd1-4456-9153-3abf8a390f19) · Template B
Status: **built in ProTech OS (Phase 3).** See "ProTech OS status" below for how each feature is kept and tested.

Source compared: the Replit app (last updated 2026-12-08 01:55 UTC) and the GitHub snapshot are identical in every hand-written file checked, so this list applies to both. See `phase0/diff-intake-form.md`.

## Summary

The app is branded **"elevate. — project intake, phase 01"**. It is a long site-walkthrough questionnaire: 15 sections, 189 questions, from project setup and access codes to construction details, network, account credentials and PM recon notes. A project manager fills it in during or after a site visit so every question is answered "before a quote, a plan, or a promise".

Important: **there is no submit step.** Nothing is sent to a server, nothing is emailed, no one is notified. Each "project" (one intake) is saved only in the browser's local storage on the device where it was typed. The person can print it or copy it as plain text. The API server only has a health check, and the database has no tables.

The plan (§2, §4) lists this app as a "public client/site intake". The code does not match that: the wording ("how do techs get into the house", "PM recon", "account credentials — handle with care") shows it is a staff tool. See Open questions 1–2.

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/` (every path; static hosting rewrites `/*` to `index.html`) | `artifacts/elevate-intake/src/App.tsx` | The whole app on one page. Left sidebar (280 px): "elevate." brand, "project intake — phase 01", active-project dropdown with **+ new / rename / delete**, progress % with bar, list of the 15 sections (number, title, answered/total), **export · print** and **copy as text** buttons. Main column (max 880 px): "phase 01" pill and project name, heading "the *intake*", lede line, then the current section (number, title, italic blurb, questions), then **← previous / next →**. Bottom-right "saved" flash. Modal dialogs for new / rename / delete. |
| (no project yet) | `App.tsx:381-386` | Empty state: "start a project", "create your first intake — name it after the client or the address", **+ new project**. |
| (phone, under 880 px) | `index.css:597-614` | Sidebar becomes a slide-in drawer opened by a fixed **menu** button at top right. |
| (print) | `index.css:588-595` | Print layout: sidebar, nav buttons, menu button and "saved" flash hidden; every section shown, one section per printed page. |
| — | `src/pages/not-found.tsx` | Template 404 page. Not used: the app has no router. |

## Data

There are **no database tables** (`lib/db/src/schema/index.ts` is the empty template; no migrations). All data is in the browser's `localStorage`:

| Key | What it holds | Notes |
| --- | --- | --- |
| `intake:projects:list` | Array of `{ id, name }` for every intake on this device, in creation order | Drives the project dropdown. Rewritten whenever the list changes (`App.tsx:135-137`). |
| `intake:project:<id>` | One intake: `{ id, name, createdAt (ms), answers }` | `answers` is a map of question id → `{ value?, values?, other?, notes? }`. `value` = text / textarea / select answer (select "Other" is stored as the literal `"Other"`); `values` = chosen chips of a multi question; `other` = the "other — specify" text; `notes` = per-question note. |
| `intake:current` | Id of the last active intake | Restored on load if it is still in the list; otherwise the first intake opens. |

Project ids look like `p_<epoch ms>_<5 random base-36 chars>` (`App.tsx:43-45`).

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS |
| --- | --- | --- | --- |
| Browser localStorage | The only data store | — | Server storage in the module's schema (Neon). Needs a decision and an import path for intakes that exist only on staff devices (Open questions 2). |
| Google Fonts | Instrument Serif, DM Sans, JetBrains Mono (`index.html:7-9`) | — | ProTech theme fonts (plan §1: layout kept, theme changes). |
| Replit static deploy | Serves the built SPA with `/*` → `/index.html` rewrite (`.replit-artifact/artifact.toml`) | `PORT`, `BASE_PATH` (build/dev only) | Vercel. |
| Express API server | Only `GET /api/healthz` | `PORT`, `LOG_LEVEL`, `NODE_ENV` | ProTech OS shell health check; nothing to port. |
| Postgres (provisioned, unused) | Nothing; `lib/db` throws if `DATABASE_URL` is missing but no code queries it | `DATABASE_URL` | `SRC_INTAKE_DATABASE_URL` will have no rows to copy. |
| Replit Vite plugins, "Canvas" mockup-sandbox artifact | Dev-only error overlay / cartographer / dev banner; design preview server on `/__mockup` | `REPL_ID` | Not needed. |

No email (Resend), SMS, Slack, OpenAI or MCP is used.

## Features

### Intake records ("projects")

#### INT-001 Create a new intake
- **What:** **+ new** (sidebar) or **+ new project** (empty state) opens a "new project" dialog asking for a name ("usually the client's last name or the property address"). Confirm creates an empty intake, adds it to the end of the dropdown, makes it active and opens section 01. A blank name becomes "untitled site".
- **Why:** One intake per site visit; the name is how the PM finds it later (dialog text, `App.tsx:447-451`).
- **Where:** `App.tsx:150-156` (`createProject`), `App.tsx:239-244` (`confirmModal`), `App.tsx:445-461`.
- **Proof:** Browser test: create with a name and with a blank name; check the dropdown and the stored record.

#### INT-002 Switch the active intake
- **What:** The "active project" dropdown lists every intake on this device. Choosing one loads it, jumps back to section 01 and closes all open note boxes. The choice is remembered across reloads; if the remembered intake is gone, the first one opens. With no intakes the dropdown shows "— no projects —".
- **Why:** Inferred: a PM may have several sites in progress on one tablet/laptop.
- **Where:** `App.tsx:71-85` (initial load), `App.tsx:95-107` (load on switch, `intake:current`), `App.tsx:281-298`.
- **Proof:** Browser test: two intakes, switch, reload, check the last one reopens on section 01.

#### INT-003 Rename an intake
- **What:** **rename** (disabled when nothing is active) opens a dialog pre-filled with the current name. A blank name is ignored (dialog closes, no change). The new name shows in the dropdown, the header and in copy-as-text.
- **Why:** Inferred: names are often set before the client/address is known.
- **Where:** `App.tsx:158-170`, `App.tsx:245-247`, `App.tsx:301-311`, `App.tsx:462-474`.
- **Proof:** Browser test: rename, reload, check dropdown and stored record.

#### INT-004 Delete an intake (with confirmation)
- **What:** **delete** opens "permanently remove "<name>"? this cannot be undone." Confirm removes the stored record and the list entry; if it was active, the first remaining intake opens (or the empty state).
- **Why:** Dialog wording, `App.tsx:478-480`. There is no undo or trash.
- **Where:** `App.tsx:172-179`, `App.tsx:248-249`, `App.tsx:312-321`, `App.tsx:475-482`.
- **Proof:** Browser test: delete active and non-active intakes.

#### INT-005 Dialog keyboard and click behavior
- **What:** In the new/rename dialogs Enter confirms. Escape or a click on the dark backdrop closes any dialog without changes. The name box is focused on open.
- **Why:** Inferred: quick entry on site.
- **Where:** `App.tsx:109-117`, `App.tsx:442-444`, `App.tsx:452-459`, `App.tsx:466-471`.
- **Proof:** Browser test.

### Saving

#### INT-006 Automatic save to this device
- **What:** Every change is saved automatically 400 ms after the last keystroke/click. A small "saved" tag shows bottom-right for 1.2 s. There is no save button. Data never leaves the browser.
- **Why:** Inferred: works offline on a job site and needs no login. README: "Project data is stored in the browser's local storage."
- **Where:** `App.tsx:119-132`, storage helpers `App.tsx:20-41`, indicator `App.tsx:440`, `index.css` `.save-indicator`.
- **Proof:** Browser test: type, wait, reload, value is still there. (In ProTech OS the storage moves to the server; the test becomes "value survives reload and shows on another device".)

#### INT-007 Storage errors are ignored silently
- **What:** If the browser refuses to read or write storage (private mode, quota full), the app keeps working without an error message; unreadable data counts as empty.
- **Why:** Inferred from the try/catch helpers.
- **Where:** `App.tsx:24-41`.
- **Proof:** Server/unit test on the storage layer: a failing write does not crash the page. (See audit A-INT-07: the "saved" tag still shows.)

#### INT-008 Nothing is submitted anywhere
- **What:** There is no submit button, no API call, no email, no notification and no database write. The only outputs are print and copy-as-text (INT-021, INT-022).
- **Why:** Code: the API has only `/api/healthz` (`artifacts/api-server/src/routes/index.ts`), the DB schema is empty, the client never calls `fetch`.
- **Proof:** Browser test with network logging: filling a whole intake makes no API requests. If ProTech OS adds server storage (decision needed), this proof changes to "only the module's own save endpoint is called".

### The questionnaire

#### INT-009 Fixed set of 15 sections and 189 questions
- **What:** Sections in this order: 01 project setup (13), 02 access & security (12), 03 schedule & site hours (15), 04 parking & equipment staging (9), 05 property & construction (23), 06 network infrastructure (17), 07 existing systems & devices (12), 08 construction permissions (9), 09 site logistics & etiquette (15), 10 equipment preferences & configuration (14), 11 account credentials (15), 12 communication & decision-making (9), 13 documentation & deliverables (6), 14 risks, allergies & special considerations (10), 15 PM recon & field notes (10). Each section has a title and a one-line italic blurb. Every question, with its id, label, type, choices and hint, is listed in the **Appendix** below; `src/sections.ts` is the source of truth.
- **Why:** Section blurb for equipment: "standardize the questions we always have to chase down later." Lede: "every question that needs an answer before a quote, a plan, or a promise." (`App.tsx:375-378`).
- **Where:** `artifacts/elevate-intake/src/sections.ts:17-312`.
- **Proof:** Server test: the ProTech OS question config matches the Appendix (same ids, labels, types, choices, order). Same-data comparison: a stored Replit intake JSON renders the same answers.

#### INT-010 Question numbering, hints and placeholders
- **What:** Each question shows a small code `<section id>.<NN>` (e.g. `access.04`), its label, an optional italic hint under the label, and an optional placeholder in the box.
- **Where:** `App.tsx:517-522`, `App.tsx:524-541`.
- **Proof:** Browser screenshot comparison.

#### INT-011 Text and long-text answers
- **What:** `text` questions are a one-line box; `textarea` questions are a resizable multi-line box. Free text; no length limit.
- **Where:** `App.tsx:524-541`.
- **Proof:** Browser test.

#### INT-012 Single-choice answers with "Other (specify)"
- **What:** `select` questions are a dropdown that starts on "—" (no answer), lists the fixed choices, and always ends with **Other (specify)**. Choosing Other shows an "other — specify" text box under it. Changing away from Other hides the box but keeps the typed text in storage.
- **Why:** Inferred: no list of choices covers every site.
- **Where:** `App.tsx:543-570`, `App.tsx:514`.
- **Proof:** Browser test: choose Other, type, switch away and back.

#### INT-013 Multi-choice chips with an always-visible "other" box
- **What:** `multi` questions show every choice as a chip; clicking toggles it on/off (order of clicks is kept). An "other — specify" text box is always shown under the chips.
- **Where:** `App.tsx:572-604`.
- **Proof:** Browser test.

#### INT-014 Per-question notes
- **What:** Under every question a "+ add notes" toggle opens a dashed note box ("any context, exceptions, or details to remember…"); the toggle then reads "− hide notes". Notes are saved even when the box is closed. Open/closed state is not saved and resets when switching intakes.
- **Why:** Inferred: fixed choices plus a free note for exceptions.
- **Where:** `App.tsx:606-618`, `App.tsx:253-260`, `App.tsx:105`.
- **Proof:** Browser test.

#### INT-015 No validation and no required fields
- **What:** Every question is optional. Phone, email, dates, times, codes and passwords are plain text with no format check.
- **Why:** Inferred: partial intakes are normal (section 15 has "Items flagged to verify in Phase 02").
- **Where:** `sections.ts` (all dates are `type: "text"`, e.g. lines 31-33, 62-63).
- **Proof:** Browser test: any value, including blank, is accepted and saved.

#### INT-016 Sensitive fields are ordinary text boxes
- **What:** Gate code, entry code/key location, alarm code, Wi-Fi password (asked twice: `network.wifi_password` and `credentials.cred_wifi_password`), Apple ID email, account logins, smart-lock codes and security system code are normal visible text inputs, saved unencrypted with everything else.
- **Why:** Section 11 blurb: "capture once, reference forever. (handle with care.)" (`sections.ts:231`).
- **Where:** `sections.ts:44-50`, `sections.ts:145`, `sections.ts:227-248`.
- **Proof:** Browser test that each field saves and prints. Access rules for these fields in ProTech OS need a decision (audit A-INT-01).

### Navigation and progress

#### INT-017 Section navigation
- **What:** One section is shown at a time. Clicking a section in the sidebar or **← previous / next →** shows that section, scrolls smoothly to the top and closes the phone drawer. Previous is disabled on section 01, next on section 15. Section position is not saved; it resets to 01 on reload or intake switch.
- **Where:** `App.tsx:262-266`, `App.tsx:333-350`, `App.tsx:419-434`, `index.css:267-271`.
- **Proof:** Browser test.

#### INT-018 Answered rule
- **What:** A question counts as answered when: (multi) at least one chip is on or the other box has non-space text; (text/textarea/select) the value is not empty and not "—", or the other box has text. Notes do not count. A select set to "Other" counts as answered even if the other box is empty.
- **Where:** `App.tsx:47-53`.
- **Proof:** Server/unit test of the rule with each case.

#### INT-019 Per-section and overall progress
- **What:** Each sidebar row shows `answered/total` for that section. Above the list, "progress · N%" = answered ÷ 189, rounded to a whole number, with a thin bar.
- **Where:** `App.tsx:55-62`, `App.tsx:181-191`, `App.tsx:326-331`, `App.tsx:344-346`.
- **Proof:** Unit test with a fixture intake; browser screenshot.

#### INT-020 Phone layout
- **What:** Under 880 px wide the sidebar is hidden off-screen and slides in from the left (max 320 px) when the fixed **menu** button is tapped; choosing a section closes it. Header and section titles shrink.
- **Where:** `index.css:597-614`, `App.tsx:270-275`.
- **Proof:** Browser test at phone width.

### Output

#### INT-021 Export by printing
- **What:** **export · print** opens the browser print dialog. The print layout hides the sidebar, buttons and "saved" tag, and prints every section (not just the current one), each starting on a new page, on a white background. Form controls print as they look on screen. Note boxes print only if they are open on screen (audit A-INT-04).
- **Why:** Inferred: a PDF/paper copy for the job file.
- **Where:** `App.tsx:353-355`, `index.css:588-595`.
- **Proof:** Browser test: print-emulation screenshot shows all 15 sections.

#### INT-022 Copy as plain text
- **What:** **copy as text** (disabled with no intake) puts the whole intake on the clipboard in this format: `elevate. — project intake`, `project: <name>`, blank line; then for each section `NN — SECTION TITLE IN CAPITALS`, blank line, and for every question two lines `  <label>` / `    <answer>` (+ `    notes: <notes>` when there are notes) and a blank line. Answers: unanswered = `—`; multi = chips joined by `, `, plus `other: <text>`, the two joined by ` · `; others = the value, or `other: <text>` if the value is empty. On success the "saved" tag flashes; failure is silent.
- **Why:** Inferred: paste into an email, Slack or D-Tools notes.
- **Where:** `App.tsx:193-232`, button `App.tsx:356-362`.
- **Proof:** Unit test: fixed intake → exact expected text. (Known bug A-INT-03: a select set to Other copies "Other" and drops the typed text.)

### Look and branding

#### INT-023 "elevate." branding and editorial style
- **What:** Browser tab title "elevate. — project intake". Brand word "elevate" with a bronze dot; serif headings (Instrument Serif), DM Sans body, JetBrains Mono for numbers; warm paper colors with a faint dotted texture; green accent, bronze highlights; all-lowercase headings and button labels.
- **Where:** `index.html:6-9`, `index.css:1-45`, `App.tsx:276-279`, `App.tsx:366-379`.
- **Proof:** Side-by-side screenshots (layout kept; colors/fonts follow the ProTech theme per plan §1 — see Open question 4 about the "elevate." name).

### Hosting and server

#### INT-024 Open access, no login
- **What:** Anyone with the URL can open the page and create intakes. Because data stays in that person's browser, nobody can see anyone else's intakes.
- **Why:** Inferred from the absence of any auth code.
- **Where:** `App.tsx` (no auth), `artifacts/api-server/src/app.ts`.
- **Proof:** Browser test: the page loads signed-out. In ProTech OS access must be set deliberately (Open question 1).

#### INT-025 Health check endpoint
- **What:** `GET /api/healthz` returns `{ "status": "ok" }`. The front end never calls it.
- **Where:** `artifacts/api-server/src/routes/health.ts:6-9`, `lib/api-spec/openapi.yaml`.
- **Proof:** Server test (covered by the ProTech OS shell health check).

## ProTech OS status

Server tests: `tests/server/intake.test.ts`. Browser tests: `tests/e2e/intake.spec.ts`, run at desktop and phone size. Side-by-side screenshots of the Replit app and ProTech OS are in `docs/parity/intake/`.

| ID | In ProTech OS | Test |
| --- | --- | --- |
| INT-001 | Same dialog and wording. A blank name becomes "untitled site". | S "creates, renames…"; B "create an intake…" |
| INT-002 | The list is shared by the team (on the server). The last intake you opened is remembered on your device. | B "…survive a reload on another device" |
| INT-003 | Same. A blank rename is ignored. | S "creates, renames…" |
| INT-004 | Same confirmation, and deletion is permanent. | S "creates, renames…" |
| INT-005 | Same: Enter confirms, Escape or a backdrop click closes. | B (dialogs used in every test) |
| INT-006 | Saves to the server 400 ms after the last change, per question. "saved" shows only after the server confirms (A-INT-06). Edits are flushed on switch, create or delete and when the page closes (A-INT-05). | S "saves per question…"; B "create an intake…" |
| INT-007 | Replaced: a failed save shows "not saved — retrying" and is retried. Nothing is lost silently. | (component) |
| INT-008 | Changed by D-04. Answers go to the module's own save endpoint, and nothing else is sent. | S |
| INT-009 | The question config is copied unchanged (`shared/intake/sections.ts`). | S "has the 15 sections and 189 questions…" |
| INT-010–014 | The same markup and class names are ported, so the layout and behaviour are unchanged. | B; screenshots |
| INT-015 | Still no required fields or format checks. | S "accepts any text and blanks…" |
| INT-016 | Codes and passwords are encrypted at rest and shown only with Intake edit (A-INT-01). They are switched off until `DATA_ENCRYPTION_KEY` is set. | S "codes and passwords…" |
| INT-017–019 | Same. | S "counts an answer…"; B "previous / next…" |
| INT-020 | Same drawer. It sits under the ProTech OS top bar. | B (phone project) |
| INT-021 | Same print layout. The ProTech OS shell is hidden, and notes print even when closed (A-INT-04). | (print CSS) |
| INT-022 | Same text format. "Other" keeps the typed text (A-INT-03), and the client's notes are included. "copied" or a failure message is shown (A-INT-08). | S "copies as text…" |
| INT-023 | The layout is kept, and colours and fonts follow the ProTech theme. The "elevate." wording is kept for now (attention list). | screenshots |
| INT-024 | Replaced: ProTech OS login with Intake access, checked on the server. | S "needs a login and Intake access" |
| INT-025 | Covered by the shell health check. | (platform) |
| D-15 | A client link fills in every section except PM recon. Staff notes stay hidden from the client, who gets their own note per question. The sender gets a notification. | S "the client link…"; B "a client fills in…" |

### Feature → test map

Server tests are in `tests/server/intake.test.ts`, browser tests in `tests/e2e/intake.spec.ts` (desktop and phone unless noted). Every feature has a passing test.

| Feature | Test |
| --- | --- |
| INT-001 Create | server: creates, renames, lists, deletes; browser: create an intake (desktop + phone) |
| INT-002 Switch intake | browser: create an intake (picks it on a second device) |
| INT-003 Rename | server: creates, renames…; browser: dialogs, rename, delete… |
| INT-004 Delete with confirmation | server: creates, renames… deletes; browser: dialogs, rename, delete… |
| INT-005 Dialog keyboard and click | browser: dialogs… (focus, Enter, Escape, backdrop) |
| INT-006 Automatic save | server: saves per question; browser: create an intake (survives another device) |
| INT-007 Storage errors (changed: A-INT-07) | browser: dialogs… failed saves (shows "not saved — retrying", then saves) |
| INT-008 Nothing submitted (changed: saved in ProTech OS, A-INT-02) | server: creates…, saves per question |
| INT-009 15 sections, 189 questions | server: has the 15 sections and 189 questions |
| INT-010 Numbering, hints, placeholders | browser: dialogs… (hint and placeholder) |
| INT-011 Text and long text | server: accepts any text and blanks; browser: create an intake |
| INT-012 Single choice with Other | browser: create an intake (Other → typed text kept) |
| INT-013 Multi-choice chips and other box | browser: dialogs… (toggle on/off, other box) |
| INT-014 Per-question notes | browser: create an intake; client link (staff notes hidden) |
| INT-015 No validation | server: accepts any text and blanks |
| INT-016 Sensitive fields (changed: encrypted, A-INT-01) | server: codes and passwords (2 tests); browser: codes and passwords save and come back |
| INT-017 Section navigation | browser: codes and passwords… previous / next |
| INT-018 Answered rule | server: counts an answer the same way; browser: create an intake (3/13) |
| INT-019 Progress | server: counts an answer…; browser: create an intake (3/13) |
| INT-020 Phone layout | browser: create an intake and client link, run on a phone |
| INT-021 Print | browser: dialogs… (print shows every section) |
| INT-022 Copy as text | server: copies as text in the Replit format |
| INT-023 Branding | side-by-side screenshots `docs/parity/intake/` (ProTech colours, open question 4) |
| INT-024 Open access (replaced by login and the client link) | server: needs a login and Intake access; client link tests; browser: client link |
| INT-025 Health check | browser: dialogs… (`/api/health`) |

## MCP tools

None.

## Open questions for Ben

1. **Public or staff?** The plan says the intake form "stays public" and calls it a "public client/site intake". The app is clearly a staff walkthrough form ("How do techs get into the house?", alarm and smart-lock codes, Wi-Fi and account passwords, "PM recon", "first impressions / gut read", "quote considerations / pricing notes"). Should ProTech OS put it behind login (e.g. Admin + Project Manager), or is there a separate client-facing form you meant? Making this version public with server storage would expose client credentials and internal pricing notes.
   - **Ben, 2026-12-09:** Intakes must be saved to a secure ProTech OS database, not only the browser (D-04). Both staff and clients fill it in; clients through a link (D-15).
2. **Where are the existing intakes?** They exist only in the browsers of whoever filled them in. The Replit database is empty, so the Phase 6 data copy will find nothing. Is the app used today, on which devices, and do you want those intakes moved (this needs a one-time export/import from each device), or can ProTech OS start empty?
   - **Ben, 2026-12-09:** Nothing to recover. The form has not been used yet (D-15).
3. **Link to CRM records?** Today an intake is a free-standing record with typed client name/address/phone/email. Should the ProTech OS version attach each intake to a customer/property/project (plan §3 says everything hangs off the customer), or stay free-standing for now to avoid unrequested features?
4. **"elevate." name:** keep the "elevate. — project intake, phase 01" wording in ProTech OS, or rename to ProTech? (Colors/fonts change to the ProTech theme either way.)
5. **Duplicate questions:** Wi-Fi password is asked in section 06 and section 11; lead paint in sections 05 and 14; shoes-off in two questions in section 09. Keep both copies for parity (default), or merge?
6. **"Phase 02":** section 15 has "Items flagged to verify in Phase 02". Is there a phase 02 form/process that should exist, or is this just a reminder list?

## Appendix: every question (from `src/sections.ts`)

Every `select` also offers "—" (blank) first and "Other (specify)" last, which reveals an "other — specify" box. Every `multi` also has an always-visible "other — specify" box. Every question also has a "+ add notes" box.

#### 01 — project setup (`setup`, 13 questions)

Section blurb: "the basics — who, where, when, what kind of work."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| setup.01 | `project_name` | Project name / nickname | text |  | placeholder: e.g. "<client> residence — <town>" (sample site name) |
| setup.02 | `site_address` | Full site address | textarea |  |  |
| setup.03 | `client_names` | Client name(s) | text |  |  |
| setup.04 | `client_phone` | Primary phone | text |  |  |
| setup.05 | `client_email` | Primary email | text |  |  |
| setup.06 | `project_type` | Project type | select | New construction / Major renovation / Retrofit / existing build / Add-on / phase expansion / Service / upgrade |  |
| setup.07 | `property_type` | Property type | select | Single-family detached / Townhouse / row home / Condo / apartment / Multi-unit building / Commercial / mixed-use / Outdoor / pool house only |  |
| setup.08 | `scope_breadth` | Scope breadth | multi | Single room / Multiple rooms / Whole home / Outdoor zones / Network / structured wiring / Surveillance / access control / Lighting control / Shades / motorization |  |
| setup.09 | `site_visit_date` | Site walkthrough date | text |  | hint: when you completed this intake |
| setup.10 | `target_start` | Target start date | text |  |  |
| setup.11 | `target_complete` | Target completion date | text |  |  |
| setup.12 | `hard_deadline` | Hard deadline driver | select | Move-in date / Closing / sale of home / Specific event (party, holiday, family visit) / Coordinated with other trades / No hard deadline |  |
| setup.13 | `budget_range` | Discussed budget range | select | Under $10k / $10k–$25k / $25k–$50k / $50k–$100k / $100k–$250k / $250k+ / Not yet discussed / Open / no cap stated |  |

#### 02 — access & security (`access`, 12 questions)

Section blurb: "how do we get in, how do we lock up, and who controls the alarm."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| access.01 | `gated_community` | Is this a gated community? | select | No / Yes — gate code / Yes — guard / call-in list / Yes — fob / transponder |  |
| access.02 | `gate_code` | Gate / community code or guard procedure | text |  | hint: leave blank if N/A |
| access.03 | `entry_method` | How do techs get into the house? | select | Lockbox with key / Smart lock keypad code / Physical key handoff / Client must let us in (call ahead) / Building doorman / concierge / Garage code |  |
| access.04 | `entry_code` | Entry code / key location / specific instructions | textarea |  |  |
| access.05 | `access_contact_primary` | Primary access contact (name + phone) | text |  |  |
| access.06 | `access_contact_backup` | Backup access contact (name + phone) | text |  |  |
| access.07 | `alarm_system` | Alarm system on site? | select | No alarm / Yes — disarmed during work hours / Yes — we have the code / Yes — client disarms remotely / Yes — monitored, must call before triggering |  |
| access.08 | `alarm_code` | Alarm code or disarm procedure | text |  |  |
| access.09 | `cameras_recording` | Are security cameras recording the work area? | select | No cameras / Yes — client aware and OK with it / Yes — should disclose to crew / Yes — request privacy mode during work / Unknown — verify on site |  |
| access.10 | `front_door_policy` | Front door policy while working | select | Keep locked at all times / May stay unlocked during work / Lock when no one is in the entry area / Use side / service entrance only |  |
| access.11 | `lockup_duties` | End-of-day lockup duties | multi | Lock all exterior doors / Set / re-arm alarm / Turn off interior lights / Adjust thermostat / Close garage / Confirm pets are contained / Send photo confirmation to client |  |
| access.12 | `thermostat_adjust` | Thermostat adjustment required at arrival / departure? | select | No — leave alone / Yes — adjust on arrival, restore on leave / Yes — specific schedule (see notes) |  |

#### 03 — schedule & site hours (`schedule`, 15 questions)

Section blurb: "when we can be there, who else is there, and how long we can stay."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| schedule.01 | `earliest_start` | Earliest daily start time | text |  | hint: e.g. 8:00 am |
| schedule.02 | `latest_end` | Latest daily end time | text |  |  |
| schedule.03 | `days_allowed` | Days of the week allowed | multi | Monday / Tuesday / Wednesday / Thursday / Friday / Saturday / Sunday |  |
| schedule.04 | `quiet_hours` | Quiet hours / noise restrictions | select | None / Before 9am / after 5pm / Specific hours (see notes) / HOA-imposed quiet hours / Neighbor sensitivity (see notes) |  |
| schedule.05 | `estimated_days` | Estimated total work days | select | Half day / 1 day / 2–3 days / 4–7 days / 1–2 weeks / 2–4 weeks / Multi-month phased |  |
| schedule.06 | `client_present` | Client presence pattern | select | Always present during work / Present some of the time / Rarely / never present / Travels — coordinate remotely / Only at start / end of day |  |
| schedule.07 | `tools_overnight` | Can we leave tools on site overnight? | select | Yes — designated area / Yes — anywhere in work area / No — must remove daily / Only locked in van outside |  |
| schedule.08 | `workstation_overnight` | Can we leave workstations / open walls overnight? | select | Yes — no restoration needed / Yes — but must cover / drape / No — must restore each evening / Depends on the room |  |
| schedule.09 | `other_trades` | Other trades on site simultaneously? | select | No — we are the only trade / Yes — light overlap / Yes — heavy overlap, multiple crews / Sequenced — we own certain days only |  |
| schedule.10 | `trades_detail` | Which trades + their schedule | textarea |  | hint: electrician, drywall, painter, builder, etc. |
| schedule.11 | `pets` | Pets in home | multi | Dog(s) / Cat(s) / Bird(s) / Reptile / fish / Other animals / No pets |  |
| schedule.12 | `pet_notes` | Pet considerations | textarea |  | hint: must be contained, escape risk, biters, anxious around tools, etc. |
| schedule.13 | `children` | Children / minors in home | select | No children / Children present occasionally / Children present full-time / Newborn / infant — strict noise + nap windows / Homeschooled — coordinate around school hours |  |
| schedule.14 | `children_notes` | Children schedule / sleep windows | textarea |  |  |
| schedule.15 | `internet_downtime` | When can we take the internet / Wi-Fi down? | select | Anytime / Only after notice / Only outside business hours / Never — need a parallel / backup plan / Client works from home — coordinate by hour |  |

#### 04 — parking & equipment staging (`parking`, 9 questions)

Section blurb: "where the van goes, where the gear gets staged, how far we have to carry."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| parking.01 | `driveway` | Driveway available for the van? | select | Yes — full access / Yes — but shared / limited spots / No driveway |  |
| parking.02 | `driveway_surface` | Driveway surface | select | Paved / asphalt / Concrete / Gravel / Cobblestone / pavers / Grass / dirt / N/A |  |
| parking.03 | `garage_park` | Garage available for parking? | select | Yes — and the van fits / Yes — but van clearance unknown / No — garage is full / unavailable / No garage |  |
| parking.04 | `street_parking` | Street parking situation | select | Free, plentiful / Free, limited / Metered / paid / Permit only / No street parking allowed / Tow zone risk |  |
| parking.05 | `loading_zone` | Loading zone / temporary unload spot | select | Yes — at the door / Yes — short walk / No — must carry from parking / Building dock / service entry |  |
| parking.06 | `parking_distance` | Distance from parking to work entry | select | At the door / Under 50 ft / 50–200 ft / Over 200 ft / Multiple flights of stairs |  |
| parking.07 | `multiple_spots` | Are multiple parking spots available? | select | Yes — for full crew / One spot only / Park-and-shuttle required |  |
| parking.08 | `elevator` | Elevator (multi-story / building) | select | N/A — single family / Yes — service elevator available / Yes — passenger only, with reservation / Yes — passenger only, no reservation / Stairs only |  |
| parking.09 | `staging_area` | Equipment staging area on site | text |  | hint: e.g. garage, basement, spare bedroom, foyer |

#### 05 — property & construction (`building`, 23 questions)

Section blurb: "what is this building made of, and what will it tell us when we open it up."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| building.01 | `year_built` | Year built (approx) | text |  |  |
| building.02 | `pre_1978` | Pre-1978? (lead paint disclosure required) | select | Yes — pre-1978 / No — 1978 or later / Unknown |  |
| building.03 | `asbestos_concern` | Asbestos concerns? | select | No / Possible — old insulation / popcorn ceiling / Yes — disclosed by client / Unknown |  |
| building.04 | `floor_count` | Number of floors | select | 1 / 2 / 3 / 4+ / Split-level |  |
| building.05 | `basement` | Basement | select | Full finished / Full unfinished / Partial / walkout / Crawlspace only / Slab — no basement |  |
| building.06 | `basement_access` | Basement access location | text |  |  |
| building.07 | `attic` | Attic | select | Walk-up stairs / Pull-down ladder / Hatch only / No accessible attic / Unknown |  |
| building.08 | `attic_access_loc` | Attic access location | text |  |  |
| building.09 | `attic_standable` | Attic standable height? | select | Yes — full standing / Partial — peaks only / No — crawl on joists / No accessible attic |  |
| building.10 | `crawlspace_standable` | Crawlspace navigable? | select | Standable / Crouch-only / Belly-crawl / N/A — no crawlspace |  |
| building.11 | `wall_construction` | Wall construction | multi | Drywall (modern) / Plaster on wood lathe / Plaster on metal lathe / Plaster on rock lath / blueboard / Shiplap / tongue + groove / Brick interior / Concrete / CMU / Mixed throughout home |  |
| building.12 | `stud_type` | Stud type | select | Wood (2x4 / 2x6) / Metal / Mixed / Unknown — verify |  |
| building.13 | `wall_insulation` | Insulation in interior walls? | select | Yes — fiberglass batts / Yes — blown-in / Yes — spray foam / No / Some walls only / Unknown |  |
| building.14 | `ceiling_insulation` | Insulation in ceilings / between floors? | select | Yes — heavy / Yes — light / No / Attic floor only / Unknown |  |
| building.15 | `fire_blocking` | Fire blocking / firestops in walls? | select | No / not noticed / Yes — common / Required by code (commercial / multi-unit) / Unknown |  |
| building.16 | `floor_construction` | Floor construction | multi | Hardwood / Engineered wood / LVP / vinyl plank / Tile / Carpet / Polished concrete / Concrete slab on grade |  |
| building.17 | `ceiling_height` | Standard ceiling height | select | 8 ft / 9 ft / 10 ft / 11–12 ft / 13+ ft / Vaulted / mixed |  |
| building.18 | `vaulted` | Vaulted / cathedral ceilings? | select | No / Yes — one room / Yes — multiple rooms / Yes — open concept main level |  |
| building.19 | `soffits` | Soffits / dropped ceilings available? | select | Yes — multiple / Yes — limited / No / Unknown |  |
| building.20 | `exterior_material` | Exterior material | multi | Vinyl siding / Wood siding / clapboard / Brick / Stone / Stucco / Hardie / cement board / EIFS / Metal panel |  |
| building.21 | `foundation_type` | Foundation type | select | Poured concrete / Concrete block / CMU / Stone / Pier and beam / Slab on grade / Unknown |  |
| building.22 | `hoa` | HOA / condo board restrictions? | select | No HOA / Yes — must submit for approval / Yes — exterior changes only / Unknown |  |
| building.23 | `permit` | Permit required for this scope? | select | No / Yes — low-voltage permit / Yes — electrical permit / Yes — multiple / Unknown — verify with municipality |  |

#### 06 — network infrastructure (`network`, 17 questions)

Section blurb: "almost every install touches the network. measure twice."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| network.01 | `isp` | Internet service provider | select | Comcast / Xfinity / Verizon Fios / AT&T / Spectrum / RCN / Astound / Starlink / T-Mobile / fixed wireless / Other regional |  |
| network.02 | `connection_type` | Connection type | select | Fiber / Cable / DSL / Fixed wireless / Satellite / Unknown |  |
| network.03 | `service_speed` | Service plan speed | text |  | hint: e.g. 1 Gbps / 500 Mbps |
| network.04 | `modem_ownership` | Modem / gateway ownership | select | ISP-rented / Customer-owned / Unknown / Replacing as part of scope |  |
| network.05 | `existing_router` | Existing router / gateway (make + model) | text |  |  |
| network.06 | `existing_switch` | Existing switch(es) — make / model / location | textarea |  |  |
| network.07 | `existing_aps` | Existing access points — count + locations | textarea |  |  |
| network.08 | `mesh_status` | Mesh / managed system status | select | Has full mesh (eero, Orbi, etc.) / Has prosumer (Ubiquiti, Aruba) / Single router / no mesh / Wants to upgrade to managed / Wants to keep current |  |
| network.09 | `wifi_coverage` | Wi-Fi coverage assessment | select | Strong throughout / Weak in some rooms / Major dead zones / Unknown — needs testing on site |  |
| network.10 | `cell_reception` | Cell reception in home | select | Strong throughout / Weak in some areas / Significant dead zones / Carrier-dependent (varies) |  |
| network.11 | `cell_dead_zones` | Cell dead zone locations | text |  |  |
| network.12 | `static_ip` | Static IP / advanced routing needs? | select | No / Yes — already has / Yes — needs to be set up / VPN / remote access required / Unknown |  |
| network.13 | `vlan` | VLAN / segmentation desired? | select | No / Yes — guest / IoT segmentation / Yes — full multi-VLAN / Already in place / Unknown |  |
| network.14 | `network_management` | Who manages the network long-term? | select | We manage (managed service) / Client manages / Third-party IT contractor / Hybrid — we set up, client maintains |  |
| network.15 | `wifi_ssid` | Existing Wi-Fi SSID(s) | text |  |  |
| network.16 | `wifi_password` | Existing Wi-Fi password | text |  |  |
| network.17 | `guest_network` | Guest network | select | Already exists / Wants one set up / Not needed / Unknown |  |

#### 07 — existing systems & devices (`existing`, 12 questions)

Section blurb: "what is already here, what stays, what goes, what we inherit responsibility for."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| existing.01 | `existing_av` | Existing AV equipment inventory | textarea |  | hint: TVs, receivers, speakers, sources, projectors, etc. |
| existing.02 | `devices_keep` | Devices to KEEP / integrate | textarea |  |  |
| existing.03 | `devices_remove` | Devices to REMOVE / replace | textarea |  |  |
| existing.04 | `existing_wiring` | Existing low-voltage wiring infrastructure | select | Extensive — well documented / Some — undocumented / Minimal / None — full structured wiring needed / Unknown — verify on site |  |
| existing.05 | `wire_run_notes` | Existing wire runs / known pulls | textarea |  | hint: where wires already terminate, labels (or lack thereof), gauge if known |
| existing.06 | `smart_home_platforms` | Smart home platforms in use | multi | Apple HomeKit / Google Home / Amazon Alexa / Samsung SmartThings / Control4 / Crestron / Savant / Lutron RadioRA / Caseta / Hubitat / Home Assistant / None |  |
| existing.07 | `thermostats` | Existing thermostat(s) | select | Nest / Ecobee / Honeywell smart / Standard non-smart / Control system tied (Lutron, etc.) / Mixed |  |
| existing.08 | `smart_locks` | Smart locks installed? | select | No / Yes — single / Yes — multiple / Wants added to scope |  |
| existing.09 | `smart_lighting` | Smart lighting present? | select | No / Partial (some rooms) / Whole-home Lutron / similar / Bulb-based (Hue, etc.) / Wants added to scope |  |
| existing.10 | `security_system` | Existing security / monitored alarm | text |  |  |
| existing.11 | `doorbell_camera` | Doorbell camera | select | Ring / Nest / Eufy / None / Wants added to scope / Other (see notes) |  |
| existing.12 | `integration_disclaimer` | Client acknowledges we are not responsible for failures of pre-existing systems we did not install? | select | Yes — discussed and clear / Need to discuss before quote / Adding to contract / SOW / N/A — all-new install |  |

#### 08 — construction permissions (`permissions`, 9 questions)

Section blurb: "can we cut things, who patches them, and which other trades cover what."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| permissions.01 | `cut_drywall` | OK to cut drywall? | select | Yes — full discretion / Yes — with prior approval per cut / No — locate behind / fish only / Drywall already open |  |
| permissions.02 | `mud_responsibility` | Drywall patch + mud responsibility | select | We patch and mud (rough finish) / We patch, client / drywaller finishes / Drywaller is on site — coordinate / Painter handles mud / Client handles entirely / No drywall work expected |  |
| permissions.03 | `cut_plaster` | OK to cut plaster? | select | Yes — full discretion / Yes — with prior approval / No — only existing openings / No plaster on this property |  |
| permissions.04 | `plaster_repair` | Plaster repair coverage | select | Client has their own plasterer / We coordinate / hire one / Not allowed — must avoid / N/A |  |
| permissions.05 | `drill_exterior` | OK to drill exterior walls? | select | Yes / Yes — with prior approval per location / No — must use existing penetrations / N/A |  |
| permissions.06 | `drill_foundation` | OK to drill foundation / masonry? | select | Yes / Yes — with prior approval / No / N/A |  |
| permissions.07 | `painter_status` | Painter status | select | On site / before us / On site / after us / No painting in scope / Client paints later |  |
| permissions.08 | `electrician_avail` | Electrician availability for coordination | select | On site during our work / On call / available same day / Available with notice / No electrician — we use existing power only / We bring our own electrician |  |
| permissions.09 | `hvac_chase` | HVAC chase / soffit access permitted for wire runs? | select | Yes / Yes — with HVAC tech present / No — keep clear of HVAC / Unknown — verify |  |

#### 09 — site logistics & etiquette (`logistics`, 15 questions)

Section blurb: "how we leave the house — clean, locked, and welcomed back."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| logistics.01 | `booties` | Shoe coverings / booties required? | select | Yes — at all times / Yes — finished areas only / Optional / not required / Shoes-off household instead |  |
| logistics.02 | `shoes_off` | Shoes-off household? | select | No / Yes — full crew / Yes — finished areas only |  |
| logistics.03 | `drop_cloths` | Drop cloths / floor protection required? | select | Yes — heavy protection (ram board) / Yes — drop cloths sufficient / Optional / No — surfaces are robust |  |
| logistics.04 | `dust_containment` | Dust containment level | select | Standard — drop cloths + cleanup / Heavy — zip walls / plastic sheeting / Minimal — exterior or unfinished area / Negative-pressure / HEPA required |  |
| logistics.05 | `trash_policy` | Trash policy | select | Leave on site — designated bin / Take with us / Use property dumpster / Bag and stage for client pickup |  |
| logistics.06 | `trash_storage` | Trash staging location on site | text |  |  |
| logistics.07 | `bathroom` | Bathroom available for crew? | select | Yes — designated / Yes — any guest bathroom / No — public restroom nearby / Porta-john on site |  |
| logistics.08 | `sink_access` | Sink access for cleaning tools / hands? | select | Yes — utility sink / Yes — kitchen / bath only / No — bring water / Outdoor spigot only |  |
| logistics.09 | `water_for_crew` | Filtered drinking water for crew? | select | Yes — fridge / dispenser / Yes — bottled offered / No — bring our own / Tap is fine |  |
| logistics.10 | `tool_storage` | Designated tool storage area | text |  |  |
| logistics.11 | `rooms_offlimits` | Areas off-limits to crew | textarea |  |  |
| logistics.12 | `outdoor_pathways` | Outdoor pathways / landscape to avoid | textarea |  |  |
| logistics.13 | `breaker_box` | Breaker box location(s) | text |  |  |
| logistics.14 | `power_for_tools` | Outlet access for tool charging / saws / vacuum | text |  |  |
| logistics.15 | `we_bring_vacuum` | Crew brings own vacuum? | select | Yes — always / Client OK with us using theirs / Both — ours + occasional theirs |  |

#### 10 — equipment preferences & configuration (`equipment`, 14 questions)

Section blurb: "standardize the questions we always have to chase down later."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| equipment.01 | `tv_height` | Default TV mounting height preference | select | Low (over furniture, eye-level seated) / Medium (standard) / High (above mantle / kitchen) / Custom per room — see notes / Defer to designer |  |
| equipment.02 | `tv_height_notes` | Per-room TV height notes | textarea |  | hint: rooms with mantles, sloped seating, special furniture, etc. |
| equipment.03 | `tv_furniture` | TV placement relative to furniture | textarea |  | hint: over mantle, over credenza, floating, articulating, etc. |
| equipment.04 | `surround_config` | Default surround configuration | select | 2.0 / stereo only / 2.1 (sub added) / 3.1 (center added) / 5.1 standard / 7.1 / Atmos 5.1.2 / Atmos 5.1.4 / Atmos 7.1.4 / Soundbar only / Per room — see notes |  |
| equipment.05 | `speaker_naming` | Room / zone naming convention for Sonos / control | textarea |  | hint: critical for Sonos — capture the names the family actually uses |
| equipment.06 | `primary_remote` | Primary remote preference | select | Apple TV remote / Xfinity / cable remote / Control system handheld / Universal IR remote / Voice only (Alexa / Siri) / Mobile app only |  |
| equipment.07 | `voice_control` | Voice control desired? | select | Yes — Amazon Alexa / Yes — Google Assistant / Yes — Apple Siri / HomePod / Yes — multiple / No / Decide later |  |
| equipment.08 | `bias_lighting` | Bias lighting behind TV? | select | Yes — every TV / Yes — main TV(s) only / No / Already installed / Decide later |  |
| equipment.09 | `frame_tv` | Frame TV / Art Mode considerations | textarea |  | hint: art subscriptions, family photo cycles, off-mode behavior |
| equipment.10 | `ambient_glare` | Ambient light / window glare considerations | textarea |  | hint: rooms with major sun exposure, anti-glare needs, motorized shades coordination |
| equipment.11 | `outdoor_audio` | Outdoor audio zones | textarea |  | hint: patio, pool, deck, side yard — describe coverage |
| equipment.12 | `outdoor_video` | Outdoor TV / video considerations | textarea |  | hint: shaded vs full-sun, weatherproofing, viewing distance, mount height |
| equipment.13 | `lighting_scenes` | Lighting scenes desired (movie, dinner, etc.)? | select | Yes — robust scene programming / Yes — basic (a few favorites) / No / Decide later |  |
| equipment.14 | `shades_motorization` | Motorized shades in scope? | select | No / Yes — already installed / Yes — adding now / Yes — future phase |  |

#### 11 — account credentials (`credentials`, 15 questions)

Section blurb: "capture once, reference forever. (handle with care.)"

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| credentials.01 | `cred_handling` | Client comfortable providing account credentials? | select | Yes — full credentials given / Partial — will enter on their device when needed / Prefers shared password manager / Will create a dedicated household account for us |  |
| credentials.02 | `cred_wifi_password` | Wi-Fi password | text |  |  |
| credentials.03 | `cred_apple_id_email` | Apple ID email | text |  |  |
| credentials.04 | `cred_apple_id_status` | Apple ID password availability | select | Will provide / Need to schedule with client (2FA flow) / Client will enter on their device / N/A — no Apple TV in scope |  |
| credentials.05 | `cred_google` | Google / Gmail account (Nest, YouTube TV) | text |  |  |
| credentials.06 | `cred_amazon` | Amazon / Alexa account | text |  |  |
| credentials.07 | `cred_samsung` | Samsung account (TVs, SmartThings) | text |  |  |
| credentials.08 | `cred_sonos` | Sonos account | text |  |  |
| credentials.09 | `cred_spotify` | Spotify / Apple Music / streaming audio | text |  |  |
| credentials.10 | `cred_streaming` | Video streaming services + login pattern | textarea |  | hint: Netflix, Hulu, Max, Disney+, Peacock, Paramount+ — and which devices share accounts |
| credentials.11 | `cred_control_system` | Control system account (Control4, Savant, etc.) | text |  |  |
| credentials.12 | `cred_lutron` | Lutron / lighting account | text |  |  |
| credentials.13 | `cred_ring_nest` | Ring / Nest / camera account | text |  |  |
| credentials.14 | `cred_smart_lock_codes` | Smart lock codes (and which slots are ours to manage) | text |  |  |
| credentials.15 | `cred_security_code` | Security system code | text |  |  |

#### 12 — communication & decision-making (`comms`, 9 questions)

Section blurb: "who decides, when to text, and when not to."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| comms.01 | `primary_decision` | Primary decision-maker | text |  |  |
| comms.02 | `secondary_approval` | Secondary approval required from | text |  | hint: spouse, partner, designer, client's parent, etc. |
| comms.03 | `designer_involved` | Designer / architect involved? | select | Yes — actively coordinating / Yes — for aesthetic approvals only / No / Was — project handed to us |  |
| comms.04 | `designer_contact` | Designer / architect contact info | textarea |  |  |
| comms.05 | `comm_channel` | Preferred communication channel | select | Text / SMS / Phone call / Email / Project portal / app / Slack / Teams / WhatsApp |  |
| comms.06 | `ok_to_contact` | Hours OK to contact | text |  |  |
| comms.07 | `do_not_contact` | Hours NOT to contact | text |  |  |
| comms.08 | `response_expectation` | Response time expectation (both directions) | select | Same day / Within 24 hours / Within 48 hours / Business hours only — no urgency |  |
| comms.09 | `change_order_protocol` | Change order / scope-shift protocol | select | Email + signed approval / Text confirmation acceptable / Verbal OK on small items, written for large / Must go through designer |  |

#### 13 — documentation & deliverables (`docs`, 6 questions)

Section blurb: "what they get from us when we leave."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| docs.01 | `user_guide` | Written user guide requested? | select | Yes — printed binder / Yes — digital PDF / Yes — both / No |  |
| docs.02 | `install_photos` | Photos / video of completed install? | select | Yes — for our records / Yes — share with client / Yes — share with designer / client / both / No |  |
| docs.03 | `as_built` | As-built network / wiring diagram? | select | Yes — full documentation / Yes — basic line drawing / No / Existing one we update |  |
| docs.04 | `manuals_format` | Equipment manuals delivery | select | Physical binder / Digital folder / Both / Manufacturer link list only / None requested |  |
| docs.05 | `training` | Client training session | select | Yes — in-person walkthrough / Yes — video call / Yes — short written quick-start only / No — system is self-explanatory |  |
| docs.06 | `pre_existing_damage` | Pre-existing damage documented (photos before start)? | select | Yes — full photo set on file / Yes — partial / Will do at job start / Not needed for this project |  |

#### 14 — risks, allergies & special considerations (`risk`, 10 questions)

Section blurb: "the things that can sink a job if we miss them."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| risk.01 | `lead_disclosure` | Lead paint disclosure required (pre-1978)? | select | Yes — provided by client / Yes — we need to provide / No — not pre-1978 / Unknown |  |
| risk.02 | `allergies` | Household allergies / sensitivities | textarea |  | hint: pet, dust, scent, latex, certain chemicals, etc. |
| risk.03 | `medical_power` | Medical equipment that cannot lose power? | select | No / Yes — CPAP / similar / Yes — oxygen / continuous monitoring / Yes — must have UPS protection |  |
| risk.04 | `newborn_sleep` | Newborn / infant sleep schedule constraints | textarea |  |  |
| risk.05 | `coi_required` | COI / certificate of insurance required? | select | No / Yes — for HOA / building / Yes — for designer / GC / Yes — already on file |  |
| risk.06 | `coi_details` | COI specific requirements (named insured, limits, etc.) | textarea |  |  |
| risk.07 | `ladder_restrictions` | Ladder / high-reach restrictions | textarea |  | hint: chandeliers, tall ceilings, fragile floors below, scaffolding needs |
| risk.08 | `fragile_items` | Fragile or valuable items to protect / relocate | textarea |  |  |
| risk.09 | `pre_existing_warnings` | Pre-existing conditions to flag in writing | textarea |  | hint: cracks, water damage, suspect wiring, mold concerns — anything we want documented before we touch it |
| risk.10 | `other_risks` | Other risks / special considerations | textarea |  |  |

#### 15 — PM recon & field notes (`recon`, 10 questions)

Section blurb: "logistics research only the PM needs to have ready."

| # | id | label | type | choices (a select also offers "—" and "Other (specify)") | hint / placeholder |
| --- | --- | --- | --- | --- | --- |
| recon.01 | `gas_station` | Nearest gas station | text |  |  |
| recon.02 | `food_coffee` | Nearest food / coffee for crew | text |  |  |
| recon.03 | `hardware_store` | Nearest hardware store (HD / Lowe's / local) | text |  |  |
| recon.04 | `electrical_supply` | Nearest electrical / low-voltage supply house | text |  |  |
| recon.05 | `drive_time` | Drive time from base / shop | text |  |  |
| recon.06 | `traffic_notes` | Traffic / commute considerations | textarea |  |  |
| recon.07 | `hotel_options` | Hotel options (multi-day jobs) | textarea |  |  |
| recon.08 | `phase2_verify` | Items flagged to verify in Phase 02 | textarea |  | hint: questions you couldn't answer on this walkthrough — bring this list back |
| recon.09 | `first_impressions` | First impressions / gut read | textarea |  | hint: what the website / form can't capture: client vibe, project complexity, red flags, opportunities |
| recon.10 | `quote_considerations` | Quote considerations / pricing notes | textarea |  | hint: anything that should adjust labor estimate, gear selection, or contingency |

Total questions: 189
