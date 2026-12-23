# Calls to make

Today shows one row per open CRM inquiry. Due and overdue reminders come first in Eastern date order. Leads at Lead or Discovery call with no open reminder stay visible, even if somebody checked off an earlier reminder. A future reminder returns on its date.

Within a date, the queue uses details in the request such as site, referral, project type, systems, plans and timing. Ties show the oldest inquiry first. Unknown scope and budget stay visible. The request opens the lead’s original notes, any linked sources, assignment and reminder details. A contact’s timeline can cover several projects. **Check last contact** means this request still has no recorded outcome.

Only CRM editors in an office, project manager or administrator role see calls. Administrators see all assignments and unassigned work. Other eligible staff see their own. **Call** opens the device dialer. Opening a request or tapping a number leaves its status unchanged.

## Recording a call

| Outcome | Effect |
| --- | --- |
| Booked | Records an existing consultation, opens an opportunity and advances this lead to Site consultation. Requires Proposals edit access. An explicit lead link reuses its active opportunity. Separate jobs can share a site and client. |
| No answer | Remains due today unless a later return date is chosen. |
| Call later | Requires a return date. |
| Waiting for reply | Requires a date to check back. |
| Pass | Closes the lead and its reminders while preserving history. Requires the signed-in operations owner. |

Pipeline limits the Lost choice to the signed-in owner. After a consultation, in design services, or at proposal or signature, another signed-in CRM editor can record a client's own decline by confirming it and entering how the client told them. Agents can move stages and record a confirmed win or reopening through `crm_move_lead`. They cannot mark a lead lost.

The save resolves due reminders for this caller. Future reminders stay scheduled except on Pass. A retry creates one reminder for the caller. Booking does not create a calendar invitation, send a message, accept a quote or start a job. Each outcome is tied to the lead, actor, audit entry and timeline. If the lead changes while a dialog is open, refresh Today and review it again.

**Clients** keeps existing and imported client records. Contacts created only for leads, consultations or draft proposals appear under **All contacts** until acceptance or established job or service history. Search and contact selection still find those people so returning work can use the same record.

## Keeping the right site

For an opportunity created from a booking, the saved site follows the proposal preview, the presented copy, the accepted proposal, and the job. Other opportunities for the same contact keep their own addresses. The site stays blank when the property is unknown. The contact on a booked opportunity is fixed to preserve the inquiry link.

Acceptance links the exact booked lead to the job, marks the open lead won and records the link in the audit log. A conflicting customer, property, existing job link or changed address leaves those CRM links unchanged for review. No existing signed copy is edited.

## Grok and Codex

- Read `core_today` with `cards: ["calls-to-make"]` for a preview. `core:read` and `crm:read` are required in addition to the user’s role.
- `crm_calls` or `GET /api/crm/calls` returns the same queue. Choose `scope` of `today`, `scheduled` or `all` and page with `offset` and `limit`. Use `leadId` to check a specific inquiry.
- For an explicitly confirmed result, submit `crm_record_call` or `POST /api/crm/leads/:id/call` with `outcome`, the current `call.version` as `expectedVersion` and a new UUID as `requestId`. Use `retryOn` or `visitOn` as applicable. Reuse the identical request on a retry. `crm:write` is required and booking also needs `proposals:write`. Pass is unavailable to agents.
- Verify the result with `crm_calls` and `crm_get_customer`. For bookings inspect the returned `opportunityId` in `proposals_workspace` with both Proposals and CRM read access. Check the booked `siteAddress` there, then use `crm_get_customer` to verify the linked `leadId` and `propertyId` on the accepted project. A successful save removes a booked inquiry from the due list.
- `crm_search_customers` includes inquiries by default. Use `directory=clients` for clients only. `crm_create_lead` accepts one existing `customerId` or a `newCustomer`, an optional follow-up, and an explicit null owner for unassigned work. A matching email or phone requires reviewing the existing contact first.

The server tests in `tests/server/crm-calls.test.ts` exercise permissions, timing, identity, stale writes, concurrency and discovery. `tests/e2e/crm-calls.spec.ts` covers the phone and desktop interactions.
