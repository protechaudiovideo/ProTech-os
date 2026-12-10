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

Replit's file storage can't be read from outside Replit. The plan is a one-time **export bundle** per app (a single
archive of its storage), uploaded privately to ProTech OS, which then imports each file and checks count and size.
How to make each bundle without changing the Replit apps is an open item for Ben (attention list).

Where the files are today (from the Replit code):

| App | Where | Export idea |
| --- | --- | --- |
| Projects, ProTrack, Rack Builder, Sign | Replit file storage (a Google Cloud bucket reached only from inside Replit) | A one-line command pasted into the app's Replit Shell downloads a reviewed script from ProTech OS and streams each file to ProTech OS with a one-time, expiring import code. Nothing is saved in the Replit app and its code isn't touched. |
| Inventory | The app's own `uploads/` folder (item photos) | The same command, reading that folder |
| Origin | Datasheet PDFs that came with the app's code | Already in ProTech OS |

## Order

1. Rehearsal: Ben adds the 11 `SRC_*` addresses to Vercel Preview; the copy runs on the preview; Ben reviews the
   checks and the unmatched lists (`docs/phase-6-rehearsal.md` will hold the results).
2. Fixes, then rehearse again until clean.
3. Final copy into production after Ben's sign-off, then GrokBot is pointed at ProTech OS and production goes live.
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
