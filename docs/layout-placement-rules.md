# ProTech Placement Rules — DRAFT v1

Learned from 22 past ProTech design plans in Google Drive (2014–2026), plus the Chris George plan.
Mark anything wrong. These become the auto-placement engine's defaults, and every auto-placed icon is flagged for review.

Original review covered 21 of 23 plans. The pilot review below subsequently opened both of the large files that were missing here.
- 117 Queen St: only the legend text could be read
- Iqbal-Denninger: not read

The rules below apply to **residential** jobs. Commercial jobs get their own rule set (see the end).

---

## Residential pilot in Layout

Open **Add devices → Auto-generate** (on phones, **Add → Auto-generate**). Layout reviews the plan sheets locally for floor area. It suggests equipment only on the active sheet. The editor reads the PDF text layer and looks for wall lines near room labels, including short bay walls. It ignores page frames near the sheet edges. Named room outlines take priority. For a scan, pick **Mark an area**, select equipment and tap two opposite corners. Use separate areas for different parts of a home. Only mark a rectangle for cameras if all four edges are exterior. Skip irregular footprints or place cameras manually. Check directions, obstructions and sightlines on site.

Check **Floor** in the preview. Layout uses the floor name and sheet title, never the page number. Select the level yourself on scans and mixed sheets. **Whole home (sq ft)** fills automatically when every included sheet can be measured. Expand the estimate to check each floor, exclude extra sheets and correct the drawing scale for this preview. A saved calibration takes priority over the printed scale. Set a known distance with **Scale** if the PDF was resized or the printed scale is unclear.

Layout measures a traced room named **Footprint** or estimates the floor from enclosed walls and room labels. It divides each area in PDF points squared by that sheet’s points per foot squared, then sums the floors before rounding. The total includes selected basement space. Identifiable garages, outdoor spaces and openings to the floor below are excluded. Check unclear boundaries, duplicate levels and unlabeled spaces before using the result. An unresolved floor prevents an automatic total. A manual whole-home override persists when adding a batch. Choose **Use automatic size** to recalculate from the drawings. Cancel leaves the plan unchanged.

| Level | Draft suggestions to check |
|---|---|
| First floor | One video doorbell at the main entrance, surface-mounted outdoor speakers on either side of the rear patio doors and one motorized shade per detected window. |
| Second floor | Two cameras per suitable exterior corner and shades in primary bedrooms and primary baths. Check direction, obstructions and the eaves before accepting each corner. |
| Basement | A rack in a suitable equipment, utility or storage room, then the basement if needed. An existing rack anywhere in the plan suppresses this suggestion. |

Window and door detection needs identifiable rooms and clear, horizontal or vertical openings. Use **Mark an area** to tap a missed doorbell or rack location, select both ends of a window or tap the two patio speaker positions. For an irregular house, draw a room named **Footprint** around the actual perimeter. A rectangular footprint can also be marked in the preview. Automatic checks look for wall intersections at the outer limits, so an offset wing may need a traced outline. Short walls and inward corners are skipped. **Camera direction** defaults to **Away from house**. Choose **Along walls** for a side view from the same mounting points.

The preview spaces speaker pairs about two-thirds of a room span apart. In estimated rooms it tries shifting the pair together to clear obstructions such as a corner pantry before narrowing the spacing. Breakfast areas favor a horizontal pair. Great rooms and open kitchen/dining spaces get a grid. Bathrooms, powder rooms, laundry and pantries are excluded from automatic speaker placement. An office identified only by PDF text can host an AP. The Wi-Fi estimate tries alternate positions to avoid covering room names. Trace an office for audio.

In Family Room and Media Room, check **TV wall** before accepting. The screen, soundbar and rear pair turn together. A fireplace label or nearby wall suggests a starting direction. On a scan, use **Mark an area → TV + soundbar + rears**. Existing equipment stays in place. Verify seating, windows and the actual mounting wall.

Wi-Fi placement considers the spread of occupied rooms and existing APs. An identified above-grade floor normally gets two APs. A home over 8,000 sq ft can get three per above-grade floor. A basement starts at one and can get a second when there are at least four distinct enclosed spaces. The preview counts existing APs and reports a shortfall where clear locations are unavailable. A calibrated scale enables a 30 ft spacing check. A designer still needs to verify signal coverage and adjust device counts. Other room patterns below describe the reference drawings and may require manual design. Areas and selections remain local until the designer adds devices. Accepted items are flagged, editable and included in PDF exports. Undo removes that batch together.

### What the sample supports

A local replay over 33 sheets in 13 residential design sets found recognizable room text on 15 sheets and suggested groups on 12 without drawn rooms. These are coverage counts, not a measure of placement accuracy. The sample includes coverage maps, elevations, drawings with rasterized lettering, and several floors on one sheet. Some architects repeat names along dimension lines. Ignore smaller duplicate labels and review every selected group. Check the scope before adding equipment. A secondary bedroom with a TV may have no speakers, and a home may have network and cameras only.

Use a clean architectural background. Existing Layout devices are checked for conflicts, but symbols printed into an imported PDF are part of the artwork. Review existing equipment, lighting, beams, walls and the actual mounting surface before approving. No automatic proposal reconciliation, OCR, radio simulation or camera coverage analysis is performed.

## In-ceiling speakers
**Pairs are the unit.** Seen in about 60 rooms.

| Room | Default | Placement |
|---|---|---|
| Standard room: bedroom, office, dining, study, sunroom, gym, foyer | 2 | Along the long axis, centered on its width and inset about one-sixth of the length at each end |
| Large living/great room, open kitchen + dining | 4 (2×2) | Inset about 1/4 from the walls, around the seating group |
| Kitchen with island | 2 (or 3 in a long galley) | On the island's long axis, just past each end |
| Dining | 2 | Over the table, at its ends |
| Primary bath | Manual only | One over the tub/shower zone, one over the vanity |
| Covered porch / under-deck | 2–4 | In a row on the long axis |
| Secondary baths, powder rooms, halls, laundry | 0 | — |
| Secondary bedrooms | Usually 0 | Only if sold |

- **A room with a TV and a soundbar:** the ceiling pair moves toward the wall opposite the TV and acts as rear surrounds.
- **Primary bedroom:** the pair goes along the wall opposite the TV, or flanks the bed over the nightstands.
- **Recessed lights:** where the architect's lighting grid exists, snap speakers into the gaps between the lights.

## TVs
1. **Fireplace wall**, over the mantel, when the fireplace faces the seating. This was the case in 9 of 11 rooms that had both a fireplace and a TV.
2. Otherwise, a long wall facing the main seating.
3. **Bedrooms:** on the wall facing the bed, usually the closet/bath or entry wall, not a window wall.
4. **Gym, office, study:** on the wall faced from the desk or equipment.
5. **Outdoor:** on the patio or deck wall of the house, facing the seating.
6. **Two rooms sharing a wall:** TVs can go back to back on that wall.

## Soundbars
- Always attached to the room side of a TV, centered on it.
- No soundbar when the TV has in-wall LCR speakers, is a theater screen, or is outdoors (there was one outdoor exception).

## In-wall speakers (LCR)
- Used only at a main TV or screen.
- L and R flank the TV, about 2–3 ft out. C goes below or centered on the TV.

## Subwoofers
- **Media room, one sub:** in a corner, either at the end of the TV wall or on the seating side.
- **Theater, two subs:** at both ends of the screen wall, outside L and R.
- The sub is usually right next to a speaker.

## Home theater (rule to use when the proposal says "theater" or gives a speaker layout such as 7.2)
- **Screen:** on the short end wall, facing the seating.
- **Front:** L/C/R in-wall on the screen wall, with subs in the screen-wall corners.
- **Surrounds:**
  - 5.x: 2 in-ceiling surrounds just behind the main seating.
  - 7.x: side surrounds at the side-wall midpoints, plus rears near the back corners.
  - .4 (height channels): 4 in-ceiling speakers in a 2×2 grid around the seating.
- **Projector:** on the ceiling behind the first row, with 2 data jacks.

## Access points
- **Count:** two per above-grade floor, or three for a home over 8,000 sq ft. Use one in a basement unless heavier partitioning suggests two.
- **Spacing:** about 30–40 ft apart.
- **Where:**
  - Stair hall, landing or central hallway: the first choice.
  - Center of the main open area.
  - Inside the primary suite, to cover a wing.
  - Center of a garage or bonus room.
- **Outdoor APs:** on an exterior wall by the patio or deck.

## Touchscreens / keypads
- On the latch side, inside the door, at:
  1. The front entry/foyer
  2. The garage/mudroom entry
  3. The primary bedroom door
  4. The kitchen/family-room entry
- Count: about 1–3 per floor, matching what was sold.

## Video doorbell / smart locks
- **Doorbell:** on the exterior, on the latch side of the front door. Add one at other main entries if sold (garage door, in-law entry).
- **Smart lock:** at each exterior door listed in the proposal, next to the doorbell.

## Cameras
- **Exterior building corners at the eaves**, facing away from the house by default. A suitable corner gets two cameras, one per wall.
- **Garage:** its own corners, or above the garage doors.
- **Extras:** rear or porch doors, deck door.
- **Residential interiors:** none, apart from the garage or mail room. Condos get none.

## Outdoor speakers
- A pair on the house wall flanking the patio doors, or at the outer ends of the deck or patio, about 8–15 ft apart.

## Rack
- In the mechanical, utility or storage room, usually in the basement or under the stairs.
- The alarm panel goes beside the rack.

## Data jacks
- 2 at every TV.
- 2 at each desk.
- 1–3 grouped on one bedroom wall.

## Shades
- A bar at each first-floor window and each second-floor primary bedroom and bath window. Confirm against the sold scope.

---

## Commercial rule set (separate)
- **In-ceiling speakers:** a grid at 10–15 ft on center. On-wall speakers go every 12–20 ft around the perimeter.
- **Bars:**
  - A row of TVs on the back-bar wall.
  - POS data jacks under the TVs.
  - Cameras on the back bar.
- **Cameras:**
  - Every exterior corner, entry and stair landing, plus every room.
  - Never inside restrooms.
- **Offices and medical:** a phone + data pair at every desk.

## Notes for the program (from your plans)
- **Legend counts:** hand-made legend counts were wrong in several plans. The program will always count the icons that are actually placed.
- **Symbols and colors:** these changed over the years, and "SW" meant both subwoofer and network switch. The program uses one fixed set (your 2026 style) with clearly separate device types.
- **Labels:** some plans give each device an ID (C1–C29, TV1/M1, D1/D2) and a separate page for cable runs. These will be optional "tech" layers.
- **Coverage maps:** one plan included UniFi Wi-Fi and camera coverage maps. These could be a future optional feature.
