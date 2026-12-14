# ProTech Layout — feature list

Source: `protechaudiovideo/protech-layout` (Next.js 16, built 2026-12). Every feature below exists in the standalone app and must keep working in the ProTech OS `layout` module.

Status key: **Built** = in the standalone app and verified in a browser test · **Roadmap** = named in plan section 4a, not built yet.

## Plans and floors

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-01 | Create a design plan with name, client, address and "created by" | The title block on every sheet shows the address and designer, as on Ben's Illustrator plans | Browser: create plan, values appear in title block | Built |
| LAY-02 | Upload one or more plan PDFs; every page becomes a floor | Builders send multi-page scanned PDFs; each page is a floor | Browser: upload 3 PDFs → 3 floors | Built |
| LAY-03 | Large PDFs upload straight to private Blob storage | Scans are often over the 4.5 MB function limit | Server: upload token refused without a session; browser: 30 MB upload | Built |
| LAY-04 | Rotated PDF pages display and export upright, with icons in the same spot | Scanned plans are often stored rotated | Browser: rotated page export matches editor placement | Built |
| LAY-05 | Rename and remove floors (removing a floor removes its devices, rooms and cables after a confirm) | Floor names show in exports and the room list | Browser | Built |
| LAY-06 | Set a floor's scale from two clicked points and a typed length (e.g. 12'6") | Needed for cable lengths and auto-placement distances | Unit: feet parser; browser: scale saved | Built |

## Devices

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-10 | Built-in ProTech icon set (~30 types) in Ben's 2026 style: S circle, in-wall S, SW, TV, SB, AP, TS, DB, camera, R, sensors, locks, shades, lighting | Ben re-imported his icons into Illustrator on every job | Snapshot of each icon | Built |
| LAY-11 | Place by clicking a device then the plan (repeatable), or by dragging onto the plan | Fast placement of many speakers | Browser | Built |
| LAY-12 | Move by dragging; nudge with arrow keys (Shift = ×10) | | Browser | Built |
| LAY-13 | Rotate with a handle (15° snaps, Shift = free), R / Shift+R, ±90° buttons, or typed degrees; new devices reuse the last rotation of that type | TVs and soundbars sit against walls at any angle | Browser | Built |
| LAY-14 | Resize one device or many (slider, 75/100/150/200 % buttons, [ and ]) | Ben asked for mass resize (the competitor tool lacked it) | Browser: box-select 4 speakers → 150 % | Built |
| LAY-15 | Project-wide icon size slider | One setting for tablet view vs large-format print | Browser | Built |
| LAY-16 | Multi-select: box-drag, Shift-click, Ctrl+A, "Select all of this type on floor", click a type under a room | Bulk edits | Browser | Built |
| LAY-17 | Duplicate (Ctrl+D), delete, change device type for a selection | | Browser | Built |
| LAY-18 | Label and note per device; hover card shows type, label, room, note, installed state | Techs need to know what an icon is | Browser hover | Built |
| LAY-19 | "Installed" checkbox per device (installed icons fade) | Techs mark progress | Browser | Built |
| LAY-20 | "Auto-placed — review" flag with Approve button | Foundation for auto-placement review | Unit | Built (used by roadmap) |

## Rooms, cables, legend

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-30 | Draw room outlines by clicking corners (Shift = straight lines; close on first point, double-click or Enter) | Groups devices by room; required for auto-placement | Browser | Built |
| LAY-31 | Edit room outline by dragging corner handles; rename and delete rooms | | Browser | Built |
| LAY-32 | Left panel lists rooms with device counts by type; devices outside rooms listed separately; nested rooms resolve to the smallest | Mirrors D-Tools floor > room structure | Unit: roomOf | Built |
| LAY-33 | Cable runs drawn as dashed lines with label and color | Ben asked for optional cable runs | Browser | Built |
| LAY-34 | Legend + title block per floor: address, "DESIGN PLAN", created by, protech mark, and live "(n) DEVICE" counts of placed icons only | Ben's hand legend counts were wrong in several past plans | Unit: legendRows counts | Built |
| LAY-35 | Legend drag to move, size slider, hide/show per floor | | Browser | Built |
| LAY-36 | Layers menu: rooms, room names, cables, labels, legend | Different views for client vs tech | Browser | Built |

## Export, editing, storage

| ID | Feature | Why it exists | Test | Status |
|---|---|---|---|---|
| LAY-40 | Export PDF, client version (icons, legend, title block) or tech version (+ rooms, room names, cables, labels), choice of floors | Clients get a clean plan; techs get the detailed one | Browser: download, page count and size | Built |
| LAY-41 | Export keeps each page's original size and the original drawing as vector; icons are vector | Large-format printing | Check page size = source | Built |
| LAY-42 | Undo / redo (100 steps), keyboard shortcuts | | Browser | Built |
| LAY-43 | Autosave about 1 s after each change, save status shown, warning on leaving with unsaved changes | | Browser: reload keeps devices | Built |
| LAY-44 | Pan (H, Space, middle/right drag), wheel and pinch zoom, Fit | Tablet use | Browser | Built |

## Roadmap (plan section 4a)

| ID | Feature | Status |
|---|---|---|
| LAY-50 | Link each design plan to a ProTech OS customer, property and project | Roadmap |
| LAY-51 | D-Tools proposal import: line items become devices to place, by floor and room | Roadmap |
| LAY-52 | D-Tools catalog search to add items; new items sent back as a change order or import file | Roadmap |
| LAY-53 | Prices on hover and per-room totals for Admin only | Roadmap |
| LAY-54 | Auto-placement from `docs/layout-placement-rules.md`, flagged for review; theater bundles (5.1 / 7.2 / 9.1) | Roadmap |
| LAY-55 | Tech mode: photos and notes pinned to a spot on the plan | Roadmap |
| LAY-56 | Photo-to-PDF cleanup of photos of paper plans | Roadmap |
| LAY-57 | Customer link shows the client version | Roadmap |
