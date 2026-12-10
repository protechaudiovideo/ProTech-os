# Phase 4 exit check

Status on 2026-12-10, branch `claude/phase-4`, Vercel preview. **Passed: Ben approved Phase 4 on Dec 10 (D-32).** All seven modules
are built and run on the preview. Every feature has a passing test or is listed as replaced by ProTech OS. Each
module was compared side by side with its Replit app (`docs/parity/README.md`, "Phase 4 modules"). The
differences found are fixed or intended. Role access is tested.

**Exit check (plan §6, module exit):** every item on each module's feature list has a passing test, each page
matches the Replit app side by side, and role access is tested.

## Where each module stands

| Module | In ProTech OS at | Roles (built-in) | Feature list → tests | Side by side with Replit |
| --- | --- | --- | --- | --- |
| KGEAR Calculator (33 features) | KGEAR | Admin manage; Project Manager and Technician edit (D-31) | **Done**: every feature mapped (`docs/features/kgear-calculator.md`); the calculator engine is the app's, byte for byte | **Done**: same result (3 amps, 25 speakers, 9.6 kW) |
| Origin Calculator (82) | Origin | Admin manage; Project Manager edit; Technician view | **Done**: every feature mapped (`docs/features/origin-calculator.md`); the engine matches the app on 138 saved projects | **Done**: same rack and price |
| Rack Builder (113) | Rack Builder | Admin manage; Project Manager edit; Technician view | **Done**: every feature mapped; the app's own six test files are ported (`docs/features/rack-builder.md`) | **Done**: matches |
| Timeclock (110) | Timeclock | Admin manage; Project Manager manage (see item 18a); Technician and VA edit | **Done**: every feature mapped; the app's own server and browser tests are ported (`docs/features/timeclock.md`) | **Done**: same totals; Sunday–Saturday weeks (D-06/D-12) |
| Auto SMS (67) | Auto SMS | Admin manage; Project Manager and VA edit; Technician none | **Done**: every feature mapped (`docs/features/auto-sms.md`) | **Done** |
| Mission Control (49) | Mission Control | Admin only (D-30) | **Done**: every feature mapped; the app's 82 tests are ported (`docs/features/mission-control.md`) | **Done**, including the TV layout at 1920×1080 |
| ProTrack (117) | ProTrack | Admin manage; Project Manager and Technician edit; VA view | **Done**: every feature mapped (`docs/features/protrack.md`) | **Done** |

Roles not listed have no access. "Every feature mapped" means each feature has a passing server or browser test, or is marked as replaced by
ProTech OS (its login, users, Slack, timers). Browser tests run on desktop and phone.

Every push runs: typecheck; the new Vercel startup check (below); the server suite (1,291 passing, 3 skipped); and
the browser suite on desktop and phone (262 passing; 106 run on only one of the two, by design). CI passed on Dec 10
with all seven modules in (`ec6c588`).

## Nothing leaves ProTech OS until you switch it on

| Module | What stays off | Switch |
| --- | --- | --- |
| Auto SMS | Texts are saved as **Held** | ClickSend keys + `OUTBOUND_ENABLED=true` (item 19) |
| Mission Control | Answers to Grok are saved as **held** | Grok webhook settings + `OUTBOUND_ENABLED=true` (item 20) |
| Timeclock | The automatic Wise send is disabled | Stays off (item 18c) |
| ProTrack | Gmail is read-only and only once you connect it; carriers are called only with their keys | Item 21 |
| Projects ↔ ProTrack | Package sync is off | Projects → Settings → Features (item 10d) |

## Found and fixed while checking

| Problem | Fix |
| --- | --- |
| **The preview crashed at start-up from the Rack Builder merge on** (Vercel left out a package that pdf.js loads indirectly; local tests passed) | PDF reading loads on first use and names the package; CI now starts the server from only the files Vercel ships |
| CI's Postgres sorted Origin's catalog differently from Neon | Sorted by byte order everywhere |
| Several browser tests clicked menus while a refresh was closing them (Projects, Sign, Inventory, Auto SMS) | Retry helpers; Auto SMS had failed CI since the Mission Control merge |
| CI was cancelled at 20 minutes once all modules were in | 45 minutes |
| The CI machine's Microsoft package list answered 403 and stopped the browser install | That list is skipped |
| Mission Control: P2–P7 badge borders lost | Fixed (CSS layer) |
| Timeclock: Service Call badge grey like Warehouse | The app's colours inside Timeclock |
| Origin and Timeclock Reports squeezed on desktop | The sidebar folds there, as in Proposals |
| Auto SMS: confirmation templates in a different order; Rules headings in capitals | Fixed, with a test for the order |
| ProTrack (phone): bottom bar without its background, text over the cards | Fixed, with a phone test |
| Timeclock: automatic Wise send would have paid total minus the fee | Disabled (item 18c) |

Known minor differences, from ProTech's fonts: Timeclock's "REGULAR HOURS" card label is cut to "REGULAR HOU…",
Origin's "8Ω ea → 4Ω load" wraps, and Mission Control's text wraps slightly more. Auto SMS Settings keeps a focus
ring on the clicked tab (as Projects did in Phase 3).

## Connected inside ProTech OS

- Projects → ProTrack: package sync reads ProTrack inside ProTech OS (never the Replit app), every 30 minutes and
  when a project is opened, once switched on.
- Auto SMS texts to or from a matched customer go on that customer's timeline.
- All Slack alerts (Timeclock, Auto SMS, ProTrack) are ProTech OS notifications with phone push.
- Every module's agent tools are on the one ProTech OS MCP endpoint (`kgear_*`, `origin_*`, `rackbuilder_*`,
  `timeclock_*`, `autosms_*`, `missioncontrol_*`, `protrack_*`).

## What needs you

- **Sign-off on Phase 4.** Then Phase 5 starts (plan §6).
- **Item 18a** (decision): Project Managers to Timeclock edit, so only Admin sees payroll. Recommended.
- Items 15–21: defaults that are fine unless you want changes, and the keys only you can add.
