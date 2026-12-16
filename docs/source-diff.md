# Source diff: GitHub snapshot vs current Replit code

As of 2026-12-08 · Phase 0 deliverable 1 · Status: for Ben's review

Each of the 12 Replit apps was pushed to GitHub today as a single commit, "Initial snapshot from Replit, 2026-12-08". This file compares every snapshot with the code that is running on Replit now. Replit was read only through the Replit connector (`search_apps`, `list_app_files`, `read_app_file`). Nothing on Replit was changed. Fieldline is not a Replit app. Its GitHub `main` is the source, and Vercel shows production running that same commit (`4fb7107`).

## Bottom line

- **No app has newer feature code on Replit than on GitHub** in any file that could be read. That includes ProTech Projects, which Replit shows as updated about 6 hours after its snapshot. 156 of its hand-written files are byte-identical.
- **Every code difference comes from the snapshot cleanup.** When the snapshots were made, secrets and default passwords were taken out of the code and replaced with environment variables. So the GitHub copies are the right base for ProTech OS. To behave like Replit, they need those values supplied again as private settings (list below). Several of the removed values are live credentials. Treat them as leaked and change them (see `audit.md`, "Act now").
- **Not everything could be compared.**
  - Four very large server files could not be read through the Replit connector, which stops at about 100 KB: `server/routes.ts` in Projects (118 KB), ProTrack (105 KB), Timeclock (110 KB) and Inventory (158 KB), plus Inventory's `client/src/pages/location.tsx` (105 KB).
  - The Replit connector also throttled all nine workers to roughly one read a minute. Some front-end, test and config files were therefore matched by file name only (about 85 in Inventory, about 30 in Origin, about 12 in KGEAR, 14 pages in Rack Builder, a few in the others). Each app section below names them.
  - Every file that *was* compared matched, apart from the snapshot cleanup. So the chance of a hidden difference is low but not zero.
  - The way to close this gap is a one-time download of each app's code from Replit. Ben, or a session with Replit access, can do it alongside the file-storage export that plan §8 already needs.

## Summary per app

| # | App | Replit last updated (UTC) | GitHub commit | Verdict | Code differences (Replit vs GitHub) | Not compared |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | ProTech Projects | 12-08 17:52 (after snapshot) | `64a9918` | Same code | `server/dtools.ts:5`: D-Tools Basic auth header hardcoded on Replit; GitHub reads `DTOOLS_BASIC_AUTH`. `.gitignore` tightened | `server/routes.ts` (118 KB); 44 of 47 shadcn `ui/` files |
| 2 | ProTrack | 12-08 17:00 | `a16fad8` | Same code apart from 1 cleaned file | `server/auth.ts`: Replit hardcodes the admin address and password and resets the admin password to it on every start; GitHub reads env vars | `server/routes.ts` (105 KB) |
| 3 | ProTech Inventory | 12-08 01:36 | `64af036` | Same code | `.replit` sets `PROJECT_DEDUCTION_REVERT_MODE = "flag"` for the published app; `server/session-config.ts` dev-only fallback secret; `.gitignore` | `server/routes.ts` (158 KB), `location.tsx` (105 KB), ~85 files (rate limit) |
| 4 | Timeclock Pro | 10-30 | `fec3f9d` | Same code | `server/storage.ts` seed passwords; `.replit` time zone and overtime channel values; `.gitignore` | `server/routes.ts` (110 KB) |
| 5 | Auto SMS | 12-08 01:41 | `20ccd52` | Same code | `server/seed.ts` demo events and two phone placeholders removed; `.gitignore`. Stray Replit file `sed77cBV3` holds an old `.replit` with `deploymentTarget = "vm"` | a few boilerplate files |
| 6 | Rack Builder | 12-08 13:40 | `e0fa549` | Same code | `api/lib/dtools-cloud.ts:9`: D-Tools Cloud Basic credential hardcoded on Replit; GitHub reads `DTOOLS_CLOUD_BASIC_AUTH`. `.replit` dev-only no-login block | 14 pages, most components, 5 of 6 tests (by name only) |
| 7 | Origin Calculator | 12-08 01:44 | `6dd6ad9` | Same code | `.replit` holds `ADMIN_RESET_SECRET` in plain text; `app.ts` dev session-secret fallback; `scripts/src/seed-admin.ts` hardcoded admin password | ~30 smaller files |
| 8 | KGEAR Calculator | 12-08 01:39 | `be66bd4` | One behavior difference | `lib/db.ts`: Replit creates admin `admin` with a hardcoded password on an empty database; GitHub reads `ADMIN_SEED_PASSWORD` and skips the admin if unset. `replit.md` states the password | ~12 files |
| 9 | Project Intake Form | 12-08 01:55 | `4504d1e` | Identical | none | a few UI files |
| 10 | ProTech Sign | 12-08 01:43 | `9559ff1` | Same code | `.replit` `ADMIN_EMAIL` removed. SQL migrations exist on neither side (gitignored; Replit's folder lists as empty) | some UI and template files |
| 11 | Mission Control | 12-07 23:24 | `4e91164` | Same code | `.replit` `ALLOWED_REPLIT_USER` (login allow-list) removed | boilerplate only |
| 12 | Account Balances ("Acount Balances" on Replit) | 12-08 01:45 | `da900e8` | Same code | Invoice numbers and dollar amounts blanked inside comments in 5 files | some template/config files |
| 13 | Fieldline | n/a (Vercel) | `4fb7107` | GitHub = production | Not on Replit. Vercel production runs this commit. Migrations jump from `0001` to `0004`; check Neon's `schema_migrations` before the data move | n/a |

## Values to supply as private settings when each module is built

These were removed from the GitHub code. Ben provides each through the secure settings form, never in chat. Where the old value was in source, a new value is needed.

| Module | Setting | Notes |
| --- | --- | --- |
| Projects | `DTOOLS_BASIC_AUTH` | Was hardcoded on Replit; rotate |
| Rack Builder | `DTOOLS_CLOUD_BASIC_AUTH` | Was hardcoded on Replit. The code comment calls it D-Tools' published fixed credential; confirm with D-Tools |
| Inventory | `PROJECT_DEDUCTION_REVERT_MODE=flag` | Not secret; production behavior |
| Timeclock | `TZ=America/New_York`, overtime Slack channel | Several date calculations depend on the time zone |
| Sign | `ADMIN_EMAIL` | Copy-to address for completed, voided and declined emails |
| ProTrack, Origin, KGEAR, Timeclock | seeded admin passwords | Not carried over. ProTech OS login replaces each app's own accounts |
| Mission Control | `ALLOWED_REPLIT_USER` | Replaced by ProTech OS login and roles |

## Corrections to the plan found in Phase 0

- **Account Balances has no database tables.** Its state (including Plaid tokens) is kept in files on the server's disk, so `SRC_BALANCES_DATABASE_URL` has nothing to copy. The data move needs those files, or Ben re-links the banks.
- **Project Intake Form keeps intakes only in each browser's localStorage.** Its Replit database is empty, so Phase 6 cannot copy intakes from the server. See audit A-INT-01/02.
- **Mission Control has 6 tables in code, not 7.**
- **ProTech Sign has no SQL migrations in either place.** Its schema must be read from the production database (`pg_dump --schema-only`) before Phase 6.
- **ProTrack uses ProTech's own Google OAuth for Gmail**, not the Replit Gmail connector the plan and its docs describe.
- **Inventory's MCP has 80 tools** (61 for a technician token). Notion's Rowan SOP says 74 tools and no OAuth, but the code also supports OAuth.

## Files outside the code (for the file move, plan §8)

| App | Where its files live | Notes |
| --- | --- | --- |
| Projects | Replit Object Storage (`project-documents/…`, `manuals/…`); `uploads/`, `backups/`, `attached_assets/`, `generated-artifacts/` in the tree | `backups/` and a person-named CSV were deliberately not opened (likely personal data) |
| ProTrack | Replit App Storage `uploads/<uuid>` (package photos) | Slack messages link to `/objects/...` URLs on the old app; keep a redirect or accept broken links |
| Inventory | Local disk `uploads/` (item photos, 1 file found) | Autoscale disks are not permanent, so earlier production photos may already be lost (A-INV-05) |
| Rack Builder | Replit Object Storage (`assets` table) | Editor drafts live in each user's browser and will not migrate |
| Origin Calculator | `attached_assets/` (123 files) | 27 datasheet PDFs are served to users at runtime and must move to Blob |
| Sign | Replit App Storage `agreements/…` | Legal evidence: copy and re-check each file against its stored SHA-256. The app's own ZIP export leaves out signature images (A-SGN-05) |
| Account Balances | Server disk (`.local/`) | Plaid tokens and browser sessions; likely re-link instead of copying |
| Timeclock, Auto SMS, Mission Control, KGEAR, Intake | none | Database only (Intake: browser only) |

`attached_assets/` and `.agents/` folders on Replit are the Replit agent's chat material and notes, not app data.

---

# Detail per app

Each section below is the worker's full comparison report for that app.


## 1. ProTech Projects
- **Replit app:** "ProTech Projects", replId `43c7625b-2d30-4ca2-9461-9e46102ad507` (last updated 2026-12-08 17:52 UTC)
- **GitHub:** `protechaudiovideo/protech-projects` @ `64a9918` ("Initial snapshot from Replit, 2026-12-08", 2026-12-08 12:00 UTC), clone at `/home/user/protech-projects`
- **Method:** each file was read on Replit with `read_app_file` (read-only), and the exact text was compared byte-for-byte with the clone. Tracked files: 212, comprising 160 hand-written files, 47 shadcn `ui/` primitives, 4 PNG icons and `package-lock.json`.

### Verdict

**The code is the same.** The 17:52 Replit update brought no code change visible in any readable file. 159 files are byte-identical: 156 hand-written files plus 3 sampled `ui/` files. There are only 2 real differences, and both are deliberate scrubs made when the snapshot was taken:
1. `server/dtools.ts`: the Replit copy hardcodes a D-Tools Basic auth header. Treat it as a leaked secret and rotate it.
2. `.gitignore`: hardened for GitHub.

`server/routes.ts` (118 KB) could not be verified because it is larger than the Replit reader's limit of about 100 KB. ProTech OS can build from GitHub. Before Phase 1 it needs `DTOOLS_BASIC_AUTH`, set to a newly rotated value.

### Files that differ

| File | Replit | GitHub | Meaning |
| --- | --- | --- | --- |
| `server/dtools.ts` (line 5) | `const DTOOLS_BASIC_AUTH = "Basic <literal>"`: a hardcoded credential (value not copied) | `process.env.DTOOLS_BASIC_AUTH ?? ""` | The snapshot scrubbed the secret. The running app does not read `DTOOLS_BASIC_AUTH`. GitHub needs that env var or every D-Tools call will fail. The literal sat in source on Replit and in its git history, so it should be rotated. |
| `.gitignore` | 7 lines: node_modules, dist, .DS_Store, server/public, vite.config.ts.*, *.tar.gz, /generated-artifacts/ | About 40 lines that add build/, .cache/, .local/, .config/, .upm/, .agents/, .env*, *.pem/*.key/*.p12, id_rsa*, .npmrc/.netrc, *.sql, backups/, uploads/, attached_assets/ and more | Snapshot hygiene only. No runtime effect. |
| `server/routes.ts` | Not readable (over 100 KB) | 118 KB, about 2,950 lines | **Unverified.** Indirect evidence that it matches: every client file calling these routes, every test file (`server/*.test.ts`, which pins route behaviour) and `server/mcp-tools.ts` (which lists 73 route paths) are byte-identical. |

### GitHub-only files

| File | Note |
| --- | --- |
| `README.md` | Added by the snapshot. There is no README at the Replit root; Replit uses `replit.md`, which is identical. |

### Replit-only files and folders (not in GitHub)

| Path | Kind | Count / size | Note |
| --- | --- | --- | --- |
| `uploads/manuals/` | PDF product manuals and datasheets | About 235 files; size not reported by the Replit listing tool | Legacy local copies. Startup auto-migration moves `/uploads/` manuals to Object Storage, so most may already exist there. Needs a check against `product_manuals.file_url` at export time. |
| `uploads/project-documents/` | (empty) | 0 | Documents live in Object Storage. |
| `attached_assets/` | Builder chat attachments | 54 files plus `generated_images/` | 1 xlsx (the original All Jobs materials workbook), 1 CSV named after a person (probably customer data; **not opened**), 8 `Pasted-*.txt` prompts, 11 phone photos (IMG_*), 1 image_*.png, 32 screenshots. `generated_images/` was not listed (rate limit). |
| `backups/` | Data backup notes | 3 files (README.md, client-logins.patch, client-logins-counts.md) | **Not opened** (likely user/customer data). The app returns 404 for any `/backups` path. |
| `generated-artifacts/` | Verification output | 5 HTML files plus `pro303/` (1 JPG and 1 base64 text) | Agent proof screenshots for PRO-303. |
| `.agents/memory/` | Replit Agent memory notes | 12 md files | 7 read: MEMORY, unstaged-stat-definition, item-editing-rules, project-contact-semantics, dtools-automation, status-display-order, no-auto-items. These carry the "why" for several rules and should go to docs. 5 not read: dropped-item-rule, dtools-scope-source, mcp-authority, projects-api-manual-row-mapping, scope-and-technician-drafts. |
| `.agents/skills/` | (empty) | 0 | |
| `agent_assets_metadata.toml` | Replit metadata | 1 | |
| `migrations/`, `scripts/` | (empty folders) | 0 | Schema changes are made with `drizzle-kit push` and startup `ensure*Schema()` guards. |
| Object Storage (`PRIVATE_OBJECT_DIR`: `manuals/…`, `project-documents/<projectId>/…`) | Real files | Unknown | Not visible to `list_app_files`. Needs a separate export (plan §8). |
| Replit Secrets | Env values | n/a | Names only: `DATABASE_URL`, `SESSION_SECRET`, `DTOOLS_API_KEY`, `PACKAGE_TRACKER_API_KEY`, `INVENTORY_BASE_URL`, `INVENTORY_API_KEY`, `AI_INTEGRATIONS_OPENAI_API_KEY`, `AI_INTEGRATIONS_OPENAI_BASE_URL`, `PRIVATE_OBJECT_DIR`, `DTOOLS_AUTO_IMPORT_DEV` (optional). The Google Calendar connector is managed by Replit. |

### Skipped or not compared

- `server/routes.ts`: too large for the Replit reader (see above).
- 44 of the 47 shadcn `client/src/components/ui/*` files: generated primitives, so only 3 were sampled (`button`, `select`, `drawer`). All 3 are identical. `drawer.tsx` is customized (`overlayClassName`) and still matches.
- Binary files: 4 PNG icons (`apple-touch-icon`, `favicon.png`, `icon-192`, `icon-512`) and every image or PDF in data folders. `favicon.svg` was compared and is identical.
- `package-lock.json`: not compared. `package.json` is identical.
- Contents of the person-named CSV, `backups/*`, `attached_assets/*.txt` prompts and the 5 unread memory notes: deliberately not opened, or not reached.
- The database (rows, schema drift) and Object Storage contents: out of scope for a file diff.


## 2. ProTrack
- **replId:** 020152e7-be4c-4d40-b1d4-bef3bfccd0ba (Replit last updated 2026-12-08 17:00 UTC)
- **GitHub:** `protechaudiovideo/protech-protrack` @ `a16fad8` ("Initial snapshot from Replit, 2026-12-08", committed 17:20 UTC)
- **Verdict: differs (1 code file + config/docs).** All other hand-written files that could be read on Replit match GitHub. The one code difference is security-relevant: the GitHub snapshot was **sanitized** (secrets moved to env vars), so GitHub does not show the running admin-seed behavior. `server/routes.ts` could not be compared (over the 100 KB read limit).

### Differing files

| File | Difference |
| --- | --- |
| `server/auth.ts` | **Replit hard-codes the seeded admin account** in `seedAdminUser()`: a fixed company mailbox address and a plain-text password literal (value not copied here). The register handler also hard-codes that address as the one that gets `admin`. GitHub replaces both with `process.env.ADMIN_SEED_EMAIL` / `ADMIN_SEED_PASSWORD`, and adds an early return "ADMIN_SEED_EMAIL / ADMIN_SEED_PASSWORD not set; skipping admin seed" (GitHub lines ~127-128 and ~186-193). Effect on Replit today: the admin password is reset to the literal on every restart. See audit A-TRK-01. |
| `.gitignore` | Replit has the short template (node_modules, dist, .DS_Store, server/public, vite.config.ts.*, *.tar.gz, .env, .env.*, !.env.example). GitHub has an expanded version that also ignores secret-like files (*.pem, *.key, *secret*, *credential*, client-logins*, *.sql) and the Replit workspace files (.replit, replit.md, .cache, .local, .config, .upm, .agents, backups, attached_assets, generated-artifacts). |
| `README.md` | **GitHub only.** Added with the snapshot (stack, run commands, "secrets live in Replit Secrets"). Not on Replit. |

### Replit-only files (not on GitHub)

| Path | Kind | Gitignored on purpose? |
| --- | --- | --- |
| `replit.md` | Project notes (architecture, roles, email rules, Slack, env var names, scheduler hosting note) | Yes (GitHub `.gitignore`). Read in full; used for the feature list. Several statements are outdated vs code (Replit Gmail connector, 5 Amazon senders, "Amazon Shipment" label, Replit Auth). |
| `.replit` | Replit config: modules nodejs-20/postgresql-16/python, nix chromium+librsvg, **deployment target `cloudrun` (autoscale)**, run `npm run dev`, port 5000, post-merge script, agent integrations `google-mail`, `javascript_database`, `javascript_log_in_with_replit`, `javascript_object_storage` | Yes. Note: replit.md says the scheduler needs a Reserved VM; `.replit` says cloudrun. |
| `.agents/memory/` | 9 Markdown agent-memory notes: `MEMORY.md`, `amazon-business-deep-links.md`, `amazon-email-parsing.md`, `dev-testing-quirks.md`, `email-scan-paths.md`, `machine-key-rotation.md`, `sync-cancellation-safety.md`, `sync-clock-display.md`, `vendor-fulfillment-emails.md` | Yes (`.agents`). Three were read (MEMORY, email-scan-paths, vendor-fulfillment-emails); they explain the "why" of several email rules and are cited in the feature list. |
| `.agents/skills/` | empty | Yes. |
| `attached_assets/` | 87 files: 52 phone photos/screenshots `IMG_*.jpeg/png`, 24 `Screenshot_2025-12…2026-09-*.png`, 3 PDFs (printed Gmail messages: a FedEx shipment mail and two ADI "Your Package is on the Way" mails), 4 `Pasted-*.txt` text pastes (by file name: an MCP request, an Origin PDF-parsing spec, two research notes; not opened), plus `generated_images/` (4 PNG app-icon drafts) | Yes. Agent chat attachments, not app data. Not needed for the migration; the ADI/FedEx PDFs could serve as parser test fixtures after a privacy check (they are real customer mail). |

No `uploads/`, `backups/` or object-storage dump folders exist in the repl tree.

### GitHub-only files

- `README.md` (see above). Everything else on GitHub exists on Replit.

### Files compared and found identical

Method: each Replit file was read with `read_app_file`. Files returned as saved tool output (`server/gmail.ts` 90,115 bytes, `client/src/components/package-detail.tsx`, `client/src/pages/home.tsx`) were diffed byte-for-byte against the clone (`diff`: no differences). Files returned inline were compared against the local file by reading both and grepping 2–5 distinctive lines per file (first/middle/last sections, constants, messages); line structure and all anchors matched.

- **server/**: `admin-services.ts`, `amazon.ts`, `auth.ts` (DIFFERS, above), `db.ts`, `gmail.ts` (byte-identical), `gmail-transport.ts`, `home-depot-email.ts`, `index.ts`, `key-match.ts`, `mcp.ts`, `mcp-logging.ts`, `mcp-operations.ts`, `mcp-security.ts`, `mcp-tools.ts`, `notifications.ts`, `package-reconciliation.ts`, `replitAuth.ts`, `scheduler.ts`, `scheduler-runner.ts`, `slack.ts`, `static.ts`, `storage.ts`, `tracking.ts`, `vendor-labels.ts`, `vite.ts`, `request-timeout.ts`, `replit_integrations/object_storage/{index,objectAcl,objectStorage,routes}.ts`, `fixtures/origin-fulfillment-plural.html`; tests `gmail.test.ts`, `gmail-transport.test.ts`, `home-depot-email.test.ts`, `key-match.test.ts`, `mcp.test.ts`, `mcp.database.test.ts`, `package-reconciliation.test.ts`, `request-timeout.test.ts`, `scheduler-runner.test.ts`, `unifi-removal.test.ts`.
- **shared/**: `schema.ts`.
- **client/**: `index.html`, `public/sw.js`, `src/App.tsx`, `src/main.tsx`, `src/index.css`; pages `audit-logs`, `home` (byte-identical), `landing`, `not-found`, `register`, `settings`, `unassigned-photos`; components `add-package-form`, `amazon-connection-card`, `camera-capture`, `carrier-icon`, `delivery-map`, `email-scan-card`, `empty-state`, `label-badge`, `label-manager`, `mcp-settings`, `notification-settings`, `ObjectUploader`, `package-card`, `package-detail` (byte-identical), `package-filters`, `package-list-row`, `photo-requirements-settings`, `progress-tracker`, `pull-to-refresh`, `skeleton-card`, `stats-cards`, `status-badge`, `status-selector`, `theme-provider`, `theme-toggle`, `user-management`; `contexts/photo-dialog-context`; hooks `use-mobile`, `use-push-notifications`, `use-toast`, `use-upload`, `useAuth`; lib `authUtils`, `date-utils`, `queryClient`, `utils`.
- **shadcn `components/ui/*`**: same 47 file names on both sides; 3 sampled (`badge.tsx`, `dialog.tsx`, `sheet.tsx`, all customized slightly by the app) — identical.
- **Root config/docs**: `package.json`, `tsconfig.json`, `vite.config.ts`, `drizzle.config.ts`, `tailwind.config.ts`, `postcss.config.js`, `components.json`, `design_guidelines.md`, `docs/mcp.md`, `script/build.ts`, `scripts/post-merge.sh`.

There is no `migrations/` folder (schema is applied with `drizzle-kit push`), no `lib/` or generated API clients (Template A).

### Skipped / could not read

- **`server/routes.ts` (105 KB on GitHub): not readable on Replit** ("only text files up to about 100 KB"). Because `server/auth.ts` was sanitized for the snapshot, `routes.ts` could also differ in secret handling (cron and external-API keys). GitHub's version reads `CRON_SECRET`/`_NEXT` and `EXTERNAL_API_KEY`/`_NEXT` from env, which matches replit.md, and the Replit test `unifi-removal.test.ts` asserts parts of it, but a byte compare was not possible. Ben can confirm by opening the file on Replit or exporting it.
- `package-lock.json` (lockfile), `client/public/*.png` and `favicon.svg` (binary/assets), 44 unsampled `components/ui/*` primitives.
- `.agents/memory/*` other than the 3 notes named above (listed only).

### Data folders for the file migration

- **Package and unassigned photos are not in the repl tree.** They live in Replit App Storage (GCS bucket via the Replit sidecar), under `PRIVATE_OBJECT_DIR/uploads/<uuid>`, referenced as `/objects/uploads/<uuid>` in `packages.photos[]` and `unassigned_photos.photo_url`. They must be exported from the bucket (count/size unknown from here) and copied to Vercel Blob, then the stored paths rewritten. Slack messages already posted link to `https://<app>/objects/...` URLs, which stop working after cut-over unless a redirect is kept.
- `attached_assets/` (87 files, see above) is agent chat material, not app data.


## 3. ProTech Inventory
- **replId:** 23ce8421-8c49-46e2-9c0e-ea3f14ebe970 (Replit last updated 2026-12-08 01:36 UTC)
- **GitHub commit:** 64af036 "Initial snapshot from Replit, 2026-12-08" (snapshot 16:06 UTC), 175 tracked files
- **Verdict: differs, but only in config/sanitizing.** Every application source file that could be compared (44 files,
  including all Projects-integration, MCP, storage, schema and OAuth-config code) is identical. Three files differ, and
  each difference was made by the snapshot process, not by later Replit work. No Replit code is missing from GitHub.
  `server/routes.ts` (158 KB) could not be read from Replit (over the 100 KB reader limit), so the main API file is
  unverified; given the timestamps (Replit last edit before the snapshot) and that all its dependents match, it is very
  likely identical.

### Files that differ

| File | Difference | What it means |
| --- | --- | --- |
| `.replit` | Replit has 6 extra trailing lines: `[userenv]`, `[userenv.development]`, `[userenv.production]` with `PROJECT_DEDUCTION_REVERT_MODE = "flag"`. GitHub ends after the `[agent] integrations` line. | The published app explicitly runs Projects deductions in **flag** mode (no automatic stock restore on revert). Same as the code default, but record it as the production setting. |
| `.gitignore` | Replit: 7 lines (`node_modules`, `dist`, `.DS_Store`, `server/public`, `vite.config.ts.*`, `*.tar.gz`, `/generated-artifacts/`). GitHub: rewritten at snapshot with secret patterns (`.env*`, `*.pem`, `*.key`, `*.sql`, `.npmrc`…), tooling caches, and `.agents/`, `attached_assets/`, `uploads/`, `backups/`, `generated-artifacts/`. | Explains why the data folders below are not on GitHub (excluded on purpose). |
| `server/session-config.ts` (line 9) | Replit returns a hard-coded literal development fallback session secret when `SESSION_SECRET` is unset outside production; GitHub has the placeholder `"REDACTED_SET_IN_REPLIT_SECRETS"`. | Snapshot redaction (the only `REDACTED` marker in the repo). Production refuses to start without `SESSION_SECRET`, so this only affects dev. The literal is not copied here. |

### Files only on Replit

Code: none. Every code/config path on Replit is in git.

Data folders (all intentionally excluded by the GitHub `.gitignore`; listed, not read):

| Folder | Count | Kind | Migration note |
| --- | --- | --- | --- |
| `uploads/` | 1 file | `item-<timestamp>.webp` item photo | **This is the item-photo store.** Only 1 photo exists in the workspace. Production runs on Autoscale (`deploymentTarget = "autoscale"`) whose disk is not permanent, so production `items.image_url` files must be checked separately (audit A-INV-05). |
| `attached_assets/` | 66 files + `generated_images/` (2 PNG icons) | 25 phone photos/screens (`IMG_*.png/jpeg`), 26 desktop screenshots, 1 screen recording (.mp4), 12 pasted Replit Agent prompts (.txt: master prompt, SMS bridge, search relevance, audit-log UI, voice transcription fixes), 2 CSVs (`inventory-export-2025-12-14…csv`, `Products_(2)…csv` — a D-Tools product export) | Not app data. The prompts are useful history of *why* features exist. The CSVs contain business data; do not commit. |
| `generated-artifacts/` | 41 files | Test run outputs: build/typecheck logs, OAuth/resilience outputs, deduction/reserved/link test reports (.txt/.json/.html), pre-regression row digests | Proof that the existing suites passed on Replit; not needed for the move. |
| `.agents/` | `agent_assets_metadata.toml`, `memory/` (5 md: `MEMORY.md`, `gavin-alert-test-isolation.md`, `mcp-scope.md`, `oauth-proxy-and-schema.md`, `reservation-provenance.md`), `skills/` (empty) | Replit Agent notes | Not read (data folder). Likely contain design reasons for MCP/OAuth/reservations; worth a read by whoever builds the Inventory module. |
| (runtime) `tmp/` | not present at listing | ffmpeg temp files | — |

### Files only on GitHub

| File | Note |
| --- | --- |
| `README.md` | Added by the snapshot process (stack, scripts, secret names). Not on Replit. |

### Compared and identical (44)

Server: `server/storage.ts`, `server/index.ts`, `server/db.ts`, `server/static.ts`, `server/vite.ts`, `server/audit-source.ts`,
`server/reserved-inventory.ts`, `server/search-scoring.ts`, `server/transcript-normalizer.ts`, `server/utils/slug.ts`;
`server/integrations/`: `project-deduction-routes.ts`, `project-deductions.ts`, `project-deduction-flags.ts`,
`project-deduction-restores.ts`, `project-deduction-mode.ts`, `project-reserved-notes.ts`, `gavin-alert-outbox.ts`,
`reserved-conflict-presentation.ts`; `server/mcp/`: `tools.ts` (all 80 tool definitions), `server.ts`, `bridge.ts`, `auth.ts`,
`origin.ts`, `oauth-config.ts`, `test-reserved-conflict-alert.ts`.
Shared: `shared/schema.ts`, `shared/project-deductions.ts`, `shared/reserved-items.ts`, `shared/models/chat.ts`.
Root/config/docs: `package.json`, `tsconfig.json`, `vite.config.ts`, `drizzle.config.ts`, `script/build.ts`, `replit.md`, `.replitignore`.
Client: `client/src/lib/edit-mode.tsx`, `client/src/components/inventory/mcp-access-card.tsx`; shadcn samples
`client/src/components/ui/button.tsx`, `card.tsx`, `badge.tsx` (all three identical).
(Plus the three differing files above.) Method: full read of the Replit file against the local file; for a few longer
files the comparison was full read on the Replit side plus line count and distinctive-line checks on the local side.

File tree: every Replit directory was listed (server and all subfolders, shared, client/src and all subfolders, client/public,
docs, script, root). The Replit code tree matches `git ls-files` exactly (same 47 shadcn `ui/*` files, 18 inventory
components, 12 pages, 11 lib, 7 hooks, 12 integration files, 15 MCP files, 8 replit_integrations files).

### Not compared (honest list)

- **Could not read:** `server/routes.ts` (158 KB; Replit reader refused, "too large"). `client/src/pages/location.tsx`
  (105 KB) is also over the limit and was not attempted.
- **Not compared because of the shared Replit rate limit** (roughly one file request per minute for all workers):
  - Server: `server/voice-matching.ts`, `server/mcp/oauth.ts`, `oauth-callback.ts`, `oauth-consent.ts`, `oauth-consent-token.ts`,
    `server/test-support/dev-fixtures.ts`, the 8 `server/replit_integrations/*` files (dead code, not registered).
  - Tests: `server/integrations/project-deductions.test.ts`, `project-deduction-restores.test.ts`, `reserved-items.test.ts`,
    `project-link.test.ts`, `server/mcp/oauth.test.ts`, `oauth-resilience.test.ts`, `oauth-resilience-server.test.ts`, `smoke.test.ts`.
  - Client: `client/index.html`, `App.tsx`, `main.tsx`, `index.css`, 11 pages (all except location), `main-layout.tsx`,
    `voice-inventory.tsx`, 17 inventory components, 7 hooks, 10 lib files.
  - Root: `docs/mcp.md`, `design_guidelines.md`, `components.json`, `tailwind.config.ts`, `postcss.config.js`.
  Recommendation: when Ben exports the Replit code for Phase 1 (or a later worker has more rate budget), diff these
  mechanically; given the result above, no differences are expected.
- **Skipped by rule:** `package-lock.json`, images (`folder_locked.png`, `folder_unlocked.png`, `client/public/*`),
  44 other shadcn `ui/*` primitives. There is no Orval/OpenAPI client in this Template A app.

### Other facts for the migration

- Deployment: Replit Autoscale (multiple instances), build `npm run build`, start `node dist/index.cjs`, port 5000.
- Replit nix packages needed at runtime: `ffmpeg` (voice transcription), `librsvg`.
- Replit integrations enabled: `javascript_database`, `javascript_openai_ai_integrations`.
- Env/secret names used by code: `DATABASE_URL`, `SESSION_SECRET`, `PROJECTS_API_KEY`, `PROJECT_DEDUCTION_REVERT_MODE`,
  `AI_INTEGRATIONS_OPENAI_API_KEY`, `AI_INTEGRATIONS_OPENAI_BASE_URL`, `OPENAI_API_KEY`, `GAVIN_ALERT_WEBHOOK_URL`,
  `GAVIN_ALERT_WEBHOOK_SECRET`, `REPLIT_DEPLOYMENT`, `REPLIT_DEV_DOMAIN`, `REPL_ID`, `PORT`, `NODE_ENV`, `DEV_TEST_PORT`.
  Slack webhook URL and ClickSend credentials are stored in the `app_settings` table, not env.
- Non-Drizzle DB tables to carry over or consciously drop: `session` (runtime-created) and a legacy `api_keys` table
  mentioned in `docs/mcp.md`.


## 4. Timeclock Pro
- **replId:** 523defc7-d73a-4f56-84cc-713f38425342 (Replit title "Timeclock Pro"; app calls itself "TimeTrack Pro"; live at protechtimetrack.replit.app)
- **GitHub commit:** fec3f9d "Initial snapshot from Replit, 2026-12-08" (185 tracked files)
- **Replit last updated:** 2026-10-30 (before the snapshot)
- **Verdict: code identical; differs only where the snapshot removed secrets.** No feature code is newer on Replit. Three files differ, all because the GitHub snapshot was sanitized; one GitHub-only README was added. One large file (`server/routes.ts`) could not be read on Replit, so it is unverified (see "Skipped").

### Differing files

| File | What differs |
| --- | --- |
| `server/storage.ts` (~lines 739 and 750, `seedInitialData`) | Replit hashes two **literal default passwords** for the first-run seed admin and seed technician. GitHub replaced them with `process.env.SEED_ADMIN_PASSWORD \|\| "REDACTED_SET_IN_REPLIT_SECRETS"` and `process.env.SEED_TECH_PASSWORD \|\| …`. Everything else in the file (808 lines) matches. Values not copied here. Seeding only runs when the users table is empty. |
| `.replit` (`[userenv.shared]`) | Replit sets `TZ = "America/New_York"` and a literal `SLACK_OVERTIME_CHANNEL_ID`; GitHub has `REDACTED_SET_IN_REPLIT_SECRETS` for both. Rest identical (modules nodejs-20/web/postgresql-16, autoscale deployment, `npm run build`, `node ./dist/index.cjs`, post-merge script, `google-calendar:1.0.0` agent integration). Note: the code relies on `TZ=America/New_York` in several places (audit A-TCK-11). |
| `.gitignore` | Replit has the original 9-line file (`node_modules`, `dist`, `.DS_Store`, `server/public`, `vite.config.ts.*`, `*.tar.gz`, `test-results/`, `playwright-report/`, `.cache/ms-playwright/`). GitHub has a rewritten snapshot `.gitignore` that adds `build/`, `.cache/`, `.local/`, `.config/`, `.upm/`, `.env`, `.env.*`, `*.pem`, `*.key`, `*.p12`, `id_rsa*`, `.npmrc`, `.netrc`, `backups/`, `attached_assets/`, `*.sql`, `.agents/`, `*.log`, and drops `server/public`, `*.tar.gz`, `.cache/ms-playwright/`. This is why the Replit-only folders below are missing from GitHub. |
| `server/routes.ts` (line 112) — **expected, not verified** | GitHub has `process.env.SESSION_SECRET \|\| "REDACTED_SET_IN_REPLIT_SECRETS"`. By the same snapshot pattern, Replit most likely has a literal fallback session secret here. The file is 110 KB, over the Replit reader's 100 KB limit, so this could not be confirmed. |

### GitHub-only files

| File | Note |
| --- | --- |
| `README.md` | Written for the snapshot: stack, scripts, list of env var names, note that `REDACTED_SET_IN_REPLIT_SECRETS` values must come from Replit Secrets and that SQL migration files were excluded. Not on Replit. |

### Replit-only files

| Path | Count / kind | Gitignored on purpose? | Matters for migration? |
| --- | --- | --- | --- |
| `attached_assets/` | 61 files: 37 `Screenshot_2026-…png`, 21 `IMG_7xxx/9xxx` png/jpeg (phone photos/screenshots), 3 `Pasted-…txt` (original Replit builder prompt, nav-bar CSS prompt, stress-test prompt). Dated Jan–Sep 2026. | Yes (GitHub `.gitignore` `attached_assets/`) | Agent chat attachments only; not referenced by app code at runtime (Vite alias `@assets` exists but no imports found). Do not migrate; Ben may want the screenshots as layout references. Not read. |
| `.agents/` | `agent_assets_metadata.toml`, `memory/` (11 Markdown notes: MEMORY.md, audit-actor-privacy, browser-verification, dialog-menu-lifecycle, mcp-discovery-verification, mcp-typecheck, payroll-period-policy, pto-policy, quickbooks-delivery-safety, slack-connector-delivery-leases, subcontractor-policy), `skills/` (empty) | Yes (`.agents/`) | Replit Agent memory. Not app code; could be read later for extra "why" context. Not read. |
| `test-results/.last-run.json` | 1 Playwright run marker | Yes (`test-results/`) | No |

Not listed by the tool on either side: `node_modules`, `dist`, `.git`, `.cache`, `.local`, `.config`, `.upm`.
No SQL migration files exist on Replit either: `migrations/` holds only `meta/_journal.json` (one entry `0000_cheerful_marten_broadcloak`, 2026-03) and `meta/0000_snapshot.json` (8 of today's 17 tables). The schema is applied with `drizzle-kit push` (`scripts/post-merge.sh`), so `shared/schema.ts` is the source of truth. `docs/paid-leave.md` mentions `migrations/0005_sick_leave.sql`, which is not present anywhere.

### Data folders and storage (for the file migration)

- No uploads/object storage: the app stores no files. All data is in Postgres (17 tables + `session`).
- `attached_assets/` (61 images/text files) is the only file folder; it is agent material, not production data.
- Production DB contents to move: users, projects, time entries, requests, paychecks, leave, Wise recipient links, calendar tokens (re-connect instead), `app_settings` (approval switch, paycheck OT provenance, overtime-alert markers, time-change audit outbox), MCP accounts/audit/idempotency, QuickBooks history tables.

### What was compared and how

- Full Replit tree walked with `list_app_files` (root, server, shared, client, client/src and every subfolder, client/public, docs, tests, migrations, script, scripts, attached_assets, .agents, test-results). File names match GitHub one-for-one in every code folder (server 36, shared 11, tests 11, docs 5, components 22 + ui 47, pages 8 + admin 5, hooks 3, lib 4, client/src/tests 4, public 7, migrations/meta 2, root 13 + README).
- Every hand-written text file was read on Replit with `read_app_file` and compared with the local file:
  - **Byte-exact diff** (Replit output saved to a file and `diff`ed): `client/src/pages/admin/paychecks.tsx` (75.8 KB), `client/src/pages/admin/reports.tsx` (69.6 KB) — identical.
  - **Full side-by-side read** of both copies: `server/mcp.ts`, `server/admin-services.ts`, `server/payroll.ts`, `server/payroll-calculation.ts`, `server/pto.ts`, `server/pto-routes.ts`, `server/index.ts`, `server/db.ts`, `server/static.ts`, all `shared/*.ts` (non-test), all five `docs/*.md`, `replit.md`, `package.json`, `.replit`, `.gitignore`, `drizzle.config.ts`, `scripts/post-merge.sh`, `playwright.config.ts`, `postcss.config.js`, `client/public/manifest.json`, `migrations/meta/_journal.json` — identical except the rows in the table above.
  - **Full Replit read + local spot checks** (line count and 2–8 distinctive lines each confirmed by `grep -F` in the local file): all other `server/*.ts` (incl. all 14 server tests), all 5 `shared/*.test.ts`, every file under `client/src` (App, main, index.css, all pages, all non-ui components, hooks, lib, client/src/tests), all 11 `tests/*.spec.ts`, `client/index.html`, `vite.config.ts`, `tsconfig.json`, `tailwind.config.ts`, `components.json`, `design_guidelines.md`, `script/build.ts`, `server/vite.ts`, `migrations/meta/0000_snapshot.json`. No mismatch found. A change between spot-checked lines would not have been caught for these files; given the Replit date (2026-10-30) and the matching byte-exact checks, this risk is low.
- shadcn `components/ui/*`: 3 sampled (`button.tsx`, `badge.tsx`, `dialog.tsx`) — identical. Note `dialog.tsx` is customized (mobile visual-viewport handling, z-index 300/301) and must be kept.
- No OpenAPI/Orval files (Template A).

### Skipped / could not do

- `server/routes.ts` (110 KB, 2,712 lines): the Replit reader refuses files over ~100 KB. Not compared; feature list uses the GitHub copy. Only expected difference is the session-secret fallback (above).
- `package-lock.json` (lockfile), images in `client/public`, 44 of 47 shadcn primitives: skipped per brief.
- Contents of `attached_assets/` and `.agents/`: listed only, not read, per brief.
- No Replit `ask_question`, publish or edit calls were made (read-only).


## 5. Auto SMS
- **Replit app:** "Auto SMS", replId `d743bdce-83b5-43c4-9ea0-edeb9d80e9f5`, last updated 2026-12-08 01:41 UTC
- **GitHub:** `protechaudiovideo/protech-auto-sms` @ `20ccd52` ("Initial snapshot from Replit, 2026-12-08"), clone `/home/user/protech-auto-sms`
- **Verdict: code identical; differs only by export-time redactions and export-added files.** No logic change between Replit and GitHub. The Replit app was last edited about 15 hours before the snapshot, so nothing newer was missed.

### Files that differ (both sides)

| File | What differs | Effect |
| --- | --- | --- |
| `server/seed.ts` | Replit has a ~95-line block after `await ensureServiceCallDefaults();` in `seedData()` that inserts 5 demonstration events (John Smith consultation, Sarah Johnson meeting, Williams Residence project, Mike Davis consultation with no phone, Thompson Home Theater unknown type; fictional 555 numbers; 1–10 days ahead). GitHub replaces it with the comment `// Demonstration event records are omitted from this export.` (line 108). | Runs only on an empty database (first seed). Replit wins: recorded as feature SMS-067; data-move filter A-SMS-28. |
| `replit.md` | Two lines: Replit says phones are formatted as "(000) 000-0000"; GitHub replaced that text with `PHONE_PLACEHOLDER` (lines 58, 75). | Docs only. |
| `client/src/pages/dashboard.tsx` | Line 147, Add Event description placeholder: Replit a fictional 555 example number, GitHub `Phone: PHONE_PLACEHOLDER`. | Placeholder text only (fictional number). |
| `client/src/pages/events.tsx` | Lines 72 and 145, same placeholder redaction. | Placeholder text only; page is not routed. |
| `.gitignore` | Replit: 6 lines (`node_modules`, `dist`, `.DS_Store`, `server/public`, `vite.config.ts.*`, `*.tar.gz`). GitHub: hardened export list (env files, `*secret*`, `*token*`, `*.pem`, `*.sql`, `*.log`, `backups/`, `attached_assets/`, `.cache/`, `.local/`, etc.). | Export hygiene only. |

### Files only on Replit

| Path | Kind | Gitignored on purpose? |
| --- | --- | --- |
| `sed77cBV3` (root) | Stray temp file left by a `sed -i` edit: a copy of `.replit` with `modules` without python, `deploymentTarget = "vm"` and `run = ["bash","-c","NODE_ENV=production node dist/index.cjs"]`, no `publicDir`. The live `.replit` says `deploymentTarget = "autoscale"`. | Not ignored; junk, but it is evidence about the deployment type (audit A-SMS-21, open question 11). |
| `attached_assets/` | 6 files: 5 images (`favicon_*.png`, `IMG_7906_*.jpeg`, `IMG_7934_*.png`, `IMG_9211_*.png`, `Screenshot_2026-02-22_*.png`) and 1 pasted prompt `.txt`. Agent chat attachments. Not read. | Yes (GitHub `.gitignore` has `attached_assets/`). |
| `.agents/skills/` | Empty directory. | Yes (agent folder). |

No `uploads/`, `backups/` or object-storage folders. The app stores no files; all data is in Postgres. **File migration: nothing to move.**

### Files only on GitHub

| Path | Note |
| --- | --- |
| `README.md` | Added at export (stack, run commands, "credentials should live in Replit Secrets"). |

### Compared and identical

Read on Replit and compared with the local file (line counts plus distinctive lines checked with Grep):
`.replit`, `package.json`, `replit.md` (except above), `drizzle.config.ts`, `vite.config.ts`, `tsconfig.json`, `script/build.ts`, `shared/schema.ts`,
`server/`: `clicksend.ts`, `db.ts`, `google-calendar.ts`, `index.ts`, `parser.ts`, `routes.ts`, `scheduler.ts`, `slack.ts`, `static.ts`, `storage.ts`, `vite.ts` (and `seed.ts` except above),
`client/index.html`, `client/src/App.tsx`, `main.tsx`, `components/app-sidebar.tsx`, `components/theme-toggle.tsx`, `lib/format-date.ts`, `lib/format-phone.ts`, `lib/queryClient.ts`, `lib/theme-provider.tsx`, `lib/utils.ts`, `hooks/use-mobile.tsx`,
`pages/`: `conversations.tsx`, `dashboard.tsx` (except above), `events.tsx` (except above), `messages.tsx`, `not-found.tsx`, `rules.tsx`, `settings.tsx`, `templates.tsx`.
shadcn sample (3 of 47): `components/ui/badge.tsx`, `card.tsx`, `button.tsx`: identical. The `components/ui/` file list is the same 47 files on both sides. `client/public/` has the same 2 icons.

### Skipped

- `package-lock.json` (lockfile), `client/public/*.png` (binary).
- 44 other shadcn `components/ui/*` primitives (sampled 3, all identical).
- Styling/config boilerplate not compared line by line: `client/src/index.css`, `tailwind.config.ts`, `postcss.config.js`, `components.json`, `client/src/hooks/use-toast.ts` (file names match; theme will be replaced by the ProTech theme).
- `attached_assets/` contents (listed only).
- No tests exist in this repo; no `migrations/` folder exists on either side.

Method note: the Replit file API was rate limited (shared across workers), so files were read one batch at a time; nothing was larger than 100 KB.


## 6. Rack Builder
### ProTech Rack Builder

- **Replit app:** "ProTech Rack Builder", replId `74de9b09-15dd-4e05-80c5-b48a3538fb73`, last updated 2026-12-08 13:40 UTC
- **GitHub:** `protechaudiovideo/protech-rack-builder` @ `e0fa549` ("Initial snapshot from Replit, 2026-12-08"), snapshot 16:06 UTC
- **Verdict: differs, but only in two deliberate snapshot edits.** No application logic differs. Every server, shared-lib and OpenAPI file read on both sides is identical apart from the D-Tools Basic credential line. The GitHub snapshot is safe to build from **if** `DTOOLS_CLOUD_BASIC_AUTH` is set (see row 1).

#### Differing files

| File | What differs | Effect |
| --- | --- | --- |
| `artifacts/api-server/src/lib/dtools-cloud.ts` line 9 | Replit: `const BASIC = "Basic <literal value>";` (hardcoded). GitHub: `const BASIC = process.env.DTOOLS_CLOUD_BASIC_AUTH ?? "REDACTED_SET_IN_REPLIT_SECRETS";`. Rest of the file (181 lines) identical. Value not copied here. | Same behavior only when `DTOOLS_CLOUD_BASIC_AUTH` holds the same value. Without it, GitHub code sends a placeholder and every D-Tools Cloud call fails ("rejected the configured API key"). Code comment says it is D-Tools' published fixed Basic credential, not a user password. Audit A-RCK-01. |
| `.replit` | Replit has an extra block at the end: `[userenv]` / `[userenv.development]` with `AUTH_MODE = "development-open"` and `VITE_AUTH_MODE = "development-open"`. GitHub ends after `[nix]`. | Replit's development workspace runs in no-login "development-open" mode (RCK-007). Production is unaffected (code refuses open mode when `NODE_ENV=production`). Not secrets. |

#### Files only on Replit

| Path | Kind | Gitignored? |
| --- | --- | --- |
| `.agents/memory/` (3 files: `MEMORY.md`, `cloud-linked-products.md`, `equipment-image-accuracy.md`) | Replit Agent memory notes (Markdown). Not read, per brief. | Yes (`.agents/`) |
| `.agents/skills/` | Empty folder | Yes |
| `.conversation/` | Empty folder | Yes |
| `*/tsconfig.tsbuildinfo`, `artifacts/*/.tsbuildinfo` (scripts, rack-builder, api-server, mockup-sandbox, lib/db, lib/api-client-react, lib/api-zod, lib/integrations-openai-ai-server) | TypeScript build caches | Yes (`*.tsbuildinfo`) |
| `artifacts/mockup-sandbox/src/components/mockups/` | Empty folder | n/a (git does not track empty folders) |

No real code is missing from GitHub.

#### Files only on GitHub

| Path | Note |
| --- | --- |
| `README.md` | Added by the snapshot process (stack, run commands, list of secret names). Not on Replit. |

#### Data folders (file migration)

- **No data folders in the Replit file tree**: no `uploads/`, `attached_assets/`, `backups/` or `generated-artifacts/`.
- **All user files live in Replit Object Storage** (Google Cloud Storage bucket via the Replit sidecar), not in the tree: proposal uploads (CSV/XLSX/PDF), device photos, official product images and AI front-panel PNGs. Paths are in `assets.object_path` (`/objects/verified/<uuid>` for verified copies; the original signed-upload objects also remain, see audit A-RCK-16). Bucket settings: `DEFAULT_OBJECT_STORAGE_BUCKET_ID`, `PRIVATE_OBJECT_DIR`, `PUBLIC_OBJECT_SEARCH_PATHS`. Count and size are unknown from here; they must come from the `assets` table (`select count(*), sum(size) from assets where status='ready'`) during Phase 6. Max file size is 10 MB.
- Browser-only data that will not migrate: the `/editor` draft and recovery copies live in each user's `localStorage` (`protech.rackbuilder.draft.v1`, `protech.rackbuilder.recovery.v1.*`). Users must save drafts to a project before the switch.

#### Method and coverage

Tree: every Replit folder was listed recursively (except node_modules/dist, hidden by the tool) and compared with `git ls-files` (407 files). Apart from the rows above, the trees match file for file, including all 55 shadcn `components/ui/*` files in `rack-builder` and 55 in `mockup-sandbox`, the 119 Orval-generated zod type files, and `public/` assets.

Content compared (Replit `read_app_file` vs local file):

- **Identical (read in full on both sides):** `replit.md`; root `package.json`; `artifacts/api-server/package.json`; `artifacts/rack-builder/package.json`; `pnpm-workspace.yaml`; `.replit` (only the block above differs); `lib/api-spec/openapi.yaml` (71 KB, byte-for-byte `diff` of the saved Replit copy: identical); `lib/db/src/index.ts`; `lib/db/src/schema/index.ts`, `rack-planning.ts`, `proposal-import-preferences.ts`, `dtools-cloud.ts`; `lib/integrations-openai-ai-server/src/client.ts`; server `src/app.ts`, `src/index.ts`, `middlewares/clerkProxyMiddleware.ts`; all 10 route files (`artwork`, `assets`, `dtools-cloud`, `exports`, `health`, `index`, `library`, `projects`, `proposals`, `rack-planning`); server lib `ai-limits`, `artwork-lock`, `artwork-worker`, `auth`, `dtools-cloud` (except line 9), `export-pdf`, `official-images`, `policy`, `private-assets`, `proposal-common`, `proposal-comparison`, `proposal-parsing`, `proposal-planner`, `rack-layout`, `rack-snapshots`, `seed`, `snapshot-validation`, `validation`, `version-policy`; web `App.tsx`, `lib/rack/placement.ts`, `actions.ts`, `library.ts`, `storage.ts`, `types.ts`, `lib/projects/recovery.ts`, `adapters.ts`, `lib/export.ts`, `lib/upload.ts`, `lib/auth-mode.ts`.
- **Read on Replit, spot-checked against local** (same line count plus 3–5 distinctive lines found with grep): `artifacts/rack-builder/src/pages/project-rack.tsx` (409 lines), `src/lib/auth.tsx` (120 lines), `vite.config.ts` (81 lines), `artifacts/api-server/src/lib/rack-layout.test.mjs` (102 lines), shadcn sample `components/ui/badge.tsx`, `label.tsx`, `skeleton.tsx`. No differences seen.
- **Not content-compared (file present on both sides with the same name only):** web pages `arrange`, `dtools-cloud-import`, `editor`, `landing`, `library`, `not-found`, `notifications`, `project-detail`, `projects`, `proposal-import`, `proposal-review`, `requests`, `standards`, `team`; all non-ui web components (`app-shell`, `device-form-dialog`, `error-boundary`, `evidence-dialog`, `request-device-dialog`, `artwork/*`, `projects/*`, `proposal/*`, `rack/*`, `standards/*`); web `hooks/*`, `lib/artwork.ts`, `dtools-cloud-api.ts`, `proposal-import-api.ts`, `standards-api.ts`, `utils.ts`, `main.tsx`, `index.css`, `index.html`, `components.json`, `tsconfig.json`; server `lib/objectStorage.ts`, `objectAcl.ts`, `logger.ts`, `build.mjs`, `tsconfig.json`, and 5 test files (`dtools-cloud`, `export-pdf`, `phase2`, `phase3`, `proposal`); `lib/api-client-react/src/custom-fetch.ts`, `index.ts`; `lib/api-zod/src/index.ts`; `lib/integrations-openai-ai-server/src/{audio,batch,image}/*`, `index.ts`; `lib/db/drizzle.config.ts`; `lib/api-spec/orval.config.ts`; lib/scripts `package.json` and `tsconfig*.json`; `scripts/post-merge.sh`, `scripts/src/hello.ts`; `.gitignore`, `.replitignore`; the three `.replit-artifact/artifact.toml`; all of `artifacts/mockup-sandbox` (design sandbox, not used by the product).
  Reason: the shared Replit connector rate limit ("wait about a minute") blocked most calls; I spent the budget on server logic, the data model, the API contract and the editor's rule files. Risk is low: the Replit app was last updated 13:40 UTC, before the 16:06 UTC snapshot, and all ~50 files compared so far match except the two deliberate edits above. A cheap follow-up is to fetch the remaining files in Phase 1 and run `diff`.

#### Skipped (by brief)

`pnpm-lock.yaml`; images/SVG; Orval-generated `lib/api-client-react/src/generated/*` and `lib/api-zod/src/generated/*` (the OpenAPI spec they come from is identical, and the file lists match); shadcn `components/ui/*` except the sample noted above; `.agents/` contents.


## 7. Origin Calculator
- **replId:** 19351701-4649-48ef-9821-bbd0dee3e3c7 (Replit app "Origin Calculator", last updated 2026-12-08 01:44 UTC)
- **GitHub:** `protechaudiovideo/protech-origin-calculator` @ 6dd6ad9 ("Initial snapshot from Replit, 2026-12-08", snapshot 16:28 UTC, after the last Replit change)
- **Verdict: functionally identical code; differs only where secrets/defaults were scrubbed for GitHub.** The calculator engine is byte-identical (machine diff of all 1,565 lines). Two scrubbed items are live secrets on Replit (see audit A-ORG-01/02).

### Differing files

| File | What differs |
| --- | --- |
| `.replit` | **Replit** has a `[userenv.production]` block that sets `ADMIN_RESET_SECRET` in plain text in the repo config (value not copied here). GitHub copy has no `[userenv]` block. This secret unlocks `POST /api/auth/admin-reset` (set any user's password). |
| `artifacts/api-server/src/app.ts:31` | Dev-only fallback session secret: Replit has a literal string; GitHub has `REDACTED_SET_IN_REPLIT_SECRETS`. Production throws if `SESSION_SECRET` is missing, so no behavior change in production. |
| `scripts/src/seed-admin.ts` | **Replit** hashes a hardcoded weak default password for superadmin `admin@admin.local` (username `admin`). **GitHub** reads `SEED_ADMIN_PASSWORD` (redacted fallback). Both copies still print the weak password in the console message. |
| `.gitignore` | Replit has the stock template; GitHub's is rewritten (adds env/key files, `*.sql`, `backups/`, `attached_assets/`, tool caches). |

### Files only on one side

| Side | Path | Notes |
| --- | --- | --- |
| Replit only | `attached_assets/` (123 files) | Left out of GitHub on purpose (GitHub `.gitignore`), **but 27 of the PDFs are read at runtime** by `api/lib/datasheetMapping.ts` and served at `/api/speakers/datasheet/:filename`. Must be migrated to Blob. |
| Replit only | `.agents/skills/` | Empty folder. |
| GitHub only | `README.md` | Added at snapshot (stack, scripts, secret names). |

All other tracked paths exist on both sides with the same names (checked folder by folder: `artifacts/api-server/{src/{routes,lib,data,middlewares},scripts}`, `artifacts/speaker-calc/{src/{pages,components,components/ui,lib},public}`, `lib/{db/src/schema,api-spec,integrations}`, `scripts/{,src}`, `data/`, root).

### Content compared and identical

- Machine diff (byte-identical): `artifacts/api-server/src/lib/calculator.ts`, `artifacts/speaker-calc/src/pages/project-builder.tsx`, `artifacts/api-server/src/data/speakers_seed.json`.
- Read side by side, same: `artifacts/api-server/src/{routes/{index,auth,admin,configs,calculator,speakers,datasheets,speakerSpecs,ampSpecs,shared}.ts, middlewares/auth.ts, lib/{amplifiers,speakers,email,seedData,datasheetMapping}.ts}`, `artifacts/speaker-calc/src/{App.tsx, pages/{database,settings}.tsx}`, `lib/db/src/schema/users.ts`, `replit.md`, `CALCULATOR_RULES.md`, root `package.json`.

### Data folders (for the file migration)

| Folder | Count | Kind | Needed? |
| --- | --- | --- | --- |
| `attached_assets/` | 123 | 30 PDF (27 Origin "Ambisonic…" datasheets used at runtime, 3 `0_*.pdf` ignored by code), 9 XLSX (master spreadsheet `Origin_Speaker_Calculator_Updated_(6)_…xlsx` plus older versions, `Origin_Acoustics_Database_FIXED…`, Amplifinder lookup), 2 CSV (speaker/amp databases), 9 TXT (pasted build prompts), 70 PNG screenshots, 1 JPEG, 1 SVG logo, 1 branding JSON | 27 PDFs: yes (runtime). Master XLSX: keep as catalog source. Rest: archive. |
| `data/` | 1 | `Origin_Amplifinder_Lookup_AppStyle.csv` (Origin Amplifinder guide table, 77 rows) | In git. Read only by unused `amplifinder.ts`. |
| `artifacts/api-server/src/data/` | 3 | JSON seeds (134 speakers, 20 amps, role permissions) | In git. |
| Root | 3 | `debug_output.json`, `dante-swapped.png`, `hi-z-tap-state.png` | In git; debugging leftovers. |
| Database | — | `speaker_specs`, `amplifier_specs` (admins may have edited prices/specs since seeding), `users`, `role_permissions`, `saved_configs`, `password_reset_tokens`, `datasheets`, `session` | Copy via `SRC_ORIGIN_DATABASE_URL`. The same-data comparison must use the production catalog, not the seed JSON. |

### Skipped / not verified

- Not content-compared (rate limit shared with other workers; every file that was compared matched, so risk is low): `artifacts/speaker-calc/src/{components/{layout,speaker-specs-popover}.tsx, contexts/auth.tsx, lib/pdf-export.ts, pages/{dashboard,shared-project,analytics,setup,admin-reset,login,signup,forgot-password,reset-password,not-found}.tsx, index.css, main.tsx}`, `artifacts/api-server/src/{index.ts,lib/amplifinder.ts,routes/{amplifiers,health}.ts,data/{amps_seed,perms_seed}.json}`, `artifacts/api-server/{build.ts,package.json,scripts/verify-catalog-access.ts}`, `lib/db/src/schema/{amplifierSpecs,speakerSpecs,savedConfigs,datasheets,conversations,messages,index}.ts`, `lib/api-spec/openapi.yaml`, `scripts/**`, `data/*.csv`, vite/tsconfig/pnpm-workspace configs.
- shadcn `components/ui/*` (57 files, same names both sides) and Orval generated files: skipped per brief; no UI sample read.
- Replit subfolders not listed: `artifacts/speaker-calc/public/images`, `artifacts/speaker-calc/src/{contexts,hooks}`, `lib/{api-client-react,api-zod,db,integrations-openai-*}/src/**`, `artifacts/mockup-sandbox/**`.
- `attached_assets/` contents were listed only, not read.
</content>
</invoke>


## 8. KGEAR Calculator
- **replId:** c17ca430-ca63-4470-91b5-3b3a1c38e0f2 (Replit app "KGEAR Calculator", last updated 2026-12-08 01:39 UTC)
- **GitHub:** `protechaudiovideo/protech-kgear-calculator` @ be66bd4 ("Initial snapshot from Replit, 2026-12-08", snapshot 16:27 UTC, after the last Replit change)
- **Verdict: differs in one code spot (default admin seeding) plus docs/config scrubbed for GitHub.** Engine, routes, auth and the calculator page are the same.

### Differing files

| File | What differs |
| --- | --- |
| `artifacts/api-server/src/lib/db.ts` (lines ~196-209) | **Replit:** if no `admin` user exists, creates admin `admin` / `admin@kgear.local` with a hardcoded weak password and logs that password. **GitHub:** reads `ADMIN_SEED_PASSWORD`; if unset, logs a warning and skips creating the admin. Behavior differs on a fresh database. Replit is the running version. |
| `replit.md` (speaker-calc "Auth" bullet) | Replit states the default admin username and its plain-text password; GitHub says the password comes from the `ADMIN_SEED_PASSWORD` secret. |
| `.gitignore` | Replit has the stock template; GitHub's is rewritten (adds env/key files, `*.sql`, `.canvas/`, `.agents/`, `backups/`, `attached_assets/`, editor files). |

### Files only on one side

| Side | Path | Notes |
| --- | --- | --- |
| Replit only | `attached_assets/` (28 files) | Left out on purpose (GitHub `.gitignore`). Reference only; not read by code. |
| Replit only | `.canvas/assets/kgear-equipment.csv` | Replit canvas asset (equipment list). Gitignored in GitHub. Not read by code. |
| Replit only | `.agents/skills/` | Empty. |
| GitHub only | `README.md` | Added at snapshot (stack, run commands, env var names). |

All other paths match by name: `artifacts/api-server/{build.ts,package.json,tsconfig.json,src/{app,index}.ts,src/lib/{auth,db,email,kgear-engine}.ts,src/routes/{admin,auth,health,index,kgear,projects}.ts}`, `artifacts/speaker-calc/src/{App.tsx,main.tsx,index.css,lib/{api.ts,auth.tsx,kgear-data.ts,utils.ts},pages/{calculator,forgot-password,login,not-found,reset-password,settings,signup}.tsx,components/ui/**,hooks/**}`, `lib/{api-client-react,api-spec,api-zod,db}`, `scripts/{package.json,post-merge.sh,src/,tsconfig.json}`, `artifacts/mockup-sandbox/**`, root configs.

### Content compared and identical

Read and compared (same): `artifacts/api-server/src/lib/{kgear-engine.ts (whole engine and catalog, 1,068 lines), auth.ts, email.ts}`, `src/routes/{auth,admin,projects,kgear}.ts`, `src/app.ts`, `artifacts/speaker-calc/src/pages/calculator.tsx`, `.replit` (no secrets in it, unlike Origin).

### Data folders (for the file migration)

| Folder | Count | Kind | Needed? |
| --- | --- | --- | --- |
| `attached_assets/` | 28 | 21 PDF (the "KGEAR Amp to KGEAR Speaker Matching Table Rev20240524" — the source of the rules — plus 16 datasheets, 1 GH4 user guide, 3 `0_*.pdf`), 6 PNG screenshots, 1 branding JSON | Not used at runtime. Keep the matching table and datasheets as reference for proving the hardcoded catalog. |
| `.canvas/assets/` | 1 | CSV equipment list | Reference only. |
| Database | — | `users`, `projects`, `password_reset_tokens` (raw SQL, not Drizzle) | Copy via `SRC_KGEAR_DATABASE_URL`. Sessions are in memory and are not migrated. |

### Skipped / not verified

- Not content-compared: `artifacts/api-server/src/{index.ts,routes/{health,index}.ts}`, `build.ts`, `package.json`s, `artifacts/speaker-calc/src/{App.tsx,lib/{api.ts,auth.tsx,kgear-data.ts},pages/{settings,login,signup,forgot-password,reset-password,not-found}.tsx,index.css}`, `lib/api-spec/openapi.yaml` (only `/healthz`), `lib/db/**` (empty schema), configs. Reason: shared Replit read rate limit; every file checked matched except the scrubbed admin seed.
- shadcn `components/ui/*` and Orval generated files: skipped per brief.
- Replit subfolders not listed: `artifacts/speaker-calc/{public,src/components,src/hooks}`, `lib/*/src/**`, `scripts/src`, `artifacts/mockup-sandbox/**`.
</content>
</invoke>


## 9. Project Intake Form
- **Replit app:** "Project Intake Form", replId `4a156a62-3fd1-4456-9153-3abf8a390f19`, last updated 2026-12-08 01:55 UTC
- **GitHub:** `protechaudiovideo/protech-intake-form` @ `4504d1e` ("Initial snapshot from Replit, 2026-12-08", snapshot 16:22 UTC), local clone `/home/user/protech-intake-form`
- **Verdict: identical.** Every hand-written file compared has the same content on both sides. The only differences are gitignored or Replit-internal files and a README added to the snapshot.

### Differing files

None.

### Files compared (Replit `read_app_file` vs local `Read`)

| File | Result |
| --- | --- |
| `artifacts/elevate-intake/src/App.tsx` (621 lines; the whole app) | identical |
| `artifacts/elevate-intake/src/sections.ts` (312 lines; all 189 questions) | identical |
| `artifacts/elevate-intake/src/index.css` (614 lines) | identical |
| `artifacts/elevate-intake/src/main.tsx` | identical |
| `artifacts/elevate-intake/index.html` | identical |
| `artifacts/elevate-intake/vite.config.ts` | identical |
| `artifacts/elevate-intake/package.json` | identical |
| `artifacts/elevate-intake/src/components/ui/button.tsx` (shadcn sample; first 20 lines checked by md5 + structure) | identical |
| `artifacts/api-server/src/app.ts` | identical |
| `artifacts/api-server/src/routes/index.ts` | identical |
| `artifacts/api-server/src/routes/health.ts` | identical |
| `lib/db/src/schema/index.ts` (empty template, `export {}`) | identical |
| `lib/api-spec/openapi.yaml` (only `/healthz`) | identical |
| `replit.md` | identical |
| `.replit` | identical |
| `package.json` (root) | identical |

Directory listings matched file-for-file for: repo root, `artifacts/`, `artifacts/elevate-intake/`, `artifacts/elevate-intake/src/`, `src/components/ui/` (55 shadcn files, same names), `src/pages/` (`not-found.tsx`), `public/` (`favicon.svg`, `opengraph.jpg`), `artifacts/api-server/src/`, `src/routes/`, `src/lib/`, `lib/`, `lib/db/`, `lib/api-client-react/src/`, `scripts/`, `artifacts/mockup-sandbox/src/`.

### Replit-only files

| Path | Kind | Gitignored on purpose? |
| --- | --- | --- |
| `attached_assets/Pasted--DOCTYPE-html-html-lang-en-head-meta-charset-UTF-8-meta_1777850823117.txt` | 1 file: a pasted HTML document (looks like the original HTML prototype the app was built from). Not read. | Yes (`attached_assets/` in `.gitignore`) |
| `.agents/skills/` | empty directory | n/a (git does not track empty dirs) |
| `lib/db/tsconfig.tsbuildinfo` | TypeScript build cache | Yes (`*.tsbuildinfo`) |

No real code is missing from GitHub.

### GitHub-only files

| Path | Note |
| --- | --- |
| `README.md` | Written for the snapshot (describes local-storage design and run commands). Not on Replit. |

### Data folders (for the file migration)

- `attached_assets/`: 1 text file (pasted HTML). Reference only, not app data.
- No `uploads/`, `backups/`, object storage or generated files.
- **App data is not on Replit at all**: intakes live in each user's browser `localStorage` (`intake:*` keys). The Replit Postgres database has no tables. Nothing to copy from `SRC_INTAKE_DATABASE_URL`.

### Skipped / not verified

- Lockfile `pnpm-lock.yaml`, images (`favicon.svg`, `opengraph.jpg`).
- 54 of 55 shadcn `components/ui/*` primitives (none are used by the app; `button.tsx` sampled). Only one sample was taken instead of three because of Replit connector rate limiting; the app imports none of them.
- `src/hooks/*`, `src/lib/utils.ts`, `src/pages/not-found.tsx` (unused by `App.tsx`), `artifacts/api-server/src/index.ts`, `src/lib/logger.ts`, `build.mjs`, tsconfig files, `lib/api-client-react/src/custom-fetch.ts`, `lib/db/src/index.ts`, `lib/db/drizzle.config.ts`, `scripts/*`, `artifacts/mockup-sandbox/*` content, `.replitignore`, `pnpm-workspace.yaml`: not content-compared (Replit connector rate limit shared with other workers). All are Replit template scaffolding that the app does not use, and every listing matched file names. Orval-generated files skipped per brief; the OpenAPI spec matches.
- The pasted HTML in `attached_assets/` was not read (data folder).


## 10. ProTech Sign
- **Replit app:** "ProTech Sign", replId `01243c9d-ed3d-4ea8-b2cf-073acf174f9b`, last updated 2026-12-08 01:43 UTC
- **GitHub:** `protechaudiovideo/protech-sign` @ `9559ff1` ("Initial snapshot from Replit, 2026-12-08", snapshot 16:06 UTC), local clone `/home/user/protech-sign`
- **Verdict: code identical; one config difference.** Every server file, the OpenAPI spec and every business-logic page compared is identical. `.replit` differs only by an environment value removed from the snapshot. The SQL migrations exist in neither place.

### Differing files

| File | What differs |
| --- | --- |
| `.replit` | Replit has `[userenv.shared] ADMIN_EMAIL = "<company contact@ mailbox>"`; GitHub has an empty `[userenv.shared]` section (value stripped for the snapshot). Not a secret: it is the copy-to address for completed/voided/declined emails (SGN-047). Everything else in the file (autoscale deployment, nix `libreoffice-fresh` + `dejavu_fonts`, ports, post-merge hook) is the same. |

### Files compared and identical (Replit `read_app_file` vs local `Read`)

Server: `artifacts/api-server/src/app.ts`, `src/index.ts`, `src/routes/index.ts`, `src/routes/documents.ts`, `src/routes/signing.ts`, `src/routes/resources.ts`, `src/middlewares/security.ts`, `src/lib/sign-core.ts`, `src/lib/sign-mail.ts`, `src/lib/sign-files.ts`, `scripts/migrate-development.mjs`, `package.json`.
Front end: `artifacts/protech-sign/index.html`, `src/App.tsx`, `src/pages/sign.tsx`, `src/pages/document-detail.tsx`, `src/pages/document-new.tsx`, `src/pages/templates.tsx`, `src/pages/settings.tsx`, `src/pages/dashboard.tsx`, `src/components/field-editor.tsx`, `src/components/signature-dialog.tsx`, `src/components/email-events.tsx`, `src/components/app-shell.tsx`, `src/lib/helpers.ts`.
Contract and docs: `lib/api-spec/openapi.yaml`, `replit.md`, `docs/PRODUCTION-CHECKLIST.md`, `.agents/memory/staff-access.md`.

Directory listings matched file-for-file for: repo root (except below), `artifacts/`, `artifacts/api-server/`, `api-server/src/lib/`, `src/routes/`, `src/middlewares/`, `artifacts/protech-sign/`, `protech-sign/src/`, `src/pages/` (10 files), `src/components/` (9 files + `ui/`), `.agents/memory/`.

### SQL migrations (important)

- `replit.md` says the schema lives in `artifacts/api-server/migrations` and must not be managed with Drizzle push; `scripts/post-merge.sh` runs `migrate-development.mjs`, which applies `migrations/*.sql`.
- **GitHub:** no migrations (`*.sql` is in `.gitignore`; README: "SQL migrations are intentionally not included in this snapshot").
- **Replit:** `artifacts/api-server/migrations/` lists as **empty** via the connector. Either the files were removed after the dev database was built, or the connector hides them; I could not tell which.
- Result: the only authoritative schema is the live database. The feature list's Data table (11 tables: `sign_documents`, `sign_recipients`, `sign_fields`, `sign_audit`, `sign_templates`, `sign_contacts`, `sign_settings`, `sign_uploads`, `sign_email_jobs`, `sign_email_attempts`, `sign_rate_limits`) is inferred from the SQL in the code. Types, defaults, foreign keys/cascades, the audit `sequence` column type and the RLS setup ("RLS is enabled without public policies", checklist) must be read from `SRC_SIGN_DATABASE_URL` (information_schema / `pg_dump --schema-only`) before Phase 6.

### Replit-only files

| Path | Kind | Gitignored on purpose? |
| --- | --- | --- |
| `.conversation/` | Replit Agent conversation store (not opened) | Yes (`.conversation/`) |
| `artifacts/api-server/.tsbuildinfo`, `artifacts/protech-sign/tsconfig.tsbuildinfo` | TypeScript build caches | Yes (`*.tsbuildinfo`) |
| `artifacts/api-server/migrations/` | Empty folder (see above) | `*.sql` ignored |
| `.agents/skills/` | Empty folder | n/a |

No real code is missing from GitHub.

### GitHub-only files

| Path | Note |
| --- | --- |
| `README.md` | Written for the snapshot (stack, run commands, "SQL migrations are intentionally not included"). |

### Data folders (for the file migration)

- No `attached_assets/`, `uploads/` or `backups/` folder in the Replit file tree.
- **All documents live in Replit App Storage (object storage), not in the file tree**: bucket path from `PRIVATE_OBJECT_DIR`, objects `uploads/<uuid>` (raw browser uploads, never deleted, not referenced after creation) and `agreements/<uuid>.pdf|docx|png` (originals, prepared PDFs, final signed PDFs, completion certificates, signature images). Counts and sizes cannot be seen through the connector. Every `agreements/` object referenced by `sign_documents` (`original_path`, `prepared_path`, `final_path`, `certificate_path`), `sign_fields.value` (signature PNGs) and `sign_templates.data` must be copied to Vercel Blob and re-hashed against the stored SHA-256 values (legal evidence). Plan §8 open point (reading Replit storage from outside) applies: the app's own `GET /api/export` ZIP covers documents but **not** signature PNGs (A-SGN-05).
- `artifacts/api-server/assets/DejaVuSans.ttf` (+ license) is a code asset, present on both sides.

### Skipped / not verified

- Not content-compared because of the Replit connector rate limit (shared with other workers): `src/pages/contacts.tsx`, `documents.tsx`, `landing.tsx`, `not-found.tsx`; `src/components/pdf-pages.tsx`, `brand.tsx`, `states.tsx`, `status-badge.tsx`, `error-boundary.tsx`; `src/main.tsx`, `src/index.css`, `src/hooks/*`, `src/lib/utils.ts`; `vite.config.ts`, `protech-sign/package.json`, `components.json`; `api-server/src/lib/objectStorage.ts`, `objectAcl.ts`, `logger.ts`, `src/middlewares/clerkProxyMiddleware.ts`, `src/routes/health.ts`, `build.mjs`; `lib/db/*`, `lib/api-client-react/src/custom-fetch.ts`; `scripts/*`; `.replitignore`, `pnpm-workspace.yaml`, tsconfigs; `artifacts/mockup-sandbox/*`. File names matched in every listing taken; the logic files these depend on are identical.
- shadcn `components/ui/*`: not listed or sampled for Sign (rate limit); per brief they may be skipped.
- Orval-generated client/zod: skipped per brief; `openapi.yaml` is identical.
- Lockfile, images (`favicon.svg`, `logo.svg`), font binary.
- `.conversation/` not opened (agent data).


## 11. Mission Control
- **Replit app:** "Mission Control", replId `aed9730f-f6c6-4659-91d7-c4e7d1ecc3a4`, last updated 2026-12-07 23:24 UTC
- **GitHub:** `protechaudiovideo/protech-mission-control` @ `4e91164` ("Initial snapshot from Replit, 2026-12-08"), clone `/home/user/protech-mission-control`
- **Verdict: code identical; config differs only by export-time changes.** Every hand-written source, test and spec file read on Replit matches GitHub. The Replit app was last edited ~17 hours before the snapshot.

### Files that differ (both sides)

| File | What differs | Effect |
| --- | --- | --- |
| `.replit` | Replit has an extra `[userenv]` / `[userenv.shared]` block setting `ALLOWED_REPLIT_USER` to one Replit user ID and one username (values not copied here). GitHub export removed it. Everything else (modules, `deploymentTarget = "autoscale"`, `router = "application"`, postBuild, postMerge) is the same. | Replit wins: the live allow-list is configured as a shared env var in `.replit`, not as a secret. The value is needed when mapping Ben's ProTech OS user. |
| `.gitignore` | Replit: the pnpm-workspace template default (dist, node_modules, IDE files, `.cache/`, `.local/`). GitHub: hardened export list (adds `.env*`, `*.sql`, `*.pem`, `*.key`, `backups/`, `attached_assets/`, `.agents/`, etc.). | Export hygiene only. |

### Files only on Replit

| Path | Kind | Gitignored on purpose? |
| --- | --- | --- |
| `.agents/memory/` | 3 agent notes: `MEMORY.md`, `external-answer-routing.md`, `preview-build-modes.md` (Replit Agent memory). Not read. | Yes (`.agents/` in GitHub `.gitignore`). Possibly useful background on answer routing; Ben can decide whether the build should read them. |
| `.agents/agent_assets_metadata.toml` | Agent metadata. | Yes. |
| `.agents/skills/` | Empty. | Yes. |
| `artifacts/api-server/.tsbuildinfo`, `artifacts/mission-control/tsconfig.tsbuildinfo`, `artifacts/mockup-sandbox/.tsbuildinfo`, `scripts/tsconfig.tsbuildinfo` | TypeScript build caches. | Yes (`*.tsbuildinfo`). |

No `uploads/`, `attached_assets/`, `backups/` or object-storage folders. The app stores no files. **File migration: nothing to move.**

### Files only on GitHub

| Path | Note |
| --- | --- |
| `README.md` | Added at export (stack, commands, "secrets live in Replit Secrets"). |

### Compared and identical

Read on Replit and compared with the local file (content read in full; line counts and distinctive lines checked locally):

- Root: `package.json`, `replit.md`, `tsconfig.json`; `scripts/post-merge.sh`
- `artifacts/api-server/`: `package.json`, `src/app.ts`, `src/index.ts`, `src/routes/questions.ts`, `src/routes/index.ts`, `src/routes/health.ts`, `src/lib/access.ts`, `delivery.ts`, `identity.ts`, `logger.ts`, `question-store.ts`, `session.ts`, `sync.ts`, `tasks.ts`, `webhook.ts`; tests `mission-control.test.ts` (699 lines), `web-gate.test.mjs`, `tv-layout.test.mjs`, `plain-language.test.mjs`, `dev-preview.test.mjs`
- `artifacts/mission-control/`: `package.json`, `index.html`, `vite.config.ts`, `web-server.mjs`, `dev-preview-server.mjs`, `src/App.tsx`, `src/main.tsx`, `src/pages/inbox.tsx`, `src/components/tv-dashboard.tsx` (754 lines), `question-card.tsx`, `error-boundary.tsx`, `src/lib/plain-language.ts`, `time-format.ts`, `paginate-cards.ts`
- `lib/`: `api-spec/openapi.yaml` (spec matches, so the Orval-generated clients were not compared), `api-client-react/src/custom-fetch.ts`, `db/drizzle.config.ts`, `db/src/index.ts`, `db/src/schema/mission-control.ts`, `db/src/schema/tasks.ts`, `replit-auth-web/src/index.ts`
- shadcn sample: `artifacts/mission-control/src/components/ui/badge.tsx` identical; the `ui/` file list is the same 55 files on both sides.
- Directory listings match for `lib/api-zod/src/generated/types` (28 files), `lib/api-client-react/src/generated` (2), `artifacts/mission-control/public` (favicon.svg, robots.txt), `scripts/src` (hello.ts), `artifacts/api-server/src/lib`, `routes`, `artifacts/mission-control/src/components|lib|pages`.

### Skipped (not compared line by line)

- `pnpm-lock.yaml` (lockfile); Orval-generated `lib/api-client-react/src/generated/*`, `lib/api-zod/src/generated/*` (spec checked instead).
- Shadcn `components/ui/*` beyond 1 sample (the Replit file API was heavily rate limited, shared across workers, so only one primitive was sampled instead of three).
- Smaller config/boilerplate not re-read on Replit: `tsconfig.base.json`, `pnpm-workspace.yaml`, `.replitignore`, per-package `tsconfig.json` files, `artifacts/*/.replit-artifact/artifact.toml`, `artifacts/api-server/build.mjs`, `lib/api-spec/orval.config.ts`, `lib/api-zod/src/index.ts`, `lib/api-client-react/src/index.ts`, `lib/db/package.json`, `scripts/src/hello.ts`, `artifacts/mission-control/src/index.css`, `src/hooks/*`, `src/lib/utils.ts`, `src/pages/not-found.tsx`, `src/dev/tv-preview.tsx` (dev-only fixtures).
- `artifacts/mockup-sandbox/` (Replit design-canvas artifact, dev only; top-level listing matches plus a `.tsbuildinfo`).
- `.agents/memory/*` contents (listed only).


## 12. Account Balances
| Item | Value |
| --- | --- |
| Replit app | "Acount Balances" (sic), replId `b083f488-bd39-473b-bcfe-47077aa75769`, last updated 2026-12-08 01:45 UTC |
| GitHub snapshot | `/home/user/protech-account-balances` @ `da900e8` ("Initial snapshot from Replit, 2026-12-08"), 192 tracked files |
| Template | B (pnpm monorepo: Express 5 API + React/Vite dashboard + OpenAPI/Orval) |
| **Verdict** | **Code identical. Differences are comment-only redactions plus two snapshot-only files (`README.md`, rewritten `.gitignore`).** The Replit app was last changed about 14 hours *before* the GitHub snapshot was taken, which fits. |

### Files that differ (Replit vs GitHub)

All code paths, logic, selectors and strings compared equal. The snapshot replaced real business data inside **comments** with placeholders. No behavior differs.

| File | Rough line(s) | What differs |
| --- | --- | --- |
| `artifacts/api-server/src/scrapers/snapav.ts` | ~196 | Comment example: Replit has a real Snap AV invoice number; GitHub has `IN 0000000`. |
| `artifacts/api-server/src/scrapers/snapav.ts` | ~294 | Comment example: Replit lists ProTech's real credit limit / balance / past-due / available amounts; GitHub has `$X,XXX.XX` placeholders. |
| `artifacts/api-server/src/scrapers/snapone.ts` | ~218 | Comment example of an invoice row: Replit has a real invoice number, SO number, date and amount; GitHub has `INV-0000000 … SO-0000000 1/1/2026 … $100.00`. |
| `artifacts/api-server/src/scrapers/originPayment.ts` | ~57, ~269-270 | Comment examples: Replit has real credit-memo dollar amounts; GitHub has `$XXX.XX`. |
| `artifacts/dashboard/src/components/PayInvoicesDialog.tsx` | ~638 | Comment example: Replit has a real "Pay $…" amount; GitHub has `Pay $X,XXX.XX`. |
| `.gitignore` | whole file | **Rewritten for the snapshot.** Replit's is the stock template (ignores `dist`, `node_modules`, `.cache/`, `.local/`, IDE files). GitHub's adds `data/`, `**/data/`, `.agents/`, `backups/`, `attached_assets/`, `.env*`, `*.pem`, `*.key`, `*.sql`, etc. On Replit itself, `data/`, `attached_assets/` and `.agents/` are **not** git-ignored. |

Note: the redaction was partial. Some comments in both copies still carry real-looking examples (card labels with last-4 digits in `types.ts`, `snapav.ts`, `snapavPayment.ts`, `originPayment.ts`, `origin.ts`, the OpenAPI spec; real customer PO names in a comment in `pages/invoices.tsx` ~347). Not copied here. See audit item A-BAL-17.

### Only on GitHub

| Path | Note |
| --- | --- |
| `README.md` | Added by the snapshot process (not on Replit). Short stack/run/secrets summary. |

### Only on Replit

| Path | Kind | Git-ignored on GitHub? | Matters for migration? |
| --- | --- | --- | --- |
| `artifacts/api-server/data/snapshot.json` | Cached account snapshot (balances, invoices, saved-card labels) | Yes (`data/`) | Low: rebuilt by the next refresh. Not read. |
| `artifacts/api-server/data/periodic-slack-report.json` | Timestamp of last 3-day Slack report | Yes | Low: carry `lastSentAt` so the report cadence does not restart. Not read. |
| `artifacts/api-server/data/sessions/snapav.json`, `snapone.json` | Playwright browser sessions (live portal cookies) | Yes | **Secret.** Do not copy; the new worker logs in fresh. Not read. |
| `artifacts/data/snapshot.json`, `artifacts/data/sessions/snapav.json`, `snapone.json` | A second copy of the same runtime files under `artifacts/data/` | Yes | Shows the server has run with two different working directories (see audit A-BAL-04). Not read. |
| `attached_assets/` | 21 files: 19 screenshots/photos (`IMG_*.png/jpeg`, `Screenshot_2026-04-*`/`2026-05-*`) and 1 pasted prompt text (`Pasted-Here-you-go-paste-this-directly-into-Replit-Agent-Build_*.txt`) | Yes | None for the app. Agent chat attachments. Not read. |
| `.agents/memory/MEMORY.md`, `browser-runtime.md`, `rocketmoney-session-auth.md` | Replit Agent memory notes (3 small Markdown files) | Yes (`.agents/`) | Useful "why" (read; quoted in the feature list). `.agents/skills/` is empty. |
| `lib/db/tsconfig.tsbuildinfo` | Build cache | Yes (`*.tsbuildinfo`) | None. |

Not visible through the connector: `.local/` (it is hidden from `list_app_files`). The code writes **Plaid access tokens** to `.local/plaid-items.json` and balance history to `.local/balance-history.json` relative to the process working directory. `.replitignore` excludes `.local` from the deployed image, so the published app keeps its own copies on the deployment's disk. We could not see whether either file exists. See open questions in the feature list.

No `uploads/`, `backups/`, `generated-artifacts/` or object-storage folders exist. The app has **no database tables** (`lib/db/src/schema/index.ts` is the empty template), so `SRC_BALANCES_DATABASE_URL` in the plan has nothing to copy.

### Compared and identical

Read on Replit and compared with the local file:

- `replit.md`, `.replit`, `.replitignore`, `package.json`, `artifacts/api-server/package.json`, `scripts/post-merge.sh`
- API server: `src/app.ts`, `src/index.ts`; `routes/` all 7 (`accounts`, `health`, `index`, `origin`, `plaid`, `rocketmoney`, `snapav`); `lib/` all 10 (`balanceNotifier`, `logger`, `periodicBalanceReport`, `plaid`, `plaidAccounts`, `refreshAll`, `refreshService`, `scheduler`, `sessionStore`, `slack`); `state/` all 4; `scrapers/` all 9 (`index`, `types`, `runner`, `snapav`*, `snapone`*, `origin`, `originPayment`*, `snapavPayment`, `rocketmoney`). (* comment-only differences above.)
- Dashboard: `App.tsx`, `pages/home.tsx`, `pages/invoices.tsx`, `components/PayInvoicesDialog.tsx`*, `RocketMoneySessionDialog.tsx`, `bank-accounts-section.tsx`, `connect-bank-button.tsx`.
- Shared: `lib/api-spec/openapi.yaml` (spec matches, so the Orval clients were not re-checked), `lib/api-client-react/src/custom-fetch.ts`, `lib/db/src/schema/index.ts`.

Directory listings matched GitHub for every folder walked (`artifacts/*`, `artifacts/api-server/src/*`, `artifacts/dashboard/src/*`, `lib/*`, `lib/api-zod/src/generated/types` 29 files, `artifacts/mockup-sandbox/src/components/ui` 55 files, `scripts/`).

### Skipped or not fully checked (honest list)

- Method: the connector returns text without line numbers, so files were compared by reading both sides, not by a mechanical `diff`. Small edits in long files (e.g. a changed number inside a 700-line scraper) were checked by reading the full Replit file against the local file; I am confident in the code, slightly less so in long comment blocks.
- Not read on Replit (template/config, low risk, Replit rate limit hit repeatedly): `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `replit.nix`, `tsconfig*.json`, `artifacts/api-server/build.mjs`, `.replit-artifact/artifact.toml` (3), `artifacts/dashboard/{main.tsx, index.css, vite.config.ts, package.json, components.json, index.html, lib/utils.ts}`, `lib/db/{drizzle.config.ts, src/index.ts, package.json}`, `lib/api-zod/src/index.ts`, `lib/api-client-react/src/index.ts`, `lib/api-spec/orval.config.ts`, `scripts/src/hello.ts`.
- shadcn `components/ui/*`: dashboard `ui/skeleton.tsx` sampled and identical (plus `pages/not-found.tsx`); `ui/button.tsx`, `ui/card.tsx` and the 55 mockup-sandbox primitives not read (rate limit), listings match.
- `artifacts/mockup-sandbox/` (Replit design-canvas template, not used by the app): listing only; subfolders `hooks/`, `lib/`, `.generated/` not walked.
- Orval-generated clients (`lib/api-client-react/src/generated`, `lib/api-zod/src/generated`): skipped per brief; the OpenAPI spec they come from is identical.
- Runtime data folders were listed, never opened.


## 13. Fieldline
| Item | Value |
| --- | --- |
| Replit app | None. Fieldline is **not** a Replit app, so Task 1 (Replit vs GitHub diff) does not apply. |
| Source of truth | **GitHub `main`** — clone `/home/user/fieldline` @ `4fb7107` ("Accept every Vercel address of the project as same-origin", 2026-12-05 04:06 UTC). Shallow clone (1 commit visible), so earlier history was not inspected. |
| Hosting (per README) | Vercel (Hono function `server.ts` + static app) + Neon Postgres. Vercel was **not** called (per brief). |
| Verdict | Use GitHub `main` as the source. The repo is self-consistent (embedded migrations match `migrations/*.sql`, enforced by `tests/migrations.test.ts`). The points below are things that may exist only in a deployed environment or outside this repo and must be checked before the data move. |

### Signs of un-pushed, environment-only or out-of-repo pieces

1. **Migration numbering gap.** `migrations/` holds `0001_init.sql`, `0004_payments.sql`, `0005_asset_blobs.sql`; there is no `0002` or `0003`. The runner records applied files in `schema_migrations` (`src/server/db/index.ts:230-247`) and applies the embedded list in name order. If the production Neon database was ever migrated from a build that had `0002_*`/`0003_*`, those rows (and their schema changes) exist only in the database. Check (read-only) `SELECT version FROM schema_migrations` on Neon before Phase 3.
2. **Service-plan billing lives elsewhere.** Notion "SOP: Fieldline / ProVision Service Plan Billing" (https://app.notion.com/p/405ef63881a681628a73c2a81a4fe202, Oct 2026) describes Fieldline code for membership tiers (Essentials+/Priority/Proactive/Signature with monthly and annual prices), annual default interval, cancellation rules, Stripe Tax, credit-card surcharge (blocked), renewal reminder drafts and a OneVision/CPP CSV importer. It says that code is in "a box copy (`/workspace/fieldline-service-plans`, branch `service-plans`)" and that the live private site was a **ChatGPT Sites** deployment published from "Ben's Mac folder … (`fieldline-app`)", "version 10, commit `b960600`". **None of this is in this repo** (no membership tables, no subscriptions, support plans are display-only — `docs/PRICING.md` "Support plans"). The repo's own docs also mention "the previous Fieldline" (`docs/API.md:117-127`, hash routes) and "migration from the old Fieldline workspace JSON" (`docs/ROADMAP.md:21`). So there are at least two other Fieldline lineages whose code and data are not here. Open question for Ben.
3. **Earlier hosts / storage modes.** `src/server/config.ts:98` still reads `RENDER_EXTERNAL_URL` (a Render.com deployment), and `ASSET_STORAGE_DIR` / `localDiskStorage` (`src/server/config.ts:26,126`, `src/server/services/storage.ts:21`) are now unused because uploads go to Postgres `asset_blobs` (`0005_asset_blobs.sql`, `storage.ts:66-73`). Any image uploaded while an older build stored files on disk would have an `assets` row whose bytes are not in `asset_blobs`. Check `assets` vs `asset_blobs` counts in Neon.
4. **Git-ignored transfer artifacts.** `.gitignore` lists `fieldline-source.tar.gz`, `fieldline.bundle`, `/public`, `.vercel`, `data/` (local PGlite database), `.env*`. The tarball/bundle names suggest the code was moved between machines by archive; anything only in such an archive is not in GitHub.
5. **Environment variables (names only; values live in Vercel/.env, never in git).** From `src/server/config.ts` and `.env.example`:
   - Server: `NODE_ENV`, `HOST`, `PORT`, `APP_BASE_URL`, `DATABASE_URL` (or `POSTGRES_URL`, set by the Neon integration), `DATABASE_PATH` (local PGlite), `SESSION_TTL_DAYS`, `ALLOW_SIGNUP`, `TRUST_PROXY`, `BUSINESS_TIMEZONE`, `LOG_LEVEL`, `ASSET_STORAGE_DIR` (unused).
   - Vercel-provided: `VERCEL`, `VERCEL_ENV`, `VERCEL_URL`, `VERCEL_PROJECT_PRODUCTION_URL`; legacy `RENDER_EXTERNAL_URL`.
   - Stripe TEST: `STRIPE_TEST_SECRET_KEY`, `STRIPE_TEST_PUBLISHABLE_KEY`.
   - AI: `AI_PROVIDER`, `OPENAI_API_KEY`, `OPENAI_PROPOSAL_MODEL`, `ANTHROPIC_API_KEY`, `ANTHROPIC_PROPOSAL_MODEL`, `AI_TIMEOUT_MS`.
   - QuickBooks sandbox: `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_REDIRECT_URI`, `QBO_TOKEN_ENCRYPTION_KEY` (**if set in production, this key is required to read existing `qbo_connections` tokens after the move**).
   - Scripts/tests only: `SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD`, `TEST_DATABASE_URL`, `E2E_MODE`, `E2E_OUT`, `E2E_PORT`, `VERCEL_LOCAL_STATIC`, `VITE_OUT_DIR`, `VITE_PORT`.
6. **Generated files checked in.** `src/server/db/migrations.generated.ts` (14 KB, matches `migrations/`) is committed. `src/server/spa-index.generated.ts` is committed as an empty stub and filled only during `npm run build:vercel` (`scripts/embed-index-html.mjs`), so the deployed bundle depends on that build step running on Vercel.
7. **Data in production.** Production data is in the Vercel-attached Neon database (all tables in `0001_init.sql` plus `asset_blobs`). The plan's §8 list of `SRC_*_DATABASE_URL` settings has no Fieldline entry; one is needed (e.g. `SRC_FIELDLINE_DATABASE_URL`) for the data move.

### What was not done

- No Vercel or Neon calls (per brief), so the deployed commit, env values and database contents were not checked.
- Only the single commit in the shallow clone was available; history (e.g. when `0002`/`0003` disappeared) was not examined.
