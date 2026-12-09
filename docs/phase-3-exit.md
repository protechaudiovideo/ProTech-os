# Phase 3 exit check (in progress)

Status on 2026-12-09, branch `claude/phase-3`, Vercel preview. **Not passed yet.** All five modules are built and work on the preview. The per-feature test map and side-by-side screenshots the exit needs are still being put together.

**Exit check (plan §6, module exit):** every item on each module's feature list has a passing test, each page matches the Replit app side by side, and role access is tested.

## Where each module stands

| Module | In ProTech OS at | Works on the preview | Role access tested | Feature list → tests | Side by side with Replit |
| --- | --- | --- | --- | --- | --- |
| Intake Form (25 features) | Intake | Yes: save, encrypted fields locked without the key | Yes (server and browser) | **Done**: every feature mapped to a passing test (`docs/features/intake-form.md`) | Desktop and phone done (`docs/parity/intake/`) |
| Sign (57) | Sign | Yes: Blob upload, PDF preview, send flow | Yes | **Done**: every feature mapped to a passing test (`docs/features/sign.md`): 50 server and 14 browser tests | Not done |
| Proposals / Fieldline (81) | Proposals | Yes: all five sections load | Yes | Fieldline's own 167 tests plus 7 module and 3 browser tests; partly mapped | ProTech OS screenshots only (`docs/parity/proposals/`) |
| Projects (125) | Projects (`/jobs`) | Yes: list loads, D-Tools import job hourly | Yes | The app's unit and integration tests ported (158 tests), 3 module and 2 browser tests; map not written | ProTech OS screenshot only |
| Inventory (93) | Inventory | Yes: locations and folders load | Yes | The app's 4 integration scripts ported (25 tests), 5 module and 2 browser tests; map not written | ProTech OS screenshot only (`docs/parity/inventory-location-desktop.png`) |

Every push runs the server suite (513 passing, 1 skipped) and the browser suite on desktop and phone (59 passing; 15 run on only one of the two).

## Found and fixed while checking

| Problem | Fix |
| --- | --- |
| Vercel build refused the `.mjs` file type | Content type added to the build script |
| Sign uploads and Stripe.js blocked by the page's security policy | Policy widened to the two services |
| Proposals compare view called the wrong address; level check read the wrong field | Fixed, with tests |
| Projects and Inventory lost the request's query string under Express 5 | Fixed in both bridges |
| Inventory start-up clean-up used table names without the `inventory.` schema | Qualified |
| Gavin conflict alerts were gated only by their webhook settings, not by the outbound switch | Held until `OUTBOUND_ENABLED=true`, with a test |
| The `projects_download_manual` tool and the app's manual download link had no route (the app's own MCP server used to add it) | Route registered; the ported test passes |
| Projects manual and document uploads were staged in the app folder, which is read-only on Vercel | Staged in the temp folder on Vercel, as before elsewhere |
| Sign settings couldn't be saved without a logo (page sent blanks the server refused) | Server accepts blank logo and colour |
| Sign email log never loaded (wrong address, wrong field names) | Fixed; filtered on the server |
| Sign "Download records" linked to a missing address | Fixed in the dashboard and settings |
| Sign readiness always showed the API as "Needs attention" | Reads the ProTech OS health answer |
| Sign backup's audit file left out the hashes, IP and browser | Raw audit rows, as the Replit backup had |
| A damaged PDF, or one with a truly blank page, gave a server error | Clear "damaged" message; blank pages kept |
| A malformed contact or template id gave a server error | Answers 400 |
| **Projects → Inventory stock deductions would all have failed**: Drizzle writes `FOR UPDATE OF "inventory"."items"`, which Postgres refuses | Lock by the bare table name; end-to-end test added |

## Connected inside ProTech OS

- Projects → Inventory: an item moving from Inventory to Van or On-site takes the stock out within a minute, exactly once (job `projects-inventory-sync`). Reserved-stock notes flow back the same way. The Replit apps are never called.
- Every module's agent tools are on the one ProTech OS MCP endpoint (`proposals_*`, `projects_*`, `inventory_*`).

## Still to do before this exit passes

1. A feature → test table in each feature list, closing any feature without a test.
2. ~~Port the app test suites~~: done for Inventory and Projects.
3. Side-by-side screenshots for Sign, Proposals, Projects and Inventory. These apps need a sign-in, so Ben picks the way (`docs/attention.md` item 12).
4. Ben's answers on `docs/attention.md` items 6–12.
