# Phase 3 exit check

Status on 2026-12-09 (evening), branch `claude/phase-3`, Vercel preview. **Passed: Ben approved Phase 3 on Dec 9 (D-29).** All five modules are built and work on the preview; every feature has a passing test (except four that can't be automated, listed below); each page was compared side by side with the Replit app and the differences were fixed or are intended (`docs/parity/README.md`); role access is tested.

**Exit check (plan §6, module exit):** every item on each module's feature list has a passing test, each page matches the Replit app side by side, and role access is tested.

## Where each module stands

| Module | In ProTech OS at | Works on the preview | Role access tested | Feature list → tests | Side by side with Replit |
| --- | --- | --- | --- | --- | --- |
| Intake Form (25 features) | Intake | Yes: save, encrypted fields locked without the key | Yes (server and browser) | **Done**: every feature mapped to a passing test (`docs/features/intake-form.md`) | Desktop and phone done (`docs/parity/intake/`) |
| Sign (57) | Sign | Yes: Blob upload, PDF preview, send flow | Yes | **Done**: every feature mapped to a passing test (`docs/features/sign.md`): 50 server and 14 browser tests | **Done** (`docs/parity/`) |
| Proposals / Fieldline (81) | Proposals | Yes: all five sections load | Yes | **Done**: 80 of 81 features mapped to passing tests; FLD-080 (Fieldline's seed script) doesn't exist in ProTech OS (`docs/features/fieldline.md`) | **Done** (`docs/parity/`) |
| Projects (125) | Projects (`/jobs`) | Yes: list loads, D-Tools import job hourly | Yes | **Done**: every feature mapped to a passing test; 2 bugs that were also on Replit fixed (`docs/features/projects.md`) | **Done** (`docs/parity/`) |
| Inventory (93) | Inventory | Yes: locations and folders load | Yes | **Done**: 90 of 93 mapped to passing tests; 3 can't be automated (microphone, request log); 1 bug that was also on Replit fixed (`docs/features/inventory.md`) | **Done** (`docs/parity/`) |

Every push runs the server suite (666 passing, 1 skipped) and the browser suite on desktop and phone (109 passing; 27 run on only one of the two).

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
| Proposals: editing a product to a duplicate SKU gave a server error | Answers "duplicate product" (409) |
| Proposals: Stripe's return address and the QuickBooks connect flow pointed outside `/proposals` (QuickBooks could never finish) | Addresses under `/proposals`; Ben registers the new QuickBooks address (attention 8i) |
| Proposals: old Fieldline `#` links landed on the overview | They open the right page again |
| Projects: manual matching ("Link to Items") gave a server error when a project had items | Fixed |
| Projects: calendar lookup said "no match found" instead of "not connected" | Says not connected |
| Projects: Settings showed package sync on while it was off | Shows off, as it is |
| Inventory: the photo tool for bots always failed | Fixed |
| Inventory: Settings showed user and bot-token controls that no longer work | Points to ProTech OS Admin → Users and Bot tokens |
| Projects Regenerate / Retry never made a new checklist (also on Replit) | Regenerates unless a generation is running (Ben) |
| Projects: Returned didn't clear Tested (also on Replit) | Clears it (Ben) |
| Inventory text commands accepted partial phone numbers (also on Replit) | Whole numbers only (Ben) |
| **Projects → Inventory stock deductions would all have failed**: Drizzle writes `FOR UPDATE OF "inventory"."items"`, which Postgres refuses | Lock by the bare table name; end-to-end test added |

## Connected inside ProTech OS

- Projects → Inventory: an item moving from Inventory to Van or On-site takes the stock out within a minute, exactly once (job `projects-inventory-sync`). Reserved-stock notes flow back the same way. The Replit apps are never called.
- Every module's agent tools are on the one ProTech OS MCP endpoint (`proposals_*`, `projects_*`, `inventory_*`).

## Exit checklist

1. ~~A feature → test table in each feature list~~: done for all five modules.
2. ~~Port the app test suites~~: done for Inventory and Projects.
3. ~~Side-by-side screenshots~~: done (`docs/parity/`). Each Replit snapshot ran locally on a scratch database (Ben's option B); every difference found was fixed or is intended.
4. ~~Ben's sign-off~~: approved Dec 9. The module defaults in `docs/attention.md` items 6–11 stay as they are unless Ben wants changes.
