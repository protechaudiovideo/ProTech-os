# Phase 6 plan: moving the data

How the Replit apps' data gets into ProTech OS (plan §8). Written Dec 10 while Phase 5 is finishing, so the copy can
be rehearsed as soon as Ben adds the source addresses.

## How it works

- **A "Data move" page in Admin** (Admin only) runs the copy and shows the checks. It runs inside ProTech OS as
  background jobs, in short steps that pick up where they left off, so a large table never hits Vercel's time limit.
- **Sources are only read.** Each app's production database is opened read-only (the connection itself refuses
  writes; a test proves it). The addresses come from Vercel settings `SRC_<APP>_DATABASE_URL` (plan §8). Nothing on
  Replit changes.
- **Rehearsal first.** On the preview the copy goes into the preview's own database, which is separate from
  production. The production copy is refused unless `ALLOW_PRODUCTION_DATAMOVE=true` is set, which only happens after
  Ben signs off on the rehearsal (plan §10).
- **Safe to run again.** Rows keep their original ids, and a rerun updates instead of duplicating.
- **People** are matched to ProTech OS users by email. **Customers** are matched to the D-Tools customer list with
  the same matching as Phase 2. Anything unmatched is listed for Ben.
- **Checks for every table:** row counts (source vs copied, with planned exclusions such as demo rows and old login
  tables), money totals where there is money, and sample records compared field by field. If the production database
  has a column the copy doesn't know about, the check says so instead of silently dropping it.

## What is copied

| App | Copied | Not copied |
| --- | --- | --- |
| Projects, Inventory, Timeclock, ProTrack | All app tables (same table names in ProTech OS) | Their logins and sessions (ProTech OS login replaces them) |
| Sign, KGEAR, Origin, Rack Builder, Auto SMS, Mission Control | All data the module uses | Logins, sessions; Auto SMS demo events (SMS-067) |
| Intake Form | Nothing to copy: the Replit database is empty (intakes live in browsers) | |
| Account Balances | Nothing: it has no database; logins are entered again (D-33) | Plaid, Rocket Money (not built) |
| ProTrack Gmail tokens, Amazon cookies | | Never copied; reconnect in ProTech OS |
| Fieldline (Proposals) | Only if it has a production database; it was new | |

## Files (photos, signed PDFs, uploads, datasheets)

Replit's file storage (a Google Cloud bucket) can only be read from inside each Replit app, so each app's files
are **sent** to ProTech OS by a reviewed export script that a person runs once in that app's Replit **Shell**.
How it works and is tested: `docs/datamove.md` "Files". Built Dec 10.

| App | Where the files are | What moves | Where ProTech OS keeps them | Limit per file |
| --- | --- | --- | --- | --- |
| Projects | Replit file storage, top of the bucket | `manuals/<file>`, `project-documents/<project>/<id>-<name>` | `projects/<same path>` (rows keep `/os-manuals/manuals/…` and `storage_key`) | 50 MB |
| ProTrack | Replit file storage, `<PRIVATE_OBJECT_DIR>/uploads/<id>` | package photos | `protrack/objects/uploads/<id>` (rows keep `/objects/uploads/<id>`) | 25 MB |
| Rack Builder | Replit file storage, `<PRIVATE_OBJECT_DIR>/verified/<id>`, `uploads/<id>` | artwork, imports | `rackbuilder/verified/<id>`, `rackbuilder/uploads/<id>` (the copy sets `assets.object_path` to that key) | 10 MB |
| Sign | Replit file storage, `<PRIVATE_OBJECT_DIR>/agreements/<id>.<ext>` | original, prepared and signed PDFs, signature images, certificates | `sign/agreements/<id>.<ext>` (the copy maps `/objects/agreements/…` to that key) | 30 MB |
| Inventory | The app's own `uploads/` folder | item photos | `inventory/uploads/<file>` (rows keep `/uploads/<file>`) | 10 MB |
| Origin | Datasheet PDFs that came with the app's code | nothing: already in ProTech OS | | |

Sign's raw `uploads/` (temporary upload copies) and anything else outside these folders is counted and shown as
"not part of this move", never sent.

### What a person does, per app (written so a bot can follow it)

Who: **steps 1 and 7 need a ProTech OS Admin login** (a person's session: bot tokens cannot make codes).
**Steps 2–6 need Ben's Replit login** (or a Replit login Ben gives GrokBot). Nothing else needs a password or key.
Do the apps one at a time. Repeat for: Projects, ProTrack, Rack Builder, Sign, Inventory.

1. **Make an import code.** In ProTech OS (the preview for the rehearsal, production for the final move) open
   Admin → Data move, scroll to **Files**, find "<App> files" and press **Create import code**. A box shows one line:
   `curl -fsS 'https://<ProTech OS address>/api/import-files/script/ptfi_…' | node -`
   Press **Copy**. It is shown only once; it works for this one app, for 24 hours, until the export finishes, or until
   revoked. Treat it like a password: paste it only into that app's Replit Shell.
2. **Open the app's Shell on Replit.** Sign in to Replit, open the app's Repl (the workspace, not the published
   site), and open the **Shell** tab (Tools → Shell). Do not change any file, do not press Run/Publish, do not
   install anything.
3. **Check the folder.** Type `pwd` (it shows the Repl's folder, normally `/home/runner/workspace`). The script
   checks the rest itself and stops if this is not the expected app.
4. **For Projects, ProTrack, Rack Builder and Sign only:** type `echo $PRIVATE_OBJECT_DIR`. It should print
   something like `/replit-objstore-…/.private`. If it prints nothing, find the value in the Repl's Secrets (or the
   Object Storage tool: the bucket id, then `/.private`), type `export PRIVATE_OBJECT_DIR='<that value>'` and Enter.
5. **Paste the line from step 1 and press Enter.** It prints `ProTech OS file export: <App> -> <address>`, how many
   files it found, one line per file (`sent`, `had it` = already in ProTech OS, `refused`, `FAILED`), then
   `Summary for <App>: … sent, … already in ProTech OS, … failed` and `This import code is now used up.` A storage
   library warning such as "The `credentials` option is deprecated" is harmless (the app prints it too).
6. **If it stopped part way** (closed tab, network): paste the same line again; files already sent are skipped.
   If it printed `curl: (22) … error: 401` or `410`, the code is wrong, used, revoked or expired: go back to step 1.
   If the summary lists failures: note them, make a new code (step 1) and run again; files already sent are
   skipped. A failure that repeats (e.g. "Not one of … file folders", "over the limit") goes to Ben.
7. **Check in ProTech OS.** Back on Admin → Data move → Files, the app's card shows the checks:
   - *received*: every file the export listed arrived (count and size), or which did not;
   - *refused / not moved*: files outside the app's folders or over the limit, and other folders seen;
   - *summary*: the export's own counts and failures;
   - *references*: every file the module's copied rows point to arrived (or was made in ProTech OS); the missing
     ones are listed. Run this after the app's **data** copy, so the rows are there.
   If a code was made but not used, press **Revoke**.

**Preview protection.** If the preview deployment has Vercel Authentication switched on, the Replit Shell cannot
reach it (curl shows error 401 or a login page). Ben chooses: switch it off for the rehearsal, or create a
"Protection Bypass for Automation" secret in Vercel (**you only**), type it in the Shell as
`export VERCEL_AUTOMATION_BYPASS_SECRET='…'` (never into a chat or a file), and use
`curl -fsS -H "x-vercel-protection-bypass: $VERCEL_AUTOMATION_BYPASS_SECRET" '<address>' | node -` instead of the
line from step 1. The script sends the same header on its own requests when that variable is set.

**Production.** Codes can be made in production only with `ALLOW_PRODUCTION_DATAMOVE=true` (after Ben's rehearsal
sign-off), like the data copy.

**Inventory photos (open question 4 in `docs/features/inventory.md`).** The published Inventory app saves photos
on its own temporary disk, not in the workspace, so the Shell sees only the workspace's `uploads/` (1 photo when
the snapshot was taken). Photos uploaded through the published site are probably not recoverable this way; the
*references* check lists every item photo that did not arrive, for Ben to decide (re-take, or leave empty).
Projects manuals still on the old app's own disk (`/uploads/manuals/…` rows) are counted on the same check as
"not in file storage" (the app moves them into storage when it starts, so there should be none).

## Order

1. Rehearsal: Ben adds the 11 `SRC_*` addresses to Vercel Preview; the copy runs on the preview; Ben reviews the
   checks and the unmatched lists (`docs/phase-6-rehearsal.md` will hold the results). The file move runs on the
   preview too (the steps above, once per app), after each app's data copy so the *references* check is complete.
2. Fixes, then rehearse again until clean.
3. Final copy into production after Ben's sign-off (data, then files with new codes made on production), then GrokBot is pointed at ProTech OS and production goes live.
   The Replit apps keep running as a backup.

## To review in the rehearsal (from building the copiers)

- **Seeded defaults next to production's.** If a module starts before its copy runs, it creates its default lists
  (Projects dropdowns, Inventory locations and folders) with new ids. Those stay beside the copied ones and show as
  "extra rows" in the checks; nothing is deleted. For the final copy, run each copy before anyone uses that module in
  production, or remove the unused defaults by hand with Ben's OK.
- **Production switches come across as they are:** Projects package sync, D-Tools auto-import, feature switches.
  Check them after the rehearsal; package sync now talks to the ProTrack module inside ProTech OS.
- **Inventory keeps its ClickSend username, key and number in its settings row** and they are copied as stored,
  because the module still reads them there. That key should be replaced anyway (audit A-SMS-03); enter the new one
  in Inventory settings.
- **Pending Projects → Inventory stock events older than 48 hours** are marked failed on delivery, as the app does.
  Run the copy so pending events are delivered promptly, or check the failed list afterwards.
- **Rehearse into a database nobody has used these modules in.** ProTech OS makes its own rows for a person the
  first time they open Timeclock or ProTrack. If that happened before the copy, that person's Replit rows are refused
  as conflicts (reported, never overwritten). The preview database has been used for testing, so the cleanest
  rehearsal is a fresh Neon branch for the preview (Ben's Neon/Vercel login), or accept and review those conflicts.
- **Timeclock company settings** (reminder times, switches, drive allowance) come from the app's first active admin
  row, the one the app's own jobs read. With more than one active admin in production, check these after the copy.
- **Timeclock demo data:** if the app's first-start demo rows (users `admin` and `tech1`, sample projects such as
  "Downtown Office Building") still exist in production, they are copied and show up as unmatched people/customers.
- **Auto SMS:** the defaults ProTech OS seeds are switched off once production's templates are copied (kept, not
  deleted). The demo-event filter uses the five demo names; check the planned-exclusion count.
- **Sign's schema was rebuilt from its code** (its SQL migrations aren't in the snapshot); the first rehearsal's
  column check will show any difference. Its audit chains are verified after the copy.
- **Not copied by design:** logins, sessions, bot credentials, Gmail/Google/QuickBooks tokens, Amazon and UniFi
  cookies, ClickSend and Slack secrets (except Inventory's ClickSend row, above).
- **Preview protection:** if the preview has Vercel Authentication on, the file export in the Replit Shell gets a
  401. For the rehearsal, either switch protection off for that time or make a "Protection Bypass for Automation"
  secret and enter it in the Shell (Ben only).
