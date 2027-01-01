# Project kickoff

Open the project’s **Kickoff** tab or use **Open kickoff package** in **Readiness**. A direct link uses `/projects/<job ID>?tab=kickoff`. The project keeps the familiar four checklist rows. For a native accepted proposal those rows reflect recorded evidence and cannot be ticked by hand. Jobs without a native handoff retain the manual workflow.

An invited team can use [ProTech Connect](protech-connect.md) for a private discussion and shared drawings. The assigned manager still records the discussion and accepts the current package here.

## Taking over a sold job

1. Assign the responsible project manager. The assignment uses an active account ID. A name alone cannot prove who reviewed the work. A transfer starts a new review and meeting for the incoming manager.
2. Check the customer, installation property, accepted revision, approval method, scheduled dates and crew. If multiple properties could match, choose **Match property** and record how the location was confirmed. Only the job’s own customer properties are offered. An existing booking stays linked. The proposal retains its original address. A customer-wide intake cannot fill in for a job-specific intake on a multi-property account.
3. Compare the accepted scope, assumptions and exclusions with the room plans and equipment list. Use the linked floor plans and racks for the actual locations, elevation and wiring. Review approximate paths on site before cutting cable. **Crew notes** adds programming instructions, an observable feature test and optional confirmed private IPv4 assignments. Enter one device and address per line, such as `Patio controller = 192.168.1.20`. The package checks duplicates across rooms. It never invents addresses or configures a network. Scope changes belong in the change process.
4. Reuse an existing appointment or assigned task when it already covers the next step. For a new decision, use **Return question**. Name the action, one active owner, a due date and the affected room or the whole job. If someone else needs to respond, enter their name or role in **Waiting on**. The assignee can open the project link and record the evidence. Someone without package access sees only their own questions.
5. Review the changed rooms and current plans. Every applicable rack needs a current lock. On a job with no rack, record why one is unnecessary. A missing quoted rack needs a design. Meet with the company owner after review on any suitable day. If the owner manages the job, a separate eligible project manager must attend. Record the date, participant and agreement. The assigned manager then accepts the exact reviewed version.
6. On a return visit, check the last report, remaining work, changes, decisions and outstanding tests. A new approval after a material edit retains the original meeting. A new manager records a new meeting.

## Waiting for a reply

Today shows the question on its due date and keeps it visible if overdue. If someone replies sooner, the assigned PM or company owner can use **Record reply** on that question. Write a short summary without credentials, contact details or prices. Today brings the same question back for review with its owner and deadline intact. Staff link the reply explicitly because a name or a message can refer to several jobs.

The hold stays in place. The decision owner, assigned manager or an admin records a confirmed answer separately. This removes the reminder. The manager still reviews the affected work before sign-off. These steps send no messages and create no additional tasks or appointments.

## What counts as evidence

If a client has signed a change and the linked contract has not caught up, the signed work remains visible. Review the numbered change in **Change orders** and reconcile it against the project in **Proposals**. Check the equipment list and review the affected rooms again. The customer does not need to sign a second time. A change without a clear room holds the whole package.

The source is the accepted publication linked to the proposal project, CRM job and materials list. Applied, approved proposal revisions and signed, accepted field changes are included. A draft, unsigned field order or client decline cannot add work. A broken native link, conflicting project or mismatched accepted revision blocks review. The materials comparison retains both records and reports disagreements by room. No list is rewritten by kickoff.

Explicitly named rooms receive matching scope sentences. Unassigned language stays in the shared scope. The package filters private text, links back to the accepted project and retains a version dependency on omitted terms. The manager can clarify delivery and test steps without changing the contract. Put credentials in the restricted storage workflow.

The package reads saved Engineering work and physical tests and runs applicable local checks on the accepted selection. Network and power, provisional camera retention and supported speaker and amplifier combinations expose their assumptions. Existing plans and port maps supply assignments when confirmed. A missing or stale plan prompts verification. No external research or paid model runs on a read. An absent review stays unreviewed. A timeout, a local calculation and a pending test cannot serve as physical evidence.

The server rebuilds the package for each decision. An isolated room edit reopens that room. A shared change reopens all affected rooms. A changed drawing revision without a reliable room difference reopens the entire dependent sheet. Stale submissions receive a conflict. A new review keeps its own snapshot and acceptance refers to that review ID. Dates, crews and last reports remain live operational context. A change in those alone does not discard technical acceptance.

The PM handoff carries no purchasing, payment, staging, execution, scheduling or site clearance authority. Readiness checks the current version, materials, Engineering and other open holds independently. The shared room proof exposes each room’s current approval and blockers for scoped field checks.

## Access and records

The meeting uses the same active owner account as purchasing. With multiple administrators, the office must identify the owner through the existing owner setting. The assigned manager confirms the discussion in a signed-in session. The app checks both participants before initial acceptance. If either is no longer eligible, reopen the package and record the correct meeting. Earlier entries stay in history. Completed handoffs keep their original meeting evidence.

The package uses `GET` and `POST /api/lifecycle/jobs/:id/pm-package`. The narrower `pm-decisions` endpoint handles a person’s own questions. Package access requires a project manager or administrator with job management and CRM and Projects access. Review requires visibility into the supporting records. The server authenticates the acting person and enforces the assigned manager for review, meeting and acceptance. Each write includes an operation UUID and the displayed version. Retrying the same operation is idempotent. Writes append to `core.job_kickoff_events` and the audit log.

The shared registry exposes `job_kickoff_get`, `job_kickoff_list`, `job_kickoff_assigned` and `job_kickoff_return`. See [MCP access](../mcp.md). Tests are in `tests/server/kickoff.test.ts` and `tests/e2e/kickoff.spec.ts`.
