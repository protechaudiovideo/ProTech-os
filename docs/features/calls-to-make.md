# Calls to make

Today shows one row per open CRM inquiry. Due and overdue reminders come first in Eastern date order. Leads at Lead or Discovery call with no open reminder stay visible, even if somebody checked off an earlier reminder. A future reminder returns on its date.

Within a date, the queue uses details in the request such as site, referral, project type, systems, plans and timing. For the owner, a known estimate at the target breaks a tie only between unscheduled requests. Other ties show the oldest inquiry first. Unknown scope and budget stay visible. The request opens the lead’s original notes, any linked sources, assignment and reminder details. A contact’s timeline can cover several projects. **Check last contact** means this request still has no recorded outcome.

Only CRM editors in an office, project manager or administrator role see calls. Administrators see all assignments and unassigned work. Other eligible staff see their own. **Call** hands the number to the installed JustCall app via justcall://. The caller presses Call in JustCall. Agent tools cannot initiate calls. Opening a request or tapping a number leaves its status unchanged.

## Owner fit suggestions

The owner can open a request to see how the saved project estimate compares with the usual range. A zero or missing estimate is unknown. Amounts in messages, prices of individual products, and amounts from other jobs do not set project value. A standalone TV mounting cue requires a clear request with no broader scope in the notes or attached messages. Existing clients, service, warranty, approved extras and relationship exceptions need separate judgment. The cue never changes available actions or contacts anyone.

In **Owner review**, expand **Compare call decisions** for the selected month. The table groups your signed-in Booked and Pass decisions by the category saved with each call. It leaves out retries and assistant actions. Earlier receipts with no category stay under **No saved suggestion**. Updating a lead later does not recalculate those categories.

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

**Check booking** flags an unscheduled inquiry that may be covered by an existing appointment or opportunity. Review the evidence before calling. When other open opportunities are eligible, choose the matching job or **Separate project**. A promised callback remains due. Booking records an existing consultation in CRM. The optional consultation date is separate from the target decision date and from the calendar.

## When to check the original

If a platform sends requests for different homeowners from one mailbox, use the [referral review](inquiry-relays.md). When a builder names several sites or a message refers to a different apartment or suite, [verify each property](inquiry-sites.md). Open the source before linking. A verified customer can have several unrelated jobs.

## Keeping the right site

Choose **Project site** when recording a booking. Leaving the site unknown flags **Review site** in Opportunities. For an opportunity created from a booking, the saved site follows the proposal preview, the presented copy, the accepted proposal, and the job. Other opportunities for the same contact keep their own addresses. The site stays blank when the property is unknown. The contact on a booked opportunity is fixed to preserve the inquiry link.

Acceptance links the exact booked lead to the job, marks the open lead won and records the link in the audit log. A conflicting customer, property, existing job link or changed address leaves those CRM links unchanged for review. No existing signed copy is edited.

## Consultations in Opportunities

Open the booked job and choose **Update consultation**. A reported visit date leaves the calendar alone. Link an exact existing consultation appointment for this contact and project to see its current time. **Held in OS only** means the appointment has no confirmed calendar sync. **On Google Calendar** identifies a synced appointment. An appointment marked canceled or unavailable needs a person to review the outcome.

Use **Confirm site** to select a property for this job. If the site is missing, add it to the contact first. A presented or accepted proposal locks site changes. Only idle, unlinked consultation records for this same contact can be attached here. Linking a record preserves the transcript and leaves transcription, drafting and attendance unchanged.

**Missed appointment** and **Canceled appointment** keep the opportunity open. The owner sees **Consultation follow-up** on Today when a review is due. One private draft is available every other day while there’s no reply, starting two days after the recorded outcome. A late review leaves two days before another draft. On day seven drafts pause until the owner chooses whether to continue. Reviewing a draft sends nothing. Stopping follow-up leaves the opportunity open.

A later inbound website request, email or text linked to the same lead and contact stops these drafts. A missed call alone does not establish a reply. Record **Client replied** if the reply came another way. A new booked date, a linked replacement appointment, a completed visit or a closed opportunity also stops recovery. A possible replacement booking pauses drafts for review. This flow never schedules, sends or cancels appointments.

## Grok and Codex

- Read `core_today` with `cards: ["calls-to-make"]` for a preview. `core:read` and `crm:read` are required in addition to the user’s role.
- `crm_calls` or `GET /api/crm/calls` returns the same queue. Choose `scope` of `today`, `scheduled` or `all` and page with `offset` and `limit`. Use `leadId` to check a specific inquiry.
- Only the owner gets the optional `call.fit` suggestion from `crm_calls` and `core_today`. Use `estimatedValueCents` only for an existing project estimate. Never request a budget or infer a decision. `core_operations_review` returns the monthly comparison under `callFit` without names, notes or dollar amounts.
- For an explicitly confirmed result, submit `crm_record_call` or `POST /api/crm/leads/:id/call` with `outcome`, the current `call.version` as `expectedVersion` and a new UUID as `requestId`. Use `retryOn` or `visitOn` as applicable. For bookings, `propertyId` must match a listed site. When applicable, use `opportunityId` for existing work or `newOpportunity=true` for separate work and `bookingReviewed=true` only after a person checks the evidence. Reuse the identical request on a retry. `crm:write` is required and booking also needs `proposals:write`. Pass is unavailable to agents.
- Verify the result with `crm_calls` and `crm_get_customer`. For bookings inspect the returned `opportunityId` in `proposals_workspace` with both Proposals and CRM read access. Check the booked `siteAddress` there, then use `crm_get_customer` to verify the linked `leadId` and `propertyId` on the accepted project. A successful save removes a booked inquiry from the due list.
- `crm_search_customers` includes inquiries by default. Use `directory=clients` for clients only. `crm_create_lead` accepts one existing `customerId` or a `newCustomer`, an optional follow-up, and an explicit null owner for unassigned work. A matching email or phone requires reviewing the existing contact first.

- `crm_visit` or `GET /api/crm/visits/:opportunityId` reads one booked visit. CRM and Proposals edit roles and both read scopes are required. Administrators can read all visits. Other eligible staff can read assigned visits. `core_today` includes `visit-reviews` for the owner, with no draft body.
- `crm_update_visit` or `POST /api/crm/visits/:opportunityId` records a confirmed update using the returned `version` as `expectedVersion` and a new `requestId` UUID. Use `site` with `propertyId`, `date` with `visitOn`, `calendar` with `calendarBookingId`, or `recording` with `consultationId`. Use only the action for a confirmed outcome of `missed`, `cancelled`, `completed` or `replied`. Both write scopes are required. Verify using `crm_visit`. Draft text and review decisions are reserved for the signed-in owner.

Server coverage lives in `tests/server/call-fit.test.ts`, `tests/server/crm-calls.test.ts` and `tests/server/crm-visits.test.ts`. The matching phone and desktop tests are `tests/e2e/crm-calls.spec.ts` and `tests/e2e/crm-visits.spec.ts`.
