# Receiving and staging

Open **Inventory → Project reservations → Receiving and staging**. A purchasing editor can also open the equipment list from the job in **To order**. The daily list includes incoming orders that still need a room, items to inspect, holds, pickups, testing, bins, van checkout and unresolved returns. Choose a materials list to see every item and the history of its assignments.

## From plan to installation

1. Check [the visit’s automatic allocation](field-visits.md) first. When the full equipment line matches one room and visit, saving that visit assigns the line here. Edit the existing allocation to split it or change the timing. Assign remaining quantities to each room and phase. Select the current visit when available. A reviewed proposal supplies the room. A legacy list can divide one line between several rooms. A visit with twelve speakers in three rooms might have allocations of four, six and two.
2. Enter supplier lead time, shipping, testing, staging, ETA and the return period under **Delivery and preparation**. The earlier of the business rule's standard date and the date calculated from all four preparation times becomes the order deadline. A site courier needs an arrival date, receiver and fallback.
3. Reserve counted warehouse stock first. The server locks the stock row, deducts current commitments and refuses competing allocations. A reservation reduces availability immediately. A physical pull reduces the shelf count in the same transaction. A release frees an unpulled reservation. Restocking restores good equipment after a physical return to a matching stock location.
4. Match a physical receipt to the vendor line or damaged unit. A pickup stays in transit until check-in. Enter a serial with a scanner, camera or keyboard. Split quantities before recording individual serials or different destinations. Each serial belongs to one active unit. Inspect each delivery. Keep the box if a return is possible.
5. Record the tested configuration and observed result if bench work is required. A failed test keeps the lot out of staging. Separate Engineering tests and commissioning requirements still apply.
6. Label a room bin and record the holder. Check out the bin to a van and crew member. A Projects editor can attest to installation with evidence. The history retains each step, including later cleanup and transfers. Installation evidence identifies the actual installed lots. Replacing a unit changes the configuration that commissioning must verify.
7. Quarantine damaged equipment with its serial, holder and evidence. Use the replacement option at receipt. Preserve the original record, any return and the outstanding credit through replacement. Only an administrator can record a confirmed vendor credit. These actions track physical custody. Actual return labels, refunds and bill approval remain separate Purchasing and Finance actions.

An item on order, a location flag and a courier ETA do not count as staged. A room hold cannot cancel a crew's other work. Review the current material, site and staffing constraints for each visit.

## Check a model, fit or finish

Open the project in **Receiving and staging** and choose **Flag discrepancy** on the affected line. This works on an accepted project even if a prior order has no linked purchase order in ProTech OS.

1. Choose model, fit or finish. Record what is known about the approved selection and what is actually present. Leave unknown values blank. Give the PM a due date and a short reference such as “Packing slip, line 3”. Omit client correspondence, contact details, prices and passwords.
2. Keep the item separate. Review the original selection, the exact product and the physical label or measurement. Receiving and corrections remain available. A carrier scan, warehouse location or cleared deposit cannot resolve this check. Unrelated work with sufficient evidence can still proceed.
3. Once the product matches, a signed-in project manager or administrator can **Verify match** with the confirmed value and a verification reference. If a recorded selection differs, the check stays open. If the line or customer has changed, review it again. Previous selection details are hidden on a reassigned line. Only the signed-in owner can **Dismiss error**, with a reason.
4. Recheck purchasing and the affected visit. A match never approves a substitution, authorizes a purchase, changes a client selection, replaces receipt or commissioning evidence, or sends a message.

For an existing purchase, open **Record vendor receipt**. Compare **Approved** with **Actual model**. Correct a substitution on the original line. Add a line for an additional item. Reopen the receipt if the order changed. Saving a receipt records what the supplier confirmed and does not submit an order.

When a supplier reports a different model on a linked, accepted item, look for the separate check in **Receiving and staging**. Acknowledging a price or receipt difference leaves that check open. If the receipt is ambiguous or the order predates the link, use **Flag discrepancy** on the item after checking the label.

For a wrong carton already in custody, record the return or damage and receive the replacement against the same requirement and order line. Check all affected units before **Verify match**. A new label typed into a form cannot return an original unit. If the original report was mistaken, the owner can document the evidence and dismiss the error.

## Purchase review

All job purchases require an active accepted project and cleared deposit. A calendar hold, promised payment or PM handoff cannot clear the payment gate. Current unpaid or reversed acceptance installments take precedence over older confirmations. **Review early purchase** lets a signed-in owner review the exact selected requests and record evidence. Changing the approved items, quantities, prices or payment record requires fresh review. The exception leaves field work and the deposit status unchanged.

Use **Costs** on an open request for the expected price and its share of tax and shipping. Use the same issue reference for related unexpected costs across vendors. Job extras without a reference count together. The project manager limit is $500 per issue. Other existing bot limits and notice rules still apply. Price increases, substitutions and return-window risks go to the owner. Test purchases stay in Engineering and require their own explicit approval.

Preparation, approval, claim and the final checkout check compare current evidence. An updated room date changes the affected order window and invalidates a stale approval. Review the timing and request a fresh decision. A changed delivery route requires a new preparation. A single card charge includes shipping and tax. Use the designated rewards card at $5,000 or more under the default rule. Never split the order. Vendor terms remain in force.

An expired claim, timeout or ambiguous submission requires the vendor result to be checked before another attempt. The original claimant can record the receipt even if clearance changed after submission. A signed-in owner can also attach an existing vendor receipt to an uncertain checkout. Differences remain open for review. If the vendor confirms no purchase, a signed-in owner can record the evidence and release the checkout for a fresh attempt. No feature here changes live switches, places a vendor order, sends an external message by itself or handles payment credentials.

## Access and integrations

| Workflow | Read | Change |
| --- | --- | --- |
| Room plans and custody | `inventory_staging` or `GET /api/inventory/staging` with optional materials `projectId` | `inventory_allocate_room` for plan, archive, reserve or release. The Inventory UI uses `POST /api/inventory/staging` for the same service and physical attestations. |
| Job demand and cost groups | `purchasing_queue`, `purchasing_preview_orders`, `purchasing_review_requests` | Signed-in PM or owner for issue grouping. Quoted equipment costs stay private. Early decisions require the signed-in owner. |
| Order holds and timing | `purchasing_order_holds` and `purchasing_order_get` | Signed-in Purchasing editor for review. Normal owner approval still applies. |
| Authorized vendor workflow | `purchasing_orders_ready` and `purchasing_order_check_checkout` | `purchasing_order_claim` once, followed by the existing changed, placed or failed report. Set `uncertain` on any possible submission. |

Inventory reads require Inventory and Projects view access with the inventory connection enabled. Planning changes require Inventory edit and Projects view. Both token scopes are checked. Physical attestations require a signed-in person. Use a fresh event UUID for each change and repeat only that UUID and payload after a transport failure. Read the current room or lot revision before changing it. A stale revision returns a conflict. Operational data excludes prices, margins, payment credentials and approval records.

The checkout checker accepts the vendor, shipping method, exact line IDs, model, name, quantity and unit prices with tax, shipping and the complete charge in cents. It is read-only and grants no purchasing authority. Never include a payment credential, portal secret or login code. Report the actual vendor result once through the existing authorized workflow.

Migration `0091_fulfillment.sql` stores room assignments, custody lots, immutable event snapshots, purchase issue classifications, approval fingerprints and uncertain-checkout evidence. Existing project folders and unpulled Inventory promises retain their own provenance. The server preserves serial and quantity history when a lot is replaced.
