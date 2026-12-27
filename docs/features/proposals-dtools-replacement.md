# Proposals toward replacing D-Tools — feature list

New in ProTech OS, wave 3H (platform review `docs/platform-review-2026-12.md` §5.9; decision D-36: ProTech OS replaces D-Tools completely once built, and proposals are sent from ProTech OS; D-40/D-41 rates and terms). It builds on the Proposals module (Fieldline, `docs/features/fieldline.md`), the job spine and business rules (`platform-spine.md`), the job lifecycle (`lifecycle.md`), Purchasing (`purchasing.md`), Sign (`sign.md`), the Rack Builder (`rack-builder.md`) and Money (`money-service.md`). IDs continue Fieldline's: **FLD-100 and up**.

Status: built. `S` = server test `tests/server/proposals-dtools.test.ts`; `B` = browser test `tests/e2e/proposals-to-job.spec.ts` (desktop and phone).

**Nothing is sent, paid or ordered.** Sharing makes a link the person copies; the client's signing page is opened by the client from that page (Sign's emails stay behind `OUTBOUND_ENABLED` and are not used here). Stripe deposits appear only when Stripe is set up **and** "Client online payments" is switched on in the business rules (off by default). D-Tools stays mirrored: jobs show **Created in ProTech OS** or **From D-Tools**.

## The flow

1. **New proposal for a customer** (Proposals → Proposals → *For a customer…*): pick the CRM customer, name the project, choose the crew and terms. The Proposals client is a link to that customer (one per customer, never a second customer record), and the proposal starts with the pricing rules applied.
2. **Pricing & client** tab on the proposal: crew (Mike and Jules $250/hr, with Alman $295/hr), payment terms (50/40/10 or 30/30/30/10), **Apply pricing rules**, and a live check of what does not follow the rules yet.
3. **Design racks** makes the proposal's job (stage Proposal) and opens `/rack-builder/jobs/:jobId`.
4. **Share with the client** presents the proposal (a fixed copy) and shows it on the customer's private page `/c/<token>`; the person copies the link.
5. The client reads the fixed copy, clicks **Accept and sign**, signs on ProTech Sign's page (`/sign/<token>`), and sees the deposit instructions.
6. When Sign completes, the proposal is **Accepted** (method `e_signature`, with the Sign document as proof), its Proposals project is made, and **the job and its equipment list** are created from the proposal lines, **reconciled** (the proposal is the source), Purchasing's "project accepted" is set, and the **payment milestones** go to the invoicing tracker.

Recorded offline approval (Fieldline's own **Record approval** + **Create project**) leads to the same job, equipment list and milestones.

## Screens

| Where | File | What |
| --- | --- | --- |
| `/proposals/quotes` → **For a customer…** | `client/src/pages/proposals/components/protech/CustomerProposalDialog.tsx` | Search CRM customers, name, crew, terms → new proposal. |
| `/proposals/quotes/:id?tab=protech` (**Pricing & client**) | `client/src/pages/proposals/pages/quotes/editor/ProTechTab.tsx` | Pricing rules card, Job and racks card, Client page card (share, new link, signature status), After acceptance card (job link, milestones). |
| `/proposals/projects/:id` | `client/src/pages/proposals/components/protech/ProjectHandoff.tsx` | "Created in ProTech OS", equipment lines made, milestones, **Open the job**; older projects get **Create the job and equipment list**. |
| `/c/:token` (public) | `client/src/pages/customer-link.tsx`, `customer-proposal.tsx` | "Your proposals" with state; one proposal: status, **Accept and sign**, deposit (amount, due, instructions; **Pay the deposit online** only when on), the fixed copy (Fieldline's customer document, no costs). `?proposal=<id>` opens one. |
| `/projects/:id` (job hub) | `client/src/pages/crm/job.tsx`, `job-lifecycle.tsx` | Badge **Created in ProTech OS** / **From D-Tools**; on each change order **Make a change-order proposal** / **Open change-order proposal** (Proposals edit). |
| Admin → Business rules → **Proposal pricing** | existing page | The new section (see FLD-100). |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| FLD-100 | Business rules section **Proposal pricing** (`proposalPricing`): PM % (4), mobilization % with trash removal (13), invisible labor % (0 = off), UniFi brands and markup (40%), minimum validity (30 days), discount line label, extra-parts label, service plan tiers (Essentials+ $69, Priority $169, Proactive $249, Signature $489 /month; recommend by job size; Signature never by default), annual discount (10%), deposit instructions, client online payments (off). A new section, so stored rules from before stay valid; a money section (field roles never see it). | §5.9 "your pricing rules built in"; backward compatible | `shared/business-rules.ts` | S "FLD-100 … defaults when never saved; field roles do not see it" |
| FLD-101 | Crew → labor rate: $250/hr (Mike and Jules) or $295/hr (with Alman) on the proposal and its standalone labor lines (lines with their own labor type keep theirs). | D-40 | `shared/proposals/pricing-rules.ts` `applyPricingRules`, `crewRate` | S "sets the labor rate by crew…" |
| FLD-102 | UniFi / Ubiquiti equipment at MSRP + 40%; the MSRP is kept on the line, so applying again never compounds. | §5.9 | `isUnifiLine`, `unifiPrice` | S "sets the labor rate…" ("Applying again changes nothing") |
| FLD-103 | PM 4% of equipment + labor and "Mobilization and trash removal" 13% of labor as their own lines, rebuilt on every apply. Invisible labor (off at 0%) adds install hours on a labor line. | §5.9; Notion standards (trash removal line) | `applyPricingRules` | S |
| FLD-104 | Discount only as a line: a percentage discount becomes a "Discount" line of the same amount. | §5.9 "a discount line only" | same | S "turns a percentage discount into a discount line…" |
| FLD-105 | At most one "Extra parts & materials" line: several are merged into one. | Notion: one extra P&M line | same | S |
| FLD-106 | Valid at least 30 days: applying sets "Valid through" to today + 30 when shorter; sharing is refused when shorter (counted from the day it is presented). | §5.9 | `minimumExpiry`, `shareProposal` | S |
| FLD-107 | One recommended service plan by job size (Essentials+ up to $15,000, Priority up to $50,000, then Proactive; never Signature by default), higher tiers as options; plans already on the proposal (D-03 library) are kept and exactly one is marked. | Notion S66; D-03 | `planLines`, `recommendedTier` | S "recommends a plan by job size…" |
| FLD-108 | New construction uses 30/30/30/10 for acceptance, completed prewire, first on-site installation and handover. Other projects use 50/40/10 with no separate prewire installment. The accepted terms remain frozen. | D-40 | `scheduleFromTerms` | S |
| FLD-109 | Rule check: crew, labor rate, discount, validity, one recommended plan, one extra-parts line, PM, mobilization, UniFi, never 100% upfront. Blocking ones stop sharing. Shown live on the tab; `GET /api/proposals/os/rules?quoteId=`. | "pricing rules built in" | `checkPricingRules` | S, B |
| FLD-110 | Proposals use the CRM customer: pick an existing customer; the Proposals client is a thin link (`clients.customer_id`), one per customer, never a second customer. `POST /api/proposals/os/proposals`. | §5.9 "use the CRM customer" | `server/proposals/os/actions.ts` `clientForCustomer`, `newProposalForCustomer` | S "creates a proposal for an existing CRM customer…", B |
| FLD-111 | **Apply pricing rules** saves through Fieldline's own save (Open only, every check of FLD-035 holds). `POST /api/proposals/os/quotes/:id/apply-rules`. | One engine | `applyRules` | S, B |
| FLD-115 | **Design racks**: the proposal's job is made before acceptance (stage Proposal: "Proposal in progress in ProTech OS") and Rack Builder opens for it; acceptance reuses the same job. | §5.9 rack step | `ensureJobForQuote`, `server/lifecycle/stages.ts` | S, B |
| FLD-116 | **Share with the client**: presents the saved proposal (fixed copy), marks the copy as shown on the customer's page (timeline: "shared, nothing was emailed"), and returns the page link when one is made. The first link needs Proposals edit; replacing a working link (the old one stops) needs Proposals or Customers manage. Bots cannot share. | §5.9 client link; nothing is sent | `server/proposals/os/client-link.ts` `shareProposal` | S, B |
| FLD-117 | The customer's page lists shared proposals with their state (ready, waiting for your signature, accepted, expired, replaced, being updated) and shows the fixed copy exactly as presented (no costs, margins or ids) with the deposit amount and instructions. Rate-limited, never cached or indexed. | §5.9 snapshot view | `sharedProposalsFor`, `sharedProposalDetail`, `publicProposalRoutes`, `registerCustomerLinkSection` | S, B |
| FLD-118 | **Accept and sign** reuses ProTech Sign: a Sign document is made from the fixed copy (a PDF with an acceptance page whose signature, name and date boxes are Sign fields), the client's link is issued without email, and the client signs on Sign's own page (consent, audit chain, final PDF, certificate). Reopening gives a fresh link to the same document. | §5.9 "sign (with Sign)" | `requestSignature`, `server/proposals/os/pdf.ts`, `server/sign/hooks.ts` | S, B |
| FLD-119 | When Sign completes (Sign tells Proposals, and every client page load re-checks), the proposal becomes Accepted with method `e_signature` and the Sign document as proof (publication event `signed_acceptance`), its project is made, and the job is handed off. A changed or expired copy cannot be accepted. Offline approval + **Create project** hands off too. Since the automations wave, recording offline approval makes the project and hands off by itself while the "Proposal accepted" automation is on (AUT-010); the button is then only needed with it off. | §5.9 acceptance | `syncSignatures`, `acceptBySignature`, `server/proposals/index.ts` | S "…the client signs…", S "offline approval + Create project…" |
| FLD-120 | Hand-off (once per project): the job (the draft one, else a new job for the customer, price = contract), the Projects materials list with one line per included equipment line (labor, allowances, PM and mobilization are not equipment), a difference report **reconciled** with the proposal as source (trigger `proposal`, the same mechanism as D-Tools merges, so Purchasing's gate passes — no bypass), and Purchasing's "project accepted". A list that already has lines is left alone. | §5.9 "create the job and its equipment lines… ends the CSV import" | `server/proposals/os/handoff.ts`; `server/purchasing/context.ts` (label) | S |
| FLD-121 | Milestones for invoicing: `onProposalAccepted(listener)` and `getAcceptedPaymentSchedule(db, jobId)` give the total and each milestone (key, label, percent, amount, due, `dueEvent`: acceptance / first_install_day / progress / substantial_completion); `GET /api/proposals/os/jobs/:jobId/payment-schedule`. Wired: acceptance builds the job's invoicing milestones (MNY-010 `createMilestoneSchedule`, terms "proposal"). | §5.9 → §5.7 | `server/proposals/os/accepted.ts`, `money-wiring.ts` | S |
| FLD-122 | "Created in ProTech OS" vs "From D-Tools" on the job hub and the Proposals project (`JobSummary.source`, `proposalDrafts`). A change-order proposal on a D-Tools job keeps "From D-Tools". | §5.9 D-Tools stays mirrored | `server/spine/summary.ts`, `job.tsx`, `ProjectHandoff.tsx` | S, B |
| FLD-123 | Change orders as small proposals on the same job: an approved lifecycle change order becomes a Fieldline change order on the job's ProTech OS project, or (for D-Tools jobs) a small proposal of its own linked to the job; equipment keeps its price, labor retains its stored billing unit and rate ($125 per technician hour up to two technicians on new orders), credits become credit lines. Once per change order. | §5.9, §5.5 | `changeOrderProposal` | S "a lifecycle change order becomes a change-order proposal…" |
| FLD-124 | Permissions on the server: Proposals view to read, edit to change, manage to link all clients; technicians never; public routes only by the customer link. | Principle 6 | `server/proposals/os/routes.ts` | S "only Proposals users reach these routes…" |
| FLD-125 | Existing clients link to CRM customers with the CRM matcher (email, phone, name + address; several matches go to Customers → Review): on every write and with `POST /api/proposals/os/clients/link-all`. | "migrate/link existing clients… no duplicates" | `linkAllClients`, `server/proposals/customers.ts` | S "existing clients link…" |
| FLD-126 | MCP `proposals_payment_schedule` and `proposals_pricing_check` (proposals:read). | Bots read the app's data | `server/proposals/tools.ts` | S |
| FLD-127 | Deposit on the client page: amount, due and instructions from the business rules; **Pay the deposit online** (Stripe embedded checkout for the deposit milestone) only when Stripe is set up and "Client online payments" is on — off by default, so nothing is charged. | §5.9 deposit (Stripe only if on) | `depositCheckout`, `customer-proposal.tsx` | S ("online: false", deposit refused), B (no pay button) |

## Interfaces for other work

| What | Where | Notes |
| --- | --- | --- |
| `onProposalAccepted(fn)` | `server/proposals/os/accepted.ts` | Once per acceptance, after the job and equipment list exist. Payload `ProposalAcceptedEvent`: `coreProjectId`, `customerId`, `materialsProjectId`, `proposal {quoteId, number, version, projectId, projectNumber}`, `totalCents`, `acceptedAt`, `method`, `signerName`, `paymentSchedule[]`. Listener errors are logged, never thrown. Already used by `money-wiring.ts`. |
| `getAcceptedPaymentSchedule(db, jobId)` | same | The same data any time later; null for jobs without an accepted ProTech OS proposal. |
| `onSignDocumentFinished(fn)` | `server/sign/hooks.ts` | Sign calls listeners after a document is completed or declined (after commit). |
| `registerCustomerLinkSection(name, fn)` | `server/crm/links.ts` | Adds a section to the public customer page (empty sections are left out). Also `issueCustomerLink`, `hasActiveCustomerLink`, `customerForLinkToken`. |
| `handOffProject(ctx, tenantId, projectId, opts)` | `server/proposals/os/handoff.ts` | Idempotent; `POST /api/proposals/os/projects/:id/handoff` for older projects. |

## Data (migration `0030_proposals_dtools.sql`, plain SQL in the `proposals` schema)

`opportunities.core_project_id` (the draft job), `publications.shared_at`/`shared_by`, publication event kind `signed_acceptance`, `signature_requests` (one Sign document per shared copy), `job_handoffs` (what acceptance made, with the frozen milestones), `change_order_links` (lifecycle change order → proposal). Proposal content gains `crew`, `paymentTermsKey` and per-line `ruleKey`, `msrpCents` (all defaulted, so existing proposals, documents and fingerprints are unchanged).

## D-Tools history (D-43)

The D-Tools move-out ([dtools-move.md](dtools-move.md)) brings D-Tools opportunities and quotes into Proposals: opportunities for the CRM customer's one Proposals client, and quotes as **read-only history** marked "From D-Tools" (no editing, sharing, signing, job, project or milestones; DTM-021). **Revise** on one makes a new ProTech OS version with its lines on catalog products (DTM-025). Accepted D-Tools quotes link to their job but never run the hand-off above (DTM-024).

## Notes and decisions made for Ben

- **Mobilization is the invisible labor for now.** Notion lists "mobilization 13%" and "invisible labor ~13%"; applying both would double-charge. Mobilization (13% of labor, including trash removal) is a visible line; the separate invisible-labor percentage starts at 0 (Admin → Business rules → Proposal pricing to change).
- **PM 4% is on equipment + labor; mobilization 13% is on labor.** Both are editable percentages; the bases are fixed in code.
- **Recommended plan thresholds** ($15,000 → Essentials+, $50,000 → Priority, then Proactive) are a starting guess; edit them in the rules. Plans already on a proposal from the plan library (D-03) are kept.
- **Sign without email set up:** documents made from proposals can be signed even when Sign's sender address is not set; completion notices are then not queued (recorded in the audit). Sign's own "Send" still requires email setup.
- **Sharing makes the proposal Presented.** A new customer link replaces the old one (the CRM's rule: one link per customer); only managers can replace a working link.
- **Older Fieldline projects** are not handed off automatically (to avoid creating jobs for history that D-Tools already has); their page offers **Create the job and equipment list**.
- Consultations (wave 4B, D-43): recorded consultations become draft proposals made by Claude from the catalog, then the pricing rules above are applied — see [consultations.md](consultations.md).
- Not built: server-sent proposal emails (by design), ADI ordering without D-Tools (needs the ADI API or emailed POs, §5.9), editing the customer's details from Proposals (the CRM stays the place).

### Check the equipment list after acceptance

The accepted quote and the Proposals project use the same handoff view. The original line count describes the handoff. **Refresh list** compares the current materials with the accepted scope and approved changes. Resolve missing identifiers, locations, quantities and changed rows with the project manager before ordering. A match leaves stock, deposit, purchasing approvals and room readiness to their own checks.

If the linked customer or job has changed, both views hide the previous job and milestones. Check the customer against the agreement and select **Check again**. Only a successful lookup with no handoff can offer an editor the option to create one. The signed-in view needs CRM access for the job shortcut. The read-only assistant tool uses the same comparison and conflict checks.
