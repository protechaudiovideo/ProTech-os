# Rack Builder — feature list

### From rack to room

Open **Wiring** and choose equipment. Tap a pictured jack or select its printed name, then choose a compatible free destination. Confirm the source for each switched output. For a balun, connect the transmitter to the receiver separately from the HDMI cables. The equipment review offers candidates for confirmation. It never records work as installed.

Use **Schematic** to search for a room, cable, zone, device or check note. A matching run includes the other confirmed steps. Record a test or flag a problem on the cable. For multiple speaker drops use **Speaker circuit** on the amplifier output. Confirm the ratings and channel setup at the equipment. A missing rating remains a review item. The technician print includes routes, supply labels, circuit details and checks.

Racks linked to the same job share signal occupancy. Edit a cable in its owning rack. Locked and historical plans keep their snapshot. With Floor Plans access, a unique matching wire code opens the symbol and offers a return to Wiring. See [wiring tools and access](../mcp.md#rack-signals-and-schematic) for supported changes and review rules.

### Equipment artwork and support

See [rack illustration intake](../../client/src/pages/rackbuilder/rack-art.md) for the model registry, review gates and artwork tests. The gallery uses the same model lookup as the front and rear elevations. It includes models that require a placement decision. A drawing alone never assigns a rack height.

Use project hardware before planning extra accessories. A CORE 3 occupies 1U with its supplied ears. Up to two standard Sonos Amps can share a Strong 2U shelf. A single RackStackMount places its Amp on the right as seen from the front. A Middle Atlantic dual kit holds two. Give an Amp Multi its own full 2U position and keep a supplied Multi kit with it. Passive frames have no wiring assignments. A proposal recommendation does not buy hardware or change accepted terms. Existing saved layouts stay in place until edited.

Status: **rebuilt small** (decision D-42, platform review plan section 5.10). Ben: the ported Rack Builder was "pretty terrible" and "really complicated"; ProTech racks a handful of devices, so it should be simple. The app was first ported as it was (D-08, Phase 4: 113 features, RCK-001..113). The rebuild keeps the IDs: each old feature below is marked **Kept**, **Changed** or **Removed (D-42, kept data)**, and the new features are RCK-114 onward. Nothing in the database was dropped: removed features' tables and rows stay in the `rackbuilder` schema, and their API routes answer 410 Gone.

Aim: job → printed rack in about 10 taps (was about 35–45). The browser test counts them (9 on a phone, 8 on a desktop).

## Summary

A rack belongs to a job. Open a job's racks (from the job, or the Rack Builder home, which lists racks grouped by job and customer), tap **New rack**, pick a size chip, and the one-screen builder opens: the short device list and "From this job" (with **Add all**) on the left, the front elevation in the middle (tap a device, then a U; drag on a desktop), and the totals and three checks on the right. **Auto-arrange** puts it in ProTech's order. Every change is saved to the server and the history is kept automatically. **Lock for install** records who and when; **Print** gives three pages: the elevation, the equipment schedule and Avery labels with a QR code back to the job.

## Screens

| Route | File | What it shows |
| --- | --- | --- |
| `/rack-builder` | `client/src/pages/rackbuilder/HomePage.tsx` | Racks grouped by job (job name, customer, number, address), search, **New rack** (pick the job first). Old racks that could not be matched to a job are listed under "Not linked to a job" with **Link to job**. |
| `/rack-builder/jobs/:coreProjectId` | `JobPage.tsx` | One job: its racks, **New rack** (size chips, depth, optional name), and the job's rack equipment (equipment lines matched to devices). This is the link to use from a job page. `?new=1` opens New rack. |
| `/rack-builder/racks/:id` | `BuilderPage.tsx`, `Elevation.tsx` | The builder (see RCK-114..119). Phones: the elevation full width, a totals-and-checks strip that opens, and a bottom bar (Add device, Arrange, Print); the device list opens as a sheet. |
| `/rack-builder/devices` | `DevicesPage.tsx` | The device list: favorites first, search, 8-field add/edit form, prices and the two rack rules for managers. |
| Old links | `RackBuilderApp.tsx` | `/projects/:pid/racks/:rid` opens the rack in the new builder; `/library` goes to Devices; every other old route (editor, projects, import, standards, arrange, requests, alerts) goes to the home. |

## Who can do what

From the Rack Builder module level (`shared/modules.ts`), checked on the server (`server/rackbuilder/lib/auth.ts`):

| Level (default role) | Can |
| --- | --- |
| view (Technician) | See racks, jobs, devices and history; print the **technician copy** (no prices). |
| edit (Project Manager) | Also build racks, link old racks to jobs, add and edit devices (not prices), favorites, **Lock for install**, restore a version. |
| manage (Admin) | Also **unlock**, remove devices from the list, set prices, print the **office copy** (with prices), change the two rack rules. |

## Data

Tables in `shared/schema/rackbuilder.ts` (pg schema `rackbuilder`), all kept. Migration `migrations/0023_rackbuilder_simple.sql` adds two columns:

| Change | Why |
| --- | --- |
| `projects.core_project_id` (uuid, FK → `core.projects`, on delete set null, indexed) | A rack belongs to a job. A Rack Builder "project" is now just the container for a job's racks (made on the job's first rack). |
| `rack_standards.heavy_threshold_lb` (default 30) | The "heavy gear low" threshold. Use `ventilation_gap_u` for cooling and `placement_rules` for expansion space and automatic layout. |

How the kept tables are used now:

| Table | Now |
| --- | --- |
| `devices`, `favorites` | The device list. Unchanged columns; new devices are saved with `verified = true` (the old verified flag no longer gates anything). A device picture sets `artwork_url` to an uploaded asset. |
| `projects`, `project_racks`, `rack_versions` | Racks and their history. "Locked for install" = `project_racks.approved_version` equals `current_version`; who and when = that version's `approved_by_id` / `approved_at`. So racks approved in the old app open as locked, with the approver and date. `projects.status` is no longer shown. |
| `assets` | Device pictures (and the old app's files). |
| `rack_standards` | Placement, cooling and weight settings (fixed row `…0002`). `reserved_u`, `group_order`, `heavy_low` are no longer used. |
| `change_notifications`, `device_requests`, `device_evidence`, `proposal_imports`, `proposal_mapping_presets`, `proposal_import_comparisons`, `dtools_cloud_imports`, `artwork_jobs`, `ai_usage`, `rack_templates`, `rack_layout_plans` | Removed features (D-42). Kept with their data; nothing writes them now. |

## New features (D-42)

#### RCK-114 Totals
- **What:** Space used and free (U; two half-width devices side by side share one U), power (W), heat (BTU/h = watts × 3.412, unless the device has its own BTU figure), weight (lb), PoE used / budget (sum of PoE draw / sum of switch budgets), outlets, device count. Devices without a value are listed as "not counted", never taken as zero.
- **Why:** Plan 5.10 right column.
- **Where:** `shared/rackbuilder-rules.ts` `rackTotals` (shared by the screen, the server, the print and the bot tools); `BuilderPage.tsx` `TotalsGrid`.
- **Tests:** server "totals (RCK-114)"; browser "job → new 24U rack…" (7U of 24U).

#### Expansion space

Keep at least 20% of total height available for expansion under removable vents, rounding up to whole units, with a minimum of 2U. Use the larger requirement if a manager sets a higher percentage or minimum unit count. In a 21U rack, 17U occupied leaves 4U when at least 5U are needed. In **Totals**, **Spare** shows the minimum and the space available or missing. Allow for front and rear equipment, shelves, panels and cooling. A required open vent gap cannot double as expansion space.

Recommendations check the finished layout. Keep a specified model for review if it falls short. The draft remains editable. Check unplaced equipment, current approvals and signed scope before changing an enclosure. A shortfall or unknown device height prevents a new install lock. Earlier approvals and rack positions remain unchanged. [Read the equipment procedure](https://app.notion.com/p/443ef63881a681dc9937f4e28ea50e7b).

#### RCK-115 Three placement checks
- **What:** **Physical fit** (inside the rack, no overlap, not deeper than the rack, rack units set, half-width devices have a side, device known); **Vent above amps** (the U above every amplifier — 1U by default — is open or a blank/vent panel); **Heavy gear low** (devices at or over the threshold — 30 lb by default — must sit in the lower half). Problems name the device; tapping one selects it, and it is outlined in the elevation. A rack that does not fit cannot be locked.
- **Why:** Plan 5.10; replaces the old 20-odd findings, the two different heavy rules (40 lb / 30 lb, old open question 2) and "unverified draft" stamps.
- **Where:** `rackChecks` in `shared/rackbuilder-rules.ts`; `ChecksList` in `BuilderPage.tsx`.
- **Tests:** server "the three checks (RCK-115)", "lock for install…"; browser "job → …" (all three OK).

#### RCK-116 Auto-arrange
Place the router, switches, sources, recorder and audio gear from top to bottom. Use the ProTech panel for an ordinary spacer near the middle. Keep required cooling, heavy gear low and any UPS at the base. Center a 2U rear WattBox behind two front 2U vents. Its clear bottom U provides the first U of cooling above an adjacent amp. Keep the vent between amps. Include a matching display when supplied or explicitly selected.

Finish continuous front openings from the top down with removable 2U vents and a final 1U where needed. Covers over expansion space move out of the way during placement. Required cooling and rear assemblies stay reserved. Locked and older versions retain their recorded layout.

In **Proposals → Rules & sharing → Job and racks**, review the current draft by room. Check the specified or suggested rack, expansion allowance and outstanding panels and supports. Credit matching frame bundles and proposal lines once. Confirm fit, missing models, real stock and site clearance before ordering. The preview leaves pricing, jobs and existing racks alone. Accepted jobs use the same planner.

For imported equipment, check the manufacturer part number first. A product description in the model field can hide a switch or a custom panel. Deduct the vents and shelves supplied with the exact enclosure model. Reuse spare 1U panels in expansion space before requesting more 2U covers. Keep the WattBox vent pair intact. For example, a layout with six 1U and five 2U vents needs one more 1U when five 1U panels are already quoted and the [Strong 27U package](https://www.snapav.com/shop/en/snapav/sr-fs-system-dc-27u) supplies all five 2U panels. Check the saved rack again after manual placement changes.

Use `proposals_pricing_check` for saved plans or pass `rackDraft` for the current draft. Use `rackbuilder_rack_get` to check vent counts. Preview `rackbuilder_rack_finish` before applying any reviewed moves to an unlocked rack. Read back the new version and wiring afterwards.

- **Where:** `autoArrange` in `shared/rackbuilder-rules.ts`; Arrange dialog in `BuilderPage.tsx`; used by the bot tool `rackbuilder_rack_create_from_job`.
- **Tests:** server "auto-arrange (RCK-116)" (order, determinism, blanks, no room), bot tool test; browser (WattBox at U1, switch at U24).

#### RCK-117 Racks belong to jobs
- **What:** The home lists racks by job (search by job, customer, number, address or rack). Old rack projects remain under "Not linked to a job" until an editor verifies the client, site and job in the picker. Opening a rack, job or directory never changes the link. The job page and the builder's "From this job" list the job's equipment lines (Projects module items of the job: linked by `core_project_id` when that column exists, else by D-Tools project id or number) that match a device, with "N of M placed" and **Add all** (places what is not yet placed, first free spot from the bottom; anything that does not fit is named). Matching rule (one function, `matchDevice`): the line's model/part number or name (with or without the brand in front) equals the device's model or an alias, ignoring case and punctuation; the brand breaks ties; still ambiguous = no match. Lines not in the device list are counted, with a link to add a device. No costs are read or shown.
- **Why:** Plan 5.10 "A rack always belongs to a job"; data carry-over (9 projects matched by D-Tools number).
- **Where:** `server/rackbuilder/lib/job-link.ts`; `routes/racks.ts` (`/home`, `/jobs`, `/jobs/:id`, `/projects/:id/link`); `HomePage.tsx`, `JobPage.tsx`, `DevicePanel` in `BuilderPage.tsx`.
- **Tests:** server "jobs and linking (RCK-117)", "job line matching", "the job lists its rack-mountable lines"; browser "job → …".
- **Later:** when `core.products` gets rack fields, extend `matchDevice`.

#### RCK-118 Autosave, history, Lock for install
- **What:** Every change is saved to the server about half a second later ("Saving…" / "Saved"; a failed save says so and retries with the next change or a tap). No browser drafts. History is automatic: one person's saves within 30 minutes update their own latest version; another person, a bot, a restore, a version that was ever locked, or a later session starts a new version. History is a read-only list (who, when, devices, locked by) with **Restore** (copies the old version back as the newest) and **Print** per version. If someone else saved in between, the save is refused and the latest version is loaded ("Someone else changed this rack…"). **Lock for install** (edit) records who and when, freezes the device facts used for the print, and blocks changes ("Ask a manager to unlock"); **Unlock** is for managers; the next change then starts a new version and the history keeps the lock. Undo (50 steps) on the screen.
- **Why:** Plan 5.10 replaces the two save models, conflict/recovery screens, the 4-state status and approval stamps.
- **Where:** `server/rackbuilder/lib/racks.ts` (`saveRack`, `restoreRack`, `lockRack`, `unlockRack`, `versions`); `BuilderPage.tsx`.
- **Tests:** server "autosave, history and lock (RCK-118)"; browser "tap a device then a U…" (reload shows the saved rack), "job → …" (lock badge).

#### RCK-119 Print / PDF
- **What:** `GET /api/rackbuilder/racks/:id/print.pdf` (opens in a new tab). Page 1: front elevation with the ProTech logo, job name, number and customer, rack name, size, version, printed date, "Locked for install by … on …" (or "Not locked for install (draft)"), totals and the three checks. Page 2: equipment schedule (qty, device, category, RU, positions, watts, weight). Page 3: Avery 5160 labels (30 per sheet, 1" × 2-5/8"): a device label per device with a QR code to the job in ProTech OS (`/rack-builder/jobs/:id`), then a cable label per device; more sheets when there are more than 30. Blank and vent panels get no labels. **Technician copy** (everyone): no prices or costs. **Office copy** (managers only, enforced on the server): adds each price and the total to the schedule. No notes are printed.
- **Why:** Plan 5.10; old PDF printed "UNVERIFIED DRAFT. 0 errors" and internal notes.
- **Where:** `server/rackbuilder/lib/print.ts`, QR encoder `lib/qr.ts` (no QR library is installed), logo `server/assets/rackbuilder/protech-logo.png`.
- **Tests:** server "print: 3 pages…" (page count, header, lock line, labels, no `$` on the technician copy, prices on the office copy), "QR codes … decode back" (real zxing reader); browser "job → …" (3 pages, no prices).

#### RCK-120 New rack in one dialog
- **What:** Size chips 6U wall, 12U wall, 18U swing, 24U floor, 42U floor; depth chips (12–36"); optional name ("Rack 1", "Rack 2"… otherwise). In the builder, "Rack name, size and depth" changes them later (custom height up to 60U).
- **Where:** `RACK_SIZES` in `shared/rackbuilder-rules.ts`; `NewRackDialog` in `common.tsx`; `SizeDialog` in `BuilderPage.tsx`.
- **Tests:** browser "job → …"; server "access".

#### RCK-121 Rack rules
- **What:** Managers set cooling above amps (0–4U), heavy gear threshold (lb), expansion reserve (20–30% and 2–12U) and placement preferences. Used by the checks and Auto-arrange everywhere.
- **Where:** `GET/PUT /api/rackbuilder/settings`; "Rack rules" on the Devices page.
- **Tests:** server "access" (manage only), "the three checks".

#### RCK-122 Bot tools (GrokBot)

Use `rackbuilder_settings` for the effective minimums and a read-only size preview. Review `totals.expansion` on the saved version before any new lock. [MCP examples](../mcp.md#rack-expansion)
- **What:** On the one MCP endpoint, respecting role tokens (read = `rackbuilder:read` + view; write = `rackbuilder:write` + edit). `rackbuilder_rack_list_for_job` (job id or exact number), `rackbuilder_rack_get` (devices top to bottom, totals, checks, lock; no prices), `rackbuilder_rack_create_from_job` (size key, optional depth and name; adds the job's matched lines and auto-arranges; created **unlocked** for a person to review; reports what did not fit and how many lines are not in the device list), `rackbuilder_list_devices`. A bot's rack shows "(bot)" in the history.
- **Where:** `server/rackbuilder/tools.ts`.
- **Tests:** server "print: …" (bot creates), "bot tools respect role tokens".

#### RCK-123 Removed features answer 410
- **What:** Routes of removed features answer 410 "This Rack Builder feature was removed in the simpler Rack Builder. Its saved data is kept." Their tables and rows are untouched.
- **Where:** `REMOVED` in `server/rackbuilder/index.ts`.
- **Tests:** server "removed features answer 410 Gone…".

## The old features (RCK-001..113)

| ID | Feature | Now |
| --- | --- | --- |
| RCK-001–003, 005–009 | Clerk sign-in, auto team role, bootstrap admin, team page, last admin, dev open mode, account menu, landing | Replaced by ProTech OS login and roles (Phase 4, unchanged). |
| RCK-004 | Two roles | **Changed:** view / edit / manage as in "Who can do what" (edit may now add devices and lock; unlock is manage). |
| RCK-010 | Browser-only draft rack | Removed (D-42, kept data): every rack is saved to the server (RCK-118). |
| RCK-011 | Unreadable draft kept | Removed (D-42). |
| RCK-012 | New rack dialog and size limits | **Changed:** size chips (RCK-120). |
| RCK-013 | Drag from library | **Kept** (desktop). |
| RCK-014 | U snapping | **Changed:** drop or tap on a U; if the device does not fit with its bottom there, its top goes there. |
| RCK-015 | Live landing preview while dragging | Removed (D-42). |
| RCK-016, 017 | Placement rules; only devices with known RU | **Kept** ("Doesn't fit at U…", "Set this device's rack units first"). |
| RCK-018 | Tap-to-place | **Kept** (the main way on phones and iPads). |
| RCK-019 | Move devices | **Kept** (Move, then tap a U; or drag). |
| RCK-020 | Remove devices | **Kept** (Remove button). The Delete key shortcut is removed. |
| RCK-021 | Duplicate devices | Removed (D-42): tap the device in the list again. |
| RCK-022 | Rename device and rack | **Changed:** the rack is renamed under "Rack name, size and depth"; placements are not renamed. |
| RCK-023 | Keyboard shortcuts | Removed (D-42). |
| RCK-024 | Undo / redo (100) | **Changed:** Undo, 50 steps. |
| RCK-025 | Zoom and pan | Removed (D-42): the elevation fits the screen and scrolls. |
| RCK-026 | Responsive layout | **Kept** (phone layout with bottom bar and sheet). |
| RCK-027 | Light/dark theme | **Kept** (ProTech OS shell). |
| RCK-028, 029 | Rack canvas drawing; category buckets | **Changed:** simple elevation, colour by category, device picture when set. |
| RCK-030, 031 | Details panel; live server validation | **Changed:** totals and the three checks, computed live with the shared rules and stored with each save (RCK-114, 115). |
| RCK-032 | Missing items kept | **Kept:** a placement whose device is gone shows in red ("not in the device list"). |
| RCK-033 | Save browser draft into a project | Removed (D-42). |
| RCK-034–036 | Rack sanity; unknown devices; bounds, depth, overlap | **Kept** as "Physical fit" (RCK-115). |
| RCK-037 | Half-width sides | **Changed:** half-width devices are saved with left/right and work (old open question 1 resolved). |
| RCK-038 | Power and BTU formula | **Kept** (RCK-114). |
| RCK-039 | Heavy device high | **Changed:** one threshold setting, default 30 lb, lower half (RCK-115, 121). |
| RCK-040–042 | Rack power capacity; outlet and switch-port assignment | Removed (D-42, kept data); PoE and outlets are totals now. |
| RCK-043 | Amp vent | **Changed:** vent gap setting (RCK-115). |
| RCK-044, 045 | Saved checks and totals; captured snapshots | **Changed:** stored with every save; a rack being designed uses today's device facts (a corrected size fixes it), a locked rack keeps the facts it was locked with. |
| RCK-046 | Project totals | Removed (D-42). |
| RCK-047 | PoE display | **Kept** (RCK-114). |
| RCK-048 | Project list and search | **Changed:** home grouped by job (RCK-117). |
| RCK-049–053 | Create/edit, archive, duplicate project; project status with approval; as-built | Removed (D-42, kept data). The 4-state status is not shown; approval is "Lock for install". |
| RCK-054 | Project detail | **Changed:** the job page (RCK-117). |
| RCK-055 | Open a saved rack | **Kept:** old racks open in the new builder from their current version (name, height, type, depth, placements). |
| RCK-056, 057 | Save as a new version; unverified draft saves | **Changed:** autosave (RCK-118); every save is allowed, problems show in the checks. |
| RCK-058 | Strict rack document | **Kept** (format 1, plus `side`). |
| RCK-059, 060 | Conflict handling; recovery copies and leave guard | Removed (D-42): a stale save reloads the latest; the page warns before leaving with an unsaved change. |
| RCK-061 | Version history and restore | **Kept** (read-only list, restore, print a version). |
| RCK-062 | Approve a rack version | **Changed:** Lock for install (RCK-118); old approvals show as locked with approver and date. |
| RCK-063 | As-built alerts | Removed (D-42, kept data). |
| RCK-064, 065, 067, 068 | Device list, prices for managers only, archive, favorites | **Kept** (favorites first). |
| RCK-066 | Add / edit device | **Changed:** 8 fields + "More" (RCK-064 screen), edit level; duplicate brand + model answers 409 "A device with this manufacturer and model is already in the library." |
| RCK-069 | Starter seed | **Kept**. |
| RCK-070, 071 | Device requests; verification evidence | Removed (D-42, kept data). |
| RCK-072–074, 076–079 | Official image search, SSRF fetch, image cache, AI front panels, artwork worker, accept, private previews | Removed (D-42, kept data). The `rackbuilder-artwork` scheduled job and its Vercel cron are removed. |
| RCK-075 | Upload a device photo | **Changed:** one-step device picture (PNG/JPEG/WebP, 4 MB) in the device form. |
| RCK-080–084, 086–090, 092–094 | Proposal file import, CSV/XLSX/PDF parsing, mapping presets, AI PDF extraction, D-Tools Cloud import, re-import comparison, review, commit, tray, history | Removed (D-42, kept data): "From this job" reads the job's equipment lines instead. |
| RCK-085 | Exact catalog matching | **Changed:** the job-line rule (RCK-117). |
| RCK-091 | Auto-planner | **Changed:** Auto-arrange (RCK-116). |
| RCK-095 | Three-step verified upload | Removed (D-42); RCK-096 **Kept** (asset content, used for device pictures). |
| RCK-097 | Team standards | **Changed:** placement settings (RCK-121). |
| RCK-098–105 | Standards review, layout eligibility, templates, AI arrange, layout plans and tray | Removed (D-42, kept data). |
| RCK-106–108 | Client/technician PDF, content rules, notes | **Changed:** 3-page print (RCK-119); technician and office copies; no notes printed. |
| RCK-109 | Accepted artwork in the PDF | Removed (D-42). |
| RCK-110, 111 | Health check; uniform errors | **Kept** (`/api/rackbuilder/healthz`). |
| RCK-112 | AI rate limits | Removed (D-42, kept data). |
| RCK-113 | Error boundary per route | **Changed:** the ProTech OS shell's. |

## API routes

All under `/api/rackbuilder`, signed in. Level in brackets.

| Group | Routes |
| --- | --- |
| Me, health | GET `/me` [view], GET `/healthz` |
| Home and jobs | GET `/home?q=` [view], GET `/jobs?q=` [view], GET `/jobs/:coreProjectId` [view], POST `/jobs/:coreProjectId/racks` [edit], PUT `/projects/:id/link` [edit] |
| Racks | GET `/racks/:id?version=` [view], PUT `/racks/:id` (autosave) [edit], GET `/racks/:id/versions` [view], POST `/racks/:id/restore` [edit], POST `/racks/:id/lock` [edit], POST `/racks/:id/unlock` [manage], GET `/racks/:id/print.pdf?copy=technician|office&version=` [view; office = manage] |
| Devices | GET `/devices` [view], GET `/devices/:id` [view], POST `/devices`, PATCH `/devices/:id` [edit; prices manage], DELETE `/devices/:id` [manage], PUT/DELETE `/devices/:id/favorite` [edit], PUT `/devices/:id/image` [edit], GET `/assets/:id/content` [view] |
| Settings | GET `/settings` [view], PUT `/settings` [manage] |
| Removed (410) | `/projects…` (old project routes), `/proposal-imports…`, `/proposal-mapping-presets…`, `/dtools-cloud…`, `/artwork…`, `/devices/:id/artwork…`, `/devices/:id/evidence`, `/device-requests…`, `/rack-standards`, `/rack-templates…`, `/rack-layout…`, `/racks/validate`, `/racks/:id/approve`, `/racks/:id/layout-tray`, `/notifications…`, `/assets/uploads`, `/assets/:id/bytes|complete` |

## MCP tools

`rackbuilder_rack_list_for_job`, `rackbuilder_rack_get`, `rackbuilder_rack_create_from_job`, `rackbuilder_list_devices` (RCK-122). The old app had none.

## Open questions for Ben

The 12 questions from the port (D-08) are settled by the rebuild: half-width devices work (Q1); one heavy rule, 30 lb by default (Q2); only the vent gap and heavy rule, no SOP lacing/UPS/rear-rail rules (Q3, Q4); archived projects stay hidden (Q5); `verified` no longer matters (Q6); levels as above (Q7); starter seed kept (Q8); no D-Tools Cloud calls in Rack Builder, it reads the job's equipment lines (Q9); assignment rules removed (Q10, Q11); no wiring schematics (Q12).

New, decided by default (change any time):
1. **Unlock is for managers (Rack Builder "manage", Admin by default).** Project Managers can lock but not unlock. Give the Project Manager role "manage" if Mike should unlock.
2. **Project Managers may add and edit devices** (not prices), so sizes get corrected where they are found.
3. **Prices** on the office copy are the device list's sell price (MSRP), for managers only.

## ProTech OS status

- Server: `server/rackbuilder/` (`index.ts`, `routes/library.ts`, `routes/racks.ts`, `lib/racks.ts`, `lib/job-link.ts`, `lib/print.ts`, `lib/qr.ts`, `tools.ts`); shared rules `shared/rackbuilder-rules.ts`. The old app's generated API schemas, AI, D-Tools Cloud, import, artwork and layout code are deleted from the code base (their data is kept).
- Client: `client/src/pages/rackbuilder/` (one page per screen, ProTech OS components and the app's query client).
- Data move (Phase 6): `server/datamove/copiers/rackbuilder.ts` still copies all 18 tables. Attach unlinked projects through the job picker (RCK-117). Existing approvals remain locked.

### Feature → test map

Server: `tests/server/rackbuilder.test.ts`. Browser: `tests/e2e/rackbuilder.spec.ts` (desktop and phone).

| Feature | Test |
| --- | --- |
| RCK-004 roles | server "roles follow module levels…"; browser "device list … technicians look and print only" |
| RCK-013/018/019/020/024 placing, moving, removing, undo | browser "tap a device then a U; move, undo and remove; autosaved" |
| RCK-055/061/062 old racks carry over | server "carries old racks over…" |
| RCK-064–068 device list | server "8-field add…", "a device picture…"; browser "device list: 8-field form…" |
| RCK-114 totals | server "totals (RCK-114)"; browser "job → …" |
| RCK-115 checks | server "the three checks (RCK-115)"; browser "job → …" |
| RCK-116 auto-arrange | server "auto-arrange (RCK-116)", "print: …" (bot); browser "job → …" |
| RCK-117 jobs | server "jobs and linking (RCK-117)", "job line matching", "the job lists its rack-mountable lines"; browser "job → …" |
| RCK-118 autosave, history, lock | server "autosave, history and lock (RCK-118)" (3 tests); browser "tap a device…", "job → …" |
| RCK-119 print | server "print: 3 pages…", "QR codes…"; browser "job → …" |
| RCK-120 new rack | browser "job → …" |
| RCK-121 settings | server "roles follow module levels…" |
| RCK-122 bot tools | server "print: …", "bot tools respect role tokens" |
| RCK-123 removed routes | server "removed features answer 410 Gone…", "the artwork worker job and its schedule are gone" |
