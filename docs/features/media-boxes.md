# In-wall media boxes

Open **Rack Builder → Media boxes** and choose the job. Start with the exact enclosure and equipment on that job. A saved drawing belongs to one job. Each saved revision has its own number. The crew can follow a floor plan marker or scan a printed QR code to reopen the same revision.

## Plan the space behind a TV

1. Choose **New media box**, name the location and select an enclosure. A job line identifies the exact unit. Catalog entries and templates are also available for mockups. Check the model against the actual box.
2. Open **Box**. Enter the usable inside width, height and depth in inches, then record how far the cover projects into that space. Record the source, mounting method, fasteners and installation notes. A catalog heading such as 20 inches alone cannot establish usable space.
3. Open **Items** and add equipment. Use **From job** to choose project units. Search by room or model before adding multiple matches. Use **Catalog** or **Custom** for an unlisted adapter, outlet, cable entry, support or fastener. Select an item in the drawing or list to see and edit its details.
4. Orient the item as it will sit in the enclosure. Enter width across the back panel, height down the panel and depth toward the lid. Left, top and back offsets start at the inside upper-left corner of the back panel. Set individual service and ventilation clearances on each face. **Pin** keeps the item in place during **Arrange**. Inspect **Front**, **Side** and **3D** after every arrangement.
5. Open **Wiring**. Record the exact ports, connector faces, signal, direction, voltage where relevant, plug depth and cable bend radius. Connect both ends and give the cable a recognizable label. Add route points to check a specific path around other equipment. Mark a connection tested only after the physical test.
6. Open **Checks**. Select a problem to inspect the part or cable. Resolve physical conflicts and missing dimensions. Review the warnings, load, estimated heat, weight and available outlets with the installer.
7. Wait for **Saved** and use **Lock for install** when the drawing is ready. Open **Print** for a technician drawing and schedules. **Avery labels** creates US Letter sheets for 5160 stock. Print at actual size. The enclosure and numbered item labels carry a QR code. Each cable has two labels with the local connector first.
8. In Floor Plans select the media box marker and link the saved version for that job. **View layout** opens the pinned revision. Starting from a saved plan also offers **Design a new box**. On return, confirm the proposed link. Technician PDF icons open the linked revision. A later box edit leaves the drawing pinned until an editor chooses **Use latest version** on an editable plan.

## What to check on site

The enclosure choices prioritize Strong VersaBox Pro 20 and 14. Also check the VEVOR model and cover when planning a ventilated location, or the specified Legrand On-Q model. The picker labels fallback templates. A template creates no catalog product or project order. The [model mapping and source links](../../shared/media-box-catalog.ts) distinguish a matched SKU from a generic outline.

For a TV with a Samsung One Connect box, confirm its exact generation, power supply, connector orientation and cable exit. For a mini amplifier, check the orientation of the mounting base and the specified service space. For a balun, identify the transmitter or receiver and model each HDMI or category cable and its plug. A receptacle, mounting bracket and power adapter need their own physical space.

**Fits** means the entered geometry passed the available checks. Unknown measurements, unconnected required ports and missing connector data prevent a fit result. Checks include six bounding faces, lid intrusion, overlaps, service space, incompatible ports, repeated jacks and entered voltage mismatches. An explicit cable path adds checks for crossings through bodies, points outside the box and tight bends. Without route points a direct crossing through other equipment requires a route. Verify the rest of the path on site. Cover gap shows the smallest remaining depth after applying cover intrusion, parts, plugs, service space and cable waypoints. Warnings can remain on a locked version, including field verification, missing mounting information or untested wiring. Confirm ventilation, fastening strength, electrical requirements, full cable routing and final fit on site. A lock records a drawing decision. Installation and inventory remain separate.

## How the Rack Builder workflow carries over

| [Rack Builder task](rack-builder.md) | Media boxes |
| --- | --- |
| Find a job or a saved design | Search boxes by job, customer, address, number or name. The list shows the enclosure, item count, latest revision and lock state. |
| Choose a rack and equipment | Select an enclosure, exact project units, a shared catalog product or a custom item. Star frequently used catalog items in this browser. A matching model or name is used only when the catalog match is unambiguous. |
| Place devices and auto-arrange | The three views use inches and layer depth. Rotate, pin, move, duplicate or remove a part. Arrangement tries the largest footprints first and preserves pinned positions. Unplaced parts remain available for manual correction. |
| Review totals and fit | Check power, heat, weight, outlets, installed dimensions and connector space. Missing totals remain visible. Rack units, half-width shelves, heavy-device position rules and rack PoE budgets are specific to racks. |
| Trace and test wiring | Search the box wiring, select a cable or port and inspect both ends. Record test and mounting notes. The scope is this enclosure. Cross-rack signal assignments, speaker circuits, switch planning and project-wide network diagrams remain in rack wiring. |
| Save, undo and recover | Autosave makes a new revision. Undo and redo work during editing. Use history to inspect a revision or restore it as a new save. If another editor saved first, reload or preserve local changes as a separate copy. |
| Duplicate a design | **Duplicate** creates an editable same-job drawing from a selected revision, keeping geometry and wiring and clearing unit assignments, cable test marks and notes. Select the intended project units for the new location. |
| Release and reopen | Editors may lock a checked version. Only managers may unlock it. Both actions append history. Other locked boxes on the same job cannot claim an assigned unit twice. Draft alternatives can share a unit. |
| Prepare field output | The illustrated browser print includes item positions, mounting details, wiring, checks and a version-specific QR. Avery sheets carry matching item numbers. Prices and rack office copies stay outside this workflow. |
| Open from a plan | A marker references the box ID and exact version. The plan and box must share a job. Issuing rechecks the project and quantity of the pinned equipment. Issued drawings and previous versions stay stable. |

## Access and automation

Rack Builder **view** covers list, history, assessment, print and drawings. **Edit** adds create, save, duplicate, restore and lock. **Manage** adds unlock. Reading live project materials or changing project unit links also requires Projects read access. The equipment source excludes archived lists, list history, non-equipment charges and zero-quantity rows. It exposes technical details and available units. Cost, pricing, private notes and credentials stay out of this feed. A saved drawing retains its technical snapshot if catalog data later changes.

The shared [MCP registry](../mcp.md) and HTTP routes use the same services. Bot tokens require the matching Rack Builder read or write scope, plus Projects read scope for project assignments. Use these tools in order.

1. Find the job using `rackbuilder_search`. Use `rackbuilder_media_boxes` to find existing designs. Use `rackbuilder_media_box_library` with source `enclosures` or `parts` for editor choices, or `catalog` and `equipment` for source rows. Supply the exact job ID. Check project item ID, unit number and existing reservations.
2. Use `rackbuilder_media_box_get` to read a specific saved revision, optionally with history. Compare `viewingVersion` and the latest `version`. Use the returned authenticated `labelsPdf` path for that revision.
3. Use `rackbuilder_media_box_assess` for a non-writing fit check, optionally with arrangement. Preserve unknown dimensions. Use `rackbuilder_media_box_create` for a new draft or `rackbuilder_media_box_save` with the complete document and current `expectedVersion` for changes.
4. Use `rackbuilder_media_box_duplicate` for an alternative or `rackbuilder_media_box_restore` to roll a prior snapshot forward. Reserve `rackbuilder_media_box_lock` and `rackbuilder_media_box_unlock` for explicit requests. After a conflict read the latest revision before attempting another write.
5. Use `layout_get_plan` and `layout_configure_device` to link a same-job media box marker with Floor Plans write and Rack Builder read access. Read back the marker and linked version to verify the result.

The UI routes start at `/rack-builder/media-boxes`. HTTP routes start at `/api/rackbuilder/media-boxes`. The [migration](../../migrations/0152_media_boxes.sql) stores the job, head version and lock in `rackbuilder.media_boxes`, with immutable drawing snapshots in `rackbuilder.media_box_versions`. Each write checks the current version in a transaction and records an audit entry. The [shared model](../../shared/media-box.ts) defines coordinates, dimensions, checks and arrangement. Server coverage includes [versions, access, concurrent writes, print and tools](../../tests/server/media-box-server.test.ts) and [geometry](../../tests/server/media-box-model.test.ts).
