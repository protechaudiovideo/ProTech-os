# ProTech Layout — feature list

Source: `protechaudiovideo/protech-layout` (Next.js 16, built 2026-12). Every feature below exists in the standalone app and must keep working in the ProTech OS `layout` module.

Status key: **Built in ProTech OS** = ported into the `layout` module (D-49, `docs/plans/layout-polish.md`) · **Roadmap** = named in plan section 4a, not built yet. The Test column names the test that proves it; rows marked "not yet in a spec" work in the editor but still need a browser test before the exit check.

## Added in ProTech OS (polish plan)

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-45 | Plans belong to a job; Layout home lists plans by job with search; a job's plans at /layout/jobs/:id, linked from the job page ("Floor plans") | Plans were free-floating in the standalone app | `tests/server/layout.test.ts` "a plan belongs to a job"; `tests/e2e/layout.spec.ts` (job page link) | Built in ProTech OS |
| LAY-46 | Access by role: Admin manage (delete plans), Project Manager edit, Technician view (read-only editor, export), Virtual Assistant none; checked on every route | Roles (plan 4a, D-49) | `tests/server/layout.test.ts` "checks access on every route"; `tests/e2e/layout.spec.ts` "technicians open plans read-only" | Built in ProTech OS |
| LAY-47 | A save names the version it started from; a newer save by someone else shows a bar (Load their version / Keep mine) instead of overwriting; failed saves retry by themselves | The standalone app was last-write-wins | `tests/server/layout.test.ts` "saves with the version it started from"; `tests/e2e/layout.spec.ts` "conflict bar" | Built in ProTech OS |
| LAY-48 | Drawing bar for rooms and cables with Undo point, Finish and Cancel (no double-click or Enter needed on an iPad) | Touch screens | `tests/e2e/layout.spec.ts` desktop (Finish) | Built in ProTech OS |
| LAY-49 | Phones use a compact toolbar, selection card and bottom sheets. On iPad, Floors switches levels and Add opens Devices. The side panel toggles between Devices and Details. Full screen hides the toolbar. Swipe from the left edge to open apps or use More for apps and Back to plans. | Used mostly on iPhones and iPads | `tests/e2e/layout.spec.ts` phone project | Built in ProTech OS |
| LAY-58 | Icon key screen: every icon with its full name, by category | Technicians read plans on site | Screenshot `layout-phone-icon-key.png` | Built in ProTech OS |
| LAY-59 | Plan PDFs no floor has used for a day are deleted when the plan is opened | Removed floors left files behind | `tests/server/layout.test.ts` "opening a plan clears PDFs" | Built in ProTech OS |


## Plans and floors

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-01 | Create a design plan with name, client, address and "created by" | The title block on every sheet shows the address and designer, as on Ben's Illustrator plans | `tests/server/layout.test.ts` "a plan belongs to a job"; `tests/e2e/layout.spec.ts` (title block address) | Built in ProTech OS |
| LAY-02 | Upload one or more plan PDFs. Each page gets a short floor name from the sheet title, a single-page filename, or a numbered fallback such as Floor 1. | Scans may have no readable title. Numbered fallbacks do not determine physical levels for device placement. | `tests/server/layout-floor-info.test.ts`, `tests/server/layout.test.ts` "uploads a small plan PDF", "refuses files that are not PDFs"; `tests/e2e/layout.spec.ts` (2-page PDF → 2 floors) | Built in ProTech OS |
| LAY-03 | Large PDFs upload straight to private Blob storage | Scans are often over the 4.5 MB function limit | `tests/server/layout.test.ts` "sends big plan PDFs straight to storage" | Built in ProTech OS |
| LAY-04 | Rotated PDF pages display and export upright, with icons in the same spot | Scanned plans are often stored rotated | `tests/server/layout.test.ts` export test (rotated page); `tests/e2e/layout.spec.ts` (rotated floor size) | Built in ProTech OS |
| LAY-05 | Rename and remove floors (removing a floor removes its devices, rooms and cables after a confirm) | Floor names show in exports and the room list | `tests/e2e/layout.spec.ts` (on phones, tap to switch floors and choose Rename floor from the menu to edit) | Built in ProTech OS |
| LAY-06 | Set a floor's scale from two clicked points and a typed length (e.g. 12'6") | Needed for cable lengths and auto-placement distances | `tests/server/layout.test.ts` "reads typed lengths in feet"; `tests/e2e/layout.spec.ts` desktop (scale dialog) | Built in ProTech OS |

## Devices

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-10 | 31 ProTech symbols including the alarm repeater (AR). The palette, plans, icon key and both PDF exports use the same vector lettering and shapes. | Ben re-imported his icons into Illustrator on every job | `tests/server/layout-icons.test.ts` and `tests/server/layout.test.ts` | Built in ProTech OS |
| LAY-11 | On phones, choose a device from the vertically scrolling list. Click, tap or drop on open plan space to place devices repeatedly. Clicking an existing device switches to Select and shows its handles. | Fast placement of many speakers | `tests/e2e/layout-pan.spec.ts` and `tests/e2e/layout.spec.ts` | Built in ProTech OS |
| LAY-12 | Move by dragging; nudge with arrow keys (Shift = ×10) | | Editor (drag, arrow keys); not yet in a spec | Built in ProTech OS |
| LAY-13 | Drag the rotation handle above the selection box (15° steps, hold Shift for free rotation) or use R / Shift+R, ±90° buttons or typed degrees. New devices reuse the last rotation of that type | TVs and soundbars sit against walls at any angle | `tests/e2e/layout-pan.spec.ts` (handle) and `tests/e2e/layout.spec.ts` (rotate button, phone card) | Built in ProTech OS |
| LAY-14 | Drag a corner to resize one device proportionally with the opposite corner fixed. Resize one or many with the slider, preset buttons or bracket keys. | Ben asked for mass resize (the competitor tool lacked it) | `tests/e2e/layout-pan.spec.ts` (corner drag) and `tests/e2e/layout.spec.ts` desktop (box-select 3 → 150 %) | Built in ProTech OS |
| LAY-15 | Project-wide icon size slider | One setting for tablet view vs large-format print | Editor (Plan details slider); not yet in a spec | Built in ProTech OS |
| LAY-16 | Shift-drag a box or Shift-click to add devices to the selection, Ctrl+A, "Select all of this type on floor", click a type under a room | Bulk edits | `tests/e2e/layout.spec.ts` desktop (box-select) | Built in ProTech OS |
| LAY-17 | Duplicate (Ctrl+D), delete, change device type for a selection | | Editor (Ctrl+D, Duplicate, Delete, type picker); not yet in a spec | Built in ProTech OS |
| LAY-18 | Label and note per device; hover card shows type, label, room, note, installed state | Techs need to know what an icon is | `tests/e2e/layout.spec.ts` (label; technician sees the note) | Built in ProTech OS |
| LAY-19 | "Installed" checkbox per device (installed icons fade) | Techs mark progress | Editor (Installed switch); not yet in a spec | Built in ProTech OS |
| LAY-20 | "Auto-placed — review" flag with Approve button | Foundation for auto-placement review | `tests/server/layout.test.ts` (document check keeps `flagged`) | Built in ProTech OS |

## Rooms, cables, legend

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-30 | Draw room outlines by clicking corners (Shift = straight lines; close on first point, double-click or Enter) | Groups devices by room; required for auto-placement | `tests/e2e/layout.spec.ts` desktop (4 corners → Finish) | Built in ProTech OS |
| LAY-31 | Edit room outline by dragging corner handles; rename and delete rooms | | `tests/e2e/layout.spec.ts` desktop (rename) | Built in ProTech OS |
| LAY-32 | Left panel lists rooms with device counts by type; devices outside rooms listed separately; nested rooms resolve to the smallest | Mirrors D-Tools floor > room structure | `tests/server/layout.test.ts` "smallest room" | Built in ProTech OS |
| LAY-33 | Cable runs drawn as dashed lines with label and color | Ben asked for optional cable runs | `tests/server/layout.test.ts` "cable runs show their length"; `tests/e2e/layout.spec.ts` desktop (label, 30') | Built in ProTech OS |
| LAY-34 | Per-floor legend in Illustrator template order with the ProTech logo, address or plan name, designer and live "(n) DEVICE" counts of placed icons only | Ben's hand legend counts were wrong in several past plans | `tests/server/layout.test.ts` "the legend counts"; `tests/e2e/layout.spec.ts` (legend text) | Built in ProTech OS |
| LAY-35 | Legend drag to move, size slider, hide/show per floor | | Editor (legend drag, size, hide/show); not yet in a spec | Built in ProTech OS |
| LAY-36 | Open Labels in the top toolbar and choose Off, Full names or Wire codes. The same control stays available in tablet full screen. Layers controls rooms, room names, cables and the legend. Both views use the same white callouts. | When nearby names would overlap, zoom in or select a device to prioritize its label. This only affects the canvas. | `tests/e2e/layout-pan.spec.ts` (device labels) | Built in ProTech OS |

## Export, editing, storage

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-40 | Export PDF, client version (icons, legend, title block) or tech version (+ rooms, room names, cables, labels), choice of floors | Clients get a clean plan; techs get the detailed one | `tests/server/layout.test.ts` export test; `tests/e2e/layout.spec.ts` (download, 2 pages) | Built in ProTech OS |
| LAY-41 | Export keeps each page's original size and the original drawing as vector; icons are vector | Large-format printing | `tests/server/layout.test.ts` export test (page sizes); `tests/e2e/layout.spec.ts` (2592×1728) | Built in ProTech OS |
| LAY-42 | Undo / redo (100 steps), keyboard shortcuts | | Editor (undo/redo buttons and keys); not yet in a spec | Built in ProTech OS |
| LAY-43 | Autosave about 1 s after each change, save status shown, warning on leaving with unsaved changes | | `tests/server/layout.test.ts` "saves with the version it started from"; `tests/e2e/layout.spec.ts` (reload; conflict bar) | Built in ProTech OS |
| LAY-44 | Drag the background or a room interior to pan in Select mode. H, Space and middle/right drag also pan. Wheel and pinch zoom, Fit | Mouse and touch | `tests/e2e/layout-pan.spec.ts` | Built in ProTech OS |

In the plan list, open the three-dot menu for a plan. **Duplicate** creates an independent drawing in the same project. **Delete** requires management access and confirmation.

## Room detection on import

New PDF pages are read locally in the browser. The importer reads printed room labels and tries local English OCR when there are no usable room labels. It traces enclosed wall lines and lists the rooms under Floors. Select a room to adjust its corners. For open spaces or uncertain boundaries, choose **Outline** beside the detected name and trace the room. Unrecognized names can still be added with **Draw room**. Review the outlines before relying on them.

The smallest enclosing room on the same floor determines membership from the device center. Moving the device or a boundary updates the grouping without rewriting saved names or wire codes. Reopening an existing plan preserves its rooms without scanning again.

## Filter devices

Open **Filter devices** beside Labels. Choose **Only** to isolate one type or check several types. The filter applies across floors. The warning counts hidden devices across the whole plan, even with the legend off. The key retains its original counts and marks hidden types in red. **Show all** clears the filter. Opening the plan again starts with every type visible. Placing a hidden type reveals that type. The saved drawing always includes all devices. Both export versions start with all devices. Choose **Apply device filter** to export only the visible types. The key retains its counts and marks hidden rows in red. When the key is off or clipped, a red warning identifies each affected sheet. Filtered downloads have “Filtered” in the filename.

## Wire naming

Select one device and open **Details** on a phone or the side panel on a larger screen. Edit **Full name** and **Wire code** independently. Press Enter or leave the wire field to save a valid, unique code. The editor keeps the previous code if the new value is invalid or already in use.

Use the [shared standard](../../shared/layout/wireLabels.ts) for accepted Auto-generate suggestions and proposal devices placed through MCP. Keep the full name in `label` and store a distinct `wireLabel` per device across the plan. Supply the proposal room in `area` for each placement. Use the Icon key to look up a device’s wire suffix. The icon letters can differ from the wire code.

In Full names, show the device and room with any position in parentheses, such as `Flood Sensor - Basement (Rear Left)`. Spell out the device except for `TV` and `AP`. Number repeated names in parentheses. Use `Camera 1` for a camera without a specific location.

In Wire codes, keep the room first and count the devices in that room. Basement corners share `BSMT`, so flood sensors use `BSMT-FLD1`, `BSMT-FLD2`, and so on. An access point named `AP - Gym` uses `GYM-AP`. A smoke and carbon monoxide detector uses `BSMT-SMCO` in the basement. Reserve architectural room numbers before assigning numbers to named bedrooms and hallways. Supply the same room name for each placement in a given room.

A single television uses `HT-TV`. When generating two together, use `HT-TV1` and `HT-TV2`. If `HT-TV` is already saved, keep it and add `HT-TV2`. Use `SB` for set-top boxes, `BAR` for soundbars, `FD` for front doors and `FLD` for flood sensors. Use the Hagen shelf and crown convention only for identified theater circuits. Older devices without saved codes show a preview from their room, name or floor. Changing the view never edits the plan. Legacy AP names in the wire field show a room-first preview. Saved wire codes survive name changes. To correct an assignment use `layout_set_wire_labels` and verify with `layout_get_plan`.

## Roadmap (plan section 4a)

| ID | Feature | Status |
|---|---|---|
| LAY-50 | Link each design plan to a ProTech OS customer, property and project | Built in ProTech OS (via the job; LAY-45) |
| LAY-51 | D-Tools proposal import: line items become devices to place, by floor and room | Roadmap |
| LAY-52 | D-Tools catalog search to add items; new items sent back as a change order or import file | Roadmap |
| LAY-53 | Prices on hover and per-room totals for Admin only | Roadmap |
| LAY-54 | Residential Auto-generate preview from room outlines, PDF labels and marked areas. Adds flagged speaker groups, family-room TV and soundbar with rear surrounds, floor-specific APs, a basement rack, window shades, a front doorbell, patio speakers and exterior camera pairs in one undo step. Whole-home size is estimated across scaled sheets, with a manual override. Review the selected sheets and camera direction before adding devices. See `docs/layout-placement-rules.md`. Theater bundles remain on the roadmap. | Pilot |
| LAY-55 | Tech mode: photos and notes pinned to a spot on the plan | Roadmap |
| LAY-56 | Photo-to-PDF cleanup of photos of paper plans | Roadmap |
| LAY-57 | Customer link shows the client version | Roadmap |
