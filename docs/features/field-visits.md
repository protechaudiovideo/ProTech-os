# Room visits and quality checks

## Plan the trip

Open **Readiness → Room visits → Plan visit** on the project. Choose one room and one type of work. Set the date, goal, crew, conditions for leaving, site contact, skills and any dependency on a builder or trade. Select the required quantities for this visit. For work that uses no equipment, explain why.

With the inventory connection on, saving a visit assigns an equipment line to Staging when its full quantity belongs to that one room and visit on an active, accepted project. Partial quantities, missing locations and previous warehouse decisions stay with the warehouse team. Moving the date keeps the same allocation. A second visit claiming the same line, a quantity change or a cancellation puts the automatic assignment on hold for review. No stock is reserved or moved.

In MCP, read `inventory_staging` after `job_plan_visit`. A room with `autoAssigned` set to true came from a visit. To take over or split it, use `inventory_allocate_room` with the current requirement ID and revision.

The whole-job equipment list stays below the visits. A location alone cannot prove receipt. A planned courier shows a due date, receiver and fallback. Only physical counts establish receipt and usable quantities. Staging is checked for this room and phase. A later installation can stay on hold while a cable pull proceeds independently.

An imported job without a reviewed room package supports tentative planning only. Its original project history remains available. A manager can record the site and crew confirmations before the deposit clears. Only the project manager named at kickoff can release the visit after the room review, cleared deposit, applicable engineering tests, staging, crew and site checks agree. Recheck the live status before travel. Moving the date or crew reopens those confirmations for that visit and updates its purchasing window.

For an installation in a room with a signed rack drawing, check the warehouse bench results before dispatch. If those results do not cover every selected unit, the assigned project manager records the assembled rack test. A failed warehouse check still requires a warehouse retest. Moving the same equipment from bin to van preserves the test. A replacement or a changed rack design requires fresh evidence.

## In the field

Open the visit in **My Day**. Read the goal, instructions, drawings, known dependencies and conditions for leaving. Acknowledge the briefing before recording successful field checks. Actual timekeeping is independent of this workflow. Checked-out and installed quantities remain distinct.

Use **Record** to describe the observed result. A failed or unfinished check needs a person and a return date. The assignment stays visible until a new result replaces it. Preserve any useful evidence before leaving. A recheck creates a new dated entry and invalidates approvals that relied on the old result.

- Use an initial walkthrough where needed. Capture trade and site details on existing visits.
- For prewire, list the drops, routes and concealed locations. Link the wide view, detail, labeled endpoints and video for each from that job’s private Photos. One wide view or route video can cover several points. Verify cable identity, test performance and check service lengths separately.
- For open walls, review the technical inspection first. The client walkthrough can happen on that visit or a later linked pre-drywall visit. After the internal check passes, Today assigns the outstanding placement decision to the project manager. The project manager checks the signed placement record, attaches its photo and identifies the signer before recording the wall-close decision. That is a human review of the signed record. No notice is sent.
- For trim, verify access, damage, finish fit, identification and performance. For live network-dependent programming, select the network prerequisite. Include promised feature tests on an installation or programming visit, or plan a separate test when needed. Verify operation in the home. A bench result cannot satisfy these tests. Replacing equipment or revising its configuration reopens the affected room’s on-site tests and quality approval.
- Use **Report location change** to request a revised drawing. The affected room needs a new kickoff review, reissued plan, current photos and retests. Prior proof remains in History. Unrelated rooms retain their checks.

Use **Closeout** to review the actual work and handover evidence. A calendar hold, briefing or field check cannot issue an invoice. These controls do not send messages, order equipment, analyze photos or alter time entries.

## Technical notes

Migration `0092_field_visits.sql` adds project-scoped visits and an append-only proof history. The plan captures the exact room revision, applicable material identities and site. Every mutation checks role, assignment and version, persists an audit event, and reuses the existing result on an exact request retry. A changed payload requires a fresh request ID. See [MCP maintenance](../mcp.md) for read and write access.

Run `npm test -- tests/server/field-visits.test.ts tests/server/lifecycle.test.ts` on an isolated test database. Run `npx playwright test tests/e2e/field-visits.spec.ts tests/e2e/ui-policy.spec.ts` with isolated E2E fixtures. The room tests use controlled kickoff and fulfillment evidence and exercise the real application routes, database, audit trail and agent API.
