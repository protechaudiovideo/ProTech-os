# Conduit Calculator

Open **Design Tools → Conduit Calculator** for a quick check, **Engineering → Conduit** for the same tool, or the **Projects → … → Conduit Calculator** menu for a specific equipment list. Projects access controls all three. Calculating a run never changes a proposal, creates a requirement for a proposal, adds equipment or makes a purchase.

## Check a run

Choose the conduit family and trade size. Add a quantity of one cable to see the total comfortable capacity. Mix cable types to see the remaining space for each alternative. The app divides total cable jacket area by the bore area. A count for Cat6 and a count for speaker wire are alternatives sharing the same space. Choose **Compare sizes & dimensions** to change size or check the measurements.

The normal planning target is 35%. **Leave room for later** lowers it to 25% for paths such as an expandable backyard run. A tight run is above target through 40%. Over 40% pauses the review handoff. The calculator never adds an empty spare. These are internal area targets. Confirm the [jacket and bore dimensions](conduit-dimensions.md), connector clearance, route and installation requirements separately. Use Custom for a measured diameter in millimeters. Estimates are marked.

## Save project runs

1. Name a path, for example **Second floor**. Use **Open project** to bring quick checks into a project, or enter from a project directly.
2. Choose **Add project devices**. Filter by floor or room and select the equipment that shares the path. The suggested number includes equipment quantity. Check the suggested cables and add connections for devices with several ports. Pick a cable for uncertain connections or leave that device out. You can also add cable by hand.
3. Add a second run with **+ Run**. Switching runs keeps your edits until you leave. **Save runs** stores all runs together. If someone else saved first, reload before applying edits to the current list.

Rooms with an explicit floor or a unique drawing match can be filtered by floor. An ambiguous room stays unassigned. Devices on drawings are a fallback when the equipment list has no eligible devices and one drawing is available. A physical device can be linked to more than one run along its path. Check quantities on each segment.

## Count conduit

**Length & materials** is optional. Enter the length of the shared path in feet once, even when several cables follow it. Use Rise for extra vertical travel in either direction. If the measured length already includes vertical travel, leave Rise blank. No distance is derived from summed cable footage.

Confirm the supplier piece or roll length. EMT and PVC start at 10 ft. Flexible and custom conduit need a stock length. Matching family, size, custom bore and stock length are grouped before counting stock. For example, 38 ft plus 14 ft of rise needs at least six 10 ft pieces. Rigid conduit counts assume reusable offcuts. Flexible runs are assigned longest first to rolls with enough length for a continuous piece. For example, three 60 ft pulls require three 100 ft rolls. A run longer than the selected roll needs a larger roll or separate segments. Check fittings separately. Empty and incomplete runs are omitted and must be resolved before sharing a complete list.

## Purchasing review

Only an authorized administrator or project manager with Projects and Purchasing edit access can request or cancel a review. Save first, then choose **Send to GrokBot for review** and confirm. A new request queues that revision and can notify the configured bot. If notifications are paused or fail, GrokBot can pick up the list at its next authorized Purchasing check. It can also use the [review queue](../mcp.md#conduit-calculator) directly. A delivered notification does not demonstrate that the bot completed a review.

Only authorized managers may change a queued list. Saving changes withdraws the previous review. Changes to the job, equipment, or dimensions may pause review until the manager has checked and re-saved it. To clear the final run, remove it and confirm the removal with **Save removal**. No list automatically becomes a purchase request, cart or charge. Use the existing [Purchasing process](purchasing.md) for acceptance, deposit or an owner exception, inventory, exact supplier items, approvals and checkout.
