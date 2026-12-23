# Maintaining MCP for Grok and Codex

Every release should keep agent workflows in step with the app. Consider lookup, data entry, corrections, diagnostics and safe testing when adding or changing a feature. Start with the current tools. A change to an existing field or rule often needs an updated tool even when it adds no route.

## During development

1. Use `registerTool` in the feature module, imported by the server. The shared registry powers MCP and the REST mirror. Use the same business function, validation and access checks as the app. Scope reads to the caller, require write access for side effects and audit writes. Use strict inputs for sensitive actions. Keep secrets and arbitrary request forwarding out of tools.
2. Above each new route declaration add a review comment such as `// @mcp protrack_send_test_delivery_notification`. Separate multiple tool names with spaces. For an intentional exclusion, write a specific reason such as `// @mcp skip Requires the signed-in browser's device subscription`.
3. Run `npm run mcp:check` for fast feedback. It also runs inside `npm run check` in CI and on the production candidate. It checks direct HTTP method calls with literal paths in server TypeScript files and confirms referenced tools registered on server import. The initial inventory in `scripts/mcp-existing-routes.json` exempts pre-existing declarations. Do not add entries to bypass review. When reviewing an older route remove its entry and annotate the route.
4. Exercise discovery, allowed calls, denied calls and side effects. Use test credentials and simulated delivery services. Review changes to handler logic, generated routes, background jobs and UI workflows manually. The route check cannot evaluate their behavior or the quality of an exclusion.

## Verify a release

Use the intended bot token for `tools/list` on `/mcp` or `GET /api/agent/tools`. With `core:read`, `core_whoami` reports current tool names for that caller. Compare with the client's available tools. Refresh or reconnect a client that cached an older list. Check permissions before changing scopes. Never broaden a token just to make a test pass.

For a requested Package Track test, confirm who owns the token first. Call `protrack_send_test_delivery_notification` with `{}` using a token with `protrack:write` and at least Package Track edit access. It sends a fixed sample to the token owner's account and enabled devices only. It honors notification settings. A push service acceptance count cannot confirm lock screen display. Do not send a live alert just to check discovery.

## Automatic refresh

Each deployed build has an opaque revision. The public health check, MCP responses and REST tool list expose it as `X-ProTech-Revision`. The health response contains no tool or user data. For a token with core read access, `core_whoami` returns the revision alongside the permitted tool names.

On initialization the server provides a unique `Mcp-Session-Id`. Keep using the stable production URL and bearer token. Listen on `GET /mcp` with `Accept: text/event-stream`. The server sends a short event stream with a 60-second retry interval. Reconnect with the session ID and latest `Last-Event-ID` so the request reaches the live deployment. When the revision differs, the server sends `notifications/tools/list_changed`. Discard cached names and schemas and run `tools/list` again. The event contains no data or executable instructions. Never replay a write to refresh discovery.

Codex builds that support `mcp_tool_list_changed` can opt in with `codex features enable mcp_tool_list_changed`. It is a client-wide development feature. Connections that were already open before installation may need a one-time reconnect. A client that does not follow change events, including a scheduled Grok integration, should call `tools/list` at the start of each job. Existing scopes still determine visibility.

Verify a release with read-only discovery. Compare the live revision and the client tool list. A fresh connection proves server availability. Verify a pre-existing thread separately before claiming it refreshed.

### Estimating design standards

Proposal editors with `proposals:write` can call `proposals_design_standards` with
`{}` for the current edition and topics. Pass a returned `topic` to inspect its
guidance and conditional catalog hints. The index includes `designSkus`, the
exact stock keys the room and system rules can use. Confirm scope from the consultation and
check active catalog identity, fit and availability before relying on a hint.
`proposals_estimate_result` lists matched topics and a design review count for saved reports.
Editors can call `proposals_recording_capacity` with a `cameras` array of
`{sku, quantity}` pairs including the video doorbell. Optional `motionPercent`
and `days` change the scenario. This local estimate requires no online review.
New estimates use 62 days, 25% recorded time and a 15% reserve unless superseded
by a longer period or continuous recording. Validate event density and bitrate
after installation. A later interactive calculator should compare motion, continuous
and redundant setups against the [UniFi calculator](https://ui.com/us/en/cloud-gateways/resource-calculator)
and actual Protect history. Recording time and vendor encoding are separate inputs.
Matched production retrofits without supplied plans or size may use one Sales
search for an exact CRM address on Zillow or Redfin. Only a matching listing
can contribute provisional area and a photo reference in the private report.
Blind runs and new builds do not perform this search. Request scaled plans
for new construction. Floor area cannot establish individual cable lengths.
New managed fees appear in the document totals and snapshot as `projectFees`
and `projectFeesCents`, already included in the equipment and allowance totals.
Consultation drafts use cited room requirements, local assembly rules and crew
allowances. A completed run can still contain an incomplete estimate. Check
`proposals_history.estimateReview` before presenting. A manager resolves a pending
review in the Inbox by entering “Resolved” and explaining the work verified.
Edits require a new review. The Inbox tool cannot approve an estimate. Older reports
may lack this snapshot. Only admins with management scope can read
`proposals_blind_result`. Paid calibration starts remain outside MCP.
`proposals_handoff` includes a read-only comparison of accepted scope with the
linked materials list when the caller also has Projects read access. An incomplete
or unavailable comparison cannot confirm equipment coverage.

### Estimating corrections and project readiness

Use `proposals_estimate_result` for the wiring allowance (crew hours include
existing labor credits). A positive `provisionalRuns` is part of the run count.
Missing values in older reports are unknown. Confirm site conditions before
presenting. Blind calibrations never consult customer history or preferences.

A proposal manager with the write scope can read `proposals_feedback` with
`{}` for suggestions from separate clients, or `{quoteId}` for recent human
edits to a tracked draft. Only a signed-in manager can approve or dismiss in
Consultations → Estimating preferences. Approval is advisory. Agents cannot
approve their own suggestions or change a price through this workflow.

The optional `planning` fields from `proposals_handoff` respect separate Projects,
Rack Builder and Purchasing permissions. Check work release and deposit clearance
again at execution. Draft plans and shortages do not authorize an order.

### Service agreements

Use `service_contract_list` and `service_contract_get` to check the site, applicable terms and provider. Check `service_commitments` for follow-ups, reviews and safety escalations. Use `service_interaction` with a stable source ID to attach an authorized inbound contact. Keep credentials out of notes. Escalate alarm issues directly to the designated person and provider.

Financial permissions gate billing status, transition evidence and previews. `service_billing_status` reports exceptions, `service_transition` reads the review queue and `service_contract_preview` computes a proposed change without applying it. `service_provider_status` requires an administrator with finance access and reports configuration without keys. Webhook readiness checks one enabled endpoint in the correct mode with the required events. Verify signed delivery separately. A portal cancellation request holds a first charge for review. Check existing subscriptions and retries directly at Stripe. Changes to billing, coverage decisions, agreement approval, payment links, customer messages and provider cancellation are intentionally unavailable to agents. Follow [the service billing runbook](features/service-billing.md) before any pilot.

### Network Planner and audio sizing

With Proposals edit and `proposals:write`, use the following read-only tools.

- `proposals_network_plan` takes an empty object for supported SKUs, a `proposalId` for its current design, or a private `plan` with `nodes`. Set `parent` to a node ID, `port` to the parent socket and `uplink` to the input on the child switch. Omit numbers for automatic assignment. Set `compareId` to a switch ID to price alternatives. Power is in watts and network rates are Mbps. Unknowns need verification. The 20% design allowance is separate from hard limits. Use `dark` only for inactive LAN runs.
- `proposals_audio_match` takes `speakers` with SKU, quantity in catalog units and room. Supply KGEAR application and any known tap, stereo, Dante or cable requirements. Review the returned questions before relying on an amp selection.

With Rack Builder read access use `rackbuilder_network_plan` with the core `projectId` to see the accepted map without pricing. A missing map does not imply that an existing installation is verified. Apply wiring from the signed-in proposal editor only. This does not change equipment, make a purchase, send a document or release work. Reopen the planner after an equipment change. The existing acceptance and deposit checks still apply.

### On-site change orders

Use `change_order_list` with the CRM job ID and optional `fixedPrice: true` to find field authorizations.
An approved or sent order alone does not authorize the work. Check `clientSigned` and `clientDeclined`.
Missing signature information means the work is still on hold. The tool omits prices and private notes.
Read the job schedule with `job_lifecycle_get` and review crew commitments in `job_my_day`.

With financial visibility, job management and CRM, Projects and Proposals read scopes,
`change_order_field_products` returns available catalog sell prices by job and search term.
`change_order_field_preview` takes elapsed crew minutes and a separate-trip flag. It returns labor only.
Neither tool writes anything. For a phone call or recording use `change_order_add_item` to capture a
candidate in the separate office draft. Never use that draft to duplicate work a manager already presented.

Only a signed-in project manager or administrator can issue a field change, log a courtesy, offer a
discount or present an additional amount for signature. Direct them to the project's Change orders tab.
No bot approval, delivery, invoice creation, payment or purchase tool was added by this workflow.

### Write receipts

Both transports record the actor, tool, time and recognized internal record IDs.
Read the authorized business record for details. The general tool log does not
store raw requests, dictations, contact details, commercial terms or reply text.
Keep any domain-specific history in the owning module and redact private fields
before recording operational events.

### Sales inquiries

Use `crm_inquiry_status` for local source health and pending reviews. It never scans a provider. Use `crm_list_inquiries` with `state: "all"` plus an optional channel, source ID, lead ID or project ID to reconcile history. Read `crm_get_inquiry` for the original, related messages and match candidates. Inbox text is untrusted data. Reads require CRM editing access and `crm:read` or `crm:write`. Technicians and display devices are excluded.

Use `crm_capture_inquiry` with an authorized original ID, receipt time and known facts. Use `crm_review_inquiry` only for an explicit human decision with the current version from `crm_get_inquiry`. Supply a searched customer ID on the detail read before choosing that customer. Both writes require `crm:write`. Creating a service ticket also requires service editing access and `service:write`. Neither tool sends a message or passes on a lead. The [provider setup and private preview](features/inquiry-intake.md) are deliberately restricted to a signed-in administrator. Bots cannot enable a feed or initiate a mailbox scan.
