# Layout: bringing it into ProTech OS, finished and polished (D-49)

Ben (Dec 14, night): "Make sure the design rules get applied to both apps. Neither are finished, so if you also want to develop a plan to make these polished, do so and then you have my permission to execute." This is that plan for **ProTech Layout** (repo `protech-layout`, a Next.js app). Feature IDs are in `docs/features/layout.md`; the module plan is `PROTECH_OS_PLAN.md` §4a.

## What exists (standalone app, audited Dec 14)

About 2,500 lines: a floor-plan markup editor and a project list.

- **Plans and floors:** upload plan PDFs (every page becomes a floor), rename and remove floors, set a floor's scale from two clicks and a typed length.
- **Devices:** 30 ProTech icons in Ben's style, drawn from one set of primitives so the screen and the PDF match. Place by click or drag, move, nudge, rotate (handle, keys, ±90°, typed degrees, last rotation remembered per type), resize one or many, project-wide icon size, multi-select (box, Shift, Ctrl+A, all of a type, a type in a room), duplicate, delete, change type, label, note, installed, "auto-placed, review" flag.
- **Rooms, cables, legend:** room outlines (click corners; drag corners to edit), devices grouped by room (smallest room wins), dashed cable runs with label and colour, a legend and title block per floor with live counts, drag/size/hide; a Layers menu.
- **Export:** client or tech PDF, choice of floors, original page size, the drawing kept as vector, rotated pages upright.
- **Editing:** undo/redo (100 steps), keyboard shortcuts, autosave about 1 s after a change, pan, wheel and pinch zoom, Fit.

## What is rough, broken or missing

| # | Finding | Fix in the module |
|---|---|---|
| 1 | Own password login; projects are free-floating, not tied to a customer or job | ProTech OS login and roles; every plan belongs to a job (core project) and shows its customer and address |
| 2 | Saves are last-write-wins: a second tab or a second person silently overwrites the first | The plan has a version; a save must name the version it started from, else 409 and a "someone else saved" bar (load theirs, or keep mine) |
| 3 | A failed save only retries "on the next change" | Retries by itself after a few seconds; the badge says so |
| 4 | Scale uses `window.prompt`, floor removal `window.confirm` | Kit dialogs (system font, Apple buttons) |
| 5 | The scale is stored but never used | Cable runs show their length in feet once the floor's scale is set (inspector, and the label in the tech PDF) |
| 6 | Room and cable drawing finish by double-click or Enter: impossible on an iPad without a keyboard | A floating bar while drawing: Undo point, Finish, Cancel |
| 7 | The hover card is mouse-only, so a tap on a phone shows nothing | A tap selects; the inspector (a bottom sheet on phones) shows the same facts |
| 8 | Fixed 256 px + 288 px side panels and one toolbar row: unusable below about 1100 px | Desktop keeps both panels; iPad gets panels that slide over the plan; phones get a compact top bar, a floating tool bar and bottom sheets |
| 9 | Pages render at up to 4500 px wide, which can crash iPhone Safari on 36"×24" sheets | Render size follows the screen (smaller on phones) |
| 10 | Floors cannot be reordered (separate PDFs arrive in any order); removed floors leave their PDF in storage | Move up/down; a PDF no floor uses is deleted |
| 11 | Heavy bordered boxes, all-caps panel titles, ▾ ✕ text glyphs, custom `.btn` classes | The shared kit: Button, Input, Select, Slider-free native range, lucide icons at 16 px, hairlines instead of boxes, sentence case (the printed legend keeps Ben's capitals) |
| 12 | No read-only mode | View access opens the same editor read-only: pan, zoom, layers, tap for details, export |

## Module design

- **Key `layout`**, name "Layout", group Design tools, icon `DraftingCompass`. Admin manage, Project Manager edit, Technician view, Virtual Assistant none (migration `0044_layout.sql`).
- **Data:** schema `layout`. `plans`: job (`core_project_id`), name, the drawing as one JSON document (`doc`), `version` for safe saves, who and when. `plan_files`: the plan PDFs (name, size, pages, storage key, uploading/ready), bytes in private file storage like Files: up to 4 MB through the server, bigger straight to Blob with a one-file token, downloads checked on every request.
- **Server** `/api/layout`, modelled on Rack Builder: home (plans by job, search), job picker and a job's plans (Rack Builder's job-link helpers), create, open, save with version check, rename, delete (manage), file upload/download. View/edit/manage checked on the server for every route. Nothing is sent anywhere.
- **Shared logic** in `shared/layout`: types, icon set, geometry, legend, the document schema, feet parsing, cable lengths and the PDF export (pdf-lib, so the server tests check the export too).
- **Client** `/layout`: ModuleTabs (Plans, Icon key); Plans lists plans by job with search and "New plan" (pick the job). `/layout/jobs/:id` is a job's plans (linked from the job page). `/layout/plans/:id` is the editor, full width (the sidebar folds as for Rack Builder), keeping the standalone layout: top bar, floors and rooms on the left, the plan in the middle, inspector and device palette on the right.

## Build list (in order)

1. Docs onto this branch (feature list, placement rules, §4a), this plan. ✔
2. Module key, roles, migration 0044, Drizzle schema, schemaFilter, icon, module home, nav.
3. `shared/layout`: port types, icons, geometry, legend; add the document schema, feet parser, cable length; move the PDF export there.
4. Server routes and file storage; Vitest: access per role, create/open/save, version conflict, uploads (server and direct), file access, export.
5. Client: home, job page, icon key; the editor port (store, canvas, panels, export dialog) on the kit; fixes 2–12 above.
6. Phone and iPad layouts; read-only mode.
7. Playwright `tests/e2e/layout.spec.ts` (desktop and phone): create a plan for a job, upload a PDF, place, move, label, room, cable, legend, export, reload keeps it, technician read-only, conflict bar.
8. Screenshots `docs/design-system/screens/layout-*.png` (phone 393×852 @2x, desktop 1440×900); feature list updated with the test for each feature.

## Left for later (roadmap, §4a)

D-Tools proposal import and catalog, auto-placement, tech mode (technicians marking devices installed needs either Technician "edit" or a narrow right; Ben to choose), photos and notes pinned to the plan, photo-to-PDF, prices for Admin, the customer link, exports on the customer timeline, and moving any projects saved in the standalone app.
